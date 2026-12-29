import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { aroundEach, describe, expect, it } from 'vitest';
import { View } from '../src/shared/views';
import { SqliteStore } from '../src/worker/store/sqlite';
import { storeSuite } from './store-suite';

const T0 = '2026-12-01T00:00:00.000Z';
const T1 = '2026-12-02T00:00:00.000Z';
let named = 0;
const object = () => env.LASSO.get(env.LASSO.idFromName(`store-test-${named++}`));

describe('in its own object', () => {
  // A Durable Object's storage is reachable only inside that object, so each test here runs inside a new one.
  let storage: SqlStorage | undefined;
  aroundEach(async (runTest) => {
    await runInDurableObject(object(), async (_instance, state) => {
      storage = state.storage.sql;
      await runTest();
    });
    storage = undefined;
  });
  /** A fresh empty store: the test's own object, which no store has written to yet. */
  function make() {
    if (!storage) throw new Error('one store per test: the object has been used');
    const store = new SqliteStore(storage);
    storage = undefined;
    return store;
  }

  storeSuite('the SQLite store', make);

  it('edits a plan, a unit and an ask put again under their keys, and adds no row', () => {
    const sql = storage!;
    const store = make();
    const count = (table: string) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).one().n;
    store.putPlan({ key: 'acme/app/alpha', repo: 'acme/app', title: 'Alpha', stage: 'building' }, T0);
    store.putUnit({ key: 'acme/app/alpha/u1', plan: 'acme/app/alpha', title: 'Unit one' }, T0);
    store.fileAsk({ key: 'acme/app/alpha/look', on: { plan: 'acme/app/alpha' }, type: 'sitting', question: 'Look.' }, T0);
    store.putPlan({ key: 'acme/app/alpha', repo: 'acme/app', title: 'Alpha two', stage: 'building' }, T1);
    store.putUnit({ key: 'acme/app/alpha/u1', plan: 'acme/app/alpha', title: 'Unit one again', state: 'idle' }, T1);
    store.fileAsk({ key: 'acme/app/alpha/look', on: { plan: 'acme/app/alpha' }, type: 'sitting', question: 'Look again.' }, T1);
    expect([count('plan'), count('unit'), count('ask')]).toEqual([1, 1, 1]);
    const detail = store.plan('acme/app/alpha', T0)!;
    expect(detail.plan).toMatchObject({ title: 'Alpha two', captured: T0, moved: T0, state: 'waits on you' });
    expect(detail.units).toMatchObject([{ title: 'Unit one again', state: 'idle', last_at: T1 }]);
    expect(detail.asks).toMatchObject([{ question: 'Look again.', asked: T0, status: 'open' }]);
  });

  /** Puts a plan in the table as an older release stored it: whatever `extra` holds, a numeric priority or a key the plan no longer has. */
  function stored(sql: SqlStorage, key: string, extra: Record<string, unknown>) {
    const record = { key, repo: 'acme/app', title: key, stage: 'building', waves: [], attachments: [], captured: T0, moved: T0, ...extra };
    sql.exec('INSERT INTO plan (key, stage, moved, record) VALUES (?, ?, ?, ?)', key, 'building', T0, JSON.stringify(record));
  }

  it('reads a stored number as a word', () => {
    const sql = storage!;
    const store = make();
    stored(sql, 'acme/app/one', { priority: 1 });
    stored(sql, 'acme/app/two', { priority: 2 });
    stored(sql, 'acme/app/three', { priority: 3 });
    stored(sql, 'acme/app/word', { priority: 'low' });
    const priorities = (rows: ReturnType<SqliteStore['plans']>) => rows.groups.flatMap((group) => group.plans.map((plan) => [plan.key, plan.priority]));
    expect(priorities(store.plans(View.parse({ group: 'none' }), T1))).toEqual([
      ['acme/app/one', 'high'],
      ['acme/app/two', 'med'],
      ['acme/app/three', 'low'],
      ['acme/app/word', 'low'],
    ]);
    expect(store.plans(View.parse({ group: 'priority' }), T1).groups.map((group) => group.name)).toEqual(['high', 'med', 'low']);
    expect(store.plan('acme/app/one', T0)!.plan.priority).toBe('high');
    expect(store.moveStage('acme/app/three', 'done', T1).priority).toBe('low');
  });

  it('reads a plan stored with an initiative', () => {
    const sql = storage!;
    const store = make();
    stored(sql, 'acme/app/old', { priority: 2, initiative: 'launch' });
    const plan = store.plan('acme/app/old', T0)!.plan;
    expect(plan).toMatchObject({ key: 'acme/app/old', priority: 'med' });
    expect(plan).not.toHaveProperty('initiative');
    const row = store.plans(View.parse({ group: 'none' }), T1).groups[0]!.plans[0]!;
    expect(row).not.toHaveProperty('initiative');
    expect(row.priority).toBe('med');
    store.putPlan({ key: 'acme/app/old', repo: 'acme/app', title: 'Old', stage: 'building' }, T1);
    expect(JSON.parse(sql.exec<{ record: string }>('SELECT record FROM plan').one().record)).not.toHaveProperty('initiative');
  });

  it('lists asks and the inbox oldest first, whatever order they were filed in', () => {
    const store = make();
    store.putPlan({ key: 'acme/app/alpha', repo: 'acme/app', title: 'Alpha' }, T0);
    store.fileAsk({ key: 'acme/app/alpha/a', on: { plan: 'acme/app/alpha' }, type: 'sitting', question: 'Look.' }, T1);
    store.fileAsk({ key: 'acme/app/alpha/b', on: { plan: 'acme/app/alpha' }, type: 'sitting', question: 'Look.' }, T0);
    expect(store.asks({}).map((ask) => ask.key)).toEqual(['acme/app/alpha/b', 'acme/app/alpha/a']);
    expect(store.inbox().sittings[0]!.steps.map((step) => step.key)).toEqual(['acme/app/alpha/b', 'acme/app/alpha/a']);
  });
});

