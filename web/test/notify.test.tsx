import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../src/client';
import { clearNotices, Notify } from '../src/ui/notify';

// Web Push's public key as the Worker serves it: base64url. "AQID_w" is the bytes 1, 2, 3, 255.
const KEY = 'AQID_w';
const unsubscribe = vi.fn();
const subscription = {
  endpoint: 'https://push.example/abc',
  keys: { p256dh: 'p', auth: 'a' },
  unsubscribe,
  toJSON: () => ({ endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' } }),
};

let existing: unknown;
let permission: NotificationPermission;
const subscribe = vi.fn();
const requestPermission = vi.fn();

beforeEach(() => {
  existing = null;
  permission = 'granted';
  unsubscribe.mockReset().mockResolvedValue(true);
  subscribe.mockReset().mockImplementation(async () => subscription);
  requestPermission.mockReset().mockImplementation(async () => permission);
  const registration = { pushManager: { getSubscription: async () => existing, subscribe } };
  vi.stubGlobal('navigator', { serviceWorker: { ready: Promise.resolve(registration) } });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { requestPermission });
  vi.spyOn(client, 'vapidKey').mockResolvedValue(KEY);
  vi.spyOn(client, 'subscribePush').mockResolvedValue(undefined);
  vi.spyOn(client, 'unsubscribePush').mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const bell = () => screen.findByRole('button', { name: 'Notifications' });
const pressed = (button: HTMLElement) => button.getAttribute('aria-pressed');

describe('Notify', () => {
  it('is a bell that asks, subscribes with the key as bytes, posts the subscription and then reads pressed', async () => {
    render(<Notify />);
    const button = await bell();
    expect(pressed(button)).toBe('false');
    expect(button.querySelector('svg')).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(pressed(button)).toBe('true'));
    expect(requestPermission).toHaveBeenCalled();
    expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3, 255]) });
    expect(client.subscribePush).toHaveBeenCalledWith(subscription.toJSON());
  });

  it('stays off when permission is refused', async () => {
    permission = 'denied';
    render(<Notify />);
    fireEvent.click(await bell());
    await waitFor(() => expect(requestPermission).toHaveBeenCalled());
    expect(subscribe).not.toHaveBeenCalled();
    expect(client.subscribePush).not.toHaveBeenCalled();
    expect(pressed(screen.getByRole('button', { name: 'Notifications' }))).toBe('false');
  });

  it('is pressed on load when already subscribed', async () => {
    existing = subscription;
    render(<Notify />);
    expect(pressed(await bell())).toBe('true');
  });

  it('turns notifications off', async () => {
    existing = subscription;
    render(<Notify />);
    const button = await bell();
    fireEvent.click(button);
    await waitFor(() => expect(pressed(button)).toBe('false'));
    expect(unsubscribe).toHaveBeenCalled();
    expect(client.unsubscribePush).toHaveBeenCalledWith(subscription.endpoint);
  });

  it('stays on when the unsubscribe fails', async () => {
    existing = subscription;
    vi.mocked(client.unsubscribePush).mockRejectedValue(new Error('offline'));
    render(<Notify />);
    const button = await bell();
    fireEvent.click(button);
    await waitFor(() => expect(client.unsubscribePush).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 10));
    expect(pressed(button)).toBe('true');
  });

  it('is absent when the Worker has no key', async () => {
    vi.mocked(client.vapidKey).mockResolvedValue(null);
    const { container } = render(<Notify />);
    await waitFor(() => expect(client.vapidKey).toHaveBeenCalled());
    expect(container.textContent).toBe('');
    expect(container.querySelector('button')).toBeNull();
  });

  it.each([
    ['no service worker', () => vi.stubGlobal('navigator', {})],
    ['no PushManager', () => Reflect.deleteProperty(window, 'PushManager')],
    ['no Notification', () => Reflect.deleteProperty(window, 'Notification')],
  ])('is absent with %s', async (_name, remove) => {
    remove();
    const { container } = render(<Notify />);
    await new Promise((done) => setTimeout(done, 10));
    expect(container.querySelector('button')).toBeNull();
    expect(client.vapidKey).not.toHaveBeenCalled();
  });

  it('takes down the notice of each project with no decision open any more, and leaves the others', async () => {
    const closed: string[] = [];
    const getNotifications = async ({ tag }: { tag: string }) => [{ close: () => closed.push(tag) }];
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => ({ getNotifications }) } });
    await clearNotices(['Kite', 'No project']);
    expect(closed).toEqual(['decisions:Marketing', 'decisions:Operations', 'decisions:Dev']);
  });
});
