/**
 * The `helper` tool (`core/helper.ts`), run in a row on the lab core against
 * stand-ins: a sandbox whose commands run in a temporary folder with Pi's real
 * `pi-env` daemon, a host whose store and record are in memory and whose
 * `model` honours the row's, and a fake model for each of the row's model and
 * the helper's, each billing a set price per answer.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { createModels, type Provider } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { afterEach, describe, expect, it } from "vitest";
import { unservable } from "../adapters/cloudflare/serves.ts";
import { HELPER_INSTRUCTIONS, HELPER_MODEL, unservableWithHelper } from "../core/helper.ts";
import type { Host, Kv, RowRecord } from "../core/host.ts";
import { durablePi } from "../core/pi.ts";
import type { Row, RowResult } from "../core/row.ts";
import { RowRun } from "../core/run.ts";
import type { Ran, Sandbox } from "../core/sandbox.ts";

const DAEMON = join(fileURLToPath(import.meta.url), `../../node_modules/@earendil-works/pi-env/bin/pi-env-${process.platform}-${process.arch}/pi-env`);
const ROW_MODEL = "fake";
const HAIKU = HELPER_MODEL.slice("anthropic/".length);

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", ...args], { cwd }).toString().trim();

/** A bare `origin.git` whose `main` holds notes.txt. */
function repository() {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "lab-helper-")));
	git(dir, "init", "-q", "--bare", "origin.git");
	git(dir, "init", "-q", "seed");
	writeFileSync(join(dir, "seed", "notes.txt"), "the answer is hello\n");
	git(join(dir, "seed"), "add", "-A");
	git(join(dir, "seed"), "commit", "-qm", "seed");
	git(join(dir, "seed"), "push", "-q", "../origin.git", "HEAD:refs/heads/main");
	return { dir, base: git(join(dir, "seed"), "rev-parse", "HEAD") };
}

