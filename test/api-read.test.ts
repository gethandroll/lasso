import { describe, expect, it } from 'vitest';
import type { Ctx } from '../src/worker/ctx';
import { FakeFiles } from '../src/worker/fake-files';
import { FakeStore } from '../src/worker/fake-store';
import { route } from '../src/worker/router';

const T0 = '2026-12-01T00:00:00.000Z';
const T1 = '2026-12-02T00:00:00.000Z';
const enc = encodeURIComponent;

const store = new FakeStore();
store.putPlan(
  {
    key: 'acme/app/alpha',
    repo: 'acme/app',
    title: 'Alpha',
    stage: 'building',
    priority: 'high',
    waves: [{ name: 'One' }],
    attachments: [{ name: 'Spec', type: 'application/pdf', url: 'https://example.com/spec.pdf' }],
  },
  T0,
);
store.putPlan({ key: 'acme/app/beta', repo: 'acme/app', title: 'Beta', stage: 'planned', priority: 'med' }, T1);
store.putPlan({ key: 'acme/site/gamma', repo: 'acme/site', title: 'Gamma', stage: 'building', priority: 'low' }, T0);
store.putUnit({ key: 'acme/app/alpha/u1', plan: 'acme/app/alpha', wave: 'One', title: 'Unit one' }, T0);
store.putUnit({ key: 'acme/site/gamma/u1', plan: 'acme/site/gamma', title: 'Unit one' }, T0);
store.fileAsk(
  {
    key: 'acme/app/alpha/gate',
    on: { plan: 'acme/app/alpha', wave: 'One' },
    type: 'decision',
    summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
    kind: 'gate',
    question: 'Land it?',
    options: [{ label: 'Yes' }, { label: 'No' }],
    recommended: 0,
  },
  T0,
);
store.fileAsk(
  { key: 'acme/app/alpha/install', on: { plan: 'acme/app/alpha' }, type: 'sitting', question: 'Install the build.', where: 'device', minutes: 5 },
  T1,
);
store.fileAsk({ key: 'acme/app/alpha/call', on: { plan: 'acme/app/alpha' }, type: 'sitting', question: 'Ring the vendor.', where: 'phone', minutes: 2 }, T1);
store.fileAsk({ key: 'acme/app/beta/sign', on: { plan: 'acme/app/beta' }, type: 'sitting', question: 'Sign the form.', where: 'device', minutes: 3 }, T1);
store.fileAsk({ key: 'acme/app/beta/late', on: { plan: 'acme/app/beta' }, type: 'sitting', question: 'File the return.', where: 'desk' }, T0);
store.fileAsk({ key: 'acme/app/beta/soon', on: { plan: 'acme/app/beta' }, type: 'sitting', question: 'Book the slot.', where: 'phone' }, T0);
store.setAskStatus('acme/app/beta/late', 'snoozed', T1, '2026-12-09T00:00:00.000Z');
store.setAskStatus('acme/app/beta/soon', 'snoozed', T1, '2026-12-04T00:00:00.000Z');

const ctx: Ctx = {
  caller: { kind: 'agent', name: 'reader' },
  store,
  files: new FakeFiles(),
  announce: () => {
    throw new Error('a read announced');
  },
  env: {} as Env,
  now: () => T1,
};
const get = (path: string) => route(new Request(`https://lasso.test${path}`), ctx);

describe('GET /api/brief', () => {
  it("answers the coordinator's brief as text, for the repos named", async () => {
    const all = (await (await get('/api/brief')).json()) as { text: string };
    expect(all.text.split('\n').filter((line) => line.startsWith('acme/'))).toEqual(['acme/app', 'acme/site']);
    const site = (await (await get('/api/brief?repo=acme/site')).json()) as { text: string };
    expect(site.text).toBe(
      'acme/site\n  plan building gamma · quiet · no now · Gamma · Unit one silent\nPut `now` on the 1 marked: where each plan stands and what comes next, in plain words.',
    );
  });
});

