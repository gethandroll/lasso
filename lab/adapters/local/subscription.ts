/**
 * A Claude plan, through Claude Code signed in on this machine: the model of a row
 * whose `credentials` is `subscription`. `pi-claude-bridge` is a Pi provider in
 * which Claude Code, with its own tools off (`tools: []`), only talks to the
 * model, and Pi runs every tool behind the guard. Claude Code runs on the host,
 * outside any sandbox, so this adds what keeps it from doing anything there of
 * its own, and puts list prices back so the budget gate sees a cost
 * (`lab/README.md`, "A Claude plan").
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createModels, createProvider, type Models, type Provider } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { tsImport } from "tsx/esm/api";
import { unservableWithHelper } from "../../core/helper.ts";
import type { Row } from "../../core/row.ts";
import { PLAN_PROVIDER } from "../../core/rows.ts";
import type { LabModel } from "./lab.ts";

/** The provider the bridge registers, which names each session's model, and the row's in the record: `claude-bridge/<model>`. */
export const PROVIDER = PLAN_PROVIDER;
const UPSTREAM = "anthropic/";

/** Claude Code's safe mode runs no hook of the user's, and with attachments off a `@path` in a brief is not read. */
export const SWITCHES = { CLAUDE_CODE_SAFE_MODE: "1", CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" } as const;

/**
 * The host's variables Claude Code is given; no other of the host's reaches it,
 * so none can give it a key, a token, another provider, another address, a proxy
 * or another folder of settings, whatever its next version reads.
 */
const HOSTS = new Set([
	// To start: where programs are, and the user it runs as.
	"PATH", "USER", "LOGNAME", "SHELL",
	// To find its sign-in: the keychain and `~/.claude` are the user's, found from HOME.
	"HOME",
	// Its temporary files: on macOS TMPDIR is the user's own folder, not /tmp.
	"TMPDIR",
	// How text is encoded, and what it writes to (nothing here; it is not a terminal).
	"LANG", "TERM",
]);
const fromHost = (name: string) => HOSTS.has(name) || name.startsWith("LC_");

/** What the bridge sets on Claude Code besides its guards (`CC_CHILD_ENV`): whether a turn is resumed. */
const RESUMING = ["CLAUDE_CODE_RESUME_INTERRUPTED_TURN", "CLAUDE_CODE_RESUME_PROMPT"];

/**
 * Claude Code's environment, from the one the bridge made for it: the host's
 * names on the short list, the names in `bridge`, which the bridge sets itself,
 * and the lab's switches.
 */
export function claudeCodeEnv(made: Readonly<Record<string, string | undefined>>, bridge: ReadonlySet<string>): Record<string, string> {
	const kept = Object.entries(made).filter((entry): entry is [string, string] => entry[1] !== undefined && (fromHost(entry[0]) || bridge.has(entry[0])));
	return { ...Object.fromEntries(kept), ...SWITCHES };
}

/** Who pays, as Claude Code's account says (the SDK's `AccountInfo`, without who the user is). */
type Account = { readonly tokenSource?: string; readonly apiKeySource?: string; readonly apiProvider?: string; readonly subscriptionType?: string };
const STOPPED = "the row is stopped so nothing else pays for it";
/**
 * What Claude Code 2.1.321 gives as the plan of a login whose plan it does not
 * know. A plan's own name may be any that Anthropic's server gives it, such as
 * `Claude Ultra`, so the plans cannot be listed. Check this when `pi-claude-bridge`,
 * and Claude Code with it, is raised.
 */
const UNKNOWN_PLAN = "Claude API";

/**
 * Why Claude Code's account is not a Claude plan's sign-in, or undefined when it
 * is: no API key, on Anthropic's own API, with a plan. Signed in on a plan,
 * Claude Code 2.1.321 gives no `apiKeySource` here, `firstParty` and the plan.
 * Signed out, it gives no plan and `none` as its `tokenSource`; it forgets a login
 * it can no longer renew, so one that ran out reads the same.
 */
function accountNotThePlan({ tokenSource, apiKeySource, apiProvider, subscriptionType }: Account): string | undefined {
	const noKey = (apiKeySource ?? "none") === "none" && apiProvider === "firstParty";
	if (noKey && subscriptionType && subscriptionType !== UNKNOWN_PLAN) return undefined;
	if (noKey && tokenSource === "none") {
		return `error_adapter: Claude Code is signed out on this machine, or its login has run out: run \`claude auth login\` there, then send the row again; ${STOPPED}`;
	}
	const said = (value: string | undefined) => value ?? "(not given)";
	return `error_adapter: Claude Code's account says apiKeySource ${said(apiKeySource)}, apiProvider ${said(apiProvider)}, subscriptionType ${said(subscriptionType)}: not a Claude plan's sign-in; ${STOPPED}`;
}

/** Why a session's init says something other than the plan pays, or undefined. */
function initNotThePlan({ apiKeySource }: { readonly apiKeySource?: string }): string | undefined {
	if (apiKeySource === "none") return undefined;
	return `error_adapter: Claude Code's init says apiKeySource ${apiKeySource ?? "(not given)"}, not none: not a Claude plan's sign-in; ${STOPPED}`;
}

/** The Claude Agent SDK's `query` as the bridge calls it. */
export type Query = (params: { prompt: unknown; options: Record<string, any> }) => AsyncIterable<object> & {
	close(): void;
	interrupt(): Promise<void>;
	accountInfo(): Promise<Account>;
};

/**
 * `query`, as Claude Code is started for a subscription row: with the
 * environment of `claudeCodeEnv`; with no setting source, so no `env`,
 * `apiKeyHelper`, hook or plugin of the user's settings applies (its sign-in is
 * in the keychain, not in settings); and paid for by the plan. Each Claude Code
 * is asked who pays before it is given its prompt, so before a fresh session's
 * first model call, and before any of its messages is passed on; each turn's
 * init says it again. Anything but the plan stops the session with a reason that
 * says what Claude Code reported. (`load` makes the bridge give every turn's
 * prompt on stdin, so no session calls the model before it is given one.)
 */
export function onThePlan(query: Query, bridge: ReadonlySet<string>): Query {
	return ({ prompt, options }) => {
		let refused: string | undefined;
		/** Settled once Claude Code has said who pays. */
		let answered!: () => void;
		const asked = new Promise<void>((resolve) => (answered = resolve));
		// A one-off summary's prompt is a string; it is held back the same way.
		const prompts: AsyncIterable<unknown> = typeof prompt === "string"
			? (async function* () {
				yield { type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null, session_id: "" };
			})()
			: (prompt as AsyncIterable<unknown>);
		async function* held() {
			await asked;
			if (!refused) yield* prompts;
		}
		const inner = query({ prompt: held(), options: { ...options, env: claudeCodeEnv(options.env ?? {}, bridge), settingSources: [] } });
		// Asked of every query, before its prompt is let through.
		void inner.accountInfo()
			.then(
				accountNotThePlan,
				(error) => `error_adapter: Claude Code did not say who pays for it (${error}); ${STOPPED}`,
			)
			.then((reason) => {
				refused ??= reason;
				if (refused) inner.close();
			})
			.finally(answered);
		async function* messages() {
			await asked;
			try {
				for await (const message of inner) {
					if (refused) break;
					const said = message as { type?: string; subtype?: string; apiKeySource?: string };
					if (said.type === "system" && said.subtype === "init") refused = initNotThePlan(said);
					if (refused) break;
					yield message;
				}
			} catch (error) {
				if (!refused) throw error;
			}
			if (refused) {
				inner.close();
				throw new Error(refused);
			}
		}
		return Object.assign(messages(), { close: () => inner.close(), interrupt: () => inner.interrupt(), accountInfo: () => inner.accountInfo() });
	};
}

/**
 * The signal a turn's model call gives the bridge in place of the host's. Pi
 * aborts a request's signal once the request has ended, and the bridge, which
 * keeps one Claude Code waiting at a tool call for the turn that brings the
 * result, would take that as the row stopping and kill it: every turn would then
 * start a new Claude Code and write the whole conversation to the cache again.
 * So the host's abort is passed on only until `ended` is called. `stop` aborts
 * whatever the host said, for the row's end.
 */
export function whileLive(host: AbortSignal | undefined): { readonly signal: AbortSignal; ended(): void; stop(): void } {
	const live = new AbortController();
	const pass = () => live.abort(host?.reason);
	if (host?.aborted) pass();
	else host?.addEventListener("abort", pass, { once: true });
	return { signal: live.signal, ended: () => host?.removeEventListener("abort", pass), stop: () => live.abort() };
}

/** What the bridge's extension registers: its models, at a price of zero, and one stream for them all. */
type Registered = {
	readonly api: string;
	readonly baseUrl: string;
	readonly models: readonly { readonly id: string }[];
	readonly streamSimple: (model: unknown, context: unknown, options?: Record<string, any>) => any;
};
type Handler = (event: object, context: object) => void;
type Loaded = {
	readonly registered: Registered;
	readonly on: Map<string, Handler[]>;
	setQuery(query: Query): void;
	/** The Claude Agent SDK's own `query`, as the bridge has it. */
	readonly query: Query;
	/** The names the bridge sets on Claude Code itself. */
	readonly bridge: ReadonlySet<string>;
};

let loading: Promise<Loaded> | undefined;

/**
 * The bridge's extension, once per process, as a plain Pi provider: its default
 * export needs only `on` and `registerProvider`. It reads its settings from Pi's
 * agent folder, which is set to one of the lab's own, so no setting of the
 * user's (another Claude Code program, MCP servers from files) applies.
 */
function load(agentDir: string): Promise<Loaded> {
	return (loading ??= (async () => {
		mkdirSync(agentDir, { recursive: true, mode: 0o700 });
		process.env.PI_CODING_AGENT_DIR = agentDir;
		// The package ships TypeScript, which Node does not strip under node_modules.
		const { bundledClaudeExecutable } = await tsImport("pi-claude-bridge/src/cc-child.ts", import.meta.url);
		const executable: string | undefined = bundledClaudeExecutable();
		if (!executable) throw new Error("pi-claude-bridge found no Claude Code for this machine");
		// Naming the bridge's own Claude Code makes it give every turn's prompt on
		// stdin. Left to itself it writes a turn that follows a tool result into the
		// transcript for Claude Code to resume at its start, and Claude Code 2.1.321
		// then calls the model before the bridge's tools have connected: with no
		// plugin to load it had none, said nothing, and the row ended with no report.
		// A prompt on stdin is also held until Claude Code has said who pays.
		// This matters only for a turn with no Claude Code waiting for it, as after
		// the lab restarts: otherwise one Claude Code serves the row (`whileLive`).
		writeFileSync(join(agentDir, "claude-bridge.json"), JSON.stringify({ provider: { pathToClaudeCodeExecutable: executable } }), { mode: 0o600 });
		const extension = await tsImport("pi-claude-bridge/src/index.ts", import.meta.url);
		// The SDK the bridge depends on, found from the bridge's own folder.
		const sdk = await import(pathToFileURL(createRequire(createRequire(import.meta.url).resolve("pi-claude-bridge/src/index.ts")).resolve("@anthropic-ai/claude-agent-sdk")).href);
		const on = new Map<string, Handler[]>();
		let registered: Registered | undefined;
		extension.default({
			on: (event: string, handler: Handler) => void on.set(event, [...(on.get(event) ?? []), handler]),
			getAllTools: () => [],
			registerProvider: (_id: string, config: Registered) => void (registered = config),
		});
		if (!registered) throw new Error("pi-claude-bridge registered no provider");
		return {
			registered,
			on,
			setQuery: (query) => extension.__test.setQuery(query),
			query: sdk.query,
			bridge: new Set([...Object.keys(extension.__test.CC_CHILD_ENV), ...RESUMING]),
		};
	})());
}

/**
 * Why the plan cannot serve `row`, or undefined when it can: its model, and its
 * helper's when its tools name `helper`, must be offered by the bridge
 * (`offered`) and have a list price (`listed`).
 */
export function planRefusal(row: Row, offered: ReadonlySet<string>, listed: ReadonlySet<string>): string | undefined {
	const model = unservableWithHelper(row, ({ model }) => {
		if (!model.startsWith(UPSTREAM)) return `error_model: ${model} is not an ${UPSTREAM} model, the only kind Claude Code calls`;
		const id = model.slice(UPSTREAM.length);
		if (!offered.has(id)) return `error_model: Claude Code does not offer ${id} through pi-claude-bridge`;
		if (!listed.has(id)) return `error_model: ${id} has no list price, so the row's budget could not be held`;
		return undefined;
	});
	if (model) return model;
	if (/^\s*\//.test(String(row.brief))) {
		return "error_adapter: the brief starts with /, which Claude Code would run on this machine as a slash command; the row is not run";
	}
	// Claude Code is not given it, and the bridge would look for Claude Code's sessions there.
	if (process.env.CLAUDE_CONFIG_DIR) {
		return "error_adapter: this lab was started with CLAUDE_CONFIG_DIR, which Claude Code is not given on a subscription row; start it without";
	}
	return undefined;
}

export type BridgeOptions = {
	/** The lab's folder: Claude Code works in a folder of its own under it for each row. */
	readonly home: string;
	/** A stand-in for the Claude Agent SDK's `query`, for the tests; the SDK's own by default. */
	readonly query?: Query;
};

/** The plan's model: the bridge's models at list price, Claude Code started as `onThePlan` says. */
export async function claudeBridge(options: BridgeOptions): Promise<LabModel> {
	const { registered, on, setQuery, query, bridge } = await load(join(options.home, "claude-bridge"));
	setQuery(onThePlan(options.query ?? query, bridge));
	const listed = new Map(anthropicProvider().getModels().map((model) => [model.id, model.cost]));
	const offered = new Set(registered.models.map((model) => model.id));
	// The bridge prices every model at zero, which the budget gate would never stop.
	const models = registered.models
		.filter((model) => listed.has(model.id))
		.map((model) => ({ ...model, provider: PROVIDER, api: registered.api, baseUrl: registered.baseUrl, cost: listed.get(model.id)! }));

	/** Claude Code's folder for row `id`: empty and the lab's, so no project's settings, MCP servers or instructions are there. */
	const folder = (id: string) => join(options.home, "claude-code", Buffer.from(id).toString("hex"));
	const sessions = new Set<string>();
	/** For each row, what stops the Claude Code its turns left waiting at a tool call. */
	const kept = new Map<string, Set<() => void>>();

	function provider(id: string): Provider {
		mkdirSync(folder(id), { recursive: true, mode: 0o700 });
		// As Claude Code names it in its stream.
		const cwd = realpathSync(folder(id));
		const stream = (model: unknown, context: unknown, streamOptions?: Record<string, any>) => {
			const sessionId: string = streamOptions?.sessionId ?? `row-${id}`;
			if (!sessions.has(sessionId)) {
				sessions.add(sessionId);
				// How the bridge learns a Pi session's folder: Claude Code runs there.
				for (const handler of on.get("session_start") ?? []) handler({ type: "session_start", reason: "startup" }, { cwd, hasUI: false, sessionManager: { getSessionId: () => sessionId } });
			}
			const turn = whileLive(streamOptions?.signal);
			kept.set(id, (kept.get(id) ?? new Set()).add(turn.stop));
			const out = registered.streamSimple(model, context, { ...streamOptions, sessionId, signal: turn.signal });
			// A turn that failed has ended too.
			void out.result().catch(() => {}).finally(turn.ended);
			return out;
		};
		return createProvider({
			id: PROVIDER,
			// Claude Code signs itself in; Pi has nothing to send, and its own sign-in is not used.
			auth: { apiKey: { name: "Claude Code's sign-in", resolve: async () => ({ auth: {}, source: "claude code" }) } },
			models: models as any,
			api: { stream, streamSimple: stream } as any,
		});
	}

	return {
		unservable: (row) => planRefusal(row, offered, new Set(listed.keys())),
		of: (row) => ({ provider: PROVIDER, modelId: row.model.slice(UPSTREAM.length) }),
		models: (id) => {
			const made = createModels();
			made.setProvider(provider(id));
			return made;
		},
		end: (id) => {
			for (const stop of kept.get(id) ?? []) stop();
			kept.delete(id);
		},
		transcript: (id) => {
			const path = process.env.CLAUDE_BRIDGE_RECORD_STREAM;
			if (!path || !existsSync(path)) return [];
			const said = readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { session_id?: string; subtype?: string; cwd?: string });
			const cwd = existsSync(folder(id)) ? realpathSync(folder(id)) : undefined;
			// One file for every row: a row's are those of the sessions Claude Code began in its folder.
			const ours = new Set(said.filter((message) => message.subtype === "init" && message.cwd === cwd).map((message) => message.session_id));
			const stream = said.filter((message) => message.session_id !== undefined && ours.has(message.session_id));
			return stream.length ? [{ claudeCode: stream }] : [];
		},
	};
}

/** The local lab's model: the plan's for a `subscription` row, `credit`'s for any other. Pi has both. */
export function byCredentials(credit: LabModel, plan: LabModel): LabModel {
	const of = (row: Row) => (row.credentials === "subscription" ? plan : credit);
	return {
		unservable: (row) => of(row).unservable(row),
		of: (row) => of(row).of(row),
		models: (id, row): Models => {
			const models = createModels();
			for (const provider of [...credit.models(id, row).getProviders(), ...plan.models(id, row).getProviders()]) models.setProvider(provider);
			return models;
		},
		transcript: (id) => [...(credit.transcript?.(id) ?? []), ...(plan.transcript?.(id) ?? [])],
		end: (id) => {
			credit.end?.(id);
			plan.end?.(id);
		},
	};
}