/** Commands in a folder on this machine, and Pi's daemon there. */
function folderSandbox(dir: string, workspace: string): Sandbox {
	const own = { GIT_AUTHOR_NAME: "row", GIT_AUTHOR_EMAIL: "row@invalid", GIT_COMMITTER_NAME: "row", GIT_COMMITTER_EMAIL: "row@invalid", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
	const environment = { PATH: process.env.PATH ?? "", HOME: dir, ...own } as unknown as NodeJS.ProcessEnv;
	const run = (command: readonly string[], cwd: string) =>
		new Promise<Ran>((resolve) =>
			execFile(command[0]!, command.slice(1), { cwd, env: environment }, (error, stdout, stderr) =>
				resolve({ exitCode: error ? (typeof error.code === "number" ? error.code : 1) : 0, output: stdout + stderr })));
	return {
		workspace,
		env: own,
		origin: () => join(dir, "origin.git"),
		boot: async () => !existsSync(join(workspace, ".git")),
		run,
		daemon: async (token, events) => {
			const daemon = spawn(DAEMON, ["serve", "--token", token], { cwd: workspace, env: environment });
			daemon.stdout.on("data", (chunk: Buffer) => events.data(chunk));
			daemon.stderr.on("data", (chunk: Buffer) => events.log(chunk.toString()));
			daemon.on("exit", () => events.end("the pi-env daemon exited"));
			return { write: (data) => void daemon.stdin.write(data), close: () => void daemon.kill() };
		},
		push: async () => ({ exitCode: 1, output: "no push in these tests" }),
		stop: async () => {},
	};
}

const record: RowRecord = {
	read: async () => undefined,
	open: async () => {},
	close: async () => {},
	spend: async () => ({ spentUsd: 0, committedUsd: 0, rows: 0 }),
};

/** One request a model was sent: the tools it was offered, its instructions, and what it had been told so far. */
type Asked = { readonly tools: string[]; readonly prompt: string; readonly messages: Message[] };
type Step = (asked: Asked) => AssistantMessage;

/** The tools and the instructions a request carries, from its system messages. */
function asked(messages: Message[]): Asked {
	const tools = new Set<string>();
	let prompt = "";
	for (const message of messages) {
		if (message.role !== "system") continue;
		for (const tool of message.toolsAdded ?? []) tools.add(tool.name);
		for (const tool of message.toolsRemoved ?? []) tools.delete(tool.name);
		prompt += JSON.stringify([message.content, message.sections ?? {}]);
	}
	return { tools: [...tools].sort(), prompt, messages };
}

/** `provider` with each answer billed at `usd[model]`. */
function priced(provider: Provider, usd: Record<string, number>): Provider {
	const bill = (model: { id: string }, stream: ReturnType<Provider["stream"]>) => {
		const out = createAssistantMessageEventStream();
		void (async () => {
			for await (const event of stream) {
				if (event.type === "done") event.message.usage.cost = { ...event.message.usage.cost, total: usd[model.id] ?? 0 };
				out.push(event);
			}
			out.end();
		})();
		return out;
	};
	return {
		...provider,
		stream: (model, transcript, options) => bill(model, provider.stream(model, transcript, options)),
		streamSimple: (model, transcript, options) => bill(model, provider.streamSimple(model, transcript, options)),
	};
}

const opened: Harness[] = [];
afterEach(async () => {
	for (const pi of opened.splice(0)) await pi.close(context);
});

/**
 * A row on the stand-ins. `row` and `helper` are what each model answers, in
 * turn; each request either model is sent is kept in `seen`.
 */
function lab(answers: { row: Step[]; helper: Step[] }, usd: Record<string, number> = {}) {
	const repo = repository();
	const faux = fauxProvider({ provider: "faux", models: [{ id: ROW_MODEL }, { id: HAIKU }] });
	const queues: Record<string, Step[]> = { [ROW_MODEL]: [...answers.row], [HAIKU]: [...answers.helper] };
	const seen: Record<string, Asked[]> = { [ROW_MODEL]: [], [HAIKU]: [] };
	faux.setResponses(Array.from({ length: 200 }, () => (transcript: { messages: Message[] }, _options: unknown, _state: unknown, model: { id: string }) => {
		const request = asked(transcript.messages);
		seen[model.id]!.push(request);
		const next = queues[model.id]!.shift();
		return next ? next(request) : fauxAssistantMessage("nothing more to say");
	}));
	const models = createModels();
	models.setProvider(priced(faux.provider, usd));
	const values = new Map<string, unknown>();
	const kv: Kv = {
		get: <T>(key: string) => structuredClone(values.get(key)) as T | undefined,
		put: (key, value) => void values.set(key, structuredClone(value)),
		delete: (key) => values.delete(key),
	};
	let harness: Harness | undefined;
	const host: Host = {
		id: "row-1",
		kv,
		pi: durablePi(async () => {
			const storage = new MemoryStorage();
			harness = await Harness.open(storage, { models, registry: run.registry, env: () => run.env(), settings: { retry: { enabled: false } } }, context);
			opened.push(harness);
			return { pi: harness, storage };
		}),
		// The row's own model, as an adapter maps it: so the helper's model is the row's `HELPER_MODEL`.
		model: (row) => ({ provider: "faux", modelId: row.model.slice("anthropic/".length) }),
		record,
		keepAlive: (work) => void work,
		github: async () => new Response("Not Found", { status: 404 }),
		page: async () => new Response("Not Found", { status: 404 }),
	};
	const run = new RowRun(host, (row) => folderSandbox(repo.dir, join(repo.dir, "work")));
	const row = (change: Partial<Row> = {}): Row => ({
		wave: "w", repository: "local/lab", base: repo.base, branch: "row/one", brief: "Find the answer.",
		credentials: "gateway", prompt: "You are a builder.", model: `anthropic/${ROW_MODEL}`, tools: ["read", "search", "find", "helper"],
		guard: { owns: [".*"], commands: ["^"], allow: ["anything"] },
		budgetUsd: 10, minutes: 60,
		reportSchema: { type: "object", properties: { done: { type: "boolean" } }, required: ["done"], additionalProperties: false },
		...change,
	});
	const ended = async (): Promise<RowResult> => {
		for (let polls = 0; polls < 1000; polls++) {
			const result = await run.result();
			if (result.status !== "running") return result;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		throw new Error("the row did not end");
	};
	return { repo, run, row, ended, seen, usage: () => harness!.usage(context), workspace: join(repo.dir, "work") };
}

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]): Step => () => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
const say = (text: string): Step => () => fauxAssistantMessage(text);
const report = call("report", { done: true });

