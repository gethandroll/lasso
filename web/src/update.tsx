import { useEffect, useState } from 'preact/hooks';
import './update.css';

/** An "Update available" bar when a new service worker waits; "Reload" lets it take over and the page reloads once it has. */
export function UpdatePrompt() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    if (import.meta.env.DEV || !('serviceWorker' in navigator)) return;
    const sw = navigator.serviceWorker;
    // Only a page that a worker already controlled reloads on a change: the first visit never does.
    const controlled = sw.controller !== null;
    let reloading = false;
    const onControllerChange = () => {
      if (!controlled || reloading) return;
      reloading = true;
      location.reload();
    };
    sw.addEventListener('controllerchange', onControllerChange);

    let registration: ServiceWorkerRegistration | undefined;
    const watch = (worker: ServiceWorker | null) => {
      if (!worker) return;
      const check = () => {
        if (worker.state === 'installed' && sw.controller) setWaiting(worker);
      };
      check();
      worker.addEventListener('statechange', check);
    };
    void sw.register('/sw.js').then((reg) => {
      registration = reg;
      watch(reg.waiting);
      reg.addEventListener('updatefound', () => watch(reg.installing));
    });
    // An installed app stays open for days: look for a new build whenever it comes back to the front.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void registration?.update();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      sw.removeEventListener('controllerchange', onControllerChange);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  if (!waiting) return null;
  return (
    <div class="update" role="status">
      <span>Update available</span>
      <button type="button" onClick={() => waiting.postMessage({ type: 'SKIP_WAITING' })}>
        Reload
      </button>
    </div>
  );
}
