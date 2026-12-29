import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { base64url } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AskInput } from '../src/shared/records';
import { CALLER } from '../src/worker/ctx';
import { SqliteStore } from '../src/worker/store/sqlite';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let named = 0;
const object = () => env.LASSO.get(env.LASSO.idFromName(`alarm-test-${named++}`));
type Stub = ReturnType<typeof object>;

const PLAN = { key: 'acme/app/alpha', repo: 'acme/app', title: 'Alpha', stage: 'planned' } as const;
const decision = (key: string) =>
  ({
    key,
    on: { plan: PLAN.key as string },
    type: 'decision' as const,
    question: 'Go on?',
    summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
    options: [{ label: 'Yes' }, { label: 'No' }],
    recommended: 0,
  }) satisfies AskInput;
const sitting = (key: string) => ({ key, on: { plan: PLAN.key }, type: 'sitting', question: 'Look.' }) as const;
const ASK = 'acme/app/alpha/look';
const person = JSON.stringify({ kind: 'person', email: 'me@example.com' });

/** One write through the object, as a person's would be: the object announces it and arms its alarm. */
async function touch(stub: Stub, title: string) {
  const response = await stub.fetch(
    new Request('https://lasso.test/api/plans/acme%2Fapp%2Ftouch', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', [CALLER]: person },
      body: JSON.stringify({ key: 'acme/app/touch', repo: 'acme/app', title, stage: 'planned' }),
    }),
  );
  expect(response.status).toBe(200);
  await sleep(50);
}

/** A new object with plan alpha and whatever `seed` puts in its store at `now`, so an ask can be put in the past; then one write arms the alarm. */
async function arranged(seed: (store: SqliteStore, now: number) => void = () => {}) {
  const stub = object();
  const now = Date.now();
  await runInDurableObject(stub, (_instance, state) => {
    const store = new SqliteStore(state.storage.sql);
    store.putPlan(PLAN, iso(now - 3 * DAY));
    seed(store, now);
  });
  await touch(stub, 'Touch');
  return { stub, now };
}
const alarmOf = (stub: Stub) => runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
const inStore = <T>(stub: Stub, read: (store: SqliteStore) => T) => runInDurableObject(stub, (_instance, state) => read(new SqliteStore(state.storage.sql)));
const statuses = (stub: Stub) => inStore(stub, (store) => store.asks({}).map((ask) => [ask.key, ask.status]));
const unitStates = (stub: Stub) => inStore(stub, (store) => store.plan(PLAN.key, iso(Date.now()))!.units.map((unit) => unit.state));

/** Snoozes ask `key`, a task unless `ask` makes another, from a day ago until `until`. */
function snooze(store: SqliteStore, key: string, now: number, until: number, ask: typeof sitting | typeof decision = sitting) {
  store.fileAsk(ask(key), iso(now - DAY));
  store.setAskStatus(key, 'snoozed', iso(now - DAY), iso(until));
}

/**
 * Brings what waits due, as the clock would: every snoozed ask's `until` and every unit's `last_at` moved into the past, the
 * alarm left as it was set. (An alarm set in the past fires by itself, before the test can look at what it did.)
 */
async function falls(stub: Stub) {
  await runInDurableObject(stub, (_instance, state) => {
    const sql = state.storage.sql;
    const now = Date.now();
    sql.exec("UPDATE ask SET record = json_set(record, '$.until', ?) WHERE status = 'snoozed'", iso(now - HOUR));
    sql.exec("UPDATE unit SET record = json_set(record, '$.last_at', ?)", iso(now - 25 * HOUR));
  });
}

/** A browser's push subscription: well formed, which is all the fake push service asks. */
async function subscription(endpoint: string) {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  return { endpoint, keys: { p256dh: base64url.encode(raw), auth: base64url.encode(crypto.getRandomValues(new Uint8Array(16))) } };
}