describe('GET /api/plans/:key', () => {
  it('answers the plan with its waves, units, asks and attachments, the key in one encoded segment', async () => {
    const response = await get(`/api/plans/${enc('acme/app/alpha')}`);
    expect(response.status).toBe(200);
    const detail = (await response.json()) as ReturnType<FakeStore['plan']> & object;
    expect(detail.plan.waves).toEqual([{ name: 'One', state: 'running' }]);
    expect(detail.plan.attachments.map((file) => file.name)).toEqual(['Spec']);
    expect(detail.units.map((unit) => unit.key)).toEqual(['acme/app/alpha/u1']);
    expect(detail.asks.map((ask) => ask.key).sort()).toEqual(['acme/app/alpha/call', 'acme/app/alpha/gate', 'acme/app/alpha/install']);
    expect(detail).toEqual(store.plan('acme/app/alpha', T1));
  });
  it('lists asks by state and plan, and is 400 for a state that is not one', async () => {
    const all = (await (await get('/api/asks?status=open,snoozed')).json()) as { asks: { key: string }[] };
    expect(all.asks.map((ask) => ask.key)).toEqual(store.asks({ status: ['open', 'snoozed'] }).map((ask) => ask.key));
    const one = (await (await get(`/api/asks?plan=${enc('acme/site/gamma')}`)).json()) as { asks: unknown[] };
    expect(one.asks).toEqual(store.asks({ plan: 'acme/site/gamma' }));
    expect((await get('/api/asks?status=lost')).status).toBe(400);
  });
  it('is 404 for an unknown key', async () => {
    expect((await get(`/api/plans/${enc('acme/app/nowhere')}`)).status).toBe(404);
  });
});

describe('GET /api/inbox', () => {
  it('splits decisions from sittings by place, with the minutes of each place', async () => {
    const response = await get('/api/inbox');
    expect(response.status).toBe(200);
    const inbox = (await response.json()) as ReturnType<FakeStore['inbox']>;
    expect(inbox.decisions.map((ask) => [ask.key, ask.plan_title, ask.repo])).toEqual([['acme/app/alpha/gate', 'Alpha', 'acme/app']]);
    expect(inbox.sittings.map((place) => [place.where, place.minutes, place.steps.map((step) => step.key)]).sort()).toEqual([
      ['device', 8, ['acme/app/alpha/install', 'acme/app/beta/sign']],
      ['phone', 2, ['acme/app/alpha/call']],
    ]);
    expect(inbox).toEqual(store.inbox(T1));
  });
  it('lists later asks soonest first', async () => {
    const inbox = (await (await get('/api/inbox')).json()) as ReturnType<FakeStore['inbox']>;
    expect(inbox.later.map((ask) => [ask.key, ask.until, ask.plan_title])).toEqual([
      ['acme/app/beta/soon', '2026-12-04T00:00:00.000Z', 'Beta'],
      ['acme/app/beta/late', '2026-12-09T00:00:00.000Z', 'Beta'],
    ]);
  });
});

describe('GET /api/owing', () => {
  it('answers what each unit owes, and no unit that owes nothing', async () => {
    const answer = async () => (await (await get('/api/owing')).json()) as { repos: string[]; units: unknown[] };
    const owing = async () => (await answer()).units;
    expect((await answer()).repos).toEqual(['acme/app', 'acme/site']);
    expect(await owing()).toEqual([]);
    store.putUnit({ key: 'acme/app/alpha/owes', plan: 'acme/app/alpha', title: 'Owes', state: 'done', owes: 'Merge #41 when CI is green.' }, T0);
    expect(await owing()).toEqual([{ key: 'acme/app/alpha/owes', repo: 'acme/app', owes: 'Merge #41 when CI is green.' }]);
    store.putUnit({ key: 'acme/app/alpha/owes', plan: 'acme/app/alpha', state: 'done', owes: '' }, T0);
    expect(await owing()).toEqual([]);
  });
});
