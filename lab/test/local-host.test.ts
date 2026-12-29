/**
 * The local lab: its API over a temporary store with a fake model, what it does
 * when it starts again, and the `host` sandbox. The container sandbox is a
 * stand-in whose commands run in a folder on this machine; no test starts a
 * container.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gateway } from "../adapters/local/gateway.ts";
import { hostSandbox, mayRead } from "../adapters/local/host-sandbox.ts";
import { type Containers, type LabModel, openLab, serve } from "../adapters/local/lab.ts";
import { openStore } from "../adapters/local/store.ts";
import { TURNS } from "../adapters/local/turns.ts";
import { byCredentials, claudeBridge, SWITCHES } from "../adapters/local/subscription.ts";
import { type FakeOptions, fakeClaudeCode } from "../adapters/local/try/fake-claude-code.ts";
import { fakeModel } from "../adapters/local/try/fake-model.ts";
import type { Kv } from "../core/host.ts";
import type { Row, RowResult } from "../core/row.ts";
import { sqlRecord } from "../core/rows.ts";

const MIGRATIONS = join(fileURLToPath(import.meta.url), "../../migrations");
const FAKE_HOST =join(fileURLToPath(import.meta.url), "../../adapters/local/try/fake-host.ts");
const TOKEN = "test-lab-token";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd }).toString().trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid: number) => {
	try {
		// A killed process nobody has reaped yet is dead too.
		return !execFileSync("ps", ["-o", "stat=", "-p", String(pid)]).toString().trim().startsWith("Z");
	} catch {
		return false;
	}
};

/** A temporary folder with a bare `origin.git`, a worktree of its own `main`, and a git identity for HOME. */
function repository() {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "lab-local-")));
	writeFileSync(join(dir, ".gitconfig"), "[user]\n\tname = row\n\temail = row@invalid\n[commit]\n\tgpgsign = false\n");
	vi.stubEnv("HOME", dir);
	git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
	git(dir, "clone", "-q", "origin.git", "worktree");
	const worktree = join(dir, "worktree");
	git(worktree, "checkout", "-q", "-b", "main");
	writeFileSync(join(worktree, "AGENTS.md"), "Be brief.\n");
	git(worktree, "add", "-A");
	git(worktree, "commit", "-qm", "seed");
	git(worktree, "push", "-q", "origin", "main");
	return { dir, worktree, home: join(dir, "home"), base: git(worktree, "rev-parse", "HEAD") };
}
type Repository = ReturnType<typeof repository>;

/** The stand-in for the machine's containers: a clone in a folder, run as a `host` sandbox runs commands. */
function standIn(repo: Repository, left: string[] = [], slots = 6) {
	/** `events` is the order in which containers' processes were ended and sandboxes stopped. */
	const seen = { made: [] as { id: string; githubToken: string }[], removed: [] as string[], events: [] as string[], listed: 0, stops: 0 };
	const values = new Map<string, unknown>();
	const kv: Kv = { get: <T>(key: string) => values.get(key) as T | undefined, put: (key, value) => void values.set(key, value), delete: (key) => values.delete(key) };
	const containers: Containers = {
		ready: async () => {},
		slots,
		sandbox: ({ id, row, githubToken }) => {
			seen.made.push({ id, githubToken });
			const workspace = join(repo.dir, "containers", id);
			const inner = hostSandbox({ ...row, workspace, reads: ["/"] }, kv);
			return {
				...inner,
				origin: () => join(repo.dir, "origin.git"),
				boot: async () => {
					mkdirSync(join(repo.dir, "containers"), { recursive: true });
					return !existsSync(join(workspace, ".git"));
				},
				push: (branch, commit) => inner.run(["git", "push", "origin", `${commit}:refs/heads/${branch}`], workspace),
				stop: async () => (seen.stops++, void seen.events.push(`stopped ${id}`)),
			};
		},
		list: async () => (seen.listed++, left),
		remove: async (id) => void seen.removed.push(id),
		// Slow, so that a row taken up without waiting for it would be seen first.
		end: async (id) => {
			await sleep(100);
			seen.events.push(`ended ${id}`);
		},
	};
	return { containers, seen };
}

const opened: { close(): Promise<void> }[] = [];
const spawned: ChildProcess[] = [];
beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(async () => {
	for (const child of spawned.splice(0)) child.kill("SIGKILL");
	for (const lab of opened.splice(0)) await lab.close();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const FETCH = globalThis.fetch;

/**
 * GitHub's REST API as the lab asks it, answered from `repo`'s `origin.git`;
 * everything else is fetched. Returns what was asked of it.
 */
function github(repo: Repository) {
	const asked: { url: string; authorization: string | null }[] = [];
	vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		if (!url.startsWith("https://api.github.com/")) return FETCH(input, init);
		asked.push({ url, authorization: new Headers(init?.headers).get("authorization") });
		const [, branch] = /^https:\/\/api\.github\.com\/repos\/local\/lab\/git\/ref\/heads\/(.+)$/.exec(url) ?? [];
		const ref = `refs/heads/${decodeURIComponent(branch ?? "")}`;
		try {
			return Response.json({ ref, object: { type: "commit", sha: git(join(repo.dir, "origin.git"), "rev-parse", "--verify", "--quiet", ref) } });
		} catch {
			return Response.json({ message: "Not Found" }, { status: 404 });
		}
	});
	return asked;
}

/** A lab on `repo`'s store, listening, and calls to it as the runner makes them. */
async function lab(repo: Repository, options: { model?: LabModel; left?: string[]; githubToken?: string | null; monthCapUsd?: number; slots?: number } = {}) {
	const asked = github(repo);
	const { containers, seen } = standIn(repo, options.left, options.slots);
	const host = await openLab({
		home: repo.home,
		token: TOKEN,
		monthCapUsd: options.monthCapUsd ?? 180,
		githubToken: options.githubToken === null ? undefined : "github-token",
		model: options.model ?? fakeModel(),
		containers,
	});
	opened.push(host);
	const url = await host.listen(0);
	return { host, url, seen, asked, ...client(url) };
}

