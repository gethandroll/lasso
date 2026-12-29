/**
 * The container sandbox over an engine, Apple's `container`, with stand-ins for
 * that program (`fake-container.mjs`) and for GitHub, which the proxy reaches
 * through a mocked `node:https`. What it holds of the push is the sandbox's own,
 * so it holds for every engine: nothing the row started may push while the git gateway
 * lets the lab's own push through, and a push that cannot see to that leaves the
 * container and the row's commits where they are.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer, request as httpRequest, type RequestOptions, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { containersOn, imageOf, INIT, RELAY as INSIDE, SIZES } from "../adapters/local/container.ts";
import { apple } from "../adapters/local/mac/index.ts";
import { RETRY } from "../core/retry.ts";
import type { Row } from "../core/row.ts";

// The container service, and a cleanup that failed, are asked again at once here.
RETRY.waitsMs = [0, 0];

const github = vi.hoisted(() => ({ port: 0 }));
vi.mock("node:https", async (original) => ({
	...(await original<typeof import("node:https")>()),
	request: (options: RequestOptions) => httpRequest({ ...options, host: "127.0.0.1", port: github.port }),
}));

// Watched, since the folder of the sockets is the Mac's own, which no test may remove.
vi.mock("node:fs/promises", async (original) => {
	const real = await original<typeof import("node:fs/promises")>();
	return { ...real, mkdir: vi.fn(real.mkdir) };
});

const containers = containersOn(apple);
const TOKEN = "ghp_stand_in_token";
const BASIC = `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;
const RELAY = join(fileURLToPath(import.meta.url), "../../relay/relay.mjs");
const FAKE = join(fileURLToPath(import.meta.url), "../fake-container.mjs");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const cleanups: (() => unknown)[] = [];
const errors: string[] = [];
beforeEach(() => {
	errors.length = 0;
	vi.spyOn(console, "error").mockImplementation((line: string) => void errors.push(line));
});
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

/** GitHub: `git http-backend` over the repositories in `dir`, for requests carrying the token. */
async function gitHub(dir: string, env: NodeJS.ProcessEnv): Promise<Server> {
	const server = createServer((request, response) => {
		if (request.headers.authorization !== BASIC) return void response.writeHead(401).end();
		const url = new URL(request.url!, "http://stand-in");
		const backend = spawn("git", ["http-backend"], {
			env: {
				...env,
				GIT_PROJECT_ROOT: dir,
				GIT_HTTP_EXPORT_ALL: "1",
				REMOTE_USER: "t",
				PATH_INFO: url.pathname,
				QUERY_STRING: url.search.slice(1),
				REQUEST_METHOD: request.method!,
				CONTENT_TYPE: request.headers["content-type"] ?? "",
				...(request.headers["content-length"] ? { CONTENT_LENGTH: request.headers["content-length"] } : {}),
				HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
				GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
			},
		});
		request.pipe(backend.stdin);
		const chunks: Buffer[] = [];
		backend.stdout.on("data", (chunk) => chunks.push(chunk));
		backend.on("close", () => {
			const all = Buffer.concat(chunks);
			const end = all.indexOf("\r\n\r\n");
			const headers = Object.fromEntries(all.subarray(0, end).toString().split("\r\n").map((one: string) => one.split(": ") as [string, string]));
			const status = parseInt(headers.Status ?? "200", 10);
			delete headers.Status;
			response.writeHead(status, headers).end(all.subarray(end + 4));
		});
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	github.port = (server.address() as AddressInfo).port;
	return server;
}

/**
 * A container that is up, on the stand-ins, whose workspace holds a commit of
 * the row's on main and one on `elsewhere` that it should not push, neither of
 * them on GitHub, and the sandbox over it, not yet booted.
 */
async function setUp(failing: Record<string, string> = {}) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "container-push-")));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } as unknown as NodeJS.ProcessEnv;
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", ...args], { cwd, env }).toString().trim();

	git(dir, "init", "-q", "--bare", "--initial-branch=main", "o/r.git");
	const server = await gitHub(dir, env);
	cleanups.push(() => server.close());

	// The container's workspace: the row's commit on main, and another it should not push.
	const workspace = join(dir, "workspace");
	git(dir, "init", "-q", "--initial-branch=main", "workspace");
	writeFileSync(join(workspace, "README.md"), "seed\n");
	git(workspace, "add", "-A");
	git(workspace, "commit", "-qm", "seed");
	git(workspace, "checkout", "-q", "-b", "elsewhere");
	git(workspace, "commit", "-q", "--allow-empty", "-m", "not the row's");
	git(workspace, "checkout", "-q", "main");
	git(workspace, "commit", "-q", "--allow-empty", "-m", "row");
	git(workspace, "remote", "add", "origin", "https://github.com/o/r.git");

	// Its relay, on the socket the sandbox's proxy dials.
	const id = `push-${process.pid}-${cleanups.length}`;
	mkdirSync(dirname(apple.socket(id)), { recursive: true, mode: 0o700 });
	const relay: ChildProcess = spawn(process.execPath, [RELAY, apple.socket(id), "0"], { stdio: ["ignore", "pipe", "inherit"] });
	cleanups.push(() => relay.kill());
	const port = await new Promise<number>((done) => relay.stdout!.once("data", (said) => done(Number(String(said).match(/relay on (\d+)/)![1]))));

	mkdirSync(join(dir, "bin"));
	writeFileSync(join(dir, "bin/container"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
	vi.stubEnv("PATH", `${join(dir, "bin")}:${process.env.PATH}`);
	vi.stubEnv("STAND_IN_ROOT", dir);
	vi.stubEnv("STAND_IN_PORT", String(port));
	vi.stubEnv("STAND_IN_NAME", `swarm-lab-${id}`);
	for (const [name, value] of Object.entries(failing)) vi.stubEnv(name, value);
	cleanups.push(() => {
		// Whatever is left of the row's processes, should the push not have ended them.
		if (!existsSync(join(dir, "pids"))) return;
		for (const group of readFileSync(join(dir, "pids"), "utf8").split("\n").filter(Boolean).map(Number)) {
			try {
				process.kill(-group, "SIGKILL");
			} catch {
				// Gone.
			}
		}
	});
	const warned: string[] = [];
	vi.spyOn(console, "warn").mockImplementation((line: string) => void warned.push(line));

	const row = { repository: "o/r" } as Row;
	const sandbox = containers.sandbox({ id, row, githubToken: TOKEN });
	cleanups.push(() => sandbox.stop());
	/** Every call of `container`, by its arguments. */
	const calls = (): string[][] => readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
	const pushed = () => git(join(dir, "o/r.git"), "for-each-ref", "--format=%(objectname) %(refname)");
	return { dir, workspace, git, row, id, sandbox, warned, calls, pushed };
}

it("ends what the row started before it lets the lab's own push through", async () => {
	const { dir, workspace, git, row, sandbox, warned } = await setUp();
	// Running already, as a host taking the row up finds it: its proxy starts.
	expect(await sandbox.boot(row)).toBe(false);

	// A command the row may run leaves a loop pushing another commit to its branch.
	const loop = "while :; do git push -qf origin elsewhere:refs/heads/swarm/row && echo pushed >> pushed.txt; sleep 0.05; done";
	const started = await sandbox.run(["sh", "-c", `nohup sh -c '${loop}' >/dev/null 2>&1 &`], "/workspace");
	expect(started.exitCode, started.output).toBe(0);
	await vi.waitFor(() => expect(warned.join("\n")).toMatch(/refused .*git-receive-pack/), { timeout: 30_000, interval: 50 });

	const head = git(workspace, "rev-parse", "main");
	const pushed = await sandbox.push("swarm/row", head);
	expect(pushed.exitCode, pushed.output).toBe(0);
	const execs: { command: string[]; running: number[] }[] = readFileSync(join(dir, "execs"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
	const own = execs.find((one) => one.command.join(" ") === `git push origin ${head}:refs/heads/swarm/row`);
	// Nothing the row started was still running when the lab's push was let through.
	expect(own?.running).toEqual([]);
	await sleep(300);
	expect(existsSync(join(workspace, "pushed.txt"))).toBe(false);
	expect(git(join(dir, "o/r.git"), "rev-parse", "refs/heads/swarm/row")).toBe(git(workspace, "rev-parse", "main"));
});

it("fails a push whose cleanup cannot run, says why, and leaves the container and the row's commits", async () => {
	const { dir, workspace, git, row, id, sandbox, calls, pushed } = await setUp({ STAND_IN_KILL_FAILS: "99" });
	expect(await sandbox.boot(row)).toBe(false);
	const head = git(workspace, "rev-parse", "main");

	const why = `could not end the processes in the container swarm-lab-${id}: exit 137: Error: the stand-in could not run it`;
	await expect(sandbox.push("swarm/row", head)).rejects.toThrow(why);
	expect(errors).toEqual([why, why, why]);
	expect(pushed()).toBe("");

	// The row's end, once its push has failed, as `core/run.ts` calls it.
	expect(sandbox.keeps).toContain(`swarm-lab-${id}`);
	await sandbox.stop(true);
	// Stopped, so that it holds no memory and nothing of the row's runs on in it.
	expect(existsSync(join(dir, "stopped"))).toBe(true);
	expect(calls().map(([verb]) => verb)).not.toContain("delete");
	expect(git(workspace, "log", "-1", "--format=%H %s", "main")).toBe(`${head} row`);
});

it("tries a cleanup that failed again, and pushes once it has run", async () => {
	const { workspace, git, row, sandbox, calls, pushed } = await setUp({ STAND_IN_KILL_FAILS: "2" });
	await sandbox.boot(row);
	const head = git(workspace, "rev-parse", "main");
	expect(await sandbox.push("swarm/row", head)).toMatchObject({ exitCode: 0 });
	expect(pushed()).toBe(`${head} refs/heads/swarm/row`);
	expect(calls().map(([verb]) => verb)).not.toContain("delete");
});

it("has nothing left to end in a container that stopped as it was asked", async () => {
	const { id, calls } = await setUp({ STAND_IN_KILL_FAILS: "1", STAND_IN_KILL_STOPS: "1" });
	await containers.end(id);
	expect(errors).toHaveLength(1);
	expect(calls().filter(([verb]) => verb === "exec")).toHaveLength(1);
});

it("starts a container that has stopped again, with the row's commits, and never replaces it", async () => {
	const { dir, workspace, git, row, id, sandbox, calls } = await setUp();
	const head = git(workspace, "rev-parse", "main");
	writeFileSync(join(dir, "stopped"), "");
	// Nothing runs in it, so there is nothing to end, and that is no reason to remove it.
	await containers.end(id);
	vi.mocked(mkdir).mockClear();
	expect(await sandbox.boot(row)).toBe(false);
	// The Mac clears `/tmp` when it restarts, and a container started without the folder has no way out.
	expect(mkdir).toHaveBeenCalledWith(dirname(apple.socket(id)), expect.anything());
	expect(calls()).toContainEqual(["start", `swarm-lab-${id}`]);
	expect(calls().filter(([verb]) => verb === "delete" || verb === "run")).toEqual([]);
	expect(git(workspace, "rev-parse", "main")).toBe(head);
});

it("makes a container with no network, at the row's size, whose PID 1 is the relay's loop, which the cleanup spares", async () => {
	// The stand-in's service makes none: what it was asked for is what counts.
	const { dir, row, id, sandbox, calls } = await setUp({ STAND_IN_XPC: "run:99" });
	writeFileSync(join(dir, "gone"), "");
	await expect(sandbox.boot(row)).rejects.toThrow("container run --detach failed");
	const verbs = calls().map(([verb]) => verb);
	const run = calls()[verbs.indexOf("run")]!;
	// Whatever a call that failed left under the name goes before each try.
	expect(verbs.filter((verb) => verb === "run" || verb === "delete").slice(0, 4)).toEqual(["delete", "run", "delete", "run"]);
	const after = (flag: string) => run[run.indexOf(flag) + 1];
	expect(after("--name")).toBe(`swarm-lab-${id}`);
	expect(after("--network")).toBe("none");
	expect(after("--publish-socket")).toBe(`${apple.socket(id)}:${INSIDE}`);
	expect([after("--cpus"), after("--memory")]).toEqual(["1", "4G"]);
	// Not the image's own entrypoint, `tini`, which ends once the cleanup has killed the loop under it.
	const image = run.indexOf(`swarm-lab:${imageOf()}`);
	expect(run.slice(image - 2, image)).toEqual(["--entrypoint", "sh"]);
	expect(run.slice(image + 1)).toEqual(["-c", `echo 1 > /proc/sys/vm/overcommit_memory && ${INIT}`]);
	expect(INIT).toMatch(/^mkdir -p \/run\/swarm-lab && .*while :; do node \S*relay\.mjs \/run\/swarm-lab\/relay\.sock /);
	expect(SIZES["standard-1"]).toEqual({ cpus: 1, memoryGiB: 4 });
});

it("is the engine's readiness and slots, and the ids of its containers", async () => {
	const engine = { ...apple, ready: async () => Promise.reject(new Error("no engine here")), slots: 3, list: async () => [{ id: "up", running: true }, { id: "stopped", running: false }] };
	const { ready, slots, list } = containersOn(engine);
	await expect(ready()).rejects.toThrow("no engine here");
	expect(slots).toBe(3);
	expect(await list()).toEqual(["up", "stopped"]);
});

it("gives its commands the proxy and no credential", () => {
	const sandbox = containers.sandbox({ id: "try-unit", row: { repository: "o/r" } as Row, githubToken: TOKEN });
	expect(sandbox.workspace).toBe("/workspace");
	expect(sandbox.origin("o/r")).toBe("https://github.com/o/r.git");
	expect(sandbox.env).toMatchObject({ HTTPS_PROXY: "http://127.0.0.1:3128", HTTP_PROXY: "http://127.0.0.1:3128" });
	expect(JSON.stringify(sandbox.env)).not.toContain(TOKEN);
});

it("names the lab's image by what it is built from, so a change to either file is another image", () => {
	const lab = realpathSync(mkdtempSync(join(tmpdir(), "image-")));
	mkdirSync(join(lab, "relay"));
	const hash = (dockerfile: string, relay: string) => {
		writeFileSync(join(lab, "Dockerfile"), dockerfile);
		writeFileSync(join(lab, "relay/relay.mjs"), relay);
		return imageOf(lab);
	};
	const first = hash("FROM a", "one");
	expect(first).toMatch(/^[0-9a-f]{12}$/);
	expect(new Set([first, hash("FROM b", "one"), hash("FROM a", "two")]).size).toBe(3);
	expect(hash("FROM a", "one")).toBe(first);
	rmSync(lab, { recursive: true, force: true });
});
