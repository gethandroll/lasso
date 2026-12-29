import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { describe, expect, it } from "vitest";
// @ts-expect-error Vite reads the file as text.
import migration from "../migrations/0001_rows.sql?raw";
import { d1Sql } from "../adapters/cloudflare/serves.ts";
import { sqlRecord } from "../core/rows.ts";
import { modelFailureReason } from "../core/limits.ts";
import { interruptedStart, keepResult, writeOwed } from "../core/record.ts";
import type { RowResult } from "../core/row.ts";

const SPEND_LIMIT = "429 Spend limit exceeded: rule 'b0478022' (cost limit 0.0001 per 2592000s, sliding) for anthropic anthropic/claude-haiku-5.5";

/** Stands in for D1 with SQLite in memory, holding one running row. `down` makes every statement fail. */
function record() {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(migration);
	sqlite.prepare("INSERT INTO rows (id, wave, repository, branch, base, model, status, budget_usd, started_at) VALUES ('r', 'w', 'o/n', 'b', 'abc', 'anthropic/m', 'running', 1, '2026-12-07T00:00:00Z')").run();
	const state = { down: false };
	const up = () => {
		if (state.down) throw new Error("D1 is unreachable");
	};
	const db = {
		prepare: (sql: string) => ({
			bind: (...values: (string | number | null)[]) => ({
				run: async () => (up(), { meta: sqlite.prepare(sql).run(...values) }),
				all: async () => (up(), { results: sqlite.prepare(sql).all(...values) }),
			}),
		}),
	};
	const row = () => sqlite.prepare("SELECT status, reason, cost_usd, report, ended_at FROM rows WHERE id = 'r'").get() as Record<string, unknown>;
	return { record: sqlRecord(d1Sql(db as unknown as D1Database), "r"), state, row, sqlite };
}

/** Stands in for the object's synchronous key-value storage. */
function storage() {
	const values = new Map<string, unknown>();
	return {
		get: <T>(key: string) => values.get(key) as T | undefined,
		put: (key: string, value: unknown) => void values.set(key, value),
		delete: (key: string) => values.delete(key),
	};
}

describe("a row whose start was interrupted", () => {
	it("says so, never not_found", async () => {
		const { record: kept } = record();
		expect(interruptedStart(await kept.read())).toEqual({ status: "failed", reason: expect.stringMatching(/^error_start_interrupted: /), costUsd: 0, denials: 0 });
	});
	it("keeps the start error the record already holds", async () => {
		const { record: kept, sqlite } = record();
		sqlite.prepare("UPDATE rows SET status = 'failed', reason = 'Error: Durable Object reset' WHERE id = 'r'").run();
		expect(interruptedStart(await kept.read()).reason).toBe("Error: Durable Object reset");
	});
	it("is not decided while the record cannot be read", async () => {
		const { record: kept, state } = record();
		state.down = true;
		await expect(kept.read()).rejects.toThrow("unreachable");
	});
});

describe("a refused compaction call", () => {
	it("still names the gateway's limit, though the transcript holds no error", async () => {
		const faux = fauxProvider({ models: [{ id: "m", contextWindow: 2000, maxTokens: 100 }] });
		const models = createModels();
		models.setProvider(faux.provider);
		const pi = await Harness.open(
			new MemoryStorage(),
			{ models, registry: createRegistry(), settings: { retry: { enabled: false }, compaction: { reserveTokens: 500, keepRecentTokens: 100, backgroundTokens: 0 } } },
			context,
		);
		const root = await pi.root(context, { agent: { model: { provider: faux.provider.id, modelId: "m" } } });
		faux.setResponses([
			fauxAssistantMessage("answered ".repeat(200)),
			// The second input does not fit, so Pi first asks the model for a summary.
			fauxAssistantMessage("", { stopReason: "error", errorMessage: SPEND_LIMIT }),
		]);
		const ask = async (text: string) => (await root.submit({ type: "input", content: text }, context)).wait(context);
		expect((await ask("build it ".repeat(300))).status).toBe("done");
		expect(await ask("go on ".repeat(600))).toMatchObject({ status: "unanswered", reason: "model_error" });
		expect(faux.state.callCount).toBe(2);
		expect(await modelFailureReason(pi)).toMatch(/^error_gateway_budget: Compaction failed: .*429 Spend limit exceeded/);
		await pi.close(context);
	});
});

describe("the record of an ended row", () => {
	const result: RowResult = { status: "failed", reason: "error_credit: 400", report: { done: false }, costUsd: 0.5, denials: 0 };

	it("is written once", async () => {
		const { record: kept, row, sqlite } = record();
		const kv = storage();
		keepResult(kv, result);
		await writeOwed(kv, kept);
		expect(row()).toMatchObject({ status: "failed", reason: "error_credit: 400", cost_usd: 0.5, report: '{"done":false}' });
		sqlite.prepare("UPDATE rows SET reason = 'corrected by hand' WHERE id = 'r'").run();
		await writeOwed(kv, kept);
		expect(row().reason).toBe("corrected by hand");
	});
	it("stays running while D1 is unreachable, and the next read writes it with the time the row ended", async () => {
		const { record: kept, state, row } = record();
		const kv = storage();
		keepResult(kv, result);
		const endedAt = kv.get<string>("owed");
		state.down = true;
		await writeOwed(kv, kept);
		await writeOwed(kv, kept);
		expect(row()).toMatchObject({ status: "running", reason: null, ended_at: null });
		state.down = false;
		await writeOwed(kv, kept);
		expect(row()).toMatchObject({ status: "failed", reason: "error_credit: 400", ended_at: endedAt });
	});
});
