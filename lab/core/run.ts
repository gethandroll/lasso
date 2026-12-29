import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, hook, ToolTask, type ToolRegistration } from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { exitLines, type InTurn } from "./bash.ts";
import { sandboxEnv } from "./env.ts";
import { branchHead } from "./git.ts";
import { heavy, refusal } from "./guard.ts";
import { HELPER_MODEL, helper } from "./helper.ts";
import type { Host } from "./host.ts";
import { modelFailureReason } from "./limits.ts";
import { interruptedStart, keepResult, writeOwed } from "./record.ts";
import { pushRefusal, retrying } from "./retry.ts";
import type { Row, RowResult } from "./row.ts";
import type { Sandbox } from "./sandbox.ts";
import { Search } from "./search.ts";
import { keepingStartFailure } from "./start.ts";
import { lastToolCall, shownLine } from "./watch.ts";
import { visits, web } from "./web.ts";

const OPERATION = "row";
/** What reading a row nothing started answers. */
export const NO_SUCH_ROW: RowResult = { status: "failed", reason: "no such row", costUsd: 0, denials: 0 };
/** Most of a repository's instruction files a row is given, in characters. */
const INSTRUCTIONS_LIMIT = 40_000;
/** The longest one of a row's `prepare` commands may run, in seconds. */
const PREPARE_SECONDS = 30 * 60;
/** Characters of a failed `prepare` command's output its reason keeps: the last ones. */
const PREPARE_TAIL = 2_000;

/** A `prepare` command that did not end well. Its message is the row's reason, `error_prepare: …`. */
class PrepareFailure extends Error {}

/**
 * One row, from its begin to its record: Pi's loop with its tools in the
 * sandbox, the guard and the budget gate, the report, the push and how it
 * ended. An adapter makes one per row with its `Host` and a function that makes
 * the row's `Sandbox`, and opens Pi with `registry` and `env`. The rules at a
 * row's start are `startRow`'s, which calls `start` here.
 */
export class RowRun {
	/** Pi's tools and the row's own extension. Open Pi with it. */
	readonly registry = createRegistry();
	readonly #host: Host;
	readonly #sandboxOf: (row: Row) => Sandbox;
	#sandbox?: Sandbox;
	/** While true the brief is not yet submitted, so Pi has nothing pending for a row that has not ended. */
	#starting = false;
	#booting?: Promise<void>;
	/** The one run of the row's `prepare` commands under way, whoever asked for it. */
	#preparing?: Promise<void>;
	#finishing?: Promise<RowResult>;
	/** One connection to the sandbox's daemon for as long as this run is in memory. */
	#daemon?: ReturnType<typeof sandboxEnv>;
	/** Ends the row's commands at its `deadline`, while the row runs in this process. */
	#windDown?: ReturnType<typeof setTimeout>;
	/** How many of the row's commands wait for a turn, and how many run. */
	readonly #commands = { waiting: 0, running: 0 };
	/** Aborted once the row is out of time or ends, so that none of its commands goes on waiting for a turn. */
	readonly #over = new AbortController();

