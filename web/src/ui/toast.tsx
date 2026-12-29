import { useEffect, useState } from 'preact/hooks';

/**
 * What the app says after an act: where it went, a link there, and Undo where it can be undone. `told` is the address
 * of the page that says and offers the same itself: there the bar is not drawn, and only a screen reader hears it.
 */
export type Message = { text: string; told?: string; link?: { href: string; label: string }; undo?: { label: string; run: () => void } };

/** How long a message stays; it stays on while it is pointed at or holds the focus. */
const STAYS = 12_000;
let show: ((message: Message | undefined) => void) | undefined;

/** Says it at the foot of the app, over whichever screen comes next. */
export const say = (message: Message) => show?.(message);

/** The one place messages are shown. It is always on the page, so that a screen reader hears each one. */
export function Toast() {
  const [message, setMessage] = useState<Message>();
  const [held, setHeld] = useState(false);
  /** The message already seen on the page that tells it: it is not drawn again on the next one. */
  const [read, setRead] = useState<Message>();
  const [, moved] = useState(location.hash);
  useEffect(() => {
    show = setMessage;
    const onHash = () => moved(location.hash);
    addEventListener('hashchange', onHash);
    return () => {
      show = undefined;
      removeEventListener('hashchange', onHash);
    };
  }, []);
  const here = location.hash;
  const told = message !== undefined && (message === read || message.told === here);
  useEffect(() => {
    if (told) setRead(message);
  }, [told, message]);
  useEffect(() => {
    if (!message || held) return;
    const timer = setTimeout(() => setMessage(undefined), STAYS);
    return () => clearTimeout(timer);
  }, [message, held]);
  const close = () => {
    setMessage(undefined);
    setHeld(false);
  };
  if (told)
    return (
      <div class="sr" role="status">
        <span>{message.text}</span>
      </div>
    );
  return (
    <div
      class={message ? 'toast' : 'sr'}
      role="status"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocusIn={() => setHeld(true)}
      onFocusOut={() => setHeld(false)}
    >
      {message && (
        <>
          <span>
            {message.text}{' '}
            {message.link && message.link.href !== here && (
              <a href={message.link.href} onClick={close}>
                {message.link.label}
              </a>
            )}
          </span>
          {message.undo && (
            <button
              type="button"
              onClick={() => {
                const { run } = message.undo!;
                close();
                run();
              }}
            >
              {message.undo.label}
            </button>
          )}
          <button type="button" class="x" aria-label="Dismiss" onClick={close}>
            ×
          </button>
        </>
      )}
    </div>
  );
}
