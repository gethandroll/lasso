import type { AgentChange, EntryRecord, Harness } from "@earendil-works/pi-durable";
import type { Spend } from "./caps.ts";
import type { GitHub } from "./git.ts";
import type { Row, RowResult } from "./row.ts";
import type { PageGet } from "./web.ts";

/**
 * The row's own small values, synchronous: `row`, `report`, `over`, `denials`,
 * `result`, `owed`, `kept`, and the `web` tool's counts and log. Each value is JSON or a structured clone of JSON.
 */
export interface Kv {
	get<T = unknown>(key: string): T | undefined;
	put<T>(key: string, value: T): void;
	delete(key: string): boolean;
}

/** How Pi ended one operation. */
export type Outcome = { readonly status: "done" | "unanswered"; readonly reason?: string };

/**
 * What the core asks of Pi: six methods of the Agents SDK's `PiHarness`, which
 * it has as they are. `durablePi` (`pi.ts`) gives them over a pi-durable
 * `Harness` a host opens itself. Pi is opened with `RowRun`'s `registry` and
 * `env`.
 */
export interface Pi {
	/** Create the root session with `agent`, unless it exists. */
	root(options: { agent: AgentChange }): Promise<unknown>;
	/** Submit `input` to the root session under `operationId`, once. */
	submit(input: string, options: { operationId: string }): Promise<unknown>;
	/** How the operation ended, once it has; `unanswered` with reason `not_found` when Pi never had it. */
	wait(operationId: string): Promise<Outcome>;
	/** Submissions Pi has not settled yet. */
	pending(): Promise<readonly unknown[]>;
	/** The root session's transcript. */
	messages(): Promise<EntryRecord[]>;
	/** Pi itself, for its usage and its account of a failed run. */
	pi(): Promise<Harness>;
}

/** The row's entry in the record of rows, as far as the core reads it. */
export type Entry = { readonly status: RowResult["status"] | string; readonly reason: string | null };

/**
 * The record of every row an adapter serves (SQL on both today), with this row's
 * entry in it, and the spend the caps are checked against. A running row counts
 * for its whole budget, an ended one for what it cost.
 */
export interface RowRecord {
	/** This row's entry, or undefined when it was never started. */
	read(): Promise<Entry | undefined>;
	/**
	 * Enter this row as `running`, with its budget, at `startedAt` (an ISO time).
	 * Throws when the entry exists, so of two starts at once only one opens it.
	 */
	open(row: Row, startedAt: string): Promise<void>;
	/** Write how this row ended: status, reason, cost, denials, head and report, at `endedAt`. */
	close(result: RowResult, endedAt: string): Promise<void>;
	/** What the rows of one UTC month (`2026-12`, by their start) or of one wave have spent and hold. */
	spend(of: { readonly month: string } | { readonly wave: string }): Promise<Spend>;
}

/**
 * What a row needs of the process that runs it, besides its sandbox: one per
 * row. For a row to be taken up again by a new process, `kv` and Pi's own
 * storage must outlive the process, and the new process makes a `RowRun` for
 * every row whose `kv` holds a `row` and no `result`.
 */
export interface Host {
	/** The row's id, as its route names it: `POST /rows/<id>`. */
	readonly id: string;
	readonly kv: Kv;
	readonly pi: Pi;
	/** The model a row's calls go to: a provider and id on the `Models` Pi was opened with. */
	model(row: Row): { readonly provider: string; readonly modelId: string };
	/** The row's entry, read when a start was interrupted and written when the row ends. */
	readonly record: RowRecord;
	/**
	 * The turns the row's heavy commands take with other rows', where rows share
	 * one machine. Left out where each has its own.
	 */
	readonly turns?: {
		/** Resolves when `command` may run, to the call that ends its turn. */
		take(command: string, signal?: AbortSignal): Promise<() => void>;
		/** What the row's command waits for, or undefined when none waits. */
		waits(): string | undefined;
	};
	/** Keep `work` going after the request that started it has been answered. */
	keepAlive(work: Promise<unknown>): void;
	/**
	 * GitHub's REST API, asked with the token the adapter holds, outside the
	 * sandbox: after a push the lab asks it what the row's branch is. A `host`
	 * row is not pushed, so its host need never answer.
	 */
	readonly github: GitHub;
	/** One GET of a public page for the row's `web` tool, made outside the sandbox. */
	readonly page: PageGet;
}
