import type { EntryRecord } from "@earendil-works/pi-durable";

/** Most of a tool call a running row's result shows, in characters. */
const SHOWN = 200;

/**
 * The row's last tool call, from its transcript, as one line: the tool's name and
 * its first argument, such as `bash pnpm test test/core/cron.test.ts`.
 */
export function lastToolCall(entries: readonly Pick<EntryRecord, "model">[]): string | undefined {
	const call = entries
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "assistant" ? message.content : []))
		.findLast((content) => content.type === "toolCall");
	if (!call) return undefined;
	const [first = ""] = Object.values(call.arguments);
	return shownLine(`${call.name} ${typeof first === "string" ? first : JSON.stringify(first)}`);
}

/** `text` on one line, at most 200 characters, as a running row's `last` shows it. */
export function shownLine(text: string): string {
	// Cut between characters, never through one.
	return Array.from(text.replace(/\s+/g, " ").trim()).slice(0, SHOWN).join("");
}
