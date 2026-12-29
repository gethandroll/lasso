import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../src/client';

afterEach(() => vi.unstubAllGlobals());

/** A stand-in Worker: records each call and answers `body` as JSON, or nothing with a 204. */
const worker = (body?: unknown) => {
  const fetched = vi.fn(async (_path: string, _init?: RequestInit) => (body === undefined ? new Response(null, { status: 204 }) : Response.json(body)));
  vi.stubGlobal('fetch', fetched);
  return fetched;
};

describe('the client and push', () => {
  it('reads the public push key from GET /api/health', async () => {
    const fetched = worker({ ok: true, commit: 'abc', vapid_public_key: 'BKey' });
    expect(await client.vapidKey()).toBe('BKey');
    expect(fetched).toHaveBeenCalledOnce();
    expect(fetched.mock.calls[0]![0]).toBe('/api/health');
    expect(fetched.mock.calls[0]![1]).toMatchObject({ method: 'GET' });
  });

  it('answers null while the Worker has no key', async () => {
    worker({ ok: true, commit: 'abc', vapid_public_key: null });
    expect(await client.vapidKey()).toBeNull();
  });

  it('posts a subscription and takes an answer with no body', async () => {
    const fetched = worker();
    const subscription = { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'p', auth: 'a' } };
    expect(await client.subscribePush(subscription)).toBeUndefined();
    expect(fetched.mock.calls[0]![0]).toBe('/api/push/subscribe');
    expect(fetched.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify(subscription) });
  });
});
