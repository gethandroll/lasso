import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { Verify } from '../src/worker/access';
import { handle } from '../src/worker/index';

// A stand-in for Access's keys: a request's token is the JSON of its claims, with the audience it was minted for.
const verify: Verify = async (request, audience) => {
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return null;
  const claims = JSON.parse(token) as { aud: string; email?: string; common_name?: string };
  return claims.aud === audience ? claims : null;
};
const testEnv = { ...env, ACCESS_AUD: 'aud-site' } as Env;
const get = (path: string, claims?: object, headers: Record<string, string> = {}) =>
  handle(
    new Request(`https://lasso.test${path}`, { headers: { ...headers, ...(claims ? { 'cf-access-jwt-assertion': JSON.stringify(claims) } : {}) } }),
    testEnv,
    verify,
  );

describe('the Access check', () => {
  it('refuses a request with no token, /api/health included', async () => {
    expect((await get('/api/health')).status).toBe(403);
    expect((await get('/api/plans')).status).toBe(403);
  });
  it('refuses a token minted for another audience', async () => {
    expect((await get('/api/health', { aud: 'aud-elsewhere', email: 'me@example.com' })).status).toBe(403);
  });
  it('refuses a token with neither an email nor a common name', async () => {
    expect((await get('/api/health', { aud: 'aud-site' })).status).toBe(403);
  });
  it('lets a person through on the site audience and answers health with the commit', async () => {
    const response = await get('/api/health', { aud: 'aud-site', email: 'me@example.com' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, commit: 'dev', vapid_public_key: null });
  });
  it('lets an agent, a service token with a common name and no email, through', async () => {
    expect((await get('/api/health', { aud: 'aud-site', common_name: 'agent.access' })).status).toBe(200);
  });
  it('throws away an x-lasso-caller header a client sent', async () => {
    // With no token the forged header changes nothing: still 403.
    expect((await get('/api/health', undefined, { 'x-lasso-caller': '{"kind":"person","email":"forged@example.com"}' })).status).toBe(403);
    // With an agent's token the object is told "agent", whatever the client's header claimed.
    const response = await get(
      '/api/whoami-is-not-a-route',
      { aud: 'aud-site', common_name: 'agent.access' },
      { 'x-lasso-caller': '{"kind":"person","email":"forged@example.com"}' },
    );
    expect(response.status).toBe(404);
  });
  it('refuses with no audience configured, as before wave 3 sets them', async () => {
    const response = await handle(
      new Request('https://lasso.test/api/health', { headers: { 'cf-access-jwt-assertion': JSON.stringify({ aud: '', email: 'me@example.com' }) } }),
      { ...env, ACCESS_AUD: '' } as Env,
      async (_request, audience) => (audience ? { email: 'x' } : null),
    );
    expect(response.status).toBe(403);
  });
  it('gives a kept film, whole or in part, only to someone signed in', async () => {
    const path = `/api/files/${encodeURIComponent('acme/app/film.mp4')}`;
    const agent = { aud: 'aud-site', common_name: 'agent.access' };
    const kept = await handle(
      new Request(`https://lasso.test${path}`, {
        method: 'PUT',
        headers: { 'content-type': 'video/mp4', 'cf-access-jwt-assertion': JSON.stringify(agent) },
        body: 'a film',
      }),
      testEnv,
      verify,
    );
    expect(kept.status).toBe(200);
    const range = { range: 'bytes=0-1' };
    for (const claims of [undefined, { aud: 'aud-elsewhere', email: 'me@example.com' }])
      for (const headers of [{}, range]) {
        const refused = await get(path, claims, headers);
        expect(refused.status).toBe(403);
        expect(await refused.text()).not.toContain('film');
      }
    const part = await get(path, { aud: 'aud-site', email: 'me@example.com' }, range);
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('a ');
  });
});
