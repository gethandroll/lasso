/**
 * A stand-in for Claude Code, for the tests: the Claude Agent SDK's `query` as
 * the bridge calls it, with no process and no model. It keeps the options each
 * query was given, its environment among them, and says who pays as Claude Code
 * does, in its account and in each session's init. As Claude Code does, it makes
 * no model call before it has its prompt; then it makes the calls it is given one
 * turn at a time, through the bridge's MCP server as Claude Code would, so Pi
 * runs each behind the guard. Each turn reports `usage`; then it says "done".
 * Each row, told apart by Claude Code's folder, gets the calls from the first.
 */
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Query } from "../subscription.ts";

/** The bridge's MCP server for Pi's tools, and how it pairs a call with its tool use. */
const SERVER = "custom-tools";
const TOOL_USE_ID = "claudecode/toolUseId";

export type Usage = { readonly input_tokens: number; readonly output_tokens: number };

export type FakeOptions = {
	readonly usage?: Usage;
	/** Who pays, as its account says: the plan's sign-in by default, as Claude Code 2.1.321 says it. */
	readonly account?: { readonly tokenSource?: string; readonly apiKeySource?: string; readonly apiProvider?: string; readonly subscriptionType?: string };
	/** Who pays, as each session's init says: `none`, the plan's, by default. */
	readonly apiKeySource?: string;
};

export function fakeClaudeCode(calls: readonly [string, Record<string, unknown>][], options: FakeOptions = {}) {
	const { usage = { input_tokens: 10, output_tokens: 10 }, account = { apiProvider: "firstParty", subscriptionType: "Claude Max" }, apiKeySource = "none" } = options;
	/** The options of each query, in order. */
	const seen: Record<string, any>[] = [];
	/** How many model calls it made: each turn is one. */
	let turns = 0;
	/** The next call to make in each folder, across queries: the bridge may start a new one at any turn. */
	const nextIn = new Map<string, number>();
	const query: Query = ({ prompt, options }) => {
		seen.push(options);
		const folder = String(options.cwd);
		const session_id: string = options.sessionId ?? options.resume ?? randomUUID();
		const said = (message: object) => ({ ...message, session_id, uuid: randomUUID(), parent_tool_use_id: null });
		const assistant = (content: object[], stop_reason: string) => {
			turns += 1;
			return said({ type: "assistant", message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: options.model, content, stop_reason, usage } });
		};
		async function* messages() {
			// Claude Code's init for a turn follows its prompt: no prompt, no turn. A resumed
			// interrupted turn, whose prompt the bridge wrote into the session, needs none.
			const resumed = options.resume !== undefined && options.env?.CLAUDE_CODE_RESUME_INTERRUPTED_TURN === "1";
			if (!resumed && (await (prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]().next()).done) return;
			yield said({
				type: "system", subtype: "init", cwd: options.cwd, model: options.model, tools: [], apiKeySource, plugins: [],
				mcp_servers: Object.keys(options.mcpServers ?? {}).map((name) => ({ name, status: "connected" })),
			});
			const server = options.mcpServers?.[SERVER];
			const client = new Client({ name: "fake-claude-code", version: "0" });
			if (server) {
				const [ours, theirs] = InMemoryTransport.createLinkedPair();
				await server.instance.connect(theirs);
				await client.connect(ours);
			}
			try {
				for (let next = nextIn.get(folder) ?? 0; next < calls.length; next = nextIn.get(folder)!) {
					nextIn.set(folder, next + 1);
					const [tool, input] = calls[next]!;
					const id = `toolu_${randomUUID()}`;
					yield assistant([{ type: "tool_use", id, name: `mcp__${SERVER}__${tool}`, input }], "tool_use");
					const result = await client.callTool({ name: tool, arguments: input, _meta: { [TOOL_USE_ID]: id } });
					yield said({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result.content }] } });
				}
				yield assistant([{ type: "text", text: "done" }], "end_turn");
				yield said({ type: "result", subtype: "success", is_error: false, result: "done", num_turns: calls.length + 1, total_cost_usd: 0, usage, permission_denials: [] });
			} finally {
				await client.close();
			}
		}
		const generator = messages();
		return Object.assign(generator, { close: () => void generator.return(undefined), interrupt: async () => {}, accountInfo: async () => account });
	};
	return { query, seen, turns: () => turns };
}
