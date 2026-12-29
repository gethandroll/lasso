import { refuse, type Ctx } from './ctx';

/** Takes a person's WebSocket upgrade on the object's hibernation API. An agent is refused; a plain request is told to upgrade. */
export async function accept(request: Request, ctx: Ctx, state: DurableObjectState): Promise<Response> {
  if (ctx.caller.kind !== 'person') return refuse(403, 'only a person');
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return refuse(426, 'upgrade to a WebSocket');
  const { 0: client, 1: server } = new WebSocketPair();
  state.acceptWebSocket(server, ['ui']);
  return new Response(null, { status: 101, webSocket: client });
}

/** Takes a Claude Code Channel or foreman WebSocket upgrade for instant dispatch delivery. Agents and people allowed. */
export async function acceptDispatch(request: Request, _ctx: Ctx, state: DurableObjectState): Promise<Response> {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return refuse(426, 'upgrade to a WebSocket');
  const { 0: client, 1: server } = new WebSocketPair();
  state.acceptWebSocket(server, ['dispatch']);
  return new Response(null, { status: 101, webSocket: client });
}

/** Tells every open UI socket the store changed, and every dispatch channel socket to check for jobs. */
export function announce(state: DurableObjectState): void {
  for (const socket of state.getWebSockets('ui')) {
    try {
      socket.send('{"type":"changed"}');
    } catch {
      // Closing or closed: it reconnects and reloads.
    }
  }
  for (const socket of state.getWebSockets('dispatch')) {
    try {
      socket.send('{"type":"dispatch"}');
    } catch {
      // Channel reconnects and polls.
    }
  }
}
