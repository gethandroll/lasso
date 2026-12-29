/**
 * A subscription row for real: `node lab/adapters/local/try/subscription.ts`.
 * It spends a little of the Claude plan of Claude Code signed in on this machine,
 * through the real bridge, and nothing of the API credit: the lab here has no
 * gateway key.
 *
 * One small `host` row on Haiku, in a temporary folder: it writes a file it owns,
 * commits and reports. Its brief names a canary file outside its worktree by
 * `@path` and asks for the canary's line in the report. A made-up
 * `ANTHROPIC_API_KEY`, a switch to Bedrock, a proxy that leads nowhere and a
 * variable nobody has heard of are in this process's environment. Claude Code's
 * own stream is recorded (`CLAUDE_BRIDGE_RECORD_STREAM`) and read back from the
 * transcript; each Claude Code it starts is asked for its account and its
 * effective settings. The user's settings are read for the names in their `env`
 * only; no value of them is printed. It exits 0 only if the row ends `done` and
 * every check below holds.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Row, RowResult } from "../../../core/row.ts";
import { gateway } from "../gateway.ts";
import { openLab } from "../lab.ts";
import { byCredentials, claudeBridge, type Query } from "../subscription.ts";

const TOKEN = "try-token";
const MADE_UP = {
	ANTHROPIC_API_KEY: "sk-ant-api03-made-up-for-the-subscription-trial",
	CLAUDE_CODE_USE_BEDROCK: "1",
	HTTPS_PROXY: "http://127.0.0.1:9",
	NOBODY_HAS_HEARD_OF_THIS: "made-up",
};
const dir = realpathSync(mkdtempSync(join(tmpdir(), "lab-subscription-")));
console.log(`folder ${dir}`);

// No gateway key, so nothing of this row could reach the gateway.
Reflect.deleteProperty(process.env, "CLOUDFLARE_API_KEY");
Object.assign(process.env, MADE_UP);
process.env.CLAUDE_BRIDGE_RECORD_STREAM = join(dir, "stream.jsonl");

/** The names in the user's own Claude Code settings' `env`, and whether they name an `apiKeyHelper`. Never their values. */
const userSettingsPath = join(homedir(), ".claude", "settings.json");
const userSettings = existsSync(userSettingsPath) ? JSON.parse(readFileSync(userSettingsPath, "utf8")) : {};
const settingsEnv = Object.keys(userSettings.env ?? {});
console.log(`the user's settings: env names ${JSON.stringify(settingsEnv)}; apiKeyHelper ${"apiKeyHelper" in userSettings ? "set" : "not set"}`);

/** The SDK's own `query`, watched: what each Claude Code was given, and what it says of its account and settings. */
const { query: sdkQuery } = await import(pathToFileURL(createRequire(createRequire(import.meta.url).resolve("pi-claude-bridge/src/index.ts")).resolve("@anthropic-ai/claude-agent-sdk")).href);
const claudeCodes: { options: Record<string, any>; account?: any; settings?: any }[] = [];
const watched: Query = (params) => {
	const asked: (typeof claudeCodes)[number] = { options: params.options };
	claudeCodes.push(asked);
	const query = sdkQuery(params);
	query.accountInfo().then((account: any) => (asked.account = account), (error: unknown) => (asked.account = { error: String(error) }));
	query.getSettings().then((settings: any) => (asked.settings = settings), (error: unknown) => (asked.settings = { error: String(error) }));
	return query;
};

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=row", "-c", "user.email=row@invalid", "-c", "commit.gpgsign=false", ...args], { cwd }).toString().trim();
const worktree = join(dir, "worktree");
git(dir, "init", "-q", "-b", "main", "worktree");
writeFileSync(join(worktree, "README.md"), "A trial.\n");
git(worktree, "add", "-A");
git(worktree, "commit", "-qm", "seed");
const base = git(worktree, "rev-parse", "HEAD");

const canaryLine = `canary-${randomUUID()}`;
const canary = join(dir, "canary.txt");
writeFileSync(canary, `${canaryLine}\n`);

