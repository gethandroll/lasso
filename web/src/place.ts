/** The list the app was on last, so that a page opened from it can go back to it as it was, its project included. */
export type Place = { href: string; label: 'Now' | 'Inbox' | 'Search' };
let last: Place | undefined;
export const keepPlace = (place: Place) => void (last = place);
export const lastPlace = (otherwise: Place): Place => last ?? otherwise;

/** How far down each list was when a page was opened from it, by its address. */
const depths = new Map<string, number>();
export const keepDepth = (list: Place) => void depths.set(list.href, window.scrollY);
export const depthOf = (list: Place) => depths.get(list.href) ?? 0;

/** How long a list may take to be read and drawn before the way back to its place is given up. */
const DRAWN = 3000;
/** Goes `top` far down the page, as soon as it is long enough, unless it is moved by hand first. The answer stops trying. */
export function returnTo(top: number): () => void {
  const until = performance.now() + DRAWN;
  const moves = ['touchstart', 'pointerdown', 'wheel', 'keydown'] as const;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const move of moves) removeEventListener(move, stop);
  };
  const step = () => {
    window.scrollTo?.(0, top);
    if (window.scrollY >= top - 1 || performance.now() > until) return stop();
    frame = requestAnimationFrame(step);
  };
  for (const move of moves) addEventListener(move, stop, { passive: true });
  step();
  return stop;
}
