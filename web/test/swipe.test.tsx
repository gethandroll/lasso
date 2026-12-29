import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Swipe } from '../src/ui/swipe';

afterEach(cleanup);

const steps = [
  { label: 'Tomorrow', value: 'd1' },
  { label: 'Next week', value: 'd7' },
  { label: 'Next month', value: 'd30' },
  { label: 'Someday', value: 'later' },
];

function setup(props: { right?: boolean; left?: boolean; width?: number } = { right: true, left: true }) {
  const right = vi.fn();
  const left = vi.fn();
  const view = render(
    <Swipe right={props.right ? { label: 'Done', run: right } : undefined} left={props.left ? { steps, run: left } : undefined}>
      <p>the row</p>
    </Swipe>,
  );
  const wrapper = view.container.querySelector<HTMLElement>('.swipe')!;
  if (props.width) vi.spyOn(wrapper, 'getBoundingClientRect').mockReturnValue({ width: props.width } as DOMRect);
  return { right, left, wrapper };
}

const transform = (wrapper: HTMLElement) => wrapper.querySelector<HTMLElement>('.swipe-row')!.style.transform;

/** Press, move by each (dx, dy) from the press, and let go. */
function drag(wrapper: HTMLElement, moves: [number, number][], release = true) {
  fireEvent.pointerDown(wrapper, { clientX: 300, clientY: 100, pointerId: 1 });
  for (const [dx, dy] of moves) fireEvent.pointerMove(wrapper, { clientX: 300 + dx, clientY: 100 + dy, pointerId: 1 });
  if (release) fireEvent.pointerUp(wrapper, { pointerId: 1 });
}

describe('Swipe', () => {
  it('a right swipe runs the right action', () => {
    const { right, left, wrapper } = setup();
    drag(wrapper, [
      [40, 0],
      [100, 2],
    ]);
    expect(right).toHaveBeenCalledTimes(1);
    expect(left).not.toHaveBeenCalled();
    expect(transform(wrapper)).toBe('');
  });

  it('a short drag runs nothing', () => {
    const { right, left, wrapper } = setup();
    drag(wrapper, [[70, 0]]);
    drag(wrapper, [[-70, 0]]);
    expect(right).not.toHaveBeenCalled();
    expect(left).not.toHaveBeenCalled();
    expect(wrapper.dataset.step).toBe('0');
  });

  it('a left swipe picks the step by distance', () => {
    for (const [distance, value] of [
      [-85, 'd1'],
      [-170, 'd7'],
      [-250, 'd30'],
      [-330, 'later'],
      [-500, 'later'],
    ] as const) {
      const { left, wrapper } = setup();
      drag(wrapper, [[distance, 0]]);
      expect(left).toHaveBeenCalledWith(value);
      cleanup();
    }
  });

  it('shows the label of the step reached', () => {
    const { wrapper } = setup();
    expect(wrapper.querySelector('.swipe-label')).toBeNull();
    drag(wrapper, [[-90, 0]], false);
    expect(screen.getByText('Tomorrow').className).toContain('swipe-label');
    expect(wrapper.dataset.step).toBe('1');
    fireEvent.pointerMove(wrapper, { clientX: 130, clientY: 100, pointerId: 1 });
    expect(screen.getByText('Next week')).toBeTruthy();
    expect(screen.queryByText('Tomorrow')).toBeNull();
    expect(wrapper.dataset.step).toBe('2');
    fireEvent.pointerUp(wrapper);
    expect(wrapper.querySelector('.swipe-label')).toBeNull();
  });

  it('shows the right action label once a release would run it', () => {
    const { wrapper } = setup();
    drag(wrapper, [[90, 0]], false);
    expect(screen.getByText('Done').className).toContain('swipe-label');
  });

  it('a vertical drag is left alone', () => {
    const { right, left, wrapper } = setup();
    drag(wrapper, [
      [10, 40],
      [150, 60],
    ]);
    expect(right).not.toHaveBeenCalled();
    expect(left).not.toHaveBeenCalled();
    expect(transform(wrapper)).toBe('');
  });

  it('steps fit a narrow row', () => {
    const { left, wrapper } = setup({ left: true, width: 200 });
    drag(wrapper, [[-60, 0]], false);
    expect(wrapper.dataset.step).toBe('1');
    fireEvent.pointerMove(wrapper, { clientX: 140, clientY: 100, pointerId: 1 });
    expect(wrapper.dataset.step).toBe('3');
    fireEvent.pointerMove(wrapper, { clientX: -100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(wrapper);
    expect(left).toHaveBeenCalledWith('later');
  });

  it('a direction without an action does not move', () => {
    const { right, wrapper } = setup({ right: true });
    drag(wrapper, [[-200, 0]], false);
    expect(transform(wrapper)).toBe('');
    fireEvent.pointerUp(wrapper);
    expect(right).not.toHaveBeenCalled();
  });

  it('no pointer renders children', () => {
    const { wrapper } = setup();
    expect(screen.getByText('the row')).toBeTruthy();
    expect(wrapper.querySelector('.swipe-label')).toBeNull();
    expect(wrapper.dataset.step).toBe('0');
  });
});
