import { describe, expect, it, vi } from 'vitest';

vi.mock('workbox-precaching', () => ({ cleanupOutdatedCaches: vi.fn(), createHandlerBoundToURL: vi.fn(), precacheAndRoute: vi.fn() }));
vi.mock('workbox-routing', () => ({ NavigationRoute: class {}, registerRoute: vi.fn() }));

const { onNotificationClick, onPush } = await import('../src/sw');

const notice = {
  key: 'acme/kite/ios-app#2',
  question: 'Ship the beta?',
  minutes: 1,
  where: 'Kite',
  tag: 'decisions:Kite',
  url: '/#/ask/acme%2Fkite%2Fios-app%232',
  silent: false,
};

describe('the service worker push', () => {
  it.each([false, true])('shows the notice in the place of its project’s last one, sounding only when it is not silent: %s', async (silent) => {
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const waited: Promise<unknown>[] = [];
    onPush({ data: { json: () => ({ ...notice, silent }) }, waitUntil: (p: Promise<unknown>) => waited.push(p) } as never, { showNotification });
    await Promise.all(waited);
    expect(waited).toHaveLength(1);
    expect(showNotification).toHaveBeenCalledWith('Ship the beta?', { body: '1 min · Kite', tag: notice.tag, silent, renotify: !silent, data: notice.url });
  });

  it('shows nothing when the push has no data', () => {
    const showNotification = vi.fn();
    onPush({ data: null, waitUntil: vi.fn() } as never, { showNotification });
    expect(showNotification).not.toHaveBeenCalled();
  });
});

describe('a tap on the notification', () => {
  const tap = async (windows: unknown[]) => {
    const close = vi.fn();
    const openWindow = vi.fn().mockResolvedValue(null);
    const matchAll = vi.fn().mockResolvedValue(windows);
    const waited: Promise<unknown>[] = [];
    onNotificationClick({ notification: { close, data: notice.url }, waitUntil: (p: Promise<unknown>) => waited.push(p) } as never, { matchAll, openWindow });
    await Promise.all(waited);
    expect(waited).toHaveLength(1);
    expect(close).toHaveBeenCalled();
    return openWindow;
  };

  it('opens a new window at the ask when the app is not open', async () => {
    const openWindow = await tap([]);
    expect(openWindow).toHaveBeenCalledWith('/#/ask/acme%2Fkite%2Fios-app%232');
  });

  it('focuses an open window and sends it to the ask', async () => {
    const navigate = vi.fn().mockResolvedValue(null);
    const focus = vi.fn().mockResolvedValue({ navigate });
    const openWindow = await tap([{ focus }]);
    expect(focus).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/#/ask/acme%2Fkite%2Fios-app%232');
    expect(openWindow).not.toHaveBeenCalled();
  });
});
