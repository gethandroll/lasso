import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it } from 'vitest';
import type { Verify } from '../src/worker/access';
import { FakeFiles } from '../src/worker/fake-files';
import { FakeStore } from '../src/worker/fake-store';
import { handle } from '../src/worker/index';
import { route } from '../src/worker/router';
import type { Ctx } from '../src/worker/ctx';
import type { Caller } from '../src/shared/caller';

const T0 = '2026-12-01T00:00:00.000Z';
const T1 = '2026-12-01T00:05:00.000Z';
const enc = encodeURIComponent;
const person: Caller = { kind: 'person', email: 'me@example.com' };
const agent: Caller = { kind: 'agent', name: 'channel' };

const decision = {
  key: 'acme/app/alpha/agree',
  on: { plan: 'acme/app/alpha' },
  type: 'decision' as const,
  kind: 'plan' as const,
  question: 'Agree the plan?',
  summary: 'Decides whether to start building wave 1 of Alpha now or revise the contract first. Agree starts wave 1 immediately.',
  options: [{ label: 'Agree', effect: 'advance' as const }, { label: 'Send back' }],
  recommended: 0,
  attachments: [{ name: 'PLAN-alpha.md', type: 'text/markdown', key: 'acme/app/alpha/plan.md' }],
};

function setup(caller: Caller = person) {
  const store = new FakeStore();
  store.putPlan({ key: 'acme/app/alpha', repo: 'acme/app', title: 'Alpha plan', stage: 'planned', priority: 'high' }, T0);
  store.putUnit(
    { key: 'acme/app/alpha/u1', plan: 'acme/app/alpha', title: 'Alpha session', state: 'idle', session: 'sess-1', host: 'local', folder: '/code/app' },
    T0,
  );
  store.fileAsk(decision, T0);
  const state = { announced: 0 };
  const ctx: Ctx = { caller, store, files: new FakeFiles(), announce: () => void state.announced++, env: {} as Env, now: () => T1 };
  const send = (method: string, path: string, body?: unknown, as: Caller = caller) =>
    route(
      new Request(`https://lasso.test${path}`, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { ...ctx, caller: as },
    );
  return { store, state, send };
}

describe('dispatch queue, custom reply, undo and landing', () => {
  it('promotes a markdown attachment on a plan ask to plan.doc', () => {
    const { store } = setup();
    expect(store.plan('acme/app/alpha', T1)!.plan.doc).toMatchObject({ key: 'acme/app/alpha/plan.md' });
  });

  it('answering enqueues a dispatch, exposes pickup in inbox.recent, and claiming flips state', async () => {
    const { store, send } = setup();
    const ans = await send('POST', `/api/asks/${enc(decision.key)}/answer`, { answer: 0 });
    expect(ans.status).toBe(200);
    expect(store.plan('acme/app/alpha', T1)!.plan).toMatchObject({ stage: 'building', state: 'moving' });

    const list = (await (await send('GET', '/api/dispatch?status=pending', undefined, agent)).json()) as {
      dispatches: { id: string; kind: string; session?: string }[];
    };
    expect(list.dispatches).toHaveLength(1);
    expect(list.dispatches[0]).toMatchObject({ kind: 'answer', session: 'sess-1' });
    expect(store.inbox(T1).recent[0]!.dispatch?.status).toBe('pending');

    const claimed = await send('POST', `/api/dispatch/${enc(list.dispatches[0]!.id)}/claim`, { by: 'lasso-channel' }, agent);
    expect(claimed.status).toBe(200);
    expect(store.inbox(T1).recent[0]!.dispatch).toMatchObject({ status: 'claimed', claimed_by: 'lasso-channel' });

    const done = await send('POST', `/api/dispatch/${enc(list.dispatches[0]!.id)}/done`, undefined, agent);
    expect(done.status).toBe(200);
    expect(store.inbox(T1).recent[0]!.dispatch?.status).toBe('done');
  });

  it('supports custom text reply ("Say something else") without advancing stage', async () => {
    const { store, send } = setup();
    const res = await send('POST', `/api/asks/${enc(decision.key)}/answer`, { note: 'Split wave 1 into two smaller PRs first.' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'answered', note: 'Split wave 1 into two smaller PRs first.' });
    expect(store.plan('acme/app/alpha', T1)!.plan.stage).toBe('planned');
    const [job] = store.dispatches({ status: ['pending'] });
    expect(job!.prompt).toContain('Split wave 1 into two smaller PRs first.');
  });

  it('reopenAsk undoes an answer, cancels its pending dispatch, and restores previous stage', async () => {
    const { store, send } = setup();
    await send('POST', `/api/asks/${enc(decision.key)}/answer`, { answer: 0 });
    expect(store.plan('acme/app/alpha', T1)!.plan.stage).toBe('building');

    // Agents may not reopen
    expect((await send('POST', `/api/asks/${enc(decision.key)}/reopen`, undefined, agent)).status).toBe(403);

    const undo = await send('POST', `/api/asks/${enc(decision.key)}/reopen`, undefined, person);
    expect(undo.status).toBe(200);
    expect(await undo.json()).toMatchObject({ ask: { status: 'open' } });
    expect(store.plan('acme/app/alpha', T1)!.plan.stage).toBe('planned');
    expect(store.dispatches({ status: ['pending'] })).toEqual([]);
    expect(store.dispatches({ status: ['cancelled'] })).toHaveLength(1);
  });

  it('kickoff and nudge routes enqueue dispatches and are person-only', async () => {
    const { store, send } = setup();
    store.addIdea('acme/app', 'Offline cache', T0);
    expect((await send('POST', `/api/plans/${enc('acme/app/offline-cache')}/kickoff`, { stage: 'proposal' }, agent)).status).toBe(403);

    const kick = await send('POST', `/api/plans/${enc('acme/app/offline-cache')}/kickoff`, { stage: 'proposal', note: 'Keep it simple' }, person);
    expect(kick.status).toBe(200);
    expect(store.plan('acme/app/offline-cache', T1)!.plan).toMatchObject({ stage: 'proposal', state: 'moving' });

    const nudge = await send('POST', `/api/plans/${enc('acme/app/alpha')}/nudge`, { note: 'Check CI' }, person);
    expect(nudge.status).toBe(200);
    expect(store.dispatches({ plan: 'acme/app/alpha', status: ['pending'] })[0]).toMatchObject({ kind: 'nudge', summary: 'Nudge: Check CI' });
  });

  it('permission relay ask produces allow/deny dispatch behavior', async () => {
    const { store, send } = setup();
    store.fileAsk(
      {
        key: 'acme/app/alpha/perm-1',
        on: { plan: 'acme/app/alpha', unit: 'acme/app/alpha/u1' },
        type: 'decision',
        kind: 'question',
        permission_id: 'req-42',
        question: 'Allow Bash command pnpm release?',
        summary: 'Claude Code requests permission to run pnpm release in /code/app. Allow executes the command; Deny cancels it.',
        options: [
          { label: 'Allow', behavior: 'allow' },
          { label: 'Deny', behavior: 'deny' },
        ],
        recommended: 0,
      },
      T0,
    );
    await send('POST', `/api/asks/${enc('acme/app/alpha/perm-1')}/answer`, { answer: 0 });
    const [job] = store.dispatches({ status: ['pending'] });
    expect(job).toMatchObject({ kind: 'permission', permission_id: 'req-42', behavior: 'allow' });
  });

  it('keeps a session-made plan building while unmerged on preview and marks it done when landed on main', async () => {
    const { store, send } = setup();
    store.putPlan({ key: 'acme/app/feat', repo: 'acme/app', title: 'Feature work', stage: 'building', session_made: true }, T0);
    store.putUnit({ key: 'acme/app/feat/session', plan: 'acme/app/feat', title: 'Feature work', state: 'working', branch: 'feat' }, T0);
    await send('POST', `/api/plans/${enc('acme/app/feat')}/landing`, { where: 'preview', url: 'https://preview.example.com' }, agent);
    store.putUnit({ key: 'acme/app/feat/session', plan: 'acme/app/feat', title: 'Feature work', state: 'done', branch: 'feat' }, T1);
    expect(store.plan('acme/app/feat', T1)!.plan.stage).toBe('building');

    await send('POST', `/api/plans/${enc('acme/app/feat')}/landing`, { where: 'main' }, agent);
    expect(store.plan('acme/app/feat', T1)!.plan.stage).toBe('done');
  });

  it('lists all repos via GET /api/repos', async () => {
    const { store, send } = setup();
    store.putPlan({ key: 'acme/site/home', repo: 'acme/site', title: 'Home', stage: 'idea' }, T0);
    const res = await send('GET', '/api/repos');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ repos: ['acme/app', 'acme/site'] });
  });
});

