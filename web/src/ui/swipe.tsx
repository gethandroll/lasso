import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import './ui.css';

export type SwipeTone = 'leaf' | 'sun' | 'sky' | 'clay';

export type SwipeProps = {
  /** What a swipe to the right does, and the word shown for it. */
  right?: { label: string; tone?: SwipeTone; run: () => void };
  /** What a swipe to the left does: the further the drag, the later the step; `run` is given the step's value. */
  left?: { steps: { label: string; value: string }[]; tone?: SwipeTone; run: (value: string) => void };
  children: ComponentChildren;
};

/** How far a drag goes before an action is reached, and between one step and the next. */
const STEP = 80;
/** How far a finger moves before the drag is judged horizontal or vertical. */
const SLOP = 6;

type Gesture = { id: number; x: number; y: number; mode: 'undecided' | 'drag' | 'scroll'; dx: number };
type Visual = { dir: 'left' | 'right' | null; step: number };

/**
 * A row acted on with a 60fps swipe.
 * Translates the DOM row directly inside requestAnimationFrame so dragging causes zero Preact re-renders per pixel;
 * React state updates only when crossing a discrete step threshold.
 */
export function Swipe(props: SwipeProps) {
  const { right, left } = props;
  const wrapper = useRef<HTMLDivElement>(null);
  const rowEl = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const dragged = useRef(false);
  const raf = useRef<number | null>(null);
  const snapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visualRef = useRef<Visual>({ dir: null, step: 0 });
  const [visual, setVisual] = useState<Visual>({ dir: null, step: 0 });
  const [snapping, setSnapping] = useState(false);

  useEffect(() => {
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
      if (snapTimer.current !== null) clearTimeout(snapTimer.current);
    };
  }, []);

  /** The distance between steps: 80 px, or fewer when the steps would run past the row's width. */
  const spacing = () => {
    const el = wrapper.current;
    const width = el ? Math.max(el.getBoundingClientRect().width, el.offsetWidth) : 0;
    return left && width > 0 ? Math.min(STEP, width / left.steps.length) : STEP;
  };
  /** How many steps a drag of `dx` has reached; 0 is none. A right drag has one step, the action. */
  const reached = (distance: number) => {
    if (distance > 0) return right && distance >= STEP ? 1 : 0;
    if (!left) return 0;
    const each = spacing();
    return Math.min(left.steps.length, Math.floor(-distance / each + 1e-9));
  };
  /** A drag moves only toward a direction that has an action, and never past the row. */
  const clamp = (distance: number) => {
    const el = wrapper.current;
    const width = el ? Math.max(el.getBoundingClientRect().width, el.offsetWidth) : 0;
    const limited = width > 0 ? Math.max(-width, Math.min(width, distance)) : distance;
    if (limited > 0) return right ? limited : 0;
    return left ? limited : 0;
  };

  const applyTransform = (distance: number) => {
    const el = rowEl.current;
    if (!el) return;
    el.style.transform = distance ? `translate3d(${distance}px, 0, 0)` : '';
  };

  const updateVisual = (distance: number) => {
    const next: Visual = {
      dir: distance > 0 ? 'right' : distance < 0 ? 'left' : null,
      step: reached(distance),
    };
    const prev = visualRef.current;
    if (prev.dir !== next.dir || prev.step !== next.step) {
      if (next.step > 0 && next.step !== prev.step) {
        try {
          navigator.vibrate?.(8);
        } catch {
          // Haptics unavailable.
        }
      }
      visualRef.current = next;
      setVisual(next);
    }
  };

  const snapBack = () => {
    setSnapping(true);
    applyTransform(0);
    visualRef.current = { dir: null, step: 0 };
    setVisual({ dir: null, step: 0 });
    if (snapTimer.current !== null) clearTimeout(snapTimer.current);
    snapTimer.current = setTimeout(() => setSnapping(false), 230);
  };

  const onPointerDown = (event: PointerEvent) => {
    dragged.current = false;
    // Two fingers are a pinch, not a swipe.
    if (gesture.current) return onPointerCancel();
    // A drag along a film's timeline is the film's.
    if ((!right && !left) || (event.target as Element).closest('video')) return;
    if (snapTimer.current !== null) {
      clearTimeout(snapTimer.current);
      snapTimer.current = null;
    }
    setSnapping(false);
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, mode: 'undecided', dx: 0 };
  };

  const onPointerMove = (event: PointerEvent) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId || g.mode === 'scroll') return;
    const moveX = event.clientX - g.x;
    const moveY = event.clientY - g.y;
    if (g.mode === 'undecided') {
      if (Math.max(Math.abs(moveX), Math.abs(moveY)) < SLOP) return;
      if (Math.abs(moveY) > Math.abs(moveX)) {
        g.mode = 'scroll';
        return;
      }
      g.mode = 'drag';
      try {
        (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
      } catch {
        // The pointer is already gone; the drag still follows the events it has.
      }
    }
    g.dx = clamp(moveX);
    updateVisual(g.dx);
    if (raf.current === null) {
      raf.current = requestAnimationFrame(() => {
        raf.current = null;
        if (gesture.current) applyTransform(gesture.current.dx);
      });
    }
    // Also apply immediately if rAF isn't running yet (keeps test environments synchronous).
    applyTransform(g.dx);
  };

  const onPointerUp = () => {
    const g = gesture.current;
    gesture.current = null;
    if (raf.current !== null) {
      cancelAnimationFrame(raf.current);
      raf.current = null;
    }
    if (!g || g.mode !== 'drag') return;
    dragged.current = true;
    const distance = g.dx;
    const count = reached(distance);
    snapBack();
    if (!count) return;
    if (distance > 0) right!.run();
    else left!.run(left!.steps[count - 1]!.value);
  };

  const onPointerCancel = () => {
    gesture.current = null;
    if (raf.current !== null) {
      cancelAnimationFrame(raf.current);
      raf.current = null;
    }
    snapBack();
  };

  /** The tap that ends a drag is not a tap on the row. */
  const onClickCapture = (event: MouseEvent) => {
    if (!dragged.current) return;
    dragged.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const { dir, step } = visual;
  const label = dir === 'right' ? (step ? right!.label : '') : dir === 'left' && step ? left!.steps[step - 1]!.label : '';
  const trayTone: SwipeTone = dir === 'right' ? (right?.tone ?? 'leaf') : (left?.tone ?? (left && left.steps.length === 1 ? 'clay' : 'sky'));

  return (
    <div
      ref={wrapper}
      class="swipe"
      data-step={step}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onClickCapture={onClickCapture}
    >
      {dir && (
        <div class={`swipe-tray dir-${dir} tone-${step ? trayTone : 'sun'}`} aria-hidden={!label}>
          {label && (
            <span class={`swipe-label ${dir === 'right' ? 'start' : 'end'}`}>
              {label}
              {dir === 'left' && left && left.steps.length > 1 && (
                <span class="swipe-ticks" aria-hidden="true">
                  {left.steps.map((s, idx) => (
                    <span key={s.label} class={idx < step ? 'swipe-tick on' : 'swipe-tick'} />
                  ))}
                </span>
              )}
            </span>
          )}
        </div>
      )}
      <div ref={rowEl} class={snapping ? 'swipe-row snap' : 'swipe-row'}>
        {props.children}
      </div>
    </div>
  );
}
