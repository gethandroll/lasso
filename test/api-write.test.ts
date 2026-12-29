import { describe, expect, it } from 'vitest';
import type { Caller } from '../src/shared/caller';
import type { Ctx } from '../src/worker/ctx';
import { FakeFiles } from '../src/worker/fake-files';
import { FakeStore } from '../src/worker/fake-store';
import { route } from '../src/worker/router';

const NOW = '2026-12-01T00:00:00.000Z';
const agent: Caller = { kind: 'agent', name: 'builder' };
const person: Caller = { kind: 'person', email: 'me@example.com' };
const enc = encodeURIComponent;

const plan = { key: 'acme/app/alpha', repo: 'acme/app', title: 'Alpha', stage: 'planned' };
const unit = { key: 'acme/app/alpha/u1', plan: plan.key, title: 'Unit one' };
const decision = {
  key: 'acme/app/alpha/gate',
  on: { plan: plan.key },
  type: 'decision',
  summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
  kind: 'gate',
  question: 'Land it?',
  options: [{ label: 'Yes' }, { label: 'No' }],
  recommended: 0,
};
const sitting = { key: 'acme/app/alpha/install', on: { plan: plan.key }, type: 'sitting', question: 'Install the build.', where: 'device' };

/** A store with one plan, a decision and a sitting step open, and a context that counts announcements. */
function setup(caller: Caller) {
  const store = new FakeStore();
  store.putPlan({ ...plan, stage: 'planned' } as never, NOW);
  store.putUnit(unit, NOW);
  store.fileAsk(decision as never, NOW);
  store.fileAsk(sitting as never, NOW);
  const state = { announced: 0 };
  const ctx: Ctx = { caller, store, files: new FakeFiles(), announce: () => void state.announced++, env: {} as Env, now: () => NOW };
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    route(
      new Request(`https://lasso.test${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      }),
      ctx,
    );
  return { store, state, send };
}

const forAnyone = (key: string) =>
  [
    ['PUT', `/api/plans/${enc('acme/app/new')}`, { key: 'acme/app/new', repo: 'acme/app', title: 'New' }],
    ['PUT', `/api/units/${enc('acme/app/alpha/u2')}`, { key: 'acme/app/alpha/u2', plan: key, title: 'Unit two' }],
    ['POST', '/api/asks', { ...sitting, key: 'acme/app/alpha/sign', question: 'Sign the form.' }],
    ['POST', `/api/asks/${enc(sitting.key)}/close`, { status: 'done', reason: 'Installed already' }],
  ] as const;
const forAPerson = [
  ['POST', '/api/ideas', { repo: 'acme/app', title: 'Share sheet' }],
  ['POST', `/api/asks/${enc(decision.key)}/status`, { status: 'snoozed', until: '2999-01-01T00:00:00.000Z' }],
  ['POST', `/api/asks/${enc(decision.key)}/answer`, { answer: 0 }],
  ['POST', `/api/plans/${enc(plan.key)}/stage`, { stage: 'building' }],
  ['POST', `/api/plans/${enc(plan.key)}/park`, { reason: 'Not now' }],
] as const;
const snapshot = (store: FakeStore) =>
  JSON.stringify([
    store.plans({ group: 'none', sort: 'age', filters: { stage: ['idea', 'planned', 'building', 'done', 'dropped', 'proposal'] } }, NOW),
    store.asks({}),
  ]);

describe('an agent', () => {
  it('may put plans and units, file asks and close an ask', async () => {
    const { send, state } = setup(agent);
    for (const [method, path, body] of forAnyone(plan.key)) {
      const response = await send(method, path, body);
      expect(response.status, `${method} ${path}`).toBe(200);
      expect(await response.json()).toMatchObject({ key: 'key' in body ? body.key : decodeURIComponent(path.split('/')[3]!) });
    }
    expect(state.announced).toBe(4);
  });
  it('may close an ask as dropped, with a reason', async () => {
    const { send, store } = setup(agent);
    const response = await send('POST', `/api/asks/${enc(decision.key)}/close`, { status: 'dropped', reason: 'No longer matters' });
    expect(response.status).toBe(200);
    expect(store.asks({ status: ['dropped'] })[0]).toMatchObject({ key: decision.key, reason: 'No longer matters' });
  });
  it('is refused 403 on every person-only route, and the store is left as it was', async () => {
    const { send, store, state } = setup(agent);
    const before = snapshot(store);
    for (const [method, path, body] of forAPerson) {
      const response = await send(method, path, body);
      expect(response.status, path).toBe(403);
      expect(await response.json()).toMatchObject({ error: 'only a person' });
    }
    expect(snapshot(store)).toBe(before);
    expect(state.announced).toBe(0);
  });
  it('is refused before the body is read, even when the body is wrong', async () => {
    const { send } = setup(agent);
    expect((await send('POST', '/api/ideas', { nonsense: true })).status).toBe(403);
  });
});

describe('a person', () => {
  it('may call every route', async () => {
    const { send, state } = setup(person);
    for (const [method, path, body] of [...forAnyone(plan.key), ...forAPerson]) {
      const response = await send(method, path, body);
      expect(response.status, `${method} ${path}`).toBe(200);
    }
    expect(state.announced).toBe(9);
  });
  it('answers an ask and the plan moves on', async () => {
    const { send, store } = setup(person);
    const response = await send('POST', `/api/asks/${enc(decision.key)}/answer`, { answer: 1 });
    expect(await response.json()).toMatchObject({ status: 'answered', answer: 1 });
    expect(store.plan(plan.key, NOW)!.asks.map((ask) => ask.key)).toEqual([sitting.key]);
  });
  it('moves a stage', async () => {
    const { send, store } = setup(person);
    const response = await send('POST', `/api/plans/${enc(plan.key)}/stage`, { stage: 'done' });
    expect(await response.json()).toMatchObject({ key: plan.key, stage: 'done' });
    expect(store.plan(plan.key, NOW)!.plan.stage).toBe('done');
  });
});

describe('a plan put with another stage', () => {
  for (const [caller, text] of [
    [agent, 'Moved to building by an agent'],
    [person, 'Moved to building'],
  ] as const)
    it(`by ${caller.kind === 'agent' ? 'an agent' : 'a person'} reads "${text}"`, async () => {
      const { send, store } = setup(caller);
      expect((await send('PUT', `/api/plans/${enc(plan.key)}`, { key: plan.key, stage: 'building' })).status).toBe(200);
      expect(store.plan(plan.key, NOW)!.plan.events.at(-1)).toEqual({ at: NOW, kind: 'stage', text });
    });
});

describe('who filed an ask, over the plugin route', () => {
  it('keeps whether an agent or a person did, and no more of either', async () => {
    for (const caller of [agent, person]) {
      const response = await setup(caller).send('POST', '/api/asks', { ...sitting, stated_name: 'Claude Code' });
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ stated_name: 'Claude Code', filed_by: caller.kind });
      expect(text).not.toMatch(/builder|me@example/);
    }
  });
});

describe('archiving over the stage route', () => {
  it('a person archives a plan', async () => {
    const { send, store } = setup(person);
    const response = await send('POST', `/api/plans/${enc(plan.key)}/stage`, { stage: 'archived' });
    expect(await response.json()).toMatchObject({ key: plan.key, stage: 'archived' });
    expect(store.plan(plan.key, NOW)!.plan.stage).toBe('archived');
  });
});

describe('parking over the park and unpark routes', () => {
  it('a person parks a plan with a trigger and unparks it back to planned', async () => {
    const { send, store } = setup(person);
    const parked = await send('POST', `/api/plans/${enc(plan.key)}/park`, { reason: 'Agreed, not now', when: 'after launch' });
    expect(await parked.json()).toMatchObject({ stage: 'parked', parked: { from: 'planned', when: 'after launch' } });
    const back = await send('POST', `/api/plans/${enc(plan.key)}/unpark`);
    expect(await back.json()).toMatchObject({ stage: 'planned' });
    expect(store.plan(plan.key, NOW)!.plan.parked).toBeUndefined();
  });
  it('refuses a park with both a date and a trigger, and an agent unparking', async () => {
    expect(
      (await setup(person).send('POST', `/api/plans/${enc(plan.key)}/park`, { reason: 'x', until: '2999-01-01T08:00:00.000Z', when: 'later' })).status,
    ).toBe(400);
    expect((await setup(agent).send('POST', `/api/plans/${enc(plan.key)}/unpark`)).status).toBe(403);
  });
});

describe('deleting a standing rule', () => {
  it("is a person's: an agent is refused, a person deletes the rule an answer set, and an unknown one is 404", async () => {
    const { send, store } = setup(person);
    store.fileAsk(
      {
        ...decision,
        key: 'acme/app/alpha/land',
        lands: 'https://github.com/acme/app/pull/7',
        options: [{ label: 'Land' }, { label: 'Always', standing: { base: 'preview', paths: ['docs/**'] } }],
      } as never,
      NOW,
    );
    store.answerAsk('acme/app/alpha/land', 1, NOW);
    const [rule] = store.rules('acme/app');
    expect((await setup(agent).send('DELETE', `/api/rules/${enc(rule!.key)}`)).status).toBe(403);
    const response = await send('DELETE', `/api/rules/${enc(rule!.key)}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ key: rule!.key });
    expect(store.rules('acme/app')).toEqual([]);
    expect((await send('DELETE', `/api/rules/${enc(rule!.key)}`)).status).toBe(404);
  });
});

