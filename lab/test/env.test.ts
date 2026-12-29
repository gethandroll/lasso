import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { describe, expect, it, vi } from "vitest";
import { TOOL_ENV } from "../adapters/cloudflare/container.ts";
import { envRefusal, sandboxEnv } from "../core/env.ts";
import type { Sandbox } from "../core/sandbox.ts";

/** The environment Pi asks a container's daemon to run a row's command with. */
async function commandEnv(rowEnv?: Record<string, string>) {
	const { env } = sandboxEnv({ workspace: "/workspace", env: TOOL_ENV } as unknown as Sandbox, "row", rowEnv);
	// The daemon's end of the connection: no sandbox is started.
	const request = vi.spyOn(env.connection, "request").mockRejectedValue(new Error("no daemon"));
	await env.exec("true", {}, BACKGROUND_CONTEXT);
	return (request.mock.calls[0][1] as { env: Record<string, string> }).env;
}

describe("a row's env", () => {
	it("reaches the command environment, beside the sandbox's own", async () => {
		expect(await commandEnv({ SETUP_SECRET: "local-only" })).toEqual({ ...TOOL_ENV, SETUP_SECRET: "local-only" });
		expect(await commandEnv()).toEqual(TOOL_ENV);
	});
	it("is under the sandbox's own names", async () => {
		expect((await commandEnv({ CI: "0" })).CI).toBe(TOOL_ENV.CI);
	});
	it("is refused when it sets PATH, HOME or a name the sandbox sets", () => {
		for (const name of ["PATH", "HOME", ...Object.keys(TOOL_ENV)]) {
			expect(envRefusal({ [name]: "x" }, TOOL_ENV)).toBe(`env may not set ${name}`);
		}
	});
	it("is refused when a name would set another", () => {
		for (const name of ["PATH=/tmp", "", "A B", "1A"]) expect(envRefusal({ [name]: "x" }, TOOL_ENV)).toMatch(/not a variable's name/);
	});
	it("is refused when it is not a map of strings", () => {
		for (const env of [null, "A=1", ["a"], { A: 1 }, { A: null }, { A: { B: "c" } }]) {
			expect(envRefusal(env, TOOL_ENV), JSON.stringify(env)).toBe("env must be a map of names to strings");
		}
	});
	it("is accepted when absent, empty or a map of strings", () => {
		expect(envRefusal(undefined, TOOL_ENV)).toBeUndefined();
		expect(envRefusal({}, TOOL_ENV)).toBeUndefined();
		expect(envRefusal({ SETUP_SECRET: "x", _a1: "" }, TOOL_ENV)).toBeUndefined();
	});
});
