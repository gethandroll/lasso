import { configure, defineExtension, defineTool, type ModelRef } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { Row } from "./row.ts";

/** The helper's model, as a row names one: each host maps it as it maps the row's (`Host.model`). */
export const HELPER_MODEL = "anthropic/claude-haiku-5-5";
/** The only tools a helper has: it reads, and changes nothing. */
export const HELPER_TOOLS = ["read", "search", "find"];
/** Tool rounds a helper takes at most, which also bounds what it spends past the row's cap. */
export const HELPER_TURNS = 20;
/** Characters of the helper's answer the row is given. */
const ANSWER_LIMIT = 20_000;

/** The helper's own instructions, in place of the row's. */
export const HELPER_INSTRUCTIONS =
	"You are a read-only helper in a row's workspace. You can read files and search them with the search and find tools, and nothing else. " +
	"Answer the task you are given with what you found, naming the files and lines it rests on. Change nothing. Keep the answer short.";

/**
 * Why `row` cannot be served, as `unservable` says of the row's model and, when
 * the row's tools name `helper`, of the helper's: an adapter refuses at the
 * row's start a helper it could not run.
 */
export function unservableWithHelper(row: Row, unservable: (row: Row) => string | undefined): string | undefined {
	return unservable(row) ?? (Array.isArray(row.tools) && row.tools.includes("helper") ? unservable({ ...row, model: HELPER_MODEL }) : undefined);
}

/**
 * `helper {task}`: one child conversation owned by the call, as Pi Durable's
 * subagent tool is, on `model()` (the host's mapping of `HELPER_MODEL` for the
 * row), with its own instructions, low effort, at most `HELPER_TURNS` rounds and
 * only `HELPER_TOOLS`. A child is a copy of the row's agent, extensions
 * included, so the row's guard, budget gate and path rules run on its calls, and
 * its spending is in the session's usage, which the row's cost is.
 */
export function helper(model: () => ModelRef) {
	const tool = defineTool({
		name: "helper",
		description:
			"Hand a reading question to a cheaper, read-only helper in your workspace and get its answer back. It can read, search and find, nothing else, " +
			"and it knows only what the task says: name the question, where to look and the form of answer you want. Worth it when the answer is short and the reading is long.",
		parameters: obj({ task: str({ description: "The question, with everything the helper needs to answer it." }) }),
		// A rerun after a crash finds the same child and the same submission.
		replay: "safe",
		execute: async ({ task }, api, context) => {
			const tools = api.registry.tools().map((entry) => entry.tool).filter((tool) => HELPER_TOOLS.includes(tool.name));
			const child = await api.commit(async (tx) => {
				const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
				if (existing !== undefined) return existing.id;
				const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
				await configure(tx, created.id, {
					model: model(),
					thinkingLevel: "low",
					tools,
					modelTools: null,
					instructions: HELPER_INSTRUCTIONS,
					maxTurns: HELPER_TURNS,
				});
				return created.id;
			}, context);
			await api.details({ conversationId: child }, context);
			const conversation = await api.conversation(child, context);
			if (!conversation) throw new Error("the helper's conversation is gone");
			const submission = await conversation.submit({ type: "input", content: task, requestId: `helper:${api.taskId}` }, context);
			const settled = await submission.wait(context);
			if (settled.status !== "done" || settled.type !== "input") {
				throw new Error(`the helper ended without an answer: ${"reason" in settled && settled.reason ? settled.reason : settled.status}`);
			}
			const answer = await api.commit((tx) => tx.entry(settled.answer), context);
			const text = (answer?.model ?? [])
				.flatMap((message) => (message.role === "assistant" ? message.content : []))
				.flatMap((part) => (part.type === "text" ? [part.text] : []))
				.join("")
				.trim();
			if (!text) throw new Error("the helper ended with an empty answer");
			const shown = text.length > ANSWER_LIMIT ? `${text.slice(0, ANSWER_LIMIT)}\n\n(The helper's answer was cut here.)` : text;
			return { output: [{ type: "text", text: shown }] };
		},
	});
	return defineExtension({ name: "helper", tools: [tool] });
}
