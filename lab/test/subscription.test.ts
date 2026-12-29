/**
 * A Claude plan through Claude Code on a machine of your own (`adapters/local/subscription.ts`):
 * what the host adds around `pi-claude-bridge`, since Claude Code runs on the host.
 * Rows run on it end to end in `local-host.test.ts`, with a stand-in for Claude Code.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { describe, expect, it, vi } from "vitest";
import { byCredentials, claudeBridge, claudeCodeEnv, planRefusal, PROVIDER, SWITCHES, whileLive } from "../adapters/local/subscription.ts";
import type { Row } from "../core/row.ts";

const row = (change: Partial<Row>) => ({ credentials: "subscription", model: "anthropic/claude-sonnet-5-5", brief: "Write the file.", ...change }) as Row;

/** What Claude Code is given of a host's environment: its sign-in is found from these; none is a credential. */
const STARTS ={ PATH: "/usr/bin:/bin", HOME: "/Users/someone", USER: "someone", LOGNAME: "someone", SHELL: "/bin/zsh", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", TMPDIR: "/var/folders/x/T/", TERM: "dumb" };

/** A key, a token, another provider, a proxy, another way in and a name nobody has heard of: none reaches Claude Code. */
const KEPT_OUT ={
	ANTHROPIC_API_KEY: "sk-ant-api03-made-up", ANTHROPIC_AUTH_TOKEN: "made-up-auth", CLAUDE_CODE_OAUTH_TOKEN: "made-up-oauth",
	CLAUDE_CODE_USE_BEDROCK: "1", AWS_BEARER_TOKEN_BEDROCK: "made-up-bedrock", HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", ALL_PROXY: "socks5://127.0.0.1:9",
	NODE_EXTRA_CA_CERTS: "/tmp/made-up.pem", CLAUDE_CODE_HOST_AUTH_ENV_VAR: "MADE_UP_AUTH", CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1", CLAUDE_CODE_HOST_CREDS_FILE: "/tmp/made-up",
	CLAUDE_CODE_API_BASE_URL: "http://127.0.0.1:9", CLAUDE_CODE_CUSTOM_OAUTH_URL: "http://127.0.0.1:9", CLAUDE_CONFIG_DIR: "/tmp/another-claude",
	CLOUDFLARE_API_KEY: "gateway-key", GITHUB_TOKEN: "github-secret", LAB_LOCAL_TOKEN: "lab-secret", NOBODY_HAS_HEARD_OF_THIS: "made-up-unheard",
};

describe("Claude Code's environment", () => {
	it("is the host's names on a short list, what the bridge sets and the switches that stop hooks and mentions; nothing else of the host's", () => {
		const bridge = new Set(["DISABLE_AUTO_COMPACT", "CLAUDE_CODE_RESUME_INTERRUPTED_TURN"]);
		const env = claudeCodeEnv({ ...STARTS, ...KEPT_OUT, DISABLE_AUTO_COMPACT: "1", CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1", GONE: undefined }, bridge);
		expect(env).toEqual({ ...STARTS, DISABLE_AUTO_COMPACT: "1", CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1", ...SWITCHES });
		expect(SWITCHES).toEqual({ CLAUDE_CODE_SAFE_MODE: "1", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" });
	});
});

describe("the plan's model", () => {
	it("refuses a brief that starts with /, a model that is not Anthropic's and one with no list price", async () => {
		const plan = await claudeBridge({ home: mkdtempSync(join(tmpdir(), "lab-plan-")) });
		expect(plan.unservable(row({}))).toBeUndefined();
		for (const brief of ["/context", "  \n\t/compact now", "/"]) {
			expect(plan.unservable(row({ brief })), brief).toMatch(/^error_adapter: .*starts with \//);
		}
		expect(plan.unservable(row({ brief: "Read a/b and then /run" }))).toBeUndefined();
		expect(plan.unservable(row({ model: "openai/gpt" }))).toMatch(/^error_model: /);
		expect(plan.unservable(row({ model: "anthropic/claude-nothing-9" }))).toMatch(/^error_model: .*claude-nothing-9/);
		// Listed by the bridge but by no price list: its budget could not be held.
		expect(plan.unservable(row({ model: "anthropic/claude-mythos-5-2" }))).toMatch(/^error_model: .*list price/);
	});

	it("serves a row with helper only when the bridge offers the helper's Haiku at a list price", async () => {
		const plan = await claudeBridge({ home: mkdtempSync(join(tmpdir(), "lab-plan-")) });
		const helped = row({ tools: ["read", "helper"] });
		expect(plan.unservable(helped)).toBeUndefined();
		const listed = new Set(anthropicProvider().getModels().map((model) => model.id));
		const withoutHaiku = new Set(["claude-sonnet-5-5"]);
		expect(planRefusal(helped, withoutHaiku, listed)).toMatch(/^error_model: .*claude-haiku-5-5/);
		// A row that names no helper does not need it.
		expect(planRefusal(row({ tools: ["read"] }), withoutHaiku, listed)).toBeUndefined();
	});

	it("refuses every row while the host has CLAUDE_CONFIG_DIR, which Claude Code is not given and the bridge would read its sessions from", async () => {
		const plan = await claudeBridge({ home: mkdtempSync(join(tmpdir(), "lab-plan-")) });
		vi.stubEnv("CLAUDE_CONFIG_DIR", "/tmp/another-claude");
		expect(plan.unservable(row({}))).toMatch(/^error_adapter: .*CLAUDE_CONFIG_DIR/);
		vi.stubEnv("CLAUDE_CONFIG_DIR", "");
		expect(plan.unservable(row({}))).toBeUndefined();
		vi.unstubAllEnvs();
	});

	it("names its models with the bridge, at the API's list price", async () => {
		const plan = await claudeBridge({ home: mkdtempSync(join(tmpdir(), "lab-plan-")) });
		expect(plan.of(row({}))).toEqual({ provider: PROVIDER, modelId: "claude-sonnet-5-5" });
		expect(PROVIDER).toBe("claude-bridge");
		const models = plan.models("r", () => undefined);
		const listed = anthropicProvider().getModels().find((model) => model.id === "claude-sonnet-5-5")!;
		const ours = models.getModel(PROVIDER, "claude-sonnet-5-5")!;
		expect(listed.cost.input).toBeGreaterThan(0);
		expect(ours.cost).toEqual(listed.cost);
		expect(ours.provider).toBe(PROVIDER);
	});
});

describe("a turn's signal to the bridge", () => {
	it("passes on the host's abort while the turn is live, with its reason", () => {
		const host = new AbortController();
		const turn = whileLive(host.signal);
		host.abort("the row was stopped");
		expect(turn.signal.aborted).toBe(true);
		expect(turn.signal.reason).toBe("the row was stopped");
	});

	it("is aborted from the start when the host's already is", () => {
		expect(whileLive(AbortSignal.abort()).signal.aborted).toBe(true);
	});

	it("does not pass on an abort that comes after the turn ended, which would kill the Claude Code waiting at a tool call", () => {
		const host = new AbortController();
		const turn = whileLive(host.signal);
		turn.ended();
		host.abort();
		expect(turn.signal.aborted).toBe(false);
	});

	it("is aborted by stop, for the row's end, whatever the host said", () => {
		const turn = whileLive(undefined);
		turn.ended();
		turn.stop();
		expect(turn.signal.aborted).toBe(true);
	});

	it("is ended for both ways of paying when the row ends", () => {
		const ended: string[] = [];
		const one = (name: string) => ({ unservable: () => undefined, of: () => ({ provider: name, modelId: "m" }), models: () => { throw new Error("unused"); }, end: (id: string) => void ended.push(`${name}:${id}`) });
		byCredentials(one("credit") as any, one("plan") as any).end!("row-1");
		expect(ended).toEqual(["credit:row-1", "plan:row-1"]);
	});
});
