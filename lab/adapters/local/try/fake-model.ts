/**
 * A model that does what the brief says: the brief is a JSON list of
 * `[tool, arguments]`, and each turn makes the next of them. It counts the
 * results in the transcript, so a second process answers as the first would.
 */
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { LabModel } from "../lab.ts";

type Message = { readonly role: string; readonly content: string | readonly { readonly type: string; readonly text?: string }[] };

export function fakeModel(onCall: (id: string) => void = () => {}): LabModel {
	return {
		unservable: () => undefined,
		of: () => ({ provider: "faux", modelId: "fake" }),
		models: (id) => {
			const faux = fauxProvider({ provider: "faux", models: [{ id: "fake", cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 } }] });
			faux.setResponses(Array.from({ length: 50 }, () => (request: { messages: readonly unknown[] }) => {
				onCall(id);
				const messages = request.messages as readonly Message[];
				const brief = messages.find((message) => message.role === "user")!.content;
				const calls = JSON.parse(typeof brief === "string" ? brief : brief.map((part) => part.text ?? "").join("")) as [string, Record<string, string | boolean>][];
				// A call named `together` has a list of calls to make in one round.
				let done = messages.filter((message) => message.role === "toolResult").length;
				for (const next of calls) {
					const round = next[0] === "together" ? (next[1].calls as unknown as typeof calls) : [next];
					if (done === 0) return fauxAssistantMessage(round.map(([name, args]) => fauxToolCall(name, args)), { stopReason: "toolUse" });
					done -= round.length;
				}
				return fauxAssistantMessage("done");
			}));
			const models = createModels();
			models.setProvider(faux.provider);
			return models;
		},
	};
}