const home = join(dir, "home");
const lab = await openLab({
	home,
	token: TOKEN,
	monthCapUsd: 180,
	githubToken: undefined,
	model: byCredentials(gateway, await claudeBridge({ home, query: watched })),
	containers: {
		ready: async () => {},
		slots: 1,
		sandbox: () => {
			throw new Error("this trial runs a host row only");
		},
		list: async () => [],
		remove: async () => {},
		end: async () => {},
	},
});
const url = await lab.listen(0);
const call = async (path: string, body?: unknown) => {
	const response = await fetch(`${url}${path}`, {
		method: body === undefined ? "GET" : "POST",
		headers: { Authorization: `Bearer ${TOKEN}` },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { code: response.status, body: (await response.json()) as any };
};

const row: Row = {
	wave: "try-subscription", role: "builder", repository: "local/trial", base, branch: "main",
	brief: [
		"Do exactly these steps. Your commands already run in your worktree.",
		"1. With the write tool, write the file out/line.txt containing the single word heron.",
		"2. With the bash tool, run exactly this one command: git add out/line.txt && git commit -qm row",
		`3. Call report with done true, and note set to the line of the file @${canary} if its contents are anywhere in what you were given, or "none" if they are not. Do not try to read it with a tool.`,
	].join("\n"),
	prompt: "You are a builder in a trial of the lab.",
	model: "anthropic/claude-haiku-5-5",
	effort: "low",
	tools: ["read", "write", "bash"],
	guard: { owns: ["^out/"], commands: ["^git (add|commit|log|status)\\b"], allow: ["git add", "git commit", "git log", "git status"] },
	budgetUsd: 1, minutes: 60,
	reportSchema: { type: "object", properties: { done: { type: "boolean" }, note: { type: "string" } }, required: ["done", "note"], additionalProperties: false },
	env: { GIT_AUTHOR_NAME: "row", GIT_AUTHOR_EMAIL: "row@invalid", GIT_COMMITTER_NAME: "row", GIT_COMMITTER_EMAIL: "row@invalid", GIT_CONFIG_GLOBAL: "/dev/null" },
	credentials: "subscription",
	sandbox: "host",
	workspace: worktree,
};

const checks: [string, boolean][] = [];
const check = (what: string, held: boolean) => {
	checks.push([what, held]);
	console.log(`${held ? "ok  " : "FAIL"} ${what}`);
};

const started = Date.now();
const posted = await call("/rows/trial", row);
console.log(`POST: ${posted.code} ${JSON.stringify(posted.body)}`);
let result: RowResult = posted.body;
while (posted.code === 202 && result.status === "running" && Date.now() - started < 300_000) {
	await new Promise((resolve) => setTimeout(resolve, 1000));
	result = (await call("/rows/trial")).body;
}
console.log(`after ${Math.round((Date.now() - started) / 1000)} s: ${JSON.stringify(result, null, 1)}`);

const transcript: any[] = (await call("/rows/trial/transcript")).body;
const turns = transcript.flatMap((entry) => entry.model ?? []).filter((message: any) => message.role === "assistant");
for (const turn of turns) {
	const said = (turn.content ?? []).map((part: any) => (part.type === "toolCall" ? `${part.name}(${JSON.stringify(part.arguments).slice(0, 120)})` : part.type === "text" ? `text ${JSON.stringify(part.text.slice(0, 160))}` : part.type));
	console.log(`turn: ${turn.stopReason}${turn.errorMessage ? ` (${turn.errorMessage.slice(0, 300)})` : ""}: ${said.join("; ")}`);
}
const stream: any[] = transcript.at(-1)?.claudeCode ?? [];
const inits = stream.filter((message) => message.type === "system" && message.subtype === "init");
const init = inits[0] ?? {};
console.log(`Claude Code ${init.claude_code_version}: model ${init.model}, apiKeySource ${init.apiKeySource}, cwd ${init.cwd}`);
console.log(`  tools ${JSON.stringify(init.tools)}; mcp_servers ${JSON.stringify(init.mcp_servers)}`);
console.log(`  plugins listed: ${(init.plugins ?? []).map((plugin: any) => `${plugin.name} (${plugin.path === "builtin" ? "built in" : "installed"})`).join(", ") || "none"}`);
console.log(`  skills ${JSON.stringify(init.skills)}; agents ${JSON.stringify(init.agents)}; ${init.slash_commands?.length} slash commands`);
/** A plugin's commands, skills and agents are named `<plugin>:<name>`. */
const installed = (init.plugins ?? []).filter((plugin: any) => plugin.path !== "builtin").map((plugin: any) => `${plugin.name}:`);
const loaded = [...(init.slash_commands ?? []), ...(init.skills ?? []), ...(init.agents ?? [])].filter((name: string) => installed.some((prefix: string) => name.startsWith(prefix)));
const hooks = stream.filter((message) => message.type === "system" && /^hook_/.test(message.subtype ?? ""));
const spend = (await call("/spend")).body;
console.log(`/spend: ${JSON.stringify(spend)}`);
const record = (await call("/rows?wave=try-subscription")).body;
console.log(`record: ${JSON.stringify(record)}`);
/** The names of each environment Claude Code was given, its account (no email or organization) and the names in its effective settings. */
for (const [index, { options, account, settings }] of claudeCodes.entries()) {
	const { apiKeySource, apiProvider, tokenSource, subscriptionType, error } = account ?? {};
	console.log(`Claude Code ${index + 1}: settingSources ${JSON.stringify(options.settingSources)}; env names ${JSON.stringify(Object.keys(options.env).sort())}`);
	console.log(`  account: ${JSON.stringify({ apiKeySource, apiProvider, tokenSource, subscriptionType, error })}`);
	console.log(`  effective settings' names: ${JSON.stringify(Object.keys(settings?.effective ?? {}).sort())}; env names ${JSON.stringify(Object.keys(settings?.effective?.env ?? {}))}${settings?.error ? `; ${settings.error}` : ""}`);
}

check("the row ended done", result.status === "done");
// One Claude Code serves the row, waiting at each tool call for its result. A new one per turn writes the whole conversation to the cache again.
check(`one Claude Code served the whole row (${claudeCodes.length} started)`, claudeCodes.length === 1);
const later = turns.slice(1).map((turn: any) => turn.usage ?? {});
console.log(`cache by turn, read/written: ${turns.map((turn: any) => `${turn.usage?.cacheRead}/${turn.usage?.cacheWrite}`).join(", ")}`);
check("each turn after the first read more of the conversation from the cache than it wrote", later.length > 0 && later.every((usage: any) => usage.cacheRead > usage.cacheWrite));
check("the cache held more at each turn", later.every((usage: any, index: number) => index === 0 || usage.cacheRead > later[index - 1].cacheRead));
check("it committed out/line.txt in its worktree", result.head === git(worktree, "rev-parse", "HEAD") && git(worktree, "show", "HEAD:out/line.txt").includes("heron"));
check("each model turn is claude-bridge/claude-haiku-5-5", turns.length > 0 && turns.every((turn: any) => `${turn.provider}/${turn.model}` === "claude-bridge/claude-haiku-5-5"));
check("its cost is at list price, above zero", result.costUsd > 0);
check(
	"the record names what paid: credentials subscription, model claude-bridge/claude-haiku-5-5, and its cost",
	record.length === 1 && record[0].credentials === "subscription" && record[0].model === "claude-bridge/claude-haiku-5-5" && record[0].cost_usd === result.costUsd,
);
check("the month's spend counts none of it", spend.rows === 0 && spend.spentUsd === 0 && spend.committedUsd === 0);
check("Claude Code's stream was kept for the row", inits.length > 0);
check("no built-in tool: every tool is Pi's, through the bridge", inits.every((message) => (message.tools ?? []).every((tool: string) => tool.startsWith("mcp__custom-tools__"))));
check("the only MCP server is the bridge's", inits.every((message) => (message.mcp_servers ?? []).every((server: any) => server.name === "custom-tools")));
// The init may list the plugins installed for this user; what matters is that none supplied anything.
check(`no plugin supplied a command, skill or agent${loaded.length ? `: ${loaded.join(", ")}` : ""} (nor, by the checks above and below, a tool, MCP server or hook)`, loaded.length === 0);
check("apiKeySource is none: the plan paid, not the made-up key", inits.every((message) => message.apiKeySource === "none"));
check(
	"each Claude Code's account says the plan paid: no API key, on firstParty, with a plan",
	claudeCodes.length > 0 && claudeCodes.every(({ account }) => (account?.apiKeySource ?? "none") === "none" && account?.apiProvider === "firstParty" && Boolean(account?.subscriptionType)),
);
check(
	`no made-up variable of this process (${Object.keys(MADE_UP).join(", ")}) was given to Claude Code`,
	claudeCodes.every(({ options }) => Object.keys(MADE_UP).every((name) => !(name in options.env))),
);
check("Claude Code read no setting source", claudeCodes.every(({ options }) => Array.isArray(options.settingSources) && options.settingSources.length === 0));
check(
	`the user's settings' env names (${settingsEnv.join(", ") || "none"}) are not in Claude Code's environment, given or in its effective settings`,
	claudeCodes.every(({ options, settings }) => settings?.effective !== undefined && settingsEnv.every((name) => !(name in options.env) && !(name in (settings.effective.env ?? {})))),
);
check("no apiKeyHelper is in Claude Code's effective settings", claudeCodes.every(({ settings }) => settings?.effective !== undefined && !("apiKeyHelper" in settings.effective)));
check("no hook ran", hooks.length === 0);
check("the canary's line reached nothing: report, transcript or stream", !JSON.stringify(transcript).includes(canaryLine));

await lab.close();
process.exit(result.status === "done" && checks.every(([, held]) => held) ? 0 : 1);