describe('the Origin rule', () => {
  it('refuses a write from a foreign origin', async () => {
    const { send, store, state } = setup(person);
    const before = snapshot(store);
    for (const [method, path, body] of [...forAnyone(plan.key), ...forAPerson]) {
      expect((await send(method, path, body, { origin: 'https://elsewhere.example' })).status, path).toBe(403);
    }
    expect(snapshot(store)).toBe(before);
    expect(state.announced).toBe(0);
  });
  it("lets a write from the site's own origin through", async () => {
    const { send } = setup(person);
    expect((await send('POST', '/api/ideas', { repo: 'acme/app', title: 'Share sheet' }, { origin: 'https://lasso.test' })).status).toBe(200);
  });
});

describe('a bad write', () => {
  it('is 400 without a JSON content type, or with a body that is not JSON', async () => {
    const { send, state } = setup(agent);
    expect((await send('PUT', `/api/plans/${enc('acme/app/new')}`, plan, { 'content-type': 'text/plain' })).status).toBe(400);
    expect((await send('POST', '/api/asks', '{not json')).status).toBe(400);
    expect(state.announced).toBe(0);
  });
  it('is 400 naming the field that fails its schema', async () => {
    const { send, state } = setup(agent);
    const response = await send('PUT', `/api/plans/${enc('acme/app/new')}`, { key: 'acme/app/new', repo: 'acme/app', title: 'a'.repeat(101) });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('title');
    const close = await send('POST', `/api/asks/${enc(sitting.key)}/close`, { status: 'answered', reason: 'x' });
    expect(close.status).toBe(400);
    expect(JSON.stringify(await close.json())).toContain('status');
    const stage = await setup(person).send('POST', `/api/plans/${enc(plan.key)}/stage`, { stage: 'sideways' });
    expect(stage.status).toBe(400);
    expect(JSON.stringify(await stage.json())).toContain('stage');
    expect(state.announced).toBe(0);
  });
  it("is 400 when the body's key is not the path's", async () => {
    const { send, state, store } = setup(agent);
    const response = await send('PUT', `/api/plans/${enc('acme/app/other')}`, { key: 'acme/app/new', repo: 'acme/app', title: 'New' });
    expect(response.status).toBe(400);
    expect(store.plan('acme/app/new', NOW)).toBeNull();
    expect(store.plan('acme/app/other', NOW)).toBeNull();
    expect((await send('PUT', `/api/units/${enc('acme/app/alpha/u9')}`, unit)).status).toBe(400);
    expect(state.announced).toBe(0);
  });
  it('is 400 when the store refuses, and 404 for a key that is not there', async () => {
    const { send, state } = setup(person);
    expect((await send('POST', '/api/asks', { ...sitting, key: 'acme/app/x/ask', on: { plan: 'acme/app/nowhere' } })).status).toBe(404);
    expect((await send('POST', `/api/asks/${enc('acme/app/none')}/answer`, { answer: 0 })).status).toBe(404);
    expect((await send('POST', `/api/asks/${enc('acme/app/none')}/status`, { status: 'snoozed', until: '2999-01-01T00:00:00.000Z' })).status).toBe(404);
    expect((await send('POST', `/api/asks/${enc('acme/app/none')}/close`, { status: 'done', reason: 'x' })).status).toBe(404);
    expect((await send('POST', `/api/plans/${enc('acme/app/none')}/stage`, { stage: 'done' })).status).toBe(404);
    expect((await send('POST', `/api/asks/${enc(decision.key)}/answer`, { answer: 7 })).status).toBe(400);
    expect(state.announced).toBe(0);
  });
  it('is 404 for a path that is not a route', async () => {
    const { send } = setup(person);
    expect((await send('PUT', '/api/plans/', plan)).status).toBe(404);
    expect((await send('DELETE', `/api/plans/${enc(plan.key)}`)).status).toBe(404);
  });
});

