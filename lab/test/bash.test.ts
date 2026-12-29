import { tmpdir } from "node:os";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { describe, expect, it } from "vitest";
import { exitLine, exitLines } from "../core/bash.ts";
import { lastToolCall } from "../core/watch.ts";

/**
 * Run `commands` as a model's bash calls in a real Pi harness, as the Lab sets it
 * up, with the commands on this machine. Returns what the model got back, and
 * what the transcript showed as the last tool call while each command ran.
 */
async function runBash(commands: string[]) {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	faux.setResponses([...commands.map((command) => fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" })), fauxAssistantMessage("done")]);
	const registry = createRegistry();
	registry.install(createCodingTools());
	registry.install(exitLines((_command, _signal, work) => work()));
	const seen: (string | undefined)[] = [];
	class Watched extends NodeExecutionEnv {
		override async exec(...args: Parameters<NodeExecutionEnv["exec"]>) {
			seen.push(lastToolCall((await root.context(BACKGROUND_CONTEXT)).entries));
			return super.exec(...args);
		}
	}
	const env = new Watched({ cwd: tmpdir() });
	const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => env }, BACKGROUND_CONTEXT);
	const { provider, id } = faux.getModel();
	const root = await harness.root(BACKGROUND_CONTEXT, {
		agent: { model: { provider, modelId: id }, tools: registry.snapshot().tools().map((entry) => entry.tool) },
	});
	await (await root.submit({ type: "input", content: "go" }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
	const results = (await root.context(BACKGROUND_CONTEXT)).entries
		.flatMap((entry) => entry.model ?? [])
		.flatMap((message) => (message.role === "toolResult" ? [message.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n")] : []));
	await harness.close(BACKGROUND_CONTEXT);
	return { results, seen };
}

describe("a command's result", () => {
	it("reads as `exit 0, 1.2 s`", () => {
		expect(exitLine(0, 1234)).toBe("exit 0, 1.2 s");
		expect(exitLine(1, 300)).toBe("exit 1, 0.3 s");
	});
	it("tells the model the exit code and the time taken, also on a failure", async () => {
		const { results, seen } = await runBash(["echo hello", "exit 1"]);
		expect(results).toHaveLength(2);
		expect(results[0]).toContain("hello");
		expect(results[0]).toMatch(/exit 0, \d+\.\d s/);
		expect(results[1]).toMatch(/exit 1, \d+\.\d s/);
		// The call is in the transcript while its command runs, which is when a row is watched.
		expect(seen).toEqual(["bash echo hello", "bash exit 1"]);
	});
	it("reports a pipeline's failure when any command in it fails", async () => {
		const { results } = await runBash(["false | cat", "echo hello | cat"]);
		expect(results[0]).toMatch(/exit 1, \d+\.\d s/);
		expect(results[1]).toMatch(/exit 0, \d+\.\d s/);
	});
});