	constructor(host: Host, sandbox: (row: Row) => Sandbox) {
		this.#host = host;
		this.#sandboxOf = sandbox;
		// Before anything reads the registry: Pi opens only when first used.
		this.registry.install(createCodingTools());
		this.registry.install(exitLines(this.#inTurn));
		this.registry.install(Search);
		this.registry.install(helper(() => host.model({ ...this.row()!, model: HELPER_MODEL })));
		this.registry.install(web(host.page, host.kv));
		this.#install();
		// A row this host had not finished is taken up again, once the host holds
		// this run, since opening Pi reads `registry`. One a host left preparing has
		// not reached Pi: its commands run again from the first, then its brief goes.
		const row = this.row();
		if (row && !host.kv.get("result")) {
			// The wait a dead host left it in is over.
			this.#keepClock();
			queueMicrotask(() => (host.kv.get("preparing") === undefined ? this.#finishWhenSettled() : this.#prepareInBackground(row)));
		}
	}

	row = () => this.#host.kv.get<Row>("row");

	/** Run a command's `work`, first waiting for its turn where the host has turns and the command is heavy. */
	#inTurn: InTurn = async (command, signal, work) => {
		const { turns } = this.#host;
		if (!turns) return work();
		const commands = this.#commands;
		let end: (() => void) | undefined;
		if (heavy(command)) {
			commands.waiting++;
			try {
				this.#keepClock();
				end = await turns.take(command, AbortSignal.any([this.#over.signal, ...(signal ? [signal] : [])]));
			} finally {
				commands.waiting--;
				if (!end) this.#keepClock();
			}
		}
		commands.running++;
		try {
			this.#keepClock();
			return await work();
		} finally {
			commands.running--;
			end?.();
			this.#keepClock();
		}
	};

	/**
	 * Stop the row's clock while the only commands it has under way wait for a turn,
	 * and start it again after. A row with a command running is on its own time, or
	 * one whose commands hang could hold its turns for good. Kept in the store, so a
	 * host that takes the row up again knows of the wait it was in.
	 */
	#keepClock() {
		const { kv } = this.#host;
		const waits = this.#commands.waiting > 0 && this.#commands.running === 0;
		if (waits === (kv.get("waitingSince") !== undefined)) return;
		if (waits) return kv.put("waitingSince", Date.now());
		kv.put("waited", this.#waited());
		kv.delete("waitingSince");
		if (this.#windDown) this.#windDownAtDeadline();
	}

	/** The milliseconds the row's clock has stood still, a wait under way included. */
	#waited() {
		const since = this.#host.kv.get<number>("waitingSince");
		return (this.#host.kv.get<number>("waited") ?? 0) + (since === undefined ? 0 : Date.now() - since);
	}

	/** When the row's `minutes` are up, its waits left out. */
	#deadline() {
		const deadline = this.#host.kv.get<number>("deadline");
		return deadline === undefined ? undefined : deadline + this.#waited();
	}

	/**
	 * The row's own extension: its report tool and its gate. Installed when the run
	 * is made and again when the row arrives, because the report tool's schema
	 * comes with the row.
	 */
	#install() {
		this.registry.install(
			defineExtension({
				name: "swarm-row",
				tools: [this.#reportTool()],
				hooks: [hook(ToolTask, { beforeTool: (call) => this.#gate(call.name, call.arguments) })],
			}),
		);
	}

	#sandboxFor(row: Row): Sandbox {
		return (this.#sandbox ??= this.#sandboxOf(row));
	}

	/**
	 * Begin the row: bring up its sandbox and give Pi its brief. Called by the
	 * rules at a row's start (`startRow`, `start.ts`) once they have opened its
	 * record. A run that has a row already changes nothing. A failure is kept as
	 * the row's result, its sandbox stopped, and the error passed on. A row with
	 * `prepare` returns once its sandbox is up and cloned: its commands, then its
	 * brief, go on under `keepAlive`.
	 */
	async start(row: Row): Promise<void> {
		if (this.row()) return;
		this.#host.kv.put("row", row);
		// The row's time runs from its start, through its `prepare` commands, as its runner's does.
		this.#host.kv.put("deadline", Date.now() + row.minutes * 60_000);
		this.#sandbox = this.#sandboxOf(row);
		this.#starting = true;
		try {
			await keepingStartFailure(() => this.#begin(row), async (failed) => void (await this.#end(failed)));
		} finally {
			this.#starting = false;
		}
		if (this.#host.kv.get("preparing") !== undefined) this.#prepareInBackground(row);
	}

	/** Bring up the sandbox, then give Pi the row, or for a row with `prepare` mark it preparing. */
	async #begin(row: Row) {
		this.#install();
		await this.#ready(row);
		const stopped = this.#host.kv.get<string>("stopped");
		if (stopped !== undefined) return void (await this.#end({ status: "failed", reason: stopped, costUsd: 0, denials: 0 }));
		if (row.prepare?.length) this.#host.kv.put("preparing", row.prepare[0]);
		else await this.#submit(row);
	}

	/**
	 * Run the row's `prepare` commands, then give Pi its brief, under `keepAlive`.
	 * Any failure ends the row: a row never stays running on a dead prepare.
	 */
	#prepareInBackground(row: Row) {
		const prepared = async () => {
			try {
				if (this.#host.kv.get("result")) return;
				await this.#ready(row);
				await this.#prepare(row, true);
				await this.#submit(row);
			} catch (error) {
				const reason = error instanceof PrepareFailure ? error.message : String(error).slice(0, 500);
				await this.#end({ status: "failed", reason, costUsd: 0, denials: 0 });
			}
		};
		this.#host.keepAlive(prepared().catch((error) => console.error("could not end the row", error)));
	}

	/**
	 * Run the row's `prepare` commands with `sh -c` in the workspace, in order,
	 * through the environment the model's commands get. One run at a time: a second
	 * caller shares the first's. `mark` keeps the command being run as `preparing`.
	 * Throws a `PrepareFailure` at the first that does not end well.
	 */
	#prepare(row: Row, mark: boolean): Promise<void> {
		this.#preparing ??= (async () => {
			const env = this.#execEnv(row);
			for (const command of row.prepare ?? []) {
				// A row stopped while it prepares has ended, and its sandbox with it.
				if (this.#host.kv.get("result")) return;
				if (mark) this.#host.kv.put("preparing", command);
				const failure = (what: string) => new PrepareFailure(`error_prepare: prepare command \`${command}\` ${what}`);
				let output = "";
				const onOutput = (text: string) => void (output = (output + text).slice(-2 * PREPARE_TAIL));
				const ran = await this.#inTurn(command, undefined, () => env.exec(["sh", "-c", command], { timeout: PREPARE_SECONDS, onOutput }, BACKGROUND_CONTEXT))
					.catch((error: unknown) => {
						throw failure(`failed: ${error}`);
					});
				if (!ran.ok) {
					throw failure(ran.error.code === "timeout" ? `had not ended after ${PREPARE_SECONDS / 60} minutes` : `failed: ${ran.error.message}`);
				}
				if (ran.value.exitCode !== 0) throw failure(`exited ${ran.value.exitCode}: ${output.trim().slice(-PREPARE_TAIL)}`);
			}
		})().finally(() => (this.#preparing = undefined));
		return this.#preparing;
	}

	/**
	 * Give Pi the row, then let go of `preparing`. The row is offered, and may
	 * call, only the tools its `tools` name, and `report`.
	 */
	async #submit(row: Row) {
		// A row stopped while it prepared has ended: its brief never goes to Pi.
		if (this.#host.kv.get("result")) return;
		const { workspace } = this.#sandboxFor(row);
		const repository = await this.#repositoryInstructions(row);
		const tools = this.registry.snapshot().tools().map((entry) => entry.tool).filter((tool) => [...row.tools, "report"].includes(tool.name));
		const where = row.sandbox === "host"
			? `Your work is in ${workspace}, on the branch ${row.branch}. Commit there; do not push.${row.reads?.length ? ` You may also read ${row.reads.join(", ")}.` : ""}`
			: `Your work is in ${workspace}, on the branch ${row.branch}. Commit there; do not push, the branch is pushed for you.`;
		await this.#host.pi.root({
			agent: {
				model: this.#host.model(row),
				thinkingLevel: row.effort ?? "medium",
				tools,
				instructions: `${row.prompt}\n\n${where} End by calling the report tool once, then answer with one line.${repository}`,
				cwd: workspace,
			},
		});
		await this.#host.pi.submit(row.brief, { operationId: OPERATION });
		this.#host.kv.delete("preparing");
		this.#finishWhenSettled();
	}

	/**
	 * The sandbox, up and, for a `container` row, holding the row's branch: cloned
	 * again from the pushed branch if it was lost, and with `again`, prepared again
	 * after that clone: a failure there fails the call that needed the sandbox. A
	 * `host` row's worktree is the runner's, so nothing is cloned into it.
	 */
	async #ready(row: Row, again = false) {
		const sandbox = this.#sandboxFor(row);
		this.#booting ??= (async () => {
			const fresh = (await sandbox.boot(row)) && row.sandbox !== "host";
			if (fresh) await this.#clone(row, sandbox);
			// What the commands made went with the lost sandbox. Here, not through `env()`, which waits for this step.
			if (fresh && again && row.prepare?.length) await this.#prepare(row, false);
		})().finally(() => (this.#booting = undefined));
		await this.#booting;
	}

	/** Clone the row's repository into a new sandbox and check out its branch. */
	async #clone(row: Row, sandbox: Sandbox) {
		const steps = [
			["git", "clone", "--no-checkout", sandbox.origin(row.repository), sandbox.workspace],
			// A restarted row continues from what it pushed; a new one starts from its base.
			["sh", "-c", `git fetch origin ${row.branch} 2>/dev/null && git checkout -B ${row.branch} FETCH_HEAD || git checkout -B ${row.branch} ${row.base}`],
		];
		for (const [index, step] of steps.entries()) {
			const done = await sandbox.run(step, index === 0 ? "/" : sandbox.workspace);
			if (done.exitCode !== 0) throw new Error(`${step.slice(0, 2).join(" ")} failed: ${done.output.slice(-500)}`);
		}
	}

	/**
	 * The repository's own agent instructions, which a row follows as any agent
	 * working there would. A file whose real path is outside the workspace is not
	 * read: on a `host` row, a link there could lead to any file on the machine.
	 */
	async #repositoryInstructions(row: Row): Promise<string> {
		const sandbox = this.#sandboxFor(row);
		const script = 'for f in AGENTS.md CLAUDE.md; do [ -f "$f" ] && r=$(realpath "$f") && case "$r" in "$(pwd -P)"/*) printf "\n## %s\n\n" "$f" && cat "$r";; esac; done; true';
		const read = await sandbox.run(["sh", "-c", script], sandbox.workspace);
		const text = read.output.trim();
		if (!text) return "";
		const shown = text.length > INSTRUCTIONS_LIMIT ? `${text.slice(0, INSTRUCTIONS_LIMIT)}\n\n(Cut short here. Read the files for the rest.)` : text;
		return `\n\n# This repository's instructions\n\nWhere they conflict with your brief or the limits above, the brief and the limits win.\n\n${shown}`;
	}

	/**
	 * Finish the row when Pi settles, whether or not anyone is polling: a runner
	 * that died must not leave a sandbox running.
	 */
	#finishWhenSettled() {
		this.#windDownAtDeadline();
		this.#host.keepAlive(
			this.#host.pi.wait(OPERATION).then(() => this.result()).catch((error) => console.error("could not finish the row", error)),
		);
	}

	/**
	 * At the row's deadline, end the commands it is running, through the daemon
	 * that runs them: closing it ends everything it started. From then the gate
	 * refuses every tool but `report`, so the row reports and ends as it would at
	 * its spending cap. A host that takes the row up again arms it again.
	 */
	#windDownAtDeadline() {
		clearTimeout(this.#windDown);
		const deadline = this.#deadline();
		if (deadline === undefined) return;
		this.#windDown = setTimeout(() => {
			// A row whose clock stands still is armed again when it goes on (`#keepClock`).
			if (this.#host.kv.get("result") || this.#host.kv.get("waitingSince") !== undefined) return;
			this.#host.kv.put("late", true);
			this.#over.abort(new Error("the row is out of time"));
			this.#daemon?.close();
			this.#daemon = undefined;
		}, Math.max(0, deadline - Date.now()));
	}

	/** Where the row is. Once it has ended, its branch is pushed and its sandbox stopped. */
	async result(): Promise<RowResult> {
		const { kv, pi } = this.#host;
		const done = kv.get<RowResult>("result");
		if (done) {
			await writeOwed(kv, this.#host.record);
			return done;
		}
		const row = this.row();
		if (!row) return NO_SUCH_ROW;
		// Pi has not been given the row: there is nothing to ask it, and nothing spent.
		const preparing = kv.get<string>("preparing");
		const waits = this.#host.turns?.waits();
		const waited = Math.round(this.#waited() / 1000);
		const waitedSeconds = waited > 0 ? { waitedSeconds: waited } : {};
		if (preparing !== undefined) return { status: "running", costUsd: 0, denials: 0, last: shownLine(waits ?? `prepare: ${preparing}`), ...waitedSeconds };
		if (this.#starting) return { status: "running", costUsd: 0, denials: 0 };
		const costUsd = await this.#cost();
		const denials = kv.get<number>("denials") ?? 0;
		if ((await pi.pending()).length > 0) {
			return { status: "running", costUsd, denials, last: waits === undefined ? lastToolCall(await pi.messages()) : shownLine(waits), ...waitedSeconds };
		}

		// The runner's poll and the row's own finish may both arrive here; the row is finished once.
		// A finish that threw kept nothing, so the next read tries it again.
		this.#finishing ??= this.#finish(row).catch((error) => {
			this.#finishing = undefined;
			throw error;
		});
		return this.#finishing;
	}

	/**
	 * Stop a row that has not ended, as its runner does when it stops waiting: the
	 * row ends `failed` with `reason`, `error_stopped: …`. Pi's run is aborted and
	 * the row finished as one that settled is, so what it committed is pushed, its
	 * cost kept and its sandbox stopped. A row stopped while it prepares ends at
	 * once. Answers where the row is; a row that has ended is left as it is.
	 */
	async stop(reason: string): Promise<RowResult> {
		const { kv, pi } = this.#host;
		const row = this.row();
		if (!row || kv.get("result") || kv.get("stopped") !== undefined) return this.result();
		const preparing = kv.get("preparing") !== undefined;
		// Pi has settled: the row is ending on its own, as it would have without the stop.
		if (!preparing && !this.#starting && (await pi.pending()).length === 0) return this.result();
		const stopped: RowResult = { status: "failed", reason: `error_stopped: ${reason}`.slice(0, 500), costUsd: 0, denials: 0 };
		kv.put("stopped", stopped.reason);
		this.#over.abort(new Error("the row was stopped"));
		// Pi has not been given the row: nothing is spent and nothing committed is the model's.
		if (preparing) return this.#end(stopped);
		// A start under way ends the row itself once its sandbox is up (`#begin`).
		if (this.#starting) return { status: "running", costUsd: 0, denials: 0 };
		// The abort returns once Pi's run has ended; the row then finishes as a settled one does (`#finishWhenSettled`).
		this.#host.keepAlive(
			pi.pi().then((harness) => harness.root(BACKGROUND_CONTEXT)).then((root) => root.abort(BACKGROUND_CONTEXT))
				.catch((error) => console.error("could not stop the row", error)),
		);
		return this.result();
	}

	/**
	 * What the row has said and done so far, for the runner's log, then, for a row
	 * that read the web, an entry `{"web": [...]}` with every address asked.
	 */
	async transcript(): Promise<unknown[]> {
		const asked = visits(this.#host.kv);
		return [...(await this.#host.pi.messages()), ...(asked.length ? [{ web: asked }] : [])];
	}

	async #finish(row: Row): Promise<RowResult> {
		const { kv, pi } = this.#host;
		const outcome = await pi.wait(OPERATION);
		// Pi knows no such operation: the brief never reached it, so there is nothing to push.
		if (outcome.reason === "not_found") {
			await this.#stop(); // before the record is read, which may fail
			return this.#end(interruptedStart(await this.#host.record.read()));
		}
		const report = kv.get("report");
		const pushed = await this.#push(row);
		// A row over its budget whose work is done (it reported, and its commits are where they belong)
		// ends done with `over_budget`, so its work is landed rather than thrown away.
		const over = kv.get("over") === true;
		// So does a row that ran past its `minutes` (`#windDownAtDeadline`), with `out_of_time`.
		const late = kv.get("late") === true;
		const result: RowResult = {
			...pushed,
			costUsd: await this.#cost(),
			denials: kv.get<number>("denials") ?? 0,
			report,
			...(kv.get("stopped") !== undefined
				? { status: "failed", reason: kv.get<string>("stopped") }
				: outcome.status !== "done"
				? {
					status: "failed",
					reason: over
						? "error_max_budget_usd"
						: late
						? "error_max_minutes"
						: outcome.reason === "model_error"
							? await modelFailureReason(await pi.pi())
							: outcome.reason ?? "the run ended unanswered",
				}
				: report === undefined
					? { status: "failed", reason: over ? "error_max_budget_usd" : late ? "error_max_minutes" : "no report in the required form" }
					: pushed.reason
						? { status: "failed" }
						: over
							? { status: "done", reason: "over_budget" }
							: late
								? { status: "done", reason: "out_of_time" }
								: { status: "done" }),
		};
		if (pushed.reason === undefined) return this.#end(result);
		// A row that failed for another reason too says both, that one first.
		const reason = result.reason === pushed.reason ? pushed.reason : `${result.reason}. ${pushed.reason}`;
		const { keeps } = this.#sandboxFor(row);
		if (keeps === undefined) return this.#end({ ...result, reason });
		// Before the sandbox is stopped: a host that starts again must not clear it away either.
		kv.put("kept", true);
		return this.#end({ ...result, reason: `${reason}. The row's work was left in ${keeps}` }, true);
	}

	/** Keep how the row ended, stop its sandbox, then write the record: stopping must not depend on the record. */
	async #end(result: RowResult, keep = false): Promise<RowResult> {
		// The first ending wins: a prepare cut off by a stop must not replace the stop's.
		const ended = this.#host.kv.get<RowResult>("result");
		if (ended) return ended;
		clearTimeout(this.#windDown);
		this.#over.abort(new Error("the row has ended"));
		keepResult(this.#host.kv, result);
		this.#host.kv.delete("preparing");
		await this.#stop(keep);
		await writeOwed(this.#host.kv, this.#host.record);
		return result;
	}

	async #stop(keep = false) {
		this.#daemon?.close();
		this.#daemon = undefined;
		const row = this.row();
		if (row) await this.#sandboxFor(row).stop(keep).catch((error) => console.error("could not stop the sandbox", error));
	}

	/** Pi's execution environment for the row's tools: pass it to Pi as `env: () => run.env()`. */
	async env() {
		const row = this.row();
		if (!row) throw new Error("the row has not started");
		await this.#ready(row, true);
		return this.#execEnv(row);
	}

	/** The connection to the sandbox's daemon, with the row's `env` under the sandbox's, made once. */
	#execEnv(row: Row) {
		this.#daemon ??= sandboxEnv(this.#sandboxFor(row), this.#host.id, row.env);
		return this.#daemon.env;
	}

	/**
	 * Push what the row committed: the sandbox allows a push only for this call. A
	 * `host` row's commits stay in its worktree, which is the runner's, unpushed.
	 * Nothing the sandbox prints or exits with says the push reached GitHub: the
	 * branch is pushed only when GitHub, asked by the host, holds the head there.
	 */
	async #push(row: Row): Promise<Pick<RowResult, "head" | "uncommitted" | "reason">> {
		const sandbox = this.#sandboxFor(row);
		try {
			await this.#ready(row);
			const uncommitted = (await sandbox.run(["git", "status", "--porcelain"], sandbox.workspace)).output.trim() !== "";
			const head = (await sandbox.run(["git", "rev-parse", "HEAD"], sandbox.workspace)).output.trim();
			if (!/^[0-9a-f]{40}$/.test(head)) {
				return { uncommitted, reason: `the row's head is not a commit: git rev-parse HEAD printed ${JSON.stringify(head.slice(0, 100))}` };
			}
			if (head.startsWith(row.base) || row.base.startsWith(head)) return { uncommitted };
			if (row.sandbox === "host") return { head, uncommitted };
			// A push that failed is tried again, unless GitHub refused it for good. One git
			// says it made, though GitHub does not hold it, went somewhere else: trying it
			// again would only send it there again.
			const { push, held, unasked } = await retrying(
				async () => {
					const push = await sandbox.push(row.branch, head).catch((error: unknown) => ({ exitCode: 1, output: String(error) }));
					try {
						return { push, held: await branchHead(this.#host.github, row.repository, row.branch), unasked: undefined };
					} catch (error) {
						return { push, held: undefined, unasked: `GitHub could not be asked for refs/heads/${row.branch}: ${error}` };
					}
				},
				({ push, held, unasked }) => held !== head && (push.exitCode === 0 ? unasked !== undefined : pushRefusal(push.output) === undefined),
			);
			if (held === head) return { head, uncommitted };
			const holds = unasked ?? (held ? `GitHub's refs/heads/${row.branch} is ${held}, not ${head}` : `GitHub has no refs/heads/${row.branch}`);
			const refused = pushRefusal(push.output);
			return {
				uncommitted,
				reason: push.exitCode === 0
					? `git push did not reach GitHub: ${holds}`
					: `git push failed${refused ? `: ${refused}` : ""}: ${push.output.slice(-300)} ${holds}`,
			};
		} catch (error) {
			return { reason: `could not push the row's branch: ${error}` };
		}
	}

	async #cost(): Promise<number> {
		const usage = await (await this.#host.pi.pi()).usage(BACKGROUND_CONTEXT);
		return Object.values(usage.models).reduce((sum, model) => sum + (model.cost?.total ?? 0), 0);
	}

	/**
	 * Refuse what the row may not do, and everything but `report` once it is over
	 * its budget or past its deadline. A helper's calls pass here too, and a
	 * helper has no `report`.
	 */
	async #gate(tool: string, args: Record<string, unknown>) {
		const { kv } = this.#host;
		const row = this.row();
		if (!row || tool === "report") return undefined;
		if ((await this.#cost()) > row.budgetUsd) {
			kv.put("over", true);
			return {
				block: "swarm: refused. This row has reached its spending cap, so no tool runs now but report. Stop and finish with what is done: call the report tool if you have one, and otherwise answer now.",
			};
		}
		if (Date.now() >= (this.#deadline() ?? Infinity)) {
			kv.put("late", true);
			return {
				block: `swarm: refused. This row is out of time: its ${row.minutes} minutes are up, so no tool runs now but report, and any command still running has been ended. Stop and report what is done and the command you were running: call the report tool if you have one, and otherwise answer now.`,
			};
		}
		const reason = refusal(row.guard, this.#sandboxFor(row).workspace, tool, args);
		if (reason) kv.put("denials", (kv.get<number>("denials") ?? 0) + 1);
		return reason ? { block: reason } : undefined;
	}

	#reportTool(): ToolRegistration<any> {
		return {
			name: "report",
			description: "Give the row's report. Call it once, as the last thing you do.",
			// Pi validates the arguments against the row's schema before this runs.
			parameters: this.row()?.reportSchema ?? { type: "object", additionalProperties: true },
			replay: "safe",
			execute: async (args) => {
				this.#host.kv.put("report", args);
				return { output: [{ type: "text", text: "Report recorded." }] };
			},
		} as ToolRegistration<any>;
	}
}
