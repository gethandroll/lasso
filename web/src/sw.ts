/// <reference lib="webworker" />
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import type { PushPayload } from '../../src/shared/records';

// vite-plugin-pwa writes the precache list into self.__WB_MANIFEST at build time.
declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<string | { url: string; revision: string | null }> };

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// Every page load is the one-page app. The API and MCP are never answered from here: the denylist leaves them to the network.
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api\//, /^\/mcp/] }));

// A new worker waits until the page asks it to take over (the "Reload" button in update.tsx).
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') void self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

/** A push is shown as it is told: a notice takes the place of the last one with its tag, and sounds again unless it is silent. */
export function onPush(event: Pick<PushEvent, 'data' | 'waitUntil'>, registration: Pick<ServiceWorkerRegistration, 'showNotification'>) {
  const notice = event.data?.json() as PushPayload | undefined;
  if (!notice) return;
  const { question, minutes, where, tag, url, silent } = notice;
  event.waitUntil(
    registration.showNotification(question, { body: `${minutes} min · ${where}`, tag, silent, renotify: !silent, data: url } as NotificationOptions),
  );
}

/** A tap closes the notification, then focuses an open window of the app at what the notice is about, or opens one there. */
export function onNotificationClick(event: Pick<NotificationEvent, 'notification' | 'waitUntil'>, clients: Pick<Clients, 'matchAll' | 'openWindow'>) {
  event.notification.close();
  const url = event.notification.data as string;
  event.waitUntil(
    (async () => {
      const [open] = await clients.matchAll({ type: 'window' });
      if (!open) return void (await clients.openWindow(url));
      const focused = await open.focus();
      await focused.navigate(url);
    })(),
  );
}

self.addEventListener('push', (event) => onPush(event, self.registration));
self.addEventListener('notificationclick', (event) => onNotificationClick(event, self.clients));
