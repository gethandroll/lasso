import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it } from 'vitest';
import type { Verify } from '../src/worker/access';
import { handle } from '../src/worker/index';

const verify: Verify = async (request, audiences) => {
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return null;
  const claims = JSON.parse(token) as { aud: string; email?: string; common_name?: string };
  return audiences.includes(claims.aud) ? claims : null;
};
const testEnv = { ...env, ACCESS_AUD: 'aud-site' } as Env;
type Claims = { aud: string; email?: string; common_name?: string };
const person: Claims = { aud: 'aud-site', email: 'me@example.com' };
const agent: Claims = { aud: 'aud-site', common_name: 'agent.access' };

const send = (path: string, claims?: object, init: RequestInit = {}) =>
  handle(
    new Request(`https://lasso.test${path}`, {
      ...init,
      headers: { ...(claims ? { 'cf-access-jwt-assertion': JSON.stringify(claims) } : {}), ...(init.headers as Record<string, string>) },
    }),
    testEnv,
    verify,
  );

const open: WebSocket[] = [];
afterEach(() => {
  for (const socket of open.splice(0)) socket.close();
});

/** A person's socket, with the messages it has received so far. */
async function connect() {
  const response = await send('/api/live', person, { headers: { upgrade: 'websocket' } });
  expect(response.status).toBe(101);
  const socket = response.webSocket!;
  socket.accept();
  open.push(socket);
  const messages: string[] = [];
  socket.addEventListener('message', (event) => {
    messages.push(String(event.data));
  });
  return messages;
}

let count = 0;
const write = (claims = person) => {
  const key = `acme/app/live${++count}`;
  return send(`/api/plans/${encodeURIComponent(key)}`, claims, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, repo: 'acme/app', title: 'Live' }),
  });
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe('the live socket', () => {
  it('gives a person a socket that hears one change per write', async () => {
    const messages = await connect();
    expect((await write()).status).toBe(200);
    await settle();
    expect(messages).toEqual(['{"type":"changed"}']);
  });
  it('tells every socket', async () => {
    const first = await connect();
    const second = await connect();
    expect((await write(agent)).status).toBe(200);
    await settle();
    expect(first).toEqual(['{"type":"changed"}']);
    expect(second).toEqual(['{"type":"changed"}']);
  });
  it('sends nothing for a read', async () => {
    const messages = await connect();
    expect((await send('/api/now', person)).status).toBe(200);
    await settle();
    expect(messages).toEqual([]);
  });
  it('refuses a request with no token and gives no socket', async () => {
    const response = await send('/api/live', undefined, { headers: { upgrade: 'websocket' } });
    expect(response.status).toBe(403);
    expect(response.webSocket).toBeNull();
  });
  it('refuses an agent', async () => {
    const response = await send('/api/live', agent, { headers: { upgrade: 'websocket' } });
    expect(response.status).toBe(403);
    expect(response.webSocket).toBeNull();
  });
  it('asks a person who did not upgrade to upgrade', async () => {
    expect((await send('/api/live', person)).status).toBe(426);
  });
});