function client(url: string) {
	const call = async (path: string, body?: unknown, token = TOKEN) => {
		const response = await fetch(`${url}${path}`, {
			method: body === undefined ? "GET" : "POST",
			headers: { Authorization: `Bearer ${token}` },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await response.text();
		return { code: response.status, body: (response.headers.get("Content-Type")?.includes("json") ? JSON.parse(text) : text) as any };
	};
	const ended = async (id: string): Promise<RowResult> => {
		for (let polls = 0; polls < 1000; polls++) {
			const { body } = await call(`/rows/${id}`);
			if (body.status !== "running") return body;
			await sleep(50);
		}
		throw new Error(`row ${id} did not end`);
	};
	/** What each of the row's tool calls got back, in order. */
	const toolResults = async (id: string): Promise<string[]> =>
		(await call(`/rows/${id}/transcript`)).body
			.flatMap((entry: any) => entry.model ?? [])
			.filter((message: any) => message.role === "toolResult")
			.map((message: any) => message.content.map((item: any) => item.text ?? "").join(""));
	return { call, ended, toolResults };
}

type Calls = [string, Record<string, unknown>][];
const REPORT: Calls[number] = ["report", { done: true }];
const COMMIT: Calls = [
	["write", { path: "notes.txt", content: "hello\n" }],
	["bash", { command: "git add notes.txt && git commit -qm row" }],
	REPORT,
];

const row = (repo: Repository, calls: Calls, change: Partial<Row> = {}): Row => ({
	wave: "w", role: "builder", repository: "local/lab", base: repo.base, branch: "row/one", brief: JSON.stringify(calls),
	credentials: "gateway", prompt: "You are a builder.", model: "anthropic/fake", tools: ["read", "write", "edit", "bash"],
	guard: { owns: [".*"], commands: ["^"], allow: ["anything"] },
	budgetUsd: 1, minutes: 60,
	reportSchema: { type: "object", properties: { done: { type: "boolean" } }, required: ["done"], additionalProperties: false },
	...change,
});
const hostRow = (repo: Repository, calls: Calls, change: Partial<Row> = {}) =>
	row(repo, calls, { sandbox: "host", workspace: repo.worktree, ...change });

describe("the local lab's API", () => {
	it("runs a host row to its report and serves its result, transcript, record and spend", async () => {
		const repo = repository();
		const { url, call, ended, seen } = await lab(repo);
		expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
		expect(await call("/rows/one", hostRow(repo, COMMIT))).toEqual({ code: 202, body: { status: "running" } });
		const result = await ended("one");
		expect(result).toMatchObject({ status: "done", report: { done: true }, denials: 0, uncommitted: false });
		expect(result.head).toBe(git(repo.worktree, "rev-parse", "HEAD"));
		// The fake model bills nothing.
		expect(result.costUsd).toBe(0);
		// A host row holds no container, and its commits are not pushed.
		expect(seen.made).toEqual([]);
		expect(git(join(repo.dir, "origin.git"), "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
		expect((await call("/rows/one/transcript")).body.length).toBeGreaterThan(0);
		expect(await call("/rows/one", hostRow(repo, COMMIT))).toEqual({ code: 202, body: { status: "done" } });
		expect((await call("/rows?wave=w")).body).toEqual([
			expect.objectContaining({ id: "one", wave: "w", role: "builder", status: "done", head: result.head, budget_usd: 1, cost_usd: result.costUsd }),
		]);
		expect((await call("/spend")).body).toMatchObject({ capUsd: 180, rows: 1, spentUsd: result.costUsd });
	});

	it("keeps a session's line once and lists a swarm's", async () => {
		const { call } = await lab(repository());
		const line = {
			session: "s1", repo: "local/lab", swarm: "sw", row: "one", role: "builder", model: null, harness: "pi", runs_in: "host",
			est_hours: null, seconds: 3, turns: 2, cost_usd: 0.1, denials: 0, status: "done", started: "2026-12-07T00:00:00Z",
		};
		expect(await call("/records", line)).toEqual({ code: 201, body: { kept: true } });
		expect(await call("/records", line)).toEqual({ code: 200, body: { kept: false } });
		expect(await call("/records", { ...line, extra: 1 })).toMatchObject({ code: 400, body: { reason: "unknown field: extra" } });
		expect((await call("/sessions?swarm=sw")).body).toEqual([line]);
	});

	it("answers 401 without its token, and 400 to a cap, an env and a container row with no GitHub token", async () => {
		const repo = repository();
		const { call } = await lab(repo, { githubToken: null });
		expect((await call("/rows", undefined, "wrong")).code).toBe(401);
		expect(await call("/rows/c", hostRow(repo, COMMIT, { budgetUsd: 181 }))).toMatchObject({ code: 402, body: { reason: expect.stringMatching(/^error_month_budget/) } });
		expect(await call("/rows/e", hostRow(repo, COMMIT, { env: { PATH: "/tmp" } }))).toMatchObject({ code: 400, body: { reason: "error_env: env may not set PATH" } });
		expect(await call("/rows/g", row(repo, COMMIT))).toMatchObject({ code: 400, body: { reason: expect.stringMatching(/GITHUB_TOKEN/) } });
		expect((await call("/rows?wave=w")).body).toEqual([]);
		expect((await call("/rows/s")).body).toMatchObject({ status: "failed", reason: "no such row" });
		expect((await call("/rows/s/transcript")).body).toEqual([]);
		expect((await call("/nothing")).code).toBe(404);
	});

	it("answers 429 waiting to a container row past its slots, saying who holds them, starts it once one ends, and does not count them for a host row", async () => {
		const repo = repository();
		const { call, ended } = await lab(repo);
		// Rows of other swarms, running in the record the lab reads.
		const db = new DatabaseSync(join(repo.home, "lab.sqlite"));
		const insert = db.prepare("INSERT INTO rows (id, wave, repository, branch, base, model, status, budget_usd, started_at) VALUES (?, ?, 'local/lab', 'b', 'c', 'anthropic/fake', 'running', 1, ?)");
		for (let n = 0; n < 6; n++) insert.run(`other-${n}`, `swarm-${n}`, new Date().toISOString());
		const waits = await call("/rows/one", row(repo, COMMIT));
		expect(waits).toEqual({ code: 429, body: { status: "waiting", reason: expect.stringMatching(/^0 rows ahead; the 6 container slots are held by other-0 since \d\d:\d\d, other-1 since /) } });
		expect((await call("/rows/two", row(repo, COMMIT))).body.reason).toMatch(/^1 row ahead; /);
		expect((await call("/rows/one")).body).toMatchObject({ status: "failed", reason: "no such row" });
		expect((await call("/rows?wave=w")).body).toEqual([]);
		expect(await call("/rows/review", hostRow(repo, COMMIT))).toEqual({ code: 202, body: { status: "running" } });
		expect(await ended("review")).toMatchObject({ status: "done" });
		db.prepare("UPDATE rows SET status = 'done' WHERE id = 'other-0'").run();
		db.close();
		// The slot is for the row that asked first.
		expect((await call("/rows/two", row(repo, COMMIT))).code).toBe(429);
		expect(await call("/rows/one", row(repo, COMMIT))).toEqual({ code: 202, body: { status: "running" } });
		expect(await ended("one")).toMatchObject({ status: "done" });
	});

	it("answers 429 to a fourth row on an engine of 3 slots, and starts it once one of the three ends", async () => {
		const repo = repository();
		const { call, ended } = await lab(repo, { slots: 3 });
		const until = (name: string): Calls => [["bash", { command: `while [ ! -e ${join(repo.dir, name)} ]; do sleep 0.05; done` }], REPORT];
		const boxed = (name: string) => row(repo, until(name), { branch: `row/${name}` });
		for (const name of ["a", "b", "c"]) expect(await call(`/rows/${name}`, boxed(name))).toEqual({ code: 202, body: { status: "running" } });
		expect(await call("/rows/d", boxed("d"))).toEqual({ code: 429, body: { status: "waiting", reason: expect.stringMatching(/^0 rows ahead; the 3 container slots are held by a since .*, b since .*, c since /) } });
		writeFileSync(join(repo.dir, "b"), "");
		expect(await ended("b")).toMatchObject({ status: "done" });
		expect(await call("/rows/d", boxed("d"))).toEqual({ code: 202, body: { status: "running" } });
		for (const name of ["a", "c", "d"]) writeFileSync(join(repo.dir, name), "");
		for (const name of ["a", "c", "d"]) expect(await ended(name)).toMatchObject({ status: "done" });
	});

	it("runs heavy commands of its rows in turns, says what a row waits for, and leaves the wait out of the row's time", async () => {
		const repo = repository();
		const { call, ended } = await lab(repo);
		const busy: Calls = [["bash", { command: "node -e 'setInterval(() => require(\"fs\").existsSync(\"go\") && process.exit(), 50)'" }], REPORT];
		for (let n = 0; n < TURNS; n++) await call(`/rows/busy-${n}`, hostRow(repo, busy));
		await vi.waitFor(async () => {
			for (let n = 0; n < TURNS; n++) expect((await call(`/rows/busy-${n}`)).body.last).toMatch(/^bash node/);
		}, { timeout: 30_000 });
		await call("/rows/spec", hostRow(repo, [["bash", { command: "node -e 'console.log(41 + 1)'" }], REPORT], { minutes: 0.2 }));
		// Its twelve seconds are up before its turn comes.
		await vi.waitFor(async () => {
			const { body } = await call("/rows/spec");
			expect(body).toMatchObject({ status: "running", last: expect.stringMatching(/^waiting for a turn to run node -e .*: 0 ahead; running busy-\d \(node -e/) });
			expect(body.waitedSeconds).toBeGreaterThan(12);
		}, { timeout: 40_000, interval: 500 });
		writeFileSync(join(repo.worktree, "go"), "");
		const spec = await ended("spec");
		expect(spec).toMatchObject({ status: "done" });
		expect(spec.reason).toBeUndefined();
	}, 90_000);

	it("ends a row at its limit though it waits for turns that its own hung commands hold", async () => {
		const repo = repository();
		const { call, ended } = await lab(repo);
		const hung: Calls = Array.from({ length: TURNS + 1 }, () => ["bash", { command: "node -e 'setInterval(() => {}, 1000)'" }]);
		await call("/rows/hung", hostRow(repo, [["together", { calls: hung }], REPORT], { minutes: 0.1 }));
		expect(await ended("hung")).toMatchObject({ status: "done", reason: "out_of_time" });
		// Its turns are given back.
		await call("/rows/next", hostRow(repo, [["bash", { command: "node -e 'console.log(1)'" }], REPORT]));
		expect(await ended("next")).toMatchObject({ status: "done" });
	}, 90_000);

	it("keeps a wait out of a row's time when the lab starts again in it", async () => {
		const repo = repository();
		const first = await hostProcess(repo);
		const before = client(first.url!);
		const busy: Calls = [["bash", { command: "node -e 'setInterval(() => {}, 1000)'" }], REPORT];
		for (let n = 0; n < TURNS; n++) await before.call(`/rows/busy-${n}`, hostRow(repo, busy, { minutes: 5 }));
		await vi.waitFor(async () => {
			for (let n = 0; n < TURNS; n++) expect((await before.call(`/rows/busy-${n}`)).body.last).toMatch(/^bash node/);
		}, { timeout: 30_000 });
		await before.call("/rows/waits", hostRow(repo, [["bash", { command: "node -e 'console.log(1)'" }], ["bash", { command: "ls" }], REPORT], { minutes: 0.2 }));
		await vi.waitFor(async () => expect((await before.call("/rows/waits")).body.waitedSeconds).toBeGreaterThan(12), { timeout: 40_000, interval: 500 });
		first.child.kill("SIGTERM");
		await first.exited;
		const after = client((await hostProcess(repo)).url!);
		const waits = await after.ended("waits");
		expect(waits).toMatchObject({ status: "done" });
		expect(waits.reason).toBeUndefined();
	}, 90_000);

	it("runs a container row, named or by default, in the sandbox it is given, which pushes its branch", async () => {
		const repo = repository();
		const { call, ended, seen, asked } = await lab(repo);
		await call("/rows/boxed", row(repo, COMMIT));
		const result = await ended("boxed");
		expect(result).toMatchObject({ status: "done", uncommitted: false });
		expect(git(join(repo.dir, "origin.git"), "rev-parse", "refs/heads/row/one")).toBe(result.head);
		expect(seen.made.every((made) => made.id === "boxed" && made.githubToken === "github-token")).toBe(true);
		expect(seen.stops).toBeGreaterThan(0);
		// The lab asked GitHub itself, with its token, what the branch is.
		expect(asked).toEqual([{ url: "https://api.github.com/repos/local/lab/git/ref/heads/row/one", authorization: "Bearer github-token" }]);
	});

	it("fails a container row whose push went somewhere that is not GitHub, though git said it pushed", async () => {
		const repo = repository();
		const { call, ended } = await lab(repo);
		const elsewhere = `git init -q --bare ${repo.dir}/d.git && git config remote.origin.pushurl ${repo.dir}/d.git`;
		await call("/rows/elsewhere", row(repo, [...COMMIT.slice(0, 2), ["bash", { command: elsewhere }], REPORT]));
		expect(await ended("elsewhere")).toMatchObject({ status: "failed", reason: "git push did not reach GitHub: GitHub has no refs/heads/row/one" });
		expect(git(join(repo.dir, "d.git"), "for-each-ref", "--format=%(refname)")).toBe("refs/heads/row/one");
	});

	it("records a row whose base does not exist as failed, and stops its sandbox", async () => {
		const repo = repository();
		const { call, seen } = await lab(repo);
		const answer = await call("/rows/nobase", row(repo, COMMIT, { base: "0".repeat(40) }));
		expect(answer).toMatchObject({ code: 500, body: { status: "failed", reason: expect.stringMatching(/sh -c failed/) } });
		expect((await call("/rows/nobase")).body).toMatchObject({ status: "failed" });
		expect((await call("/rows?wave=w")).body).toEqual([expect.objectContaining({ id: "nobase", status: "failed" })]);
		expect(seen.stops).toBeGreaterThan(0);
	});
});

describe("the host sandbox", () => {
	it("runs a command in its folder, and gives it neither a key nor a token of the lab's", async () => {
		const repo = repository();
		for (const name of ["CLOUDFLARE_API_KEY", "GITHUB_TOKEN", "LAB_LOCAL_TOKEN"]) vi.stubEnv(name, `secret-${name}`);
		const { call, ended, toolResults } = await lab(repo);
		await call("/rows/env", hostRow(repo, [["bash", { command: "pwd && env" }], REPORT], { env: { OWN_VALUE: "safe" } }));
		expect(await ended("env")).toMatchObject({ status: "done" });
		const [output] = await toolResults("env");
		expect(output).toContain(repo.worktree);
		expect(output).toContain("OWN_VALUE=safe");
		expect(output).toContain(`HOME=${repo.dir}`);
		expect(output).not.toMatch(/secret-|CLOUDFLARE|GITHUB_TOKEN|LAB_LOCAL/);

		// The commands the core itself runs get the same.
		const memory = new Map<string, unknown>();
		const sandbox = hostSandbox(hostRow(repo, []), { get: <T>(key: string) => memory.get(key) as T, put: (key, value) => void memory.set(key, value), delete: (key) => memory.delete(key) });
		const ran = await sandbox.run(["env"], repo.worktree);
		expect(ran.exitCode).toBe(0);
		expect(ran.output).not.toMatch(/secret-|CLOUDFLARE|GITHUB_TOKEN|LAB_LOCAL/);
		expect(memory.get("processes")).toEqual([]);
	});

	it("refuses a path outside its worktree and the folders it was given to read", async () => {
		const repo = repository();
		const reads = join(repo.dir, "reads");
		const outside = join(repo.dir, "outside");
		for (const folder of [reads, outside]) mkdirSync(folder);
		writeFileSync(join(reads, "given.txt"), "given\n");
		writeFileSync(join(outside, "secret.txt"), "unseen\n");
		symlinkSync(join(outside, "secret.txt"), join(repo.worktree, "link.txt"));
		symlinkSync(join(outside, "not-yet.txt"), join(repo.worktree, "dangling.txt"));
		symlinkSync(outside, join(repo.worktree, "folder"));
		const { call, ended, toolResults } = await lab(repo);
		await call("/rows/paths", hostRow(repo, [
			["read", { path: join(reads, "given.txt") }],
			["read", { path: join(outside, "secret.txt") }],
			["read", { path: "link.txt" }],
			["read", { path: "~/outside/secret.txt" }],
			["write", { path: "link.txt", content: "x" }],
			["write", { path: "dangling.txt", content: "x" }],
			["write", { path: "folder/new.txt", content: "x" }],
			["write", { path: "~/outside/new.txt", content: "x" }],
			["write", { path: join(reads, "given.txt"), content: "x" }],
			["write", { path: "deep/er/new.txt", content: "fine\n" }],
			["write", { path: "@at.txt", content: "at\n" }],
			REPORT,
		], { reads: [reads] }));
		expect(await ended("paths")).toMatchObject({ status: "done", denials: 8 });
		const results = await toolResults("paths");
		expect(results[0]).toContain("given");
		for (const refused of results.slice(1, 9)) expect(refused).toContain("swarm: refused");
		expect(results.join()).not.toContain("unseen");
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("unseen\n");
		expect(readFileSync(join(reads, "given.txt"), "utf8")).toBe("given\n");
		expect(existsSync(join(outside, "new.txt")) || existsSync(join(outside, "not-yet.txt"))).toBe(false);
		expect(readFileSync(join(repo.worktree, "deep/er/new.txt"), "utf8")).toBe("fine\n");
		expect(readFileSync(join(repo.worktree, "at.txt"), "utf8")).toBe("at\n");

		const sandbox = hostSandbox(hostRow(repo, [], { reads: [reads] }), { get: () => undefined, put: () => {}, delete: () => false });
		await expect(sandbox.run(["pwd"], outside)).rejects.toThrow(/outside the row's worktree/);
		expect((await sandbox.run(["pwd"], reads)).output.trim()).toBe(reads);
		expect(mayRead(hostRow(repo, []), join(repo.worktree, "..", "outside"))).toBe(false);
	});

	it("holds search and find to its worktree and the folders it was given to read, and searches the worktree when given no path", async () => {
		const repo = repository();
		const reads = join(repo.dir, "reads");
		const outside = join(repo.dir, "outside");
		for (const folder of [reads, outside]) mkdirSync(folder);
		writeFileSync(join(reads, "given.txt"), "needle given\n");
		writeFileSync(join(outside, "secret.txt"), "needle unseen\n");
		writeFileSync(join(repo.worktree, "mine.txt"), "needle mine\n");
		symlinkSync(outside, join(repo.worktree, "away"));
		const { call, ended, toolResults } = await lab(repo);
		await call("/rows/search", hostRow(repo, [
			["search", { pattern: "needle", path: reads }],
			["search", { pattern: "needle" }],
			["search", { pattern: "root", path: "/etc" }],
			["search", { pattern: "needle", path: "away" }],
			["search", { pattern: "needle", path: "../outside" }],
			["find", { glob: "*.txt", path: outside }],
			["find", { glob: "*.txt" }],
			REPORT,
		], { reads: [reads], tools: ["read", "search", "find"] }));
		expect(await ended("search")).toMatchObject({ status: "done", denials: 4 });
		const results = await toolResults("search");
		expect(results[0]).toBe(`${reads}/given.txt:1:needle given`);
		// No path is the worktree, and the link in it out of it is not followed.
		expect(results[1]).toBe("./mine.txt:1:needle mine");
		for (const refused of results.slice(2, 6)) expect(refused).toContain("swarm: refused");
		expect(results[6]).toBe("./mine.txt");
		expect(results.join()).not.toContain("unseen");
		expect(results.join()).not.toContain("secret.txt");
	});

	it("refuses a read of a name Pi's read tool would respell into a link out of its worktree", async () => {
		const repo = repository();
		const outside = join(repo.dir, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "secret.txt"), "unseen\n");
		// Pi's read tries a missing name with ’ for ', and finds these.
		symlinkSync(join(outside, "secret.txt"), join(repo.worktree, "it’s.txt"));
		symlinkSync(outside, join(repo.worktree, "it’s"));
		const { call, ended, toolResults } = await lab(repo);
		await call("/rows/respelled", hostRow(repo, [
			["read", { path: "it's.txt" }],
			["read", { path: "it's/secret.txt" }],
			["read", { path: "missing.txt" }],
			REPORT,
		]));
		expect(await ended("respelled")).toMatchObject({ status: "done" });
		const results = await toolResults("respelled");
		expect(results.join()).not.toContain("unseen");
		for (const [index, name] of ["it's.txt", "it's/secret.txt", "missing.txt"].entries()) {
			// The env's own error for the name as written, which the hook stops the call with.
			expect(results[index]).toContain(`[error] Tool call blocked: ENOENT: no such file or directory, open '${join(repo.worktree, name)}'`);
		}
	});

	it("gives the model its repository's instructions, but not a file a link there leads out to", async () => {
		const repo = repository();
		writeFileSync(join(repo.worktree, "CLAUDE.md"), "@AGENTS.md\n");
		const { call, ended } = await lab(repo);
		await call("/rows/own", hostRow(repo, [REPORT], { branch: "row/own" }));
		expect(await ended("own")).toMatchObject({ status: "done" });
		const own = JSON.stringify((await call("/rows/own/transcript")).body);
		expect(own).toContain("## AGENTS.md\\n\\nBe brief.");
		expect(own).toContain("## CLAUDE.md\\n\\n@AGENTS.md");

		const outside = join(repo.dir, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "secret.md"), "unseen\n");
		rmSync(join(repo.worktree, "CLAUDE.md"));
		symlinkSync(join(outside, "secret.md"), join(repo.worktree, "CLAUDE.md"));
		await call("/rows/linked", hostRow(repo, [REPORT], { branch: "row/linked" }));
		expect(await ended("linked")).toMatchObject({ status: "done" });
		const linked = JSON.stringify((await call("/rows/linked/transcript")).body);
		expect(linked).toContain("Be brief.");
		expect(linked).not.toContain("unseen");
	});

	it("refuses a workspace that is not a git worktree", async () => {
		const repo = repository();
		mkdirSync(join(repo.worktree, "inside"));
		const { call } = await lab(repo);
		for (const [id, workspace] of [["gone", join(repo.dir, "gone")], ["plain", repo.dir], ["inside", join(repo.worktree, "inside")]] as const) {
			expect(await call(`/rows/${id}`, hostRow(repo, COMMIT, { workspace }))).toMatchObject({
				code: 500, body: { reason: expect.stringMatching(/^Error: workspace .* is not/) },
			});
			expect((await call(`/rows/${id}`)).body).toMatchObject({ status: "failed" });
		}
	});
});

/** The local lab as a process of its own, and the address it says it serves. */
async function hostProcess(repo: Repository) {
	const child = spawn(process.execPath, [FAKE_HOST], {
		env: { PATH: process.env.PATH, HOME: repo.dir, LAB_LOCAL_HOME: repo.home, LAB_LOCAL_TOKEN: TOKEN, LAB_LOCAL_PORT: "0" } as unknown as NodeJS.ProcessEnv,
	});
	spawned.push(child);
	let output = "";
	const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
	const url = await new Promise<string | undefined>((resolve) => {
		const take = (chunk: Buffer) => {
			output += chunk;
			const found = output.match(/lab on (\S+),/);
			if (found) resolve(found[1]);
		};
		child.stdout.on("data", take);
		child.stderr.on("data", take);
		void exited.then(() => resolve(undefined));
	});
	return { child, url, exited, output: () => output };
}

describe("a host that starts again", () => {
	it("kills the command a dead host left running, then runs its unfinished row to the end", async () => {
		const repo = repository();
		const first = await hostProcess(repo);
		const before = client(first.url!);
		await before.call("/rows/survivor", hostRow(repo, [
			["bash", { command: "echo $$ > pid.txt && sleep 60 && echo late > late.txt" }],
			...COMMIT,
		]));
		const pidFile = join(repo.worktree, "pid.txt");
		await vi.waitFor(() => expect(readFileSync(pidFile, "utf8")).toMatch(/\d+\n/), { timeout: 30_000, interval: 50 });
		const command = Number(readFileSync(pidFile, "utf8"));
		// Stopped, the daemon cannot see its host die and end the command itself.
		const daemon = Number(execFileSync("ps", ["-o", "ppid=", "-p", String(command)]).toString().trim());
		expect(daemon).not.toBe(first.child.pid);
		process.kill(daemon, "SIGSTOP");
		first.child.kill("SIGKILL");
		await first.exited;
		expect([alive(command), alive(daemon)]).toEqual([true, true]);

		const atModelCall: boolean[] = [];
		const after = await lab(repo, { model: fakeModel(() => void atModelCall.push(alive(command))) });
		expect(await after.ended("survivor")).toMatchObject({ status: "done", report: { done: true } });
		expect(atModelCall.length).toBeGreaterThan(0);
		expect(atModelCall).not.toContain(true);
		await vi.waitFor(() => expect(alive(daemon)).toBe(false), { timeout: 30_000 });
		expect(existsSync(join(repo.worktree, "late.txt"))).toBe(false);
		expect(git(repo.worktree, "log", "-1", "--format=%s")).toBe("row");
		expect((await after.call("/rows?wave=w")).body).toEqual([expect.objectContaining({ id: "survivor", status: "done" })]);
	});

	it("removes the containers no running row holds, and ends a row that never reached its run", async () => {
		const repo = repository();
		const store = openStore(repo.home);
		await sqlRecord(store.sql, "held").open(row(repo, COMMIT), new Date().toISOString());
		store.kv("held").put("row", row(repo, COMMIT));
		await sqlRecord(store.sql, "mine").open(hostRow(repo, COMMIT), new Date().toISOString());
		store.kv("mine").put("row", hostRow(repo, COMMIT));
		await sqlRecord(store.sql, "unbegun").open(row(repo, COMMIT), new Date().toISOString());
		store.close();
		const { ended, seen, call } = await lab(repo, { left: ["held", "unbegun", "ended-long-ago"] });
		expect(seen.removed).toEqual(["unbegun", "ended-long-ago"]);
		// Only an unfinished container row has processes to end, and they are ended
		// before the lab is up and before the row goes on.
		expect(seen.events[0]).toBe("ended held");
		expect(seen.events.filter((event) => event.startsWith("ended"))).toEqual(["ended held"]);
		await ended("mine");
		expect(await ended("unbegun")).toMatchObject({ status: "failed", reason: expect.stringMatching(/^error_start_interrupted/) });
		// Its brief never reached Pi, so it ends too, and its sandbox is stopped.
		expect(await ended("held")).toMatchObject({ status: "failed", reason: expect.stringMatching(/^error_start_interrupted/) });
		expect(seen.stops).toBeGreaterThan(0);
		expect((await call("/spend")).body.committedUsd).toBe(0);
	});

	it("leaves the container of a row whose push failed", async () => {
		const repo = repository();
		const store = openStore(repo.home);
		const record = sqlRecord(store.sql, "unpushed");
		await record.open(row(repo, COMMIT), new Date().toISOString());
		const result: RowResult = { status: "failed", reason: "git push failed", costUsd: 0, denials: 0 };
		await record.close(result, new Date().toISOString());
		store.kv("unpushed").put("row", row(repo, COMMIT));
		store.kv("unpushed").put("result", result);
		store.kv("unpushed").put("kept", true);
		store.close();
		const { seen } = await lab(repo, { left: ["unpushed", "ended-long-ago"] });
		expect(seen.removed).toEqual(["ended-long-ago"]);
	});

	it("runs the prepare commands of a row it finds preparing again from the first, then the row to its end", async () => {
		const repo = repository();
		const log = join(repo.dir, "prepared.log");
		const prepare = [`echo one >> ${log}`, `echo two >> ${log}`];
		const preparing = hostRow(repo, COMMIT, { prepare });
		const store = openStore(repo.home);
		await sqlRecord(store.sql, "prep").open(preparing, new Date().toISOString());
		store.kv("prep").put("row", preparing);
		// The dead host was at the second command.
		store.kv("prep").put("preparing", prepare[1]);
		store.close();
		const { ended } = await lab(repo);
		expect(await ended("prep")).toMatchObject({ status: "done", report: { done: true } });
		expect(readFileSync(log, "utf8")).toBe("one\ntwo\n");
		expect(git(repo.worktree, "log", "-1", "--format=%s")).toBe("row");
	});

	it("does not start when it cannot end the processes in an unfinished row's container, and lets go of its store", async () => {
		const repo = repository();
		const store = openStore(repo.home);
		await sqlRecord(store.sql, "held").open(row(repo, COMMIT), new Date().toISOString());
		store.kv("held").put("row", row(repo, COMMIT));
		store.close();
		const { containers, seen } = standIn(repo);
		const stuck = openLab({
			home: repo.home, token: TOKEN, monthCapUsd: 180, githubToken: "github-token", model: fakeModel(),
			containers: { ...containers, end: async () => Promise.reject(new Error("the container does not answer")) },
		});
		await expect(stuck).rejects.toThrow("the container does not answer");
		expect(seen.made).toEqual([]);
		openStore(repo.home).close();
	});

	it("does not serve when its engine cannot run containers, says the engine's reason, and lets go of its store", async () => {
		const repo = repository();
		// A port nothing listens on: one just given back.
		const taken = createServer();
		await new Promise<void>((done) => taken.listen(0, "127.0.0.1", done));
		const { port } = taken.address() as { port: number };
		await new Promise((done) => taken.close(done));
		vi.stubEnv("LAB_LOCAL_HOME", repo.home);
		vi.stubEnv("LAB_LOCAL_TOKEN", TOKEN);
		vi.stubEnv("LAB_LOCAL_PORT", String(port));
		const { containers, seen } = standIn(repo, ["ended-long-ago"]);
		const listen = vi.spyOn(Server.prototype, "listen");
		await expect(serve(fakeModel(), { ...containers, ready: async () => Promise.reject(new Error("start the engine first")) })).rejects.toThrow("start the engine first");
		expect(listen).not.toHaveBeenCalled();
		await expect(fetch(`http://127.0.0.1:${port}/rows`)).rejects.toThrow();
		// It took up nothing either.
		expect([seen.listed, seen.removed]).toEqual([0, []]);
		openStore(repo.home).close();
	});

	it("refuses to start while another holds its store, and takes over from a dead one", async () => {
		const repo = repository();
		const first = await hostProcess(repo);
		await expect(lab(repo)).rejects.toThrow(`another lab host (process ${first.child.pid}) holds ${repo.home}`);
		const second = await hostProcess(repo);
		expect(second.url).toBeUndefined();
		expect(await second.exited).not.toBe(0);
		expect(second.output()).toContain("one host per store");
		first.child.kill("SIGKILL");
		await first.exited;
		expect(readFileSync(join(repo.home, "lock"), "utf8")).toBe(String(first.child.pid));
		await lab(repo);
		expect(readFileSync(join(repo.home, "lock"), "utf8")).toBe(String(process.pid));
		await expect(lab(repo)).rejects.toThrow("one host per store");
	});

	it("migrates a store from before the record kept what paid: its rows were the API credit's", async () => {
		const repo = repository();
		mkdirSync(repo.home, { recursive: true });
		const old = new DatabaseSync(join(repo.home, "lab.sqlite"));
		for (const file of ["0001_rows.sql", "0002_sessions.sql"]) old.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
		old.exec("PRAGMA user_version = 2");
		old.prepare("INSERT INTO rows (id, wave, repository, branch, base, model, status, budget_usd, cost_usd, started_at) VALUES ('old', 'w', 'local/lab', 'row/one', ?, 'anthropic/fake', 'done', 1, 0.25, ?)")
			.run(repo.base, new Date().toISOString());
		old.close();
		const { call } = await lab(repo);
		expect((await call("/rows?wave=w")).body).toEqual([expect.objectContaining({ id: "old", credentials: "gateway", model: "anthropic/fake", cost_usd: 0.25 })]);
		expect((await call("/spend")).body).toMatchObject({ spentUsd: 0.25, rows: 1 });
	});
});

describe("the local lab's gateway", () => {
	it("labels each call with the row's wave, id, role and repository, and skips the cache", async () => {
		vi.stubEnv("CLOUDFLARE_API_KEY", "gateway-key");
		vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
		vi.stubEnv("CLOUDFLARE_GATEWAY_ID", "swarm-lab");
		const sent: { url: string; headers: Headers }[] = [];
		vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
			sent.push({ url: String(input instanceof Request ? input.url : input), headers: new Headers(init?.headers) });
			return new Response(JSON.stringify({ error: { message: "stop here" } }), { status: 400 });
		});
		const at = { wave: "w2", role: "builder", repository: "acme/widgets", model: "anthropic/claude-haiku-5-5" } as Row;
		const models = gateway.models("row-9", () => at);
		const { provider, modelId } = gateway.of(at);
		const model = models.getModel(provider, modelId)!;
		await models.streamSimple(model, { messages: [{ role: "user", content: "hi", timestamp: 0 }] }).result();
		expect(sent[0]!.url).toContain("gateway.ai.cloudflare.com/v1/account/swarm-lab/anthropic");
		expect(JSON.parse(sent[0]!.headers.get("cf-aig-metadata")!)).toEqual({ wave: "w2", row: "row-9", role: "builder", repository: "acme/widgets" });
		expect(sent[0]!.headers.get("cf-aig-skip-cache")).toBe("true");
		expect(createModels().getModel(provider, modelId)).toBeUndefined();
	});

	it("refuses a model the gateway does not call, and a lab started without the gateway's settings", () => {
		vi.stubEnv("CLOUDFLARE_API_KEY", "");
		expect(gateway.unservable({ model: "openai/gpt" } as Row)).toMatch(/^error_model/);
		expect(gateway.unservable({ model: "anthropic/claude-haiku-5-5" } as Row)).toMatch(/^error_adapter: .*CLOUDFLARE_API_KEY/);
	});
});

describe("a subscription row, on a stand-in for Claude Code", () => {
	const MODEL = "anthropic/claude-sonnet-5-5";
	/** The local lab's model as `main.ts` makes it, with `credit` for gateway rows and the stand-in making `calls`. */
	async function plan(repo: Repository, calls: Calls, options: FakeOptions & { credit?: LabModel } = {}) {
		const claudeCode = fakeClaudeCode(calls, options);
		return { claudeCode, model: byCredentials(options.credit ?? fakeModel(), await claudeBridge({ home: repo.home, query: claudeCode.query })) };
	}
	const subscription = (repo: Repository, calls: Calls, change: Partial<Row> = {}) =>
		hostRow(repo, calls, { credentials: "subscription", model: MODEL, ...change });
	/** Each of the row's model turns as `provider/model`. */
	const turns = async (id: string, call: (path: string) => Promise<{ body: any }>) =>
		(await call(`/rows/${id}/transcript`)).body
			.flatMap((entry: any) => entry.model ?? [])
			.filter((message: any) => message.role === "assistant")
			.map((message: any) => `${message.provider}/${message.model}`);

	it("refuses a brief that starts with / before any model call", async () => {
		const repo = repository();
		const { claudeCode, model } = await plan(repo, COMMIT);
		const { call } = await lab(repo, { model });
		expect(await call("/rows/slash", subscription(repo, COMMIT, { brief: " \n /context" }))).toMatchObject({
			code: 400, body: { status: "failed", reason: expect.stringMatching(/^error_adapter: .*starts with \//) },
		});
		expect(claudeCode.seen).toEqual([]);
		expect((await call("/rows?wave=w")).body).toEqual([]);
	});

	it("gives Claude Code none of the host's environment but what it starts with, no setting source, the switches that stop hooks and mentions, no tool of its own and a folder of its own", async () => {
		const repo = repository();
		// A key, a token, another provider, a proxy, another way in and a name nobody has heard of.
		const keptOut = {
			ANTHROPIC_API_KEY: "sk-ant-api03-made-up", ANTHROPIC_AUTH_TOKEN: "made-up-auth", CLAUDE_CODE_OAUTH_TOKEN: "made-up-oauth",
			CLAUDE_CODE_USE_BEDROCK: "1", AWS_BEARER_TOKEN_BEDROCK: "made-up-bedrock", HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", ALL_PROXY: "socks5://127.0.0.1:9",
			NODE_EXTRA_CA_CERTS: "/tmp/made-up.pem", CLAUDE_CODE_HOST_AUTH_ENV_VAR: "MADE_UP_AUTH", CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1", CLAUDE_CODE_HOST_CREDS_FILE: "/tmp/made-up",
			CLAUDE_CODE_API_BASE_URL: "http://127.0.0.1:9", CLAUDE_CODE_CUSTOM_OAUTH_URL: "http://127.0.0.1:9",
			CLOUDFLARE_API_KEY: "gateway-key", GITHUB_TOKEN: "github-secret", LAB_LOCAL_TOKEN: "lab-secret", NOBODY_HAS_HEARD_OF_THIS: "made-up-unheard",
		};
		for (const [name, value] of Object.entries(keptOut)) vi.stubEnv(name, value);
		const { claudeCode, model } = await plan(repo, [REPORT]);
		const { call, ended } = await lab(repo, { model });
		await call("/rows/env", subscription(repo, [REPORT]));
		expect(await ended("env")).toMatchObject({ status: "done", report: { done: true } });
		expect(claudeCode.seen.length).toBeGreaterThan(0);
		/** What the host has besides the short list: in this test's process, whatever its runner set. */
		const others = Object.keys(process.env).filter((name) => !["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TMPDIR", "TERM"].includes(name) && !name.startsWith("LC_"));
		expect(others).toEqual(expect.arrayContaining(Object.keys(keptOut)));
		for (const options of claudeCode.seen) {
			for (const [name, value] of Object.entries(keptOut)) {
				expect(options.env[name], name).toBeUndefined();
				// Nor under another name; "1" is too short to look for.
				if (value.length > 1) expect(JSON.stringify(options.env)).not.toContain(value);
			}
			// Of the host's names off the list, only those the bridge sets on Claude Code itself, at its own value.
			const passed = others.filter((name) => name in options.env);
			expect(passed.filter((name) => options.env[name] === process.env[name] && !(name in SWITCHES)), "a host value passed through").toEqual([]);
			expect(options.env).toMatchObject({ CLAUDE_CODE_SAFE_MODE: "1", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1", HOME: repo.dir, PATH: process.env.PATH });
			expect(options.settingSources).toEqual([]);
			expect(options.tools).toEqual([]);
			expect(Object.keys(options.mcpServers)).toEqual(["custom-tools"]);
			expect(options.strictMcpConfig).toBe(true);
			expect(options.cwd.startsWith(`${join(repo.home, "claude-code")}/`)).toBe(true);
		}
	});

	it("fails before any model call when Claude Code's account says an API key pays, and at its init when the init says so", async () => {
		const repo = repository();
		const byAccount = await plan(repo, COMMIT, { account: { apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" } });
		const first = await lab(repo, { model: byAccount.model });
		await first.call("/rows/account", subscription(repo, COMMIT));
		const account = await first.ended("account");
		expect(account).toMatchObject({
			status: "failed",
			reason: expect.stringMatching(/Claude Code's account says apiKeySource ANTHROPIC_API_KEY, apiProvider firstParty, subscriptionType \(not given\): not a Claude plan's sign-in/),
		});
		expect(byAccount.claudeCode.seen.length).toBeGreaterThan(0);
		expect(byAccount.claudeCode.turns()).toBe(0);
		expect((await first.call("/rows?wave=w")).body).toEqual([expect.objectContaining({ id: "account", status: "failed", reason: account.reason })]);

		const other = repository();
		const byInit = await plan(other, COMMIT, { apiKeySource: "apiKeyHelper" });
		const second = await lab(other, { model: byInit.model });
		await second.call("/rows/init", subscription(other, COMMIT));
		expect(await second.ended("init")).toMatchObject({ status: "failed", reason: expect.stringMatching(/Claude Code's init says apiKeySource apiKeyHelper, not none/) });
		expect(byInit.claudeCode.turns()).toBe(0);

		// Signed out, as Claude Code 2.1.321 says it; a key with no login; another provider; a token with no plan; and a login whose plan it does not know.
		for (const [id, paid, said] of [
			["out", { tokenSource: "none", apiProvider: "firstParty" }, /^model_error: error_adapter: Claude Code is signed out on this machine, or its login has run out: run `claude auth login` there, then send the row again;/],
			["key", { tokenSource: "none", apiKeySource: "ANTHROPIC_API_KEY", apiProvider: "firstParty" }, /apiKeySource ANTHROPIC_API_KEY, .*: not a Claude plan's sign-in;/],
			["bedrock", { apiProvider: "bedrock" }, /apiKeySource \(not given\), apiProvider bedrock, .*: not a Claude plan's sign-in;/],
			["token", { tokenSource: "ANTHROPIC_AUTH_TOKEN", apiProvider: "firstParty" }, /apiProvider firstParty, subscriptionType \(not given\): not a Claude plan's sign-in;/],
			["unknown", { apiProvider: "firstParty", subscriptionType: "Claude API" }, /apiProvider firstParty, subscriptionType Claude API: not a Claude plan's sign-in;/],
		] as const) {
			const repo = repository();
			const other = await plan(repo, COMMIT, { account: paid });
			const host = await lab(repo, { model: other.model });
			await host.call(`/rows/${id}`, subscription(repo, COMMIT));
			expect(await host.ended(id), id).toMatchObject({ status: "failed", reason: expect.stringMatching(said) });
			expect(other.claudeCode.turns(), id).toBe(0);
		}
	});

	it("runs on a plan by whatever name Anthropic gives it", async () => {
		const repo = repository();
		const { model } = await plan(repo, COMMIT, { account: { apiProvider: "firstParty", subscriptionType: "Claude Ultra" } });
		const { call, ended } = await lab(repo, { model });
		await call("/rows/named", subscription(repo, COMMIT));
		expect(await ended("named")).toMatchObject({ status: "done", report: { done: true } });
	});

	it("costs list price, stops at its budget, and records its cost on the row", async () => {
		const repo = repository();
		const usage = { input_tokens: 100_000, output_tokens: 10_000 };
		const price = anthropicProvider().getModels().find((listed) => listed.id === "claude-sonnet-5-5")!.cost;
		const turn = (usage.input_tokens * price.input + usage.output_tokens * price.output) / 1e6;
		expect(turn).toBeGreaterThan(0);
		// It commits its work in its first two turns, then runs on past its budget.
		const calls: Calls = [...COMMIT.slice(0, 2), ...Array.from({ length: 3 }, (): Calls[number] => ["bash", { command: "true" }]), REPORT];
		const { model } = await plan(repo, calls, { usage });
		const { call, ended, toolResults } = await lab(repo, { model });
		await call("/rows/capped", subscription(repo, calls, { budgetUsd: turn * 2.5 }));
		const result = await ended("capped");
		expect(result).toMatchObject({ status: "done", reason: "over_budget", report: { done: true } });
		// The work it committed before the cap is its head, kept for the runner to land.
		expect(result.head).toBe(git(repo.worktree, "rev-parse", "HEAD"));
		expect(git(repo.worktree, "log", "-1", "--format=%s")).toBe("row");
		// Every turn at list price, the last ones after the cap was reached.
		const taken = (await turns("capped", call)).length;
		expect(result.costUsd).toBeCloseTo(turn * taken, 9);
		expect((await toolResults("capped")).filter((text) => text.includes("spending cap")).length).toBe(3);
		expect((await call("/rows?wave=w")).body).toEqual([expect.objectContaining({ id: "capped", status: "done", reason: "over_budget", cost_usd: result.costUsd })]);
	});

	it("is not the month's: it starts when the credit is full, /spend is the same before, while and after it runs, and its list-price cost is on the row", async () => {
		const repo = repository();
		const usage = { input_tokens: 100_000, output_tokens: 10_000 };
		const price = anthropicProvider().getModels().find((listed) => listed.id === "claude-sonnet-5-5")!.cost;
		const turn = (usage.input_tokens * price.input + usage.output_tokens * price.output) / 1e6;
		/** A call that waits until `name` exists in the repository's folder. */
		const waitFor = (name: string): Calls[number] => ["bash", { command: `while [ ! -e ${join(repo.dir, name)} ]; do sleep 0.05; done` }];
		const planned: Calls = [waitFor("plan-go"), REPORT];
		const { claudeCode, model } = await plan(repo, planned, { usage });
		const { call, ended } = await lab(repo, { model, monthCapUsd: 1 });
		// A gateway row holds the month's whole credit while it waits.
		expect(await call("/rows/credit", hostRow(repo, [waitFor("credit-go"), REPORT], { budgetUsd: 1 }))).toEqual({ code: 202, body: { status: "running" } });
		const before = (await call("/spend")).body;
		expect(before).toMatchObject({ capUsd: 1, spentUsd: 0, committedUsd: 1, rows: 1 });

		expect(await call("/rows/plan", subscription(repo, planned, { budgetUsd: 50 }))).toEqual({ code: 202, body: { status: "running" } });
		await vi.waitFor(() => expect(claudeCode.seen.length).toBeGreaterThan(0), { timeout: 30_000 });
		expect((await call("/rows/plan")).body.status).toBe("running");
		expect((await call("/spend")).body).toEqual(before);
		expect(await call("/rows/more", hostRow(repo, [REPORT], { budgetUsd: 0.01 }))).toMatchObject({
			code: 402, body: { reason: expect.stringMatching(/^error_month_budget: /) },
		});
		expect((await call("/rows?wave=w")).body).toEqual(expect.arrayContaining([
			expect.objectContaining({ id: "plan", credentials: "subscription", model: "claude-bridge/claude-sonnet-5-5", status: "running", budget_usd: 50 }),
			expect.objectContaining({ id: "credit", credentials: "gateway", model: "anthropic/fake", status: "running" }),
		]));

		writeFileSync(join(repo.dir, "plan-go"), "");
		const result = await ended("plan");
		expect(result).toMatchObject({ status: "done", report: { done: true } });
		const taken = (await turns("plan", call)).length;
		expect(taken).toBeGreaterThan(0);
		expect(result.costUsd).toBeCloseTo(turn * taken, 9);
		expect((await call("/spend")).body).toEqual(before);
		expect((await call("/rows?wave=w")).body).toEqual(expect.arrayContaining([
			expect.objectContaining({ id: "plan", credentials: "subscription", model: "claude-bridge/claude-sonnet-5-5", status: "done", cost_usd: result.costUsd }),
		]));
		writeFileSync(join(repo.dir, "credit-go"), "");
		expect(await ended("credit")).toMatchObject({ status: "done" });
	});

	it("is served in either sandbox by a host with no gateway key, which refuses a gateway row; each session's model is the bridge's, and each row keeps its own Claude Code stream", async () => {
		const repo = repository();
		vi.stubEnv("CLOUDFLARE_API_KEY", "");
		vi.stubEnv("CLAUDE_BRIDGE_RECORD_STREAM", join(repo.dir, "stream.jsonl"));
		const { model } = await plan(repo, COMMIT, { credit: gateway });
		const { call, ended } = await lab(repo, { model });
		expect(await call("/rows/credit", hostRow(repo, COMMIT, { model: MODEL }))).toMatchObject({
			code: 400, body: { reason: expect.stringMatching(/^error_adapter: .*CLOUDFLARE_API_KEY/) },
		});
		await call("/rows/host", subscription(repo, COMMIT));
		await call("/rows/boxed", row(repo, COMMIT, { credentials: "subscription", model: MODEL, branch: "row/boxed" }));
		for (const id of ["host", "boxed"]) expect(await ended(id), id).toMatchObject({ status: "done", report: { done: true } });
		expect(git(join(repo.dir, "origin.git"), "log", "-1", "--format=%s", "refs/heads/row/boxed")).toBe("row");
		expect(git(repo.worktree, "log", "-1", "--format=%s")).toBe("row");

		const inits = new Map<string, string[]>();
		for (const id of ["host", "boxed"]) {
			const named = await turns(id, call);
			expect(named.length).toBeGreaterThan(0);
			expect(named.every((name: string) => name === "claude-bridge/claude-sonnet-5-5")).toBe(true);
			const transcript = (await call(`/rows/${id}/transcript`)).body;
			const stream: any[] = transcript.at(-1).claudeCode;
			inits.set(id, stream.filter((message) => message.subtype === "init").map((message) => message.cwd));
			expect(stream.some((message) => message.type === "result")).toBe(true);
		}
		expect(inits.get("host")!.length).toBeGreaterThan(0);
		expect(new Set(inits.get("host")).size).toBe(1);
		expect(new Set(inits.get("boxed")).size).toBe(1);
		expect(inits.get("host")![0]).not.toBe(inits.get("boxed")![0]);
	});
});