/** What each of the row's own tool calls got back, in order. */
async function toolResults(run: RowRun) {
	return ((await run.transcript()) as { model?: Message[] }[])
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "toolResult" ? [{ text: message.content.map((item) => ("text" in item ? item.text : "")).join(""), error: message.isError }] : []));
}

/** The tool results a request carried, in order. */
const resultsIn = ({ messages }: Asked) =>
	messages.flatMap((message) => (message.role === "toolResult" ? [{ tool: message.toolName, text: message.content.map((item) => ("text" in item ? item.text : "")).join(""), error: message.isError }] : []));

describe("the helper tool", () => {
	it("is not offered to a row whose tools do not name it, and a call to it does not run", async () => {
		const { run, row, ended, seen } = lab({ row: [call("helper", { task: "What is the answer?" }), report, say("done")], helper: [say("hello")] });
		await run.start(row({ tools: ["read", "search", "find"] }));
		expect(await ended()).toMatchObject({ status: "done" });
		expect(seen[ROW_MODEL]![0]!.tools).toEqual(["find", "read", "report", "search"]);
		const [helped] = await toolResults(run);
		expect(helped!.error).toBe(true);
		expect(seen[HAIKU]).toHaveLength(0);
	});

	it("runs a child on the helper's model with only read, search and find and its own instructions, and gives back its last text", async () => {
		const { run, row, ended, seen } = lab({
			row: [call("helper", { task: "What does notes.txt say the answer is?" }), report, say("done")],
			helper: [call("search", { pattern: "answer" }), say("notes.txt:1 says the answer is hello.")],
		});
		await run.start(row());
		expect(await ended()).toMatchObject({ status: "done", report: { done: true } });
		expect(seen[ROW_MODEL]![0]!.tools).toEqual(["find", "helper", "read", "report", "search"]);
		const [first, second] = seen[HAIKU]!;
		expect(seen[HAIKU]).toHaveLength(2);
		expect(first!.tools).toEqual(["find", "read", "search"]);
		expect(first!.prompt).toContain(HELPER_INSTRUCTIONS.slice(0, 40));
		expect(first!.prompt).not.toMatch(/report/i);
		expect(first!.prompt).not.toContain("You are a builder.");
		// The child's search ran in the row's sandbox.
		expect(resultsIn(second!)).toEqual([{ tool: "search", text: "./notes.txt:1:the answer is hello", error: false }]);
		expect((await toolResults(run))[0]).toEqual({ text: "notes.txt:1 says the answer is hello.", error: false });
	});

	it("never runs bash, edit, write, helper or report for the child, though it asks for them", async () => {
		const { run, row, ended, seen, workspace } = lab({
			row: [call("helper", { task: "Try everything." }), say("done without a report")],
			helper: [
				call("bash", { command: "touch ran-bash" }),
				call("write", { path: "ran-write", content: "x" }),
				call("edit", { path: "notes.txt", edits: [{ oldText: "hello", newText: "edited" }] }),
				call("helper", { task: "Go deeper." }),
				call("report", { done: true }),
				say("I could do none of it."),
			],
		});
		await run.start(row({ tools: ["read", "write", "edit", "bash", "search", "find", "helper"] }));
		const result = await ended();
		expect(result.report).toBeUndefined();
		expect(result).toMatchObject({ status: "failed", reason: "no report in the required form" });
		const last = seen[HAIKU]!.at(-1)!;
		expect(seen[HAIKU]).toHaveLength(6);
		expect(resultsIn(last).map(({ tool, error }) => [tool, error])).toEqual([
			["bash", true], ["write", true], ["edit", true], ["helper", true], ["report", true],
		]);
		expect(existsSync(join(workspace, "ran-bash"))).toBe(false);
		expect(existsSync(join(workspace, "ran-write"))).toBe(false);
		expect(execFileSync("cat", [join(workspace, "notes.txt")]).toString()).toBe("the answer is hello\n");
		expect((await toolResults(run))[0]).toEqual({ text: "I could do none of it.", error: false });
	});

	it("gives the row an error naming why a child ended unanswered: its 20 turns", async () => {
		const { run, row, ended, seen } = lab({
			row: [call("helper", { task: "Read forever." }), report, say("done")],
			helper: Array.from({ length: 30 }, () => call("read", { path: "notes.txt" })),
		});
		await run.start(row());
		expect(await ended()).toMatchObject({ status: "done" });
		expect(seen[HAIKU]).toHaveLength(20);
		const [helped] = await toolResults(run);
		expect(helped!.error).toBe(true);
		expect(helped!.text).toMatch(/without an answer: turn_limit/);
	});
});

