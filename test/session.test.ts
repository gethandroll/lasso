import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { Verify } from '../src/worker/access';
import type { Ctx } from '../src/worker/ctx';
import { FakeFiles } from '../src/worker/fake-files';
import { FakeStore } from '../src/worker/fake-store';
import { handle } from '../src/worker/index';
import { route } from '../src/worker/router';

const T0 = '2026-12-01T00:00:00.000Z';
const T1 = '2026-12-02T00:00:00.000Z';
const T2 = '2026-12-03T00:00:00.000Z';
const T3 = '2026-12-04T00:00:00.000Z';
const enc = encodeURIComponent;

const store = new FakeStore();
store.putPlan({ key: 'acme/app/alpha', repo: 'acme/app', title: 'Alpha', stage: 'building' }, T0);
store.putUnit({ key: 'acme/app/alpha/u1', plan: 'acme/app/alpha', title: 'Unit one' }, T0);
store.putUnit({ key: 'acme/app/alpha/u2', plan: 'acme/app/alpha', title: 'Unit two', session: 'sess-2' }, T1);
store.putPlan({ key: 'acme/app/feature-x', repo: 'acme/app', title: 'Feature x', stage: 'building' }, T0);
store.putUnit({ key: 'acme/app/feature-x/session', plan: 'acme/app/feature-x', title: 'On feature/x' }, T0);
const sitting = (key: string, unit?: string) =>
  ({ key: `acme/app/alpha/${key}`, on: { plan: 'acme/app/alpha', ...(unit ? { unit } : {}) }, type: 'sitting', question: 'Look.' }) as const;
store.fileAsk(sitting('plan-wide'), T0);
store.fileAsk(sitting('on-u1', 'acme/app/alpha/u1'), T0);
store.fileAsk(sitting('on-u2', 'acme/app/alpha/u2'), T1);
store.fileAsk(sitting('old'), T0);
store.fileAsk(sitting('new'), T0);
store.setAskStatus('acme/app/alpha/old', 'done', T1);
store.setAskStatus('acme/app/alpha/new', 'done', T3);

const ctx: Ctx = {
  caller: { kind: 'agent', name: 'session' },
  store,
  files: new FakeFiles(),
  announce: () => {
    throw new Error('a read announced');
  },
  env: {} as Env,
  now: () => T3,
};
const get = (query: Record<string, string>) => route(new Request(`https://lasso.test/api/session?${new URLSearchParams(query)}`), ctx);
const keys = (asks: { key: string }[]) => asks.map((ask) => ask.key);
const base = { repo: 'acme/app', branch: 'main', session: 'sess-2' };

describe('GET /api/session', () => {
  it('answers the unit found by session id, its plan, and the asks open on the unit or the plan', async () => {
    const response = await get(base);
    expect(response.status).toBe(200);
    const view = (await response.json()) as ReturnType<FakeStore['session']>;
    expect(view.unit?.key).toBe('acme/app/alpha/u2');
    expect(view.plan).toMatchObject({ key: 'acme/app/alpha', state: 'waits on you' });
    expect(keys(view.open)).toEqual(['acme/app/alpha/plan-wide', 'acme/app/alpha/on-u2']);
    expect(view).toEqual(store.session(base, T3));
  });
  it('answers the unit found by repo and branch, a branch feature/x finding acme/app/feature-x/session', async () => {
    const view = (await (await get({ repo: 'acme/app', branch: 'feature/x', session: 'sess-new' })).json()) as ReturnType<FakeStore['session']>;
    expect(view.unit?.key).toBe('acme/app/feature-x/session');
    expect(view.plan?.key).toBe('acme/app/feature-x');
  });
  it('answers an empty view, not an error, when there is no such unit', async () => {
    const response = await get({ repo: 'acme/app', branch: 'nowhere', session: 'nobody' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ unit: null, plan: null, open: [], settled: [], dispatches: [] });
  });
  it('leaves out an ask settled before since', async () => {
    const view = (await (await get({ ...base, since: T2 })).json()) as ReturnType<FakeStore['session']>;
    expect(keys(view.settled)).toEqual(['acme/app/alpha/new']);
    const older = (await (await get({ ...base, since: T0 })).json()) as ReturnType<FakeStore['session']>;
    expect(keys(older.settled)).toEqual(['acme/app/alpha/new', 'acme/app/alpha/old']);
  });
  it("takes the unit's last_at as since when there is none", async () => {
    // u2 last reported at T1: the ask closed at T1 is not later than it, the one closed at T3 is.
    const view = (await (await get(base)).json()) as ReturnType<FakeStore['session']>;
    expect(keys(view.settled)).toEqual(['acme/app/alpha/new']);
  });
  it('is 400 for a missing parameter or a since that is not a time', async () => {
    expect((await get({ repo: 'acme/app', branch: 'main' })).status).toBe(400);
    expect((await get({ branch: 'main', session: 'sess-2' })).status).toBe(400);
    expect((await get({ ...base, since: 'yesterday' })).status).toBe(400);
  });
  it('is not a route for another method', async () => {
    const response = await route(new Request(`https://lasso.test/api/session?${new URLSearchParams(base)}`, { method: 'POST' }), ctx);
    expect(response.status).not.toBe(200);
  });
});

describe('GET /api/session through the Access check', () => {
  const verify: Verify = async (request, audiences) => {
    const token = request.headers.get('cf-access-jwt-assertion');
    if (!token) return null;
    const claims = JSON.parse(token) as { aud: string; email?: string; common_name?: string };
    return audiences.includes(claims.aud) ? claims : null;
  };
  const testEnv = { ...env, ACCESS_AUD: 'aud-site' } as Env;
  const path = `/api/session?repo=${enc('acme/app')}&branch=${enc('feature/x')}&session=none`;
  const call = (claims?: object) =>
    handle(new Request(`https://lasso.test${path}`, { headers: claims ? { 'cf-access-jwt-assertion': JSON.stringify(claims) } : {} }), testEnv, verify);

  it('refuses a call with no Access token', async () => {
    expect((await call()).status).toBe(403);
  });
  it("lets an agent's token read, and answers the empty view from a store with no such unit", async () => {
    const response = await call({ aud: 'aud-site', common_name: 'agent.access' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ unit: null, plan: null, open: [], settled: [], dispatches: [], repo_plans: [], rules: [] });
  });
});
