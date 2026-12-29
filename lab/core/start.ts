import { monthOf, overCap } from "./caps.ts";
import { envRefusal } from "./env.ts";
import type { RowRecord } from "./host.ts";
import { hostsProblem, placementProblem, type Row, type RowResult, shapeProblem } from "./row.ts";

/** How a start was answered, as the lab's API answers `POST /rows/<id>`: its HTTP status and body. */
export type Started = {
	readonly code: 202 | 400 | 402 | 429;
	readonly body: { readonly status: string; readonly reason?: string };
};

/**
 * What the rules at a row's start need, which the routes (`routes.ts`) apply to
 * `POST /rows/<id>` before the row's run is touched.
 */
export interface Door {
	/** Row `<id>`'s entry in the record, and the spend the caps are checked against. */
	readonly record: RowRecord;
	/** The cap on what a month's rows may spend together, in US dollars. */
	readonly monthCapUsd: number;
	/** The names every sandbox of this adapter sets for its commands (its `Sandbox.env`), which a row's `env` may not set. */
	readonly sandboxEnv: Readonly<Record<string, string>>;
	/** Why this adapter cannot serve the row (`error_adapter: …`, `error_model: …`), or undefined when it can. */
	unservable(row: Row): string | undefined;
	/**
	 * What the row waits for when the adapter runs as many as it may at once, or
	 * undefined when it may start. Left out where there is no such limit. It must
	 * answer from what `record.open` writes with no wait between them, or two
	 * starts could both fit.
	 */
	full?(): string | undefined;
	/** Start the row's run: `RowRun.start`, wherever the adapter holds it. */
	begin(row: Row): Promise<void>;
}

/**
 * Start row `<id>`, unless it may not start. A row the record already knows is
 * answered with its status, and nothing is written or begun. A row that may
 * start, but not yet because the adapter is full, is answered 429 `waiting`
 * and nothing is written: its runner sends it again. Otherwise the row
 * is opened in the record and begun. If beginning it throws, the record is
 * closed as failed with the error, which is then passed on: this call opened
 * the entry, so no other start can be holding it.
 */
export async function startRow(row: Row, door: Door): Promise<Started> {
	const { record } = door;
	const known = await record.read();
	if (known) return { code: 202, body: { status: known.status } };
	const unserved = door.unservable(row);
	if (unserved) return { code: 400, body: { status: "failed", reason: unserved } };
	const malformed = shapeProblem(row) ?? placementProblem(row) ?? hostsProblem(row);
	if (malformed) return { code: 400, body: { status: "failed", reason: `error_row: ${malformed}` } };
	const badEnv = envRefusal(row.env, door.sandboxEnv);
	if (badEnv) return { code: 400, body: { status: "failed", reason: `error_env: ${badEnv}` } };
	const now = new Date();
	// A row on a Claude plan spends none of the credit the caps keep: its budget stops it, and holds nothing.
	if (row.credentials === "gateway") {
		const capped = overCap(
			row.budgetUsd,
			await record.spend({ month: monthOf(now) }),
			door.monthCapUsd,
			row.waveBudgetUsd === undefined ? undefined : await record.spend({ wave: row.wave }),
			row.waveBudgetUsd,
		);
		if (capped) return { code: 402, body: { status: "failed", reason: capped } };
	}
	// Nothing is awaited between the look and the write, so no other start comes between them.
	const waits = door.full?.();
	if (waits !== undefined) return { code: 429, body: { status: "waiting", reason: waits } };
	await record.open(row, now.toISOString());
	try {
		await door.begin(row);
	} catch (error) {
		// The caller is owed the start's error, not this one. The row's next read writes the record.
		await record.close(startFailure(error), new Date().toISOString())
			.catch((unrecorded) => console.error("could not record the failed start", unrecorded));
		throw error;
	}
	return { code: 202, body: { status: "running" } };
}

/** How a row ends whose start threw `error`, as its record and every later look at it say. */
const startFailure = (error: unknown): RowResult => ({ status: "failed", reason: String(error).slice(0, 500), costUsd: 0, denials: 0 });

/**
 * Run a row's start. A failure is kept as the row's result before it is passed on:
 * no brief was submitted, so asking Pi how the row ended would only say `not_found`.
 */
export async function keepingStartFailure(start: () => Promise<void>, keep: (failed: RowResult) => Promise<void>): Promise<void> {
	try {
		await start();
	} catch (error) {
		await keep(startFailure(error));
		throw error;
	}
}