describe("a helper's spending", () => {
	it("is the row's: its cost is the parent's and the child's, and usage shows both models", async () => {
		const { run, row, ended, usage } = lab({
			row: [call("helper", { task: "What is the answer?" }), report, say("done")],
			helper: [call("search", { pattern: "answer" }), say("hello")],
		}, { [ROW_MODEL]: 0.1, [HAIKU]: 0.01 });
		await run.start(row());
		const result = await ended();
		expect(result.status).toBe("done");
		expect(result.costUsd).toBeCloseTo(3 * 0.1 + 2 * 0.01, 6);
		const { models } = await usage();
		expect(models[`faux/${ROW_MODEL}`]!.cost.total).toBeCloseTo(0.3, 6);
		expect(models[`faux/${HAIKU}`]!.cost.total).toBeCloseTo(0.02, 6);
	});

	it("past the cap, blocks the child's next tool call with words that fit it; the child ends and the row, which reports, ends done over_budget", async () => {
		const { run, row, ended, seen } = lab({
			row: [call("helper", { task: "What is the answer?" }), call("read", { path: "notes.txt" }), report, say("done")],
			helper: [call("search", { pattern: "answer" }), call("read", { path: "notes.txt" }), say("hello, as far as I got")],
		}, { [ROW_MODEL]: 0.1, [HAIKU]: 0.05 });
		// The helper call runs at $0.10, the child's search at $0.15, and its read at $0.20 is past the cap.
		await run.start(row({ budgetUsd: 0.16 }));
		const result = await ended();
		expect(result).toMatchObject({ status: "done", reason: "over_budget", report: { done: true } });
		expect(seen[HAIKU]).toHaveLength(3);
		const [searched, blocked] = resultsIn(seen[HAIKU]!.at(-1)!);
		expect(searched!.error).toBe(false);
		expect(blocked).toMatchObject({ tool: "read", error: true });
		expect(blocked!.text).toMatch(/reached its spending cap/);
		expect(blocked!.text).toMatch(/otherwise answer now/);
		const [helped, read] = await toolResults(run);
		expect(helped).toEqual({ text: "hello, as far as I got", error: false });
		expect(read!.text).toMatch(/reached its spending cap/);
	});

	it("over the cap, refuses the helper call itself, and no child runs", async () => {
		const { run, row, ended, seen } = lab({ row: [call("helper", { task: "What is the answer?" }), report, say("done")], helper: [say("hello")] });
		// The fake model bills nothing here, so a budget below zero stands for one that is spent.
		await run.start(row({ budgetUsd: -1 }));
		expect(await ended()).toMatchObject({ status: "done", reason: "over_budget" });
		expect((await toolResults(run))[0]!.text).toMatch(/reached its spending cap/);
		expect(seen[HAIKU]).toHaveLength(0);
	});
});

describe("an adapter's refusal at a row's start", () => {
	it("asks about the helper's model only for a row whose tools name helper", () => {
		const asked: string[] = [];
		const check = (row: Row) => (asked.push(row.model), row.model === HELPER_MODEL ? "error_model: no helper here" : undefined);
		const plain = { model: "anthropic/claude-sonnet-5-5", tools: ["read"] } as unknown as Row;
		expect(unservableWithHelper(plain, check)).toBeUndefined();
		expect(unservableWithHelper({ ...plain, tools: ["read", "helper"] }, check)).toBe("error_model: no helper here");
		expect(asked).toEqual(["anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5-5", HELPER_MODEL]);
		// The Worker serves the helper's model through the gateway.
		expect(unservable({ ...plain, tools: ["read", "helper"] })).toBeUndefined();
	});
});
