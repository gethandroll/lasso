import { base64url, decodeProtectedHeader, jwtVerify } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Caller } from '../src/shared/caller';
import type { PushPayload } from '../src/shared/records';
import type { Ctx } from '../src/worker/ctx';
import { FakeFiles } from '../src/worker/fake-files';
import { FakeStore } from '../src/worker/fake-store';
import { mcp } from '../src/worker/mcp/server';
import { notifyDated, notifyOpened } from '../src/worker/push';
import { route } from '../src/worker/router';

const NOW = '2026-12-01T00:00:00.000Z';
const agent: Caller = { kind: 'agent', name: 'builder' };
const person: Caller = { kind: 'person', email: 'me@example.com' };
const enc = encodeURIComponent;

const plan = { key: 'acme/app/alpha', repo: 'acme/app', title: 'Alpha' };
const decision = {
  key: 'acme/app/alpha/gate',
  on: { plan: plan.key },
  type: 'decision',
  summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
  kind: 'gate',
  question: 'Land it?',
  options: [{ label: 'Yes' }, { label: 'No' }],
  recommended: 0,
  minutes: 3,
  where: 'desk',
};
const payload: PushPayload = {
  key: decision.key,
  question: 'Land it?',
  minutes: 3,
  where: 'No project',
  tag: 'decisions:No project',
  url: `/#/ask/${enc(decision.key)}`,
  silent: false,
};

