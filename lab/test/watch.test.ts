import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { lastToolCall } from "../core/watch.ts";

type Entry = Pick<EntryRecord, "model">;

const asked: Entry = { model: [{ role: "user", content: "build it", timestamp: 1 }] };
const answered = (...content: unknown[]) => ({ model: [{ role: "assistant", content }] }) as unknown as Entry;
const call = (name: string, args: Record<string, unknown>) => ({ type: "toolCall", id: name, name, arguments: args });
const returned = { model: [{ role: "toolResult", toolCallId: "bash", toolName: "bash", content: [], isError: false, timestamp: 2 }] } as unknown as Entry;

const transcript: Entry[] = [
	asked,
	answered(call("read", { path: "src/core/cron.ts" })),
	returned,
	answered({ type: "text", text: "Now the test." }, call("edit", { path: "src/core/cron.ts", edits: [] }), call("bash", { command: "pnpm test test/core/cron.test.ts", timeout: 60 })),
	returned,
	{},
	answered({ type: "text", text: "Looking at the output." }),
];

describe("a running row's last tool call", () => {
	it("is the name and first argument of the last one in the transcript", () => {
		expect(lastToolCall(transcript)).toBe("bash pnpm test test/core/cron.test.ts");
		expect(lastToolCall(transcript.slice(0, 2))).toBe("read src/core/cron.ts");
	});
	it("is absent before the row's first tool call", () => {
		expect(lastToolCall([])).toBeUndefined();
		expect(lastToolCall([asked])).toBeUndefined();
	});
	it("is cut to 200 characters", () => {
		const shown = lastToolCall([answered(call("bash", { command: `echo ${"a".repeat(500)}` }))]);
		expect(shown).toBe(`bash echo ${"a".repeat(190)}`);
		expect(shown).toHaveLength(200);
	});
	it("does not cut through a character", () => {
		const shown = lastToolCall([answered(call("bash", { command: "😀".repeat(300) }))])!;
		expect(Array.from(shown)).toHaveLength(200);
		expect(shown).toBe(`bash ${"😀".repeat(195)}`);
	});
	it("is one line, whatever the argument holds", () => {
		expect(lastToolCall([answered(call("bash", { command: "cd lab &&\n\tpnpm test" }))])).toBe("bash cd lab && pnpm test");
		expect(lastToolCall([answered(call("report", { checks: ["a"] }))])).toBe('report ["a"]');
		expect(lastToolCall([answered(call("report", {}))])).toBe("report");
	});
});
