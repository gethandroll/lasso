import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = join(fileURLToPath(import.meta.url), "../../scripts/local-lab.sh");
const WITH_SECRETS = join(fileURLToPath(import.meta.url), "../../scripts/with-secrets.sh");
/** A copy away from this repository, whose own private/lab.env would be read. */
function withSecretsIn(root: string): string {
	mkdirSync(join(root, "lab/scripts"), { recursive: true });
	const copy = join(root, "lab/scripts/with-secrets.sh");
	copyFileSync(WITH_SECRETS, copy);
	return copy;
}

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

/** Settings whose secrets are 1Password's. */
const SETTINGS = 'CLOUDFLARE_API_KEY="op://vault/Gateway key/field"\nGITHUB_TOKEN="op://vault/GitHub token/field"\nCLOUDFLARE_ACCOUNT_ID=account\n';

let roots: string[] = [];
afterEach(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
	roots = [];
});

/**
 * A repository cloned from an origin, a lab home with its token and settings, and stand-ins
 * for `op`, `pnpm` and `node` that write what they were given to
 * `calls`. The script runs real git and sh. `node` waits until it is stopped,
 * or exits at once when `NODE_EXITS` is set; `pnpm` waits when `PNPM_WAITS` is.
 */
function setUp() {
	const root = mkdtempSync(join(tmpdir(), "local-lab-start-"));
	roots.push(root);
	const origin = join(root, "origin");
	withSecretsIn(origin);
	git(origin, "init", "--quiet", "--initial-branch", "main");
	writeFileSync(join(origin, "lab", "version"), "one\n");
	git(origin, "add", ".");
	git(origin, "commit", "--quiet", "-m", "one");
	const repo = join(root, "repo");
	git(root, "clone", "--quiet", origin, repo);
	// A commit the clone has not fetched: the lab must run from it.
	writeFileSync(join(origin, "lab", "version"), "two\n");
	git(origin, "commit", "--quiet", "-am", "two");
	const home = join(root, "home");
	mkdirSync(home);
	writeFileSync(join(home, "token"), "lab-token");
	writeFileSync(join(home, "settings.env"), `${SETTINGS}LASSO_REPO="${repo}"\n`, { mode: 0o600 });
	const bin = join(root, "bin");
	mkdirSync(bin);
	const calls = join(root, "calls");
	writeFileSync(calls, "");
	const fake = (name: string, body: string) => {
		writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${calls}"\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	};
	fake("op", `[ "$OP_SERVICE_ACCOUNT_TOKEN" = service-account ] || exit 1\necho "secret-for-$2"`);
	const waits = (name: string) => `trap 'echo "${name} stopped" >> "${calls}"; exit 0' TERM\nwhile :; do sleep 0.1; done`;
	fake("pnpm", `echo "pnpm in $PWD" >> "${calls}"\n[ -n "\${PNPM_WAITS:-}" ] || exit 0\n${waits("pnpm")}`);
	fake(
		"node",
		[
			`echo "node in $PWD with version $(cat version)" >> "${calls}"`,
			`env | sed -n 's/^\\([A-Z_]*\\)=.*/node has \\1/p' >> "${calls}"`,
			`[ -n "\${NODE_EXITS:-}" ] && exit "$NODE_EXITS"`,
			waits("node"),
		].join("\n"),
	);
	const env = {
		PATH: `${bin}:${process.env.PATH}`,
		HOME: root,
		LAB_LOCAL_HOME: home,
		OP_SERVICE_ACCOUNT_TOKEN: "service-account",
	};
	const start = (extra: Record<string, string | undefined> = {}) => {
		const child = spawn("/bin/sh", [SCRIPT], { env: { ...env, ...extra } as unknown as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"] });
		let output = "";
		child.stdout.on("data", (chunk) => (output += chunk));
		child.stderr.on("data", (chunk) => (output += chunk));
		const ended = new Promise<{ code: number | null; output: string }>((resolve) => child.on("close", (code) => resolve({ code, output })));
		return { child, ended };
	};
	const called = () => readFileSync(calls, "utf8");
	const worktrees = () => git(repo, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree "));
	const log = () => readFileSync(join(home, "host.log"), "utf8");
	return { root, repo, home, env, run: join(home, "run"), start, called, worktrees, log };
}

async function until(check: () => boolean) {
	for (let i = 0; i < 600 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
	expect(check()).toBe(true);
}

describe("starting the local lab", () => {
	it("runs from a fresh worktree of origin/main, with its secrets, and removes the worktree when the host ends", async () => {
		const lab = setUp();
		const { ended } = lab.start({ NODE_EXITS: "3" });
		const { code, output } = await ended;
		expect(code).toBe(3);
		expect(output).toContain(`the lab ended with exit 3; see ${lab.home}/host.log`);
		const called = lab.called();
		expect(called).toContain(`pnpm in ${lab.run}/lab`);
		expect(called).toMatch(/node in .*\/run\/lab with version two/);
		expect(called).toContain("node has CLOUDFLARE_API_KEY");
		expect(called).toContain("node has GITHUB_TOKEN");
		expect(called).toContain("node has LAB_LOCAL_TOKEN");
		expect(called).toContain("node has CLOUDFLARE_ACCOUNT_ID");
		expect(called).not.toContain("node has OP_SERVICE_ACCOUNT_TOKEN");
		expect(existsSync(lab.run)).toBe(false);
		expect(lab.worktrees()).toHaveLength(1);
		// No secret is written to the log.
		expect(readFileSync(join(lab.home, "host.log"), "utf8")).not.toMatch(/secret-for|lab-token/);
	});

	it.each(["SIGTERM", "SIGINT", "SIGHUP"] as const)("stays in the foreground until %s, then stops the host and removes the worktree", async (signal) => {
		const lab = setUp();
		const { child, ended } = lab.start();
		await until(() => lab.called().includes("node in"));
		expect(lab.worktrees()).toHaveLength(2);
		expect(child.exitCode).toBe(null);
		child.kill(signal);
		expect((await ended).code).toBe(0);
		expect(lab.called()).toContain("node stopped");
		expect(existsSync(lab.run)).toBe(false);
		expect(lab.worktrees()).toHaveLength(1);
	});

	it("stops at once while it installs, and leaves nothing", async () => {
		const lab = setUp();
		const { child, ended } = lab.start({ PNPM_WAITS: "1" });
		await until(() => lab.called().includes("pnpm in"));
		child.kill("SIGTERM");
		expect((await ended).code).toBe(143);
		expect(lab.called()).toContain("pnpm stopped");
		expect(lab.called()).not.toContain("node in");
		expect(existsSync(lab.run)).toBe(false);
		expect(lab.worktrees()).toHaveLength(1);
		expect(existsSync(join(lab.home, "start.lock"))).toBe(false);
	});

	it("refuses a second start while the first installs, and says so in the log too", async () => {
		const lab = setUp();
		const first = lab.start({ PNPM_WAITS: "1" });
		await until(() => lab.called().includes("pnpm in"));
		const { code, output } = await lab.start().ended;
		expect(code).toBe(1);
		const refusal = `a lab is already starting (process ${first.child.pid}) on ${lab.home}`;
		expect(output).toContain(refusal);
		expect(lab.log()).toContain(refusal);
		expect(existsSync(join(lab.run, "lab", "version"))).toBe(true);
		first.child.kill("SIGTERM");
		await first.ended;
	});

	it("lets one of several starts at once through", async () => {
		const lab = setUp();
		const starts = Array.from({ length: 5 }, () => lab.start());
		const refused: string[] = [];
		for (const { ended } of starts) void ended.then(({ code, output }) => code === 1 && refused.push(output));
		await until(() => refused.length === 4 && lab.called().includes("node in"));
		for (const output of refused) expect(output).toMatch(/a lab is already starting \(process \d+\)/);
		expect(lab.called().match(/node in/g)).toHaveLength(1);
		for (const { child } of starts) child.kill("SIGTERM");
		await Promise.all(starts.map(({ ended }) => ended));
		expect(lab.worktrees()).toHaveLength(1);
	});

	it("starts over the locks of a lab that was killed, whose process number is another's now", async () => {
		const lab = setUp();
		for (const lock of ["lock", "start.lock"]) writeFileSync(join(lab.home, lock), String(process.pid));
		const { code, output } = await lab.start({ NODE_EXITS: "0" }).ended;
		expect(code, output).toBe(0);
		expect(lab.called()).toContain("node in");
		expect(existsSync(join(lab.home, "start.lock"))).toBe(false);
	});

	it("starts from ~/.swarm-lab when that is a link, signed in by the token file there, on the port it is given", async () => {
		const lab = setUp();
		symlinkSync(lab.home, join(lab.root, ".swarm-lab"));
		writeFileSync(join(lab.home, "op-token"), "service-account\n", { mode: 0o600 });
		const { code } = await lab.start({ NODE_EXITS: "0", LAB_LOCAL_HOME: undefined, OP_SERVICE_ACCOUNT_TOKEN: undefined, LAB_LOCAL_PORT: "8799" }).ended;
		expect(code, lab.log()).toBe(0);
		expect(lab.called()).toMatch(/node in .*\/run\/lab with version two/);
		for (const name of ["LAB_LOCAL_HOME", "LAB_LOCAL_PORT", "GITHUB_TOKEN"]) expect(lab.called()).toContain(`node has ${name}\n`);
		expect(lab.worktrees()).toHaveLength(1);
	});

	// macOS has no `setsid`.
	it.skipIf(process.platform !== "linux")("outlives the shell that started it with `setsid nohup`", async () => {
		const lab = setUp();
		// A process group of its own, as a terminal's shell has, and what the terminal's end is sent to.
		const shell = spawn("/bin/sh", ["-c", 'setsid nohup "$0" >/dev/null 2>&1 </dev/null &', SCRIPT], { env: lab.env as unknown as NodeJS.ProcessEnv, stdio: "ignore", detached: true });
		await new Promise((ended) => shell.on("close", ended));
		await until(() => lab.called().includes("node in"));
		expect(() => process.kill(-shell.pid!, "SIGHUP")).toThrow("ESRCH");
		const pid = Number(readFileSync(join(lab.home, "start.lock"), "utf8"));
		process.kill(pid, "SIGTERM");
		await until(() => !existsSync(join(lab.home, "start.lock")));
		expect(lab.called()).toContain("node stopped");
		expect(lab.worktrees()).toHaveLength(1);
	});

	it("removes the worktree a killed run left before it adds its own", async () => {
		const lab = setUp();
		git(lab.repo, "worktree", "add", "--quiet", "--detach", "--lock", lab.run, "HEAD");
		writeFileSync(join(lab.run, "left-over"), "");
		const { code } = await lab.start({ NODE_EXITS: "0" }).ended;
		expect(code).toBe(0);
		expect(lab.called()).toMatch(/node in .*\/run\/lab with version two/);
		expect(existsSync(lab.run)).toBe(false);
		expect(lab.worktrees()).toHaveLength(1);
	});

	it("does not start without its secrets, says so, and leaves no worktree", async () => {
		const lab = setUp();
		rmSync(join(lab.home, "token"));
		const { code, output } = await lab.start().ended;
		expect(code).toBe(1);
		expect(output).toContain(`see ${lab.home}/host.log`);
		expect(readFileSync(join(lab.home, "host.log"), "utf8")).toContain(`cannot read ${lab.home}/token`);
		expect(lab.called()).not.toContain("node in");
		expect(existsSync(lab.run)).toBe(false);
	});

	it("says that there are no settings, and where they go", async () => {
		const lab = setUp();
		rmSync(join(lab.home, "settings.env"));
		const { code } = await lab.start({ LASSO_REPO: lab.repo, GITHUB_TOKEN: "another's" }).ended;
		expect(code).toBe(1);
		expect(lab.log()).toContain(`there are no settings at ${lab.home}/settings.env`);
		expect(lab.called()).not.toContain("node in");
	});

	it("reads the settings that the repository keeps in private/lab.env, under the file's", async () => {
		const lab = setUp();
		const origin = join(lab.root, "origin");
		mkdirSync(join(origin, "private"));
		writeFileSync(join(origin, "private/lab.env"), 'GITHUB_TOKEN="op://vault/GitHub token/field"\nCLOUDFLARE_GATEWAY_ID=gateway\nMONTHLY_CAP_USD=1\n');
		git(origin, "add", ".");
		git(origin, "commit", "--quiet", "-m", "private");
		writeFileSync(join(lab.home, "settings.env"), `LASSO_REPO="${lab.repo}"\nMONTHLY_CAP_USD=2\n`);
		writeFileSync(join(lab.root, "bin", "node"), `#!/bin/sh\nenv > "${lab.root}/node-env"\n`, { mode: 0o755 });
		expect((await lab.start({ GITHUB_TOKEN: "another's" }).ended).code, lab.log()).toBe(0);
		expect(readFileSync(join(lab.root, "node-env"), "utf8").split("\n")).toEqual(
			expect.arrayContaining(["GITHUB_TOKEN=secret-for-op://vault/GitHub token/field", "CLOUDFLARE_GATEWAY_ID=gateway", "MONTHLY_CAP_USD=2"]),
		);
	});

	it("gives none of the settings to `pnpm install`, whose packages' own scripts run", async () => {
		const lab = setUp();
		writeFileSync(join(lab.root, "bin", "pnpm"), `#!/bin/sh\nenv > "${lab.root}/pnpm-env"\n`, { mode: 0o755 });
		await lab.start({ NODE_EXITS: "0" }).ended;
		expect(readFileSync(join(lab.root, "pnpm-env"), "utf8")).not.toMatch(/GITHUB_TOKEN|CLOUDFLARE|op:\/\//);
	});

	it("leaves a running lab and its worktree alone", async () => {
		const lab = setUp();
		const first = lab.start();
		await until(() => lab.called().includes("node in"));
		// What the host writes when it holds the store: a process running the host's file.
		const host = spawn("/bin/sh", ["-c", "sleep 30; true", "adapters/local/main.ts"], { stdio: "ignore" });
		writeFileSync(join(lab.home, "lock"), String(host.pid));
		const { code, output } = await lab.start().ended;
		expect(code).toBe(1);
		expect(output).toContain(`a lab is already running (process ${host.pid})`);
		expect(existsSync(join(lab.run, "lab", "version"))).toBe(true);
		host.kill();
		first.child.kill("SIGTERM");
		await first.ended;
	});
});

describe("with-secrets.sh", () => {
	/** A lab home with its token, and `op` in `folder`, which answers only when it is signed in as the service account. */
	function setUp(folder: "bin" | "home/bin" = "bin") {
		const root = mkdtempSync(join(tmpdir(), "with-secrets-"));
		roots.push(root);
		const home = join(root, "home");
		for (const made of [home, join(root, folder)]) mkdirSync(made, { recursive: true });
		writeFileSync(join(home, "token"), "lab-token\n");
		const settings = join(home, "settings.env");
		writeFileSync(settings, SETTINGS, { mode: 0o600 });
		writeFileSync(join(root, folder, "op"), '#!/bin/sh\n[ "$OP_SERVICE_ACCOUNT_TOKEN" = service-account ] || { echo "not signed in" >&2; exit 1; }\necho "secret-for-$2"\n', { mode: 0o755 });
		const opToken = join(home, "op-token");
		const script = withSecretsIn(root);
		const run = (extra: Record<string, string> = {}, command = ["env"]) => {
			const env = { PATH: `${join(root, "bin")}:/usr/bin:/bin`, HOME: root, LAB_LOCAL_HOME: home, ...extra } as unknown as NodeJS.ProcessEnv;
			const ran = spawnSync(script, command, { env, encoding: "utf8" });
			return { code: ran.status, stdout: ran.stdout, stderr: ran.stderr };
		};
		return { home, settings, opToken, run };
	}
	const SECRETS = [
		"CLOUDFLARE_API_KEY=secret-for-op://vault/Gateway key/field",
		"GITHUB_TOKEN=secret-for-op://vault/GitHub token/field",
		"LAB_LOCAL_TOKEN=lab-token",
		"CLOUDFLARE_ACCOUNT_ID=account",
	];

	it("gives its command the settings and the three secrets, and not the service account's token, and ends as it does", () => {
		const { run } = setUp();
		const { code, stdout, stderr } = run({ OP_SERVICE_ACCOUNT_TOKEN: "service-account" });
		expect(code, stderr).toBe(0);
		expect(stdout.split("\n")).toEqual(expect.arrayContaining(SECRETS));
		expect(stdout).not.toMatch(/OP_SERVICE_ACCOUNT_TOKEN|service-account/);
		expect(run({ OP_SERVICE_ACCOUNT_TOKEN: "service-account" }, ["sh", "-c", 'echo "$1"; exit 7', "sh", "two words"])).toMatchObject({ code: 7, stdout: "two words\n" });
	});

	it("reads the service account's token from its file when the environment has none, and `op` from the lab's home when PATH has none", () => {
		const { opToken, run } = setUp("home/bin");
		writeFileSync(opToken, "service-account\n", { mode: 0o600 });
		const { code, stdout, stderr } = run();
		expect(code, stderr).toBe(0);
		expect(stdout.split("\n")).toEqual(expect.arrayContaining(SECRETS));
		expect(stdout).not.toMatch(/OP_SERVICE_ACCOUNT_TOKEN|service-account/);
	});

	it.each([0o644, 0o640, 0o604])("refuses a token file of mode %o, which others can read, and runs nothing", (mode) => {
		const { opToken, run } = setUp();
		writeFileSync(opToken, "service-account\n");
		chmodSync(opToken, mode);
		const { code, stdout, stderr } = run();
		expect(code).toBe(1);
		expect(stdout).toBe("");
		expect(stderr).toContain(`chmod 600 ${opToken}`);
		expect(stderr).not.toContain("service-account\n");
	});

	it("names both places when neither has the token, and runs nothing", () => {
		const { opToken, run } = setUp();
		const { code, stdout, stderr } = run();
		expect(code).toBe(1);
		expect(stdout).toBe("");
		expect(stderr).toContain("OP_SERVICE_ACCOUNT_TOKEN");
		expect(stderr).toContain(opToken);
	});

	it("takes a secret written out in the settings, over the environment's, with no 1Password", () => {
		const { settings, run } = setUp();
		writeFileSync(settings, "GITHUB_TOKEN='written out'\n");
		const { code, stdout, stderr } = run({ PATH: "/usr/bin:/bin", GITHUB_TOKEN: "another's" });
		expect(code, stderr).toBe(0);
		expect(stdout.split("\n")).toEqual(expect.arrayContaining(["GITHUB_TOKEN=written out", "LAB_LOCAL_TOKEN=lab-token"]));
		expect(stdout).not.toContain("CLOUDFLARE_API_KEY");
	});

	it("refuses settings that are not there, that others can read, or that have no GITHUB_TOKEN", () => {
		const { settings, run } = setUp();
		chmodSync(settings, 0o644);
		expect(run()).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining(`chmod 600 ${settings}`) });
		chmodSync(settings, 0o600);
		writeFileSync(settings, "CLOUDFLARE_ACCOUNT_ID=account\n");
		expect(run()).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining(`GITHUB_TOKEN is not set in ${settings}`) });
		rmSync(settings);
		expect(run()).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining(`there are no settings at ${settings}`) });
	});

	it("says which secret it could not read, or that there is no `op`", () => {
		const { home, run } = setUp();
		expect(run({ OP_SERVICE_ACCOUNT_TOKEN: "another" })).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("cannot read GITHUB_TOKEN from 1Password") });
		expect(run({ OP_SERVICE_ACCOUNT_TOKEN: "service-account", PATH: "/usr/bin:/bin" })).toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining(`${home}/bin/op`) });
	});
});
