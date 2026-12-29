import { useEffect, useState } from 'preact/hooks';
import { noticeTag, PROJECT_NAMES } from '../../../src/shared/projects';
import { client } from '../client';

const hasPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** The Worker's public key arrives as base64url; the browser wants bytes. */
function keyBytes(key: string) {
  const binary = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Takes down the notice of each project that has no decision open any more. `open` names the projects that have one. */
export async function clearNotices(open: string[]) {
  if (!hasPush()) return;
  const registration = await navigator.serviceWorker.getRegistration();
  for (const project of PROJECT_NAMES) {
    if (open.includes(project)) continue;
    for (const notice of (await registration?.getNotifications({ tag: noticeTag(project) })) ?? []) notice.close();
  }
}

/** The bell: absent where the browser has no push or the Worker has no key; otherwise a button that is pressed while notifications are on. */
export function Notify() {
  const [state, setState] = useState<'absent' | 'off' | 'on'>('absent');
  const [key, setKey] = useState<string>();

  useEffect(() => {
    if (!hasPush()) return;
    let current = true;
    (async () => {
      const vapid = await client.vapidKey();
      if (!vapid) return;
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (!current) return;
      setKey(vapid);
      setState(subscription ? 'on' : 'off');
    })().catch(() => {});
    return () => {
      current = false;
    };
  }, []);

  const subscribe = async () => {
    if (key === undefined || (await Notification.requestPermission()) !== 'granted') return;
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    await client.subscribePush(subscription.toJSON() as Parameters<typeof client.subscribePush>[0]);
    setState('on');
  };

  /** The Worker forgets the endpoint first, so a failure there leaves the browser still subscribed and the bell on. */
  const unsubscribe = async () => {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      await client.unsubscribePush(subscription.endpoint);
      await subscription.unsubscribe();
    }
    setState('off');
  };

  if (state === 'absent') return null;
  return (
    <button
      type="button"
      class="btn bell"
      aria-label="Notifications"
      aria-pressed={state === 'on'}
      onClick={() => void (state === 'on' ? unsubscribe() : subscribe()).catch(() => {})}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 17V11a6 6 0 0 1 12 0v6l2 2H4z" />
        <path d="M10 21a2 2 0 0 0 4 0" />
      </svg>
    </button>
  );
}
