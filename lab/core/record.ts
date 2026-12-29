import type { Entry, Kv, RowRecord } from "./host.ts";
import type { RowResult } from "./row.ts";

/** Keep how a row ended. The record is owed it until `writeOwed` has written it. */
export function keepResult(kv: Kv, result: RowResult): void {
	kv.put("result", result);
	kv.put("owed", new Date().toISOString());
}

/** Write an ended row to the record, if it is still owed. A failed write leaves it owed, for the next read. */
export async function writeOwed(kv: Kv, record: RowRecord): Promise<void> {
	const endedAt = kv.get<string>("owed");
	const result = kv.get<RowResult>("result");
	if (!endedAt || !result) return;
	try {
		await record.close(result, endedAt);
		kv.delete("owed");
	} catch (error) {
		console.error("could not record the row", error);
	}
}

/**
 * How a row ends whose host was reset before its brief reached Pi, so nothing
 * kept its start's error. The record may hold the one `start`'s caller saw.
 */
export function interruptedStart(entry: Entry | undefined): RowResult {
	return {
		status: "failed",
		reason: entry?.reason ?? "error_start_interrupted: the row's start was interrupted before its brief reached Pi",
		costUsd: 0,
		denials: 0,
	};
}
