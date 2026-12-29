const FIRST_DELAY = 1000;
const LAST_DELAY = 30000;

/** Calls `onChange` each time the Worker says the store changed, on each reconnect, and when the page shows again. Returns how to stop. */
export function subscribe(onChange: () => void): () => void {
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = FIRST_DELAY;
  let stopped = false;
  let reconnecting = false;

  const connect = () => {
    const url = new URL('/api/live', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const current = new WebSocket(url);
    socket = current;
    current.onopen = () => {
      delay = FIRST_DELAY;
      // A reconnect may follow missed changes.
      if (reconnecting) onChange();
    };
    current.onmessage = (event) => {
      if ((JSON.parse(String(event.data)) as { type?: string }).type === 'changed') onChange();
    };
    current.onclose = () => {
      if (stopped || socket !== current) return;
      reconnecting = true;
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, LAST_DELAY);
    };
  };

  const visible = () => {
    if (document.visibilityState === 'visible') onChange();
  };
  document.addEventListener('visibilitychange', visible);
  connect();

  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', visible);
    socket?.close();
  };
}