describe('a read', () => {
  it('announces nothing', async () => {
    const { send, state } = setup(person);
    for (const path of ['/api/now', `/api/plans/${enc(plan.key)}`, '/api/inbox']) expect((await send('GET', path)).status).toBe(200);
    expect(state.announced).toBe(0);
  });
});

describe('setting an ask aside', () => {
  const path = `/api/asks/${enc(decision.key)}/status`;
  it('snoozes until a time', async () => {
    const { store, send } = setup(person);
    const until = '2999-01-01T00:00:00.000Z';
    expect((await send('POST', path, { status: 'snoozed', until })).status).toBe(200);
    expect(store.asks({}).find((ask) => ask.key === decision.key)).toMatchObject({ status: 'snoozed', until });
  });
  it('refuses a snooze with no time', async () => {
    const { send } = setup(person);
    expect((await send('POST', path, { status: 'snoozed' })).status).toBe(400);
  });
  it('refuses a snooze in the past', async () => {
    const { send } = setup(person);
    expect((await send('POST', path, { status: 'snoozed', until: '2000-01-01T00:00:00.000Z' })).status).toBe(400);
  });
  it('an opened ask has no until', async () => {
    const { store, send } = setup(person);
    await send('POST', path, { status: 'snoozed', until: '2999-01-01T00:00:00.000Z' });
    await send('POST', path, { status: 'open' });
    expect(store.asks({}).find((ask) => ask.key === decision.key)).not.toHaveProperty('until');
  });
});