const bytes = (buffer: ArrayBuffer | Uint8Array) => (buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const text = (value: string) => new TextEncoder().encode(value);

/** A VAPID keypair as the Worker is given it: the uncompressed public point and the JWK's `d`, both base64url. */
async function vapidKeys() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = bytes((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  return { verify: pair.publicKey, publicKey: base64url.encode(raw), privateKey: jwk.d! };
}

/** A browser's subscription: an ECDH P-256 keypair's raw public key as `p256dh` and 16 random bytes as `auth`. */
async function browser(endpoint: string) {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const raw = bytes((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    subscription: { endpoint, keys: { p256dh: base64url.encode(raw), auth: base64url.encode(auth) } },
    privateKey: pair.privateKey,
    publicRaw: raw,
    auth,
  };
}
type Browser = Awaited<ReturnType<typeof browser>>;

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return bytes(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** Decrypts an aes128gcm body (RFC 8188) with the browser's keys, as RFC 8291 sets out. */
async function decrypt(body: Uint8Array, to: Browser): Promise<unknown> {
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
  const idLength = body[20]!;
  const senderRaw = body.slice(21, 21 + idLength);
  const ciphertext = body.slice(21 + idLength);
  expect(idLength).toBe(65);
  expect(ciphertext.length).toBeLessThanOrEqual(recordSize);

  const sender = await crypto.subtle.importKey('raw', senderRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  // workerd reads `public`; its types name the field `$public`.
  const ecdh = { name: 'ECDH', public: sender } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const secret = bytes(await crypto.subtle.deriveBits(ecdh, to.privateKey, 256));
  const ikm = await hkdf(to.auth, secret, concat(text('WebPush: info\0'), to.publicRaw, senderRaw), 32);
  const cek = await hkdf(salt, ikm, text('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, text('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const padded = bytes(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ciphertext));

  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  expect(padded[end]).toBe(2);
  return JSON.parse(new TextDecoder().decode(padded.slice(0, end)));
}

type Sent = { url: string; headers: Headers; body: Uint8Array };

/** A fake push service: records every request and answers each endpoint the status set for it, else 201. */
function pushService(answers: Record<string, number | 'throw'> = {}) {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    sent.push({ url: request.url, headers: request.headers, body: bytes(await request.arrayBuffer()) });
    const answer = answers[request.url];
    if (answer === 'throw') throw new TypeError('network down');
    return new Response(null, { status: answer ?? 201 });
  });
  return sent;
}

let keys: Awaited<ReturnType<typeof vapidKeys>>;
beforeEach(async () => {
  keys = await vapidKeys();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function setup(caller: Caller, env: Partial<Env> & { VAPID_PRIVATE_KEY?: string } = { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey }) {
  const store = new FakeStore();
  store.putPlan(plan, NOW);
  const ctx: Ctx = {
    caller,
    store,
    files: new FakeFiles(),
    announce: () => {},
    env: { ACCESS_TEAM_DOMAIN: 'acme.cloudflareaccess.com', ...env } as Env,
    now: () => NOW,
  };
  const send = (method: string, path: string, body?: unknown) =>
    route(
      new Request(`https://lasso.test${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      ctx,
    );
  return { store, ctx, send };
}

/** Checks one request is a Web Push from these VAPID keys that decrypts, for this browser, to the ask's payload. */
async function expectPush(sent: Sent, to: Browser) {
  expect(sent.url).toBe(to.subscription.endpoint);
  expect(sent.headers.get('content-encoding')).toBe('aes128gcm');
  expect(sent.headers.get('ttl')).toBe('86400');
  expect(sent.headers.get('urgency')).toBe('high');
  const vapid = /^vapid t=([^,\s]+), k=([A-Za-z0-9_-]+)$/.exec(sent.headers.get('authorization') ?? '');
  expect(vapid).not.toBeNull();
  const [, jwt, k] = vapid!;
  expect(k).toBe(keys.publicKey);
  expect(decodeProtectedHeader(jwt!).alg).toBe('ES256');
  const { payload: claims } = await jwtVerify(jwt!, keys.verify, { audience: new URL(to.subscription.endpoint).origin });
  expect(claims.sub).toBe('https://acme.cloudflareaccess.com');
  expect(JSON.stringify(sent)).not.toContain(keys.privateKey);
  expect(await decrypt(sent.body, to)).toEqual(payload);
}

describe('POST and DELETE /api/push/subscribe', () => {
  it('keeps a subscription', async () => {
    const { send, store } = setup(person);
    const { subscription } = await browser('https://push.example/a');
    const response = await send('POST', '/api/push/subscribe', subscription);
    expect(response.status).toBe(204);
    expect(store.subscriptions()).toEqual([subscription]);
  });
  it('keeps it once when sent twice', async () => {
    const { send, store } = setup(person);
    const { subscription } = await browser('https://push.example/a');
    expect((await send('POST', '/api/push/subscribe', subscription)).status).toBe(204);
    expect((await send('POST', '/api/push/subscribe', subscription)).status).toBe(204);
    expect(store.subscriptions()).toEqual([subscription]);
  });
  it('forgets a subscription by its endpoint', async () => {
    const { send, store } = setup(person);
    const a = (await browser('https://push.example/a')).subscription;
    const b = (await browser('https://push.example/b')).subscription;
    await send('POST', '/api/push/subscribe', a);
    await send('POST', '/api/push/subscribe', b);
    const response = await send('DELETE', '/api/push/subscribe', { endpoint: a.endpoint });
    expect(response.status).toBe(204);
    expect(store.subscriptions()).toEqual([b]);
  });
  it("refuses an agent's token 403 on both, and keeps nothing", async () => {
    const { send, store } = setup(agent);
    const { subscription } = await browser('https://push.example/a');
    store.putSubscription(subscription);
    const keep = await send('POST', '/api/push/subscribe', (await browser('https://push.example/b')).subscription);
    expect(keep.status).toBe(403);
    expect(await keep.json()).toMatchObject({ error: 'only a person' });
    expect((await send('DELETE', '/api/push/subscribe', { endpoint: subscription.endpoint })).status).toBe(403);
    expect(store.subscriptions()).toEqual([subscription]);
  });
  it('is 400 for a subscription without keys', async () => {
    const { send, store } = setup(person);
    expect((await send('POST', '/api/push/subscribe', { endpoint: 'https://push.example/a' })).status).toBe(400);
    expect(store.subscriptions()).toEqual([]);
  });
});

describe('an ask that becomes open', () => {
  it('filed by the REST route, sends each kept subscription one push that decrypts to the payload', async () => {
    const { send, store } = setup(agent);
    const a = await browser('https://push.example/a');
    const b = await browser('https://other.example/b');
    store.putSubscription(a.subscription);
    store.putSubscription(b.subscription);
    const sent = pushService();
    expect((await send('POST', '/api/asks', decision)).status).toBe(200);
    expect(sent).toHaveLength(2);
    await expectPush(
      sent.find((request) => request.url === a.subscription.endpoint)!,
      a,
    );
    await expectPush(
      sent.find((request) => request.url === b.subscription.endpoint)!,
      b,
    );
  });
  it('filed by the MCP tool file_ask, sends the same', async () => {
    const { ctx, store } = setup(agent);
    const a = await browser('https://push.example/a');
    store.putSubscription(a.subscription);
    const sent = pushService();
    const response = await mcp(
      new Request('https://lasso.test/mcp', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'file_ask', arguments: decision } }),
      }),
      ctx,
    );
    expect(((await response.json()) as { result: { isError?: boolean } }).result.isError).toBeFalsy();
    expect(sent).toHaveLength(1);
    await expectPush(sent[0]!, a);
  });
  it('put again from snoozed, sends one push', async () => {
    const { send, store } = setup(person);
    const a = await browser('https://push.example/a');
    store.fileAsk(decision as never, NOW);
    store.setAskStatus(decision.key, 'snoozed', NOW, '2999-01-01T00:00:00.000Z');
    store.putSubscription(a.subscription);
    const sent = pushService();
    expect((await send('POST', '/api/asks', decision)).status).toBe(200);
    expect(store.asks({})[0]?.status).toBe('open');
    expect(sent).toHaveLength(1);
    await expectPush(sent[0]!, a);
  });
  it('sends nothing while either key is unset', async () => {
    const { send, store } = setup(agent, { VAPID_PUBLIC_KEY: keys.publicKey });
    store.putSubscription((await browser('https://push.example/a')).subscription);
    const sent = pushService();
    expect((await send('POST', '/api/asks', decision)).status).toBe(200);
    expect(sent).toHaveLength(0);
  });
});

describe('an ask that does not become open', () => {
  async function opened(caller: Caller) {
    const setupResult = setup(caller);
    setupResult.store.fileAsk(decision as never, NOW);
    setupResult.store.putSubscription((await browser('https://push.example/a')).subscription);
    return { ...setupResult, sent: pushService() };
  }
  it('sends nothing on close', async () => {
    const { send, sent } = await opened(agent);
    expect((await send('POST', `/api/asks/${enc(decision.key)}/close`, { status: 'done', reason: 'Landed' })).status).toBe(200);
    expect(sent).toHaveLength(0);
  });
  it('sends nothing on answer', async () => {
    const { send, sent } = await opened(person);
    expect((await send('POST', `/api/asks/${enc(decision.key)}/answer`, { answer: 0 })).status).toBe(200);
    expect(sent).toHaveLength(0);
  });
  it('sends nothing for an open ask put again', async () => {
    const { send, sent } = await opened(agent);
    expect((await send('POST', '/api/asks', { ...decision, question: 'Land it now?' })).status).toBe(200);
    expect(sent).toHaveLength(0);
  });
});

describe('a push service that fails', () => {
  it('answering 410 or 404 has its subscription forgotten, and the others kept', async () => {
    const { send, store } = setup(agent);
    const gone = await browser('https://push.example/gone');
    const missing = await browser('https://push.example/missing');
    const kept = await browser('https://push.example/kept');
    for (const { subscription } of [gone, missing, kept]) store.putSubscription(subscription);
    const sent = pushService({ [gone.subscription.endpoint]: 410, [missing.subscription.endpoint]: 404 });
    expect((await send('POST', '/api/asks', decision)).status).toBe(200);
    expect(sent).toHaveLength(3);
    expect(store.subscriptions()).toEqual([kept.subscription]);
  });
  it('answering 500, or not answering, leaves the ask in the store and the subscription kept', async () => {
    const { send, store } = setup(agent);
    const failing = await browser('https://push.example/failing');
    const down = await browser('https://push.example/down');
    store.putSubscription(failing.subscription);
    store.putSubscription(down.subscription);
    const sent = pushService({ [failing.subscription.endpoint]: 500, [down.subscription.endpoint]: 'throw' });
    const response = await send('POST', '/api/asks', decision);
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(2);
    expect(store.asks({}).map((ask) => [ask.key, ask.status])).toEqual([[decision.key, 'open']]);
    expect(store.subscriptions()).toHaveLength(2);
  });
});

describe('one notice for each project', () => {
  const DAY = 86_400_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const now = Date.parse(NOW);
  /** A store with a plan in Kite and one in Dev, a browser that is told, and what it was told, decrypted. */
  async function told() {
    const made = setup(agent);
    made.store.putPlan({ key: 'acme/kite/a', repo: 'acme/kite', title: 'A' }, NOW);
    made.store.putPlan({ key: 'acme/lasso/b', repo: 'acme/lasso', title: 'B', due: '2026-12-09' }, NOW);
    const to = await browser('https://push.example/a');
    made.store.putSubscription(to.subscription);
    const sent = pushService();
    const notices = () => Promise.all(sent.map(({ body }) => decrypt(body, to))) as Promise<PushPayload[]>;
    const ask = (planKey: string, name: string, more: object = {}) =>
      made.send('POST', '/api/asks', { ...decision, key: `${planKey}/${name}`, on: { plan: planKey }, ...more });
    return { ...made, notices, ask };
  }
  const task = { type: 'sitting', kind: 'question', options: [], recommended: undefined, summary: undefined };

  it('sounds when a project had no decision open, then only changes the number, and each project has its own', async () => {
    const { ask, notices } = await told();
    await ask('acme/kite/a', 'one');
    await ask('acme/kite/a', 'two', { question: 'Ship it?' });
    await ask('acme/lasso/b', 'three');
    expect((await notices()).map(({ question, minutes, where, tag, silent }) => [question, minutes, where, tag, silent])).toEqual([
      ['Land it?', 3, 'Kite', 'decisions:Kite', false],
      ['2 decisions, first: Land it?', 6, 'Kite', 'decisions:Kite', true],
      ['Land it?', 3, 'Dev', 'decisions:Dev', false],
    ]);
    expect((await notices())[1]!.url).toBe('/#/inbox?project=Kite&list=decisions');
  });
  it('sounds again once the project had none left', async () => {
    const { ask, notices, store } = await told();
    await ask('acme/kite/a', 'one');
    store.answerAsk('acme/kite/a/one', 0, NOW);
    await ask('acme/kite/a', 'two');
    expect((await notices()).map(({ silent }) => silent)).toEqual([false, false]);
  });
  it('sends one notice for several decisions that open at once, and it sounds', async () => {
    const { ctx, notices, store } = await told();
    const opened = ['one', 'two'].map((name) => store.fileAsk({ ...decision, key: `acme/kite/a/${name}`, on: { plan: 'acme/kite/a' } } as never, NOW).ask);
    await notifyOpened(ctx, opened);
    expect(await notices()).toMatchObject([{ question: '2 decisions, first: Land it?', silent: false }]);
  });
  it('sends nothing for a task, dated or not, when it is filed', async () => {
    const { ask, notices } = await told();
    expect((await ask('acme/kite/a', 'plain', task)).status).toBe(200);
    expect((await ask('acme/kite/a', 'dated', { ...task, due: '2026-12-30' })).status).toBe(200);
    expect(await notices()).toEqual([]);
  });
  it('tells of a dated task the day before, once for each date, by its own date or its plan’s', async () => {
    const { ask, ctx, notices, store } = await told();
    await ask('acme/kite/a', 'plain', task);
    await ask('acme/kite/a', 'dated', { ...task, question: 'Renew it', due: '2026-12-05' });
    await ask('acme/lasso/b', 'by-plan', { ...task, question: 'Sign it' });
    const at = async (when: string) => notifyDated(ctx, store.remind(when));
    await at('2026-12-04T15:59:00.000Z');
    expect(await notices()).toEqual([]);
    await at('2026-12-04T16:00:00.000Z');
    await at('2026-12-04T17:00:00.000Z');
    expect(await notices()).toMatchObject([{ question: 'By Saturday, Dec 5: Renew it', minutes: 3, where: 'Kite', silent: false }]);
    // Filed again as it is, the owner is not told again; with another date, they are.
    await ask('acme/kite/a', 'dated', { ...task, question: 'Renew it', due: '2026-12-05' });
    await at('2026-12-04T18:00:00.000Z');
    expect(await notices()).toHaveLength(1);
    await ask('acme/kite/a', 'dated', { ...task, question: 'Renew it', due: '2026-12-07' });
    await at('2026-12-06T16:00:00.000Z');
    await at('2026-12-08T16:00:00.000Z');
    expect((await notices()).slice(1).map(({ question }) => question)).toEqual(['By Monday, Dec 7: Renew it', 'By Wednesday, Dec 9: Sign it']);
  });
  it('tells of no task whose day is over, or that is done, and still tells of one set aside', async () => {
    const { ask, store } = await told();
    for (const name of ['late', 'done', 'aside']) await ask('acme/kite/a', name, { ...task, due: '2026-12-05' });
    store.setAskStatus('acme/kite/a/done', 'done', NOW);
    store.setAskStatus('acme/kite/a/aside', 'snoozed', NOW, iso(now + 30 * DAY));
    expect(store.remind('2026-12-06T00:00:00.000Z')).toEqual([]);
    expect(store.remind('2026-12-05T10:00:00.000Z').map(({ ask: { key }, day }) => [key, day])).toEqual([
      ['acme/kite/a/late', '2026-12-05'],
      ['acme/kite/a/aside', '2026-12-05'],
    ]);
  });
  it('sounds for a permission, whose session waits, though the project has a decision open, and opens it', async () => {
    const { ask, notices } = await told();
    await ask('acme/kite/a', 'one');
    const options = [
      { label: 'Allow', behavior: 'allow' },
      { label: 'Deny', behavior: 'deny' },
    ];
    await ask('acme/kite/a', 'perm', { kind: 'question', question: 'Run the script?', permission_id: 'p1', options });
    expect((await notices())[1]).toMatchObject({
      question: 'Run the script?',
      tag: 'decisions:Kite',
      silent: false,
      url: `/#/ask/${enc('acme/kite/a/perm')}`,
    });
  });
  it('never reads "undefined" to the service worker installed before notices were by project', async () => {
    const { ask, ctx, notices, store } = await told();
    await ask('acme/kite/a', 'one');
    await ask('acme/kite/a', 'two');
    for (const name of ['x', 'y']) await ask('acme/kite/a', name, { ...task, due: '2026-12-05' });
    await notifyDated(ctx, store.remind('2026-12-05T00:00:00.000Z'));
    // What that worker made of a push: title, body, and the ask a tap opens.
    const read = (await notices()).map((ask: Record<string, unknown>) => [ask.question, `${ask.minutes} min · ${ask.where}`, ask.key]);
    expect(read).toEqual([
      ['Land it?', '3 min · Kite', 'acme/kite/a/one'],
      ['2 decisions, first: Land it?', '6 min · Kite', 'acme/kite/a/one'],
      ['By Saturday, Dec 5: 2 tasks, first: Land it?', '6 min · Kite', 'acme/kite/a/x'],
    ]);
  });
});
