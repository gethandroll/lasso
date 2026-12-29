import { describe, expect, it } from "vitest";
import { lastModelError, modelErrorReason } from "../core/limits.ts";
import type { RowResult } from "../core/row.ts";
import { keepingStartFailure } from "../core/start.ts";

// Seen on the deployed lab on 2026-12-07.
const SPEND_LIMIT = "429 Spend limit exceeded: rule 'b0478022' (cost limit 0.0001 per 2592000s, sliding) for anthropic anthropic/claude-haiku-5.5";
// Anthropic's documented error texts.
const RATE_LIMIT = `429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your organization's rate limit"}}`;
const NO_CREDIT = `400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}`;

describe("modelErrorReason", () => {
	it("maps the gateway's `429 Spend limit exceeded: rule ...` to error_gateway_budget", () => {
		expect(modelErrorReason(SPEND_LIMIT)).toBe(`error_gateway_budget: ${SPEND_LIMIT}`);
	});
	it("maps a rate-limit answer to error_rate_limit", () => {
		expect(modelErrorReason(RATE_LIMIT)).toBe(`error_rate_limit: ${RATE_LIMIT}`);
	});
	it("maps a bare 429, an overload and a mid-stream rate limit to error_rate_limit", () => {
		for (const message of [
			"429 Too Many Requests",
			"529 Overloaded",
			"Compaction failed: Summarization failed: 429 Too Many Requests",
			`{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`,
			`{"type":"error","error":{"type":"rate_limit_error","message":"Slow down"}}`,
		]) {
			expect(modelErrorReason(message)).toMatch(/^error_rate_limit: /);
		}
	});
	it("maps a credit-exhausted answer to error_credit, with the message cut to 200 characters", () => {
		expect(modelErrorReason(NO_CREDIT)).toBe(`error_credit: ${NO_CREDIT.slice(0, 200)}`);
	});
	it("maps an error that names billing to error_credit", () => {
		expect(modelErrorReason(`403 {"type":"error","error":{"type":"billing_error","message":"Payment is required"}}`)).toMatch(/^error_credit: /);
	});
	it("keeps an unknown error as `model_error: ` and its text", () => {
		expect(modelErrorReason("500 Internal server error")).toBe("model_error: 500 Internal server error");
		expect(modelErrorReason("x".repeat(300))).toBe(`model_error: ${"x".repeat(200)}`);
	});
	it("does not read a number inside a message as a status", () => {
		expect(modelErrorReason("400 prompt is too long: 429 tokens over")).toMatch(/^model_error: /);
	});
	it("says so when the transcript holds no error", () => {
		expect(modelErrorReason(undefined)).toBe("model_error: the transcript holds no error message");
	});
});

describe("lastModelError", () => {
	const user = { model: [{ role: "user" as const, content: "build it", timestamp: 0 }] };
	const assistant = (stopReason: "stop" | "toolUse" | "error", errorMessage?: string) => ({
		model: [{
			role: "assistant" as const, content: [], api: "anthropic-messages" as const, provider: "cloudflare-ai-gateway", model: "claude-haiku-5-5",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason, errorMessage, timestamp: 0,
		}],
	});

	it("is the error of the last model call", () => {
		expect(lastModelError([user, assistant("error", RATE_LIMIT), assistant("error", SPEND_LIMIT), {}])).toBe(SPEND_LIMIT);
	});
	it("is not an earlier error a retry got past", () => {
		expect(lastModelError([user, assistant("error", RATE_LIMIT), assistant("toolUse")])).toBeUndefined();
	});
});

describe("a row whose start fails", () => {
	const clone = "git clone failed: remote: Repository not found.";

	it("keeps the start's own error as its reason, and passes the error on", async () => {
		const kept: RowResult[] = [];
		const error = new Error(clone);
		await expect(keepingStartFailure(async () => { throw error; }, async (failed) => { kept.push(failed); })).rejects.toBe(error);
		expect(kept).toEqual([{ status: "failed", reason: `Error: ${clone}`, costUsd: 0, denials: 0 }]);
	});
	it("cuts a long error to 500 characters", async () => {
		const kept: RowResult[] = [];
		await expect(keepingStartFailure(async () => { throw "y".repeat(600); }, async (failed) => { kept.push(failed); })).rejects.toBeDefined();
		expect(kept[0]?.reason).toBe("y".repeat(500));
	});
	it("keeps nothing when the start succeeds", async () => {
		const kept: RowResult[] = [];
		await keepingStartFailure(async () => {}, async (failed) => { kept.push(failed); });
		expect(kept).toEqual([]);
	});
});