it('keeps what step 1 held when the push step runs on a store that has records', async () => {
  await runInDurableObject(object(), (_instance, state) => {
    const sql = state.storage.sql;
    // The object's own store has run every step: put it back to what step 1 left, before the steps that came after.
    sql.exec('DROP TABLE push_subscriptions');
    sql.exec('DROP TABLE dispatch');
    sql.exec('DROP TABLE rule');
    sql.exec('DELETE FROM schema WHERE step > 1');
    expect(sql.exec("SELECT name FROM sqlite_master WHERE name = 'push_subscriptions'").toArray()).toEqual([]);
    sql.exec(
      'INSERT INTO plan (key, stage, moved, record) VALUES (?, ?, ?, ?)',
      'acme/app/alpha',
      'building',
      T0,
      JSON.stringify({
        key: 'acme/app/alpha',
        repo: 'acme/app',
        title: 'Alpha',
        stage: 'building',
        priority: 'med',
        waves: [],
        attachments: [],
        captured: T0,
        moved: T0,
      }),
    );
    sql.exec(
      'INSERT INTO unit (key, plan, state, record) VALUES (?, ?, ?, ?)',
      'acme/app/alpha/u1',
      'acme/app/alpha',
      'working',
      JSON.stringify({ key: 'acme/app/alpha/u1', plan: 'acme/app/alpha', title: 'Unit one', state: 'working', attempts: 1, pulls: [], last_at: T0 }),
    );
    sql.exec(
      'INSERT INTO ask (key, plan, status, asked, record) VALUES (?, ?, ?, ?, ?)',
      'acme/app/alpha/look',
      'acme/app/alpha',
      'open',
      T0,
      JSON.stringify({
        key: 'acme/app/alpha/look',
        on: { plan: 'acme/app/alpha' },
        type: 'sitting',
        kind: 'question',
        question: 'Look.',
        options: [],
        attachments: [],
        where: 'phone',
        minutes: 1,
        status: 'open',
        asked: T0,
      }),
    );

    const store = new SqliteStore(sql);
    expect(sql.exec<{ step: number }>('SELECT max(step) AS step FROM schema').one().step).toBe(4);
    expect(store.rules()).toEqual([]);
    expect(store.plan('acme/app/alpha', T0)).toMatchObject({
      plan: { title: 'Alpha', state: 'moving' },
      units: [{ key: 'acme/app/alpha/u1' }],
      asks: [{ key: 'acme/app/alpha/look' }],
    });
    const subscription = { endpoint: 'https://push.example/one', keys: { p256dh: 'p', auth: 'a' } };
    store.putSubscription(subscription);
    expect(new SqliteStore(sql).subscriptions()).toEqual([subscription]);
  });
});

it('gives back what it kept after the object is evicted', async () => {
  const stub = object();
  const first = await runInDurableObject(stub, (instance, state) => {
    const store = new SqliteStore(state.storage.sql);
    store.putPlan({ key: 'acme/app/alpha', repo: 'acme/app', title: 'Alpha', stage: 'building', waves: [{ name: 'One' }] }, T0);
    store.putUnit({ key: 'acme/app/alpha/u1', plan: 'acme/app/alpha', wave: 'One', title: 'Unit one' }, T0);
    store.fileAsk({ key: 'acme/app/alpha/install', on: { plan: 'acme/app/alpha', unit: 'acme/app/alpha/u1' }, type: 'sitting', question: 'Install it.' }, T1);
    return instance;
  });
  await evictDurableObject(stub);
  const [second, detail, asks] = await runInDurableObject(stub, (instance, state) => {
    const store = new SqliteStore(state.storage.sql);
    return [instance, store.plan('acme/app/alpha', T0), store.asks({ status: ['open'] })] as const;
  });
  expect(second).not.toBe(first);
  expect(detail).toMatchObject({
    plan: { key: 'acme/app/alpha', title: 'Alpha', stage: 'building', state: 'moving', captured: T0, waves: [{ name: 'One', state: 'running' }] },
    units: [{ key: 'acme/app/alpha/u1', wave: 'One', state: 'working', last_at: T0 }],
    asks: [{ key: 'acme/app/alpha/install', on: { unit: 'acme/app/alpha/u1' }, asked: T1 }],
  });
  expect(asks.map((ask) => ask.key)).toEqual(['acme/app/alpha/install']);
});