/** Gives the object VAPID keys to push with, and a push service that records each endpoint it is sent to. */
async function pushing(stub: Stub) {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  await runInDurableObject(stub, (instance) => {
    Object.assign((instance as unknown as { env: Env }).env, { VAPID_PUBLIC_KEY: base64url.encode(raw), VAPID_PRIVATE_KEY: jwk.d });
  });
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Request(input, init).url);
    return new Response(null, { status: 201 });
  });
  return sent;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the object's alarm", () => {
  it('opens a due ask and pushes once', async () => {
    const endpoint = 'https://push.example/a';
    const kept = await subscription(endpoint);
    const { stub } = await arranged((store, now) => {
      snooze(store, ASK, now, now + HOUR, decision);
      store.putSubscription(kept);
    });
    await falls(stub);
    const sent = await pushing(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await statuses(stub)).toContainEqual([ASK, 'open']);
    expect(await inStore(stub, (store) => store.asks({}).find((ask) => ask.key === ASK))).not.toHaveProperty('until');
    expect(sent).toEqual([endpoint]);
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    expect(sent).toEqual([endpoint]);
  });

  it('opens a due task and sends nothing', async () => {
    const kept = await subscription('https://push.example/a');
    const { stub } = await arranged((store, now) => {
      snooze(store, ASK, now, now + HOUR);
      store.putSubscription(kept);
    });
    await falls(stub);
    const sent = await pushing(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await statuses(stub)).toContainEqual([ASK, 'open']);
    expect(sent).toEqual([]);
  });

  it('tells once of a task due tomorrow, and sets the alarm for one due later', async () => {
    const day = (ms: number) => iso(ms).slice(0, 10);
    const kept = await subscription('https://push.example/a');
    const { stub, now } = await arranged((store, at) => {
      store.fileAsk({ ...sitting(ASK), due: day(at + 10 * DAY) }, iso(at));
      store.putSubscription(kept);
    });
    expect(await alarmOf(stub)).toBe(Date.parse(day(now + 10 * DAY)) - 8 * HOUR);
    const sent = await pushing(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(sent).toEqual([]);
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec("UPDATE ask SET record = json_set(record, '$.due', ?)", day(Date.now()));
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(sent).toEqual(['https://push.example/a']);
    await touch(stub, 'Again');
    await runDurableObjectAlarm(stub);
    expect(sent).toEqual(['https://push.example/a']);
  });

  it('leaves an ask that is not due', async () => {
    const { stub, now } = await arranged((store, at) => snooze(store, ASK, at, at + 2 * HOUR));
    const sent = await pushing(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await statuses(stub)).toContainEqual([ASK, 'snoozed']);
    expect(await inStore(stub, (store) => store.inbox().later.map((ask) => ask.until))).toEqual([iso(now + 2 * HOUR)]);
    expect(sent).toEqual([]);
  });

  it('sets the alarm to the earliest time', async () => {
    const soonest = await arranged((store, now) => {
      snooze(store, ASK, now, now + 3 * HOUR);
      snooze(store, 'acme/app/alpha/other', now, now + 2 * HOUR);
      store.putUnit({ key: 'acme/app/alpha/u1', plan: PLAN.key, title: 'Unit', session: 's1' }, iso(now - 20 * HOUR));
    });
    expect(await alarmOf(soonest.stub)).toBe(soonest.now + 2 * HOUR);
    const quiet = await arranged((store, now) => {
      snooze(store, ASK, now, now + 3 * HOUR);
      store.putUnit({ key: 'acme/app/alpha/u1', plan: PLAN.key, title: 'Unit', session: 's1' }, iso(now - 23 * HOUR));
    });
    expect(await alarmOf(quiet.stub)).toBe(quiet.now + HOUR);
  });

  it('sets no alarm with nothing waiting', async () => {
    const { stub } = await arranged();
    expect(await alarmOf(stub)).toBeNull();
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  });

  it('unsets the alarm once what waited has been dealt with', async () => {
    const { stub } = await arranged((store, now) => snooze(store, ASK, now, now + HOUR));
    await falls(stub);
    expect(await alarmOf(stub)).not.toBeNull();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await alarmOf(stub)).toBeNull();
  });

  it('opens a snoozed ask with no time the first time the alarm runs', async () => {
    const { stub } = await arranged((store, now) => snooze(store, ASK, now, now + DAY));
    await runInDurableObject(stub, (_instance, state) => {
      const record = JSON.parse(state.storage.sql.exec<{ record: string }>('SELECT record FROM ask').one().record) as { until?: string };
      delete record.until;
      state.storage.sql.exec('UPDATE ask SET record = ?', JSON.stringify(record));
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await statuses(stub)).toContainEqual([ASK, 'open']);
  });

  it('announces to open pages after waking an ask', async () => {
    const { stub } = await arranged((store, now) => snooze(store, ASK, now, now + HOUR));
    await falls(stub);
    const response = await stub.fetch(new Request('https://lasso.test/api/live', { headers: { upgrade: 'websocket', [CALLER]: person } }));
    expect(response.status).toBe(101);
    const socket = response.webSocket!;
    socket.accept();
    const messages: string[] = [];
    socket.addEventListener('message', (event) => {
      messages.push(String(event.data));
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await sleep(100);
    expect(messages).toEqual(['{"type":"changed"}']);
    socket.close();
  });

  it('marks a quiet session unit done and leaves its plan at its stage', async () => {
    const { stub } = await arranged((store, now) => {
      store.putUnit({ key: 'acme/app/alpha/u1', plan: PLAN.key, title: 'Unit', session: 's1' }, iso(now - 23 * HOUR));
    });
    await falls(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await unitStates(stub)).toEqual(['done']);
    expect(await inStore(stub, (store) => store.plan(PLAN.key, iso(Date.now()))!.plan)).toMatchObject({ stage: 'planned', state: 'next' });
    expect(await alarmOf(stub)).toBeNull();
  });

  it('sets no alarm for a failed or done session unit', async () => {
    const { stub } = await arranged((store, now) => {
      store.putUnit({ key: 'acme/app/alpha/u1', plan: PLAN.key, title: 'Failed', session: 's1', state: 'failed' }, iso(now - 25 * HOUR));
      store.putUnit({ key: 'acme/app/alpha/u2', plan: PLAN.key, title: 'Done', session: 's2', state: 'done' }, iso(now - 25 * HOUR));
    });
    expect(await alarmOf(stub)).toBeNull();
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    expect(await unitStates(stub)).toEqual(['failed', 'done']);
  });
});
