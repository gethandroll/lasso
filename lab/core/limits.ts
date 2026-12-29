import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type EntryRecord, type Harness, LiveDoc } from "@earendil-works/pi-durable";

/** Most of a model's error message a row's reason carries, in characters. */
const SHOWN = 200;

/**
 * The reason of a row a failed model call ended. A refused compaction call leaves
 * no error in the transcript, only in Pi's account of the failed run.
 */
export async function modelFailureReason(pi: Harness): Promise<string> {
	const root = await pi.root(BACKGROUND_CONTEXT);
	const error = lastModelError((await root.context(BACKGROUND_CONTEXT)).entries);
	return modelErrorReason(error ?? (await pi.snapshot(LiveDoc, root.id, BACKGROUND_CONTEXT))?.runFailure?.detail);
}

/**
 * The error the row's last model call gave, from its transcript. Only the last
 * assistant message counts: an earlier error that a retry got past did not end the row.
 */
export function lastModelError(entries: readonly Pick<EntryRecord, "model">[]): string | undefined {
	const last = entries.flatMap((entry) => entry.model ?? []).findLast((message) => message.role === "assistant");
	return last?.stopReason === "error" ? last.errorMessage : undefined;
}

/** A code the runner matches on, then the message. */
export function modelErrorReason(message = "the transcript holds no error message"): string {
	return `${code(message)}: ${message.slice(0, SHOWN)}`;
}

function code(message: string) {
	// The gateway's spend limit is a 429 too, so it is looked for first.
	if (message.includes("Spend limit exceeded")) return "error_gateway_budget";
	// A status leads the message, or follows what Pi puts before a compaction's error.
	if (/(^|failed: )(429|529)\b|rate limit|rate_limit_error|overloaded_error/i.test(message)) return "error_rate_limit";
	if (/credit balance is too low|billing/i.test(message)) return "error_credit";
	return "model_error";
}
