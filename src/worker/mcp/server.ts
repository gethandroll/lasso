import { z } from 'zod';
import { json, type Ctx, type Handler } from '../ctx';
import { Refused } from '../store/types';
import { TOOLS } from './tools';

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS =
  'Lasso is the one store of work in motion: plans, the units of agent work on them, and asks. ' +
  'Put each plan and unit as it moves, and file an ask only for what the owner of this Lasso alone can decide or do. ' +
  'An ask is never free text: it is one question with 2 to 4 options and the one you recommend, or a step with a place and minutes, hung on a plan.';

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

type Id = string | number | null;
const failure = (id: Id, code: number, message: string, status = 200) => json({ jsonrpc: '2.0', id, error: { code, message } }, status);
const success = (id: Id, result: unknown) => json({ jsonrpc: '2.0', id, result });

const describe = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');
const toolError = (text: string) => ({ isError: true, content: [{ type: 'text', text }] });

const listed = TOOLS.map(({ name, description, input, annotations }) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(input, { io: 'input' }),
  annotations,
}));

const Call = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional() });

/** A tool's call. A call the records refuse is a tool error the agent can correct; only a call that is not one is a protocol error. */
async function call(params: unknown, ctx: Ctx) {
  const parsed = Call.safeParse(params);
  if (!parsed.success) return { code: INVALID_PARAMS, message: describe(parsed.error) };
  const tool = TOOLS.find((candidate) => candidate.name === parsed.data.name);
  if (!tool) return { code: INVALID_PARAMS, message: `unknown tool ${parsed.data.name}` };
  try {
    const value = await tool.run(tool.input.parse(parsed.data.arguments ?? {}) as never, ctx);
    if (tool.writes) ctx.announce();
    if (typeof value === 'string') return { result: { content: [{ type: 'text', text: value }] } };
    return { result: { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value } };
  } catch (error) {
    if (error instanceof z.ZodError) return { result: toolError(describe(error)) };
    if (error instanceof Refused) return { result: toolError(error.message) };
    throw error;
  }
}

const Message = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number()]).optional(), method: z.string(), params: z.unknown().optional() });

/**
 * The MCP endpoint: JSON-RPC 2.0 over streamable HTTP, one request and one JSON answer, no session. Whoever calls it is an
 * agent, whatever Access says: a connector signs in as the person who added it, and only an agent speaks through it.
 */
export const mcp: Handler = async (request, { caller, ...rest }) => {
  const ctx: Ctx = { ...rest, caller: caller.kind === 'agent' ? caller : { kind: 'agent', name: 'connector' } };
  if (request.method !== 'POST') return new Response('POST only', { status: 405, headers: { allow: 'POST' } });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return failure(null, PARSE_ERROR, 'the body is not JSON', 400);
  }
  if (Array.isArray(body)) return failure(null, INVALID_REQUEST, 'a batch is not accepted: send one message per request', 400);
  const message = Message.safeParse(body);
  if (!message.success) return failure(null, INVALID_REQUEST, 'not a JSON-RPC 2.0 request', 400);
  const { id, method, params } = message.data;
  if (id === undefined) return new Response(null, { status: 202 });

  switch (method) {
    case 'initialize': {
      const asked = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const protocolVersion = VERSIONS.find((version) => version === asked) ?? VERSIONS[0];
      return success(id, { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'lasso', version: '1' }, instructions: INSTRUCTIONS });
    }
    case 'ping':
      return success(id, {});
    case 'tools/list':
      return success(id, { tools: listed });
    case 'tools/call': {
      try {
        const answer = await call(params, ctx);
        return 'result' in answer ? success(id, answer.result) : failure(id, answer.code, answer.message);
      } catch (error) {
        console.error('mcp tool failed', error);
        return failure(id, INTERNAL_ERROR, 'the call failed');
      }
    }
    default:
      return failure(id, METHOD_NOT_FOUND, `no method ${method}`);
  }
};