const openSockets: WebSocket[] = [];
afterEach(() => {
  for (const s of openSockets.splice(0)) s.close();
});

describe('agent dispatch WebSocket (/api/dispatch/live)', () => {
  const verify: Verify = async (request, audiences) => {
    const token = request.headers.get('cf-access-jwt-assertion');
    if (!token) return null;
    const claims = JSON.parse(token) as { aud: string; email?: string; common_name?: string };
    return audiences.includes(claims.aud) ? claims : null;
  };
  const testEnv = { ...env, ACCESS_AUD: 'aud-site' } as Env;
  const agentClaims = { aud: 'aud-site', common_name: 'channel.access' };

  it('lets an agent subscribe and receive dispatch wakeups', async () => {
    const res = await handle(
      new Request('https://lasso.test/api/dispatch/live', {
        headers: { upgrade: 'websocket', 'cf-access-jwt-assertion': JSON.stringify(agentClaims) },
      }),
      testEnv,
      verify,
    );
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    ws.accept();
    openSockets.push(ws);
    const msgs: string[] = [];
    ws.addEventListener('message', (e) => msgs.push(String(e.data)));

    const key = 'acme/app/ws-plan';
    await handle(
      new Request(`https://lasso.test/api/plans/${enc(key)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'cf-access-jwt-assertion': JSON.stringify(agentClaims) },
        body: JSON.stringify({ key, repo: 'acme/app', title: 'WS plan' }),
      }),
      testEnv,
      verify,
    );
    await new Promise((r) => setTimeout(r, 80));
    expect(msgs).toEqual(['{"type":"dispatch"}']);
  });
});
