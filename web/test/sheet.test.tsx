import { cleanup, fireEvent, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sheet } from '../src/ui';

/** A stand-in for window.visualViewport that can be resized. */
class Viewport extends EventTarget {
  height = 800;
  offsetTop = 0;
}

let viewport: Viewport;

beforeEach(() => {
  vi.stubGlobal('innerHeight', 800);
  viewport = new Viewport();
  vi.stubGlobal('visualViewport', viewport);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const dim = () => document.querySelector<HTMLElement>('.dim')!;
const sheet = () => (
  <Sheet title="Idea" onClose={() => {}}>
    <input aria-label="Title" />
  </Sheet>
);

describe('Sheet above the keyboard', () => {
  it('sits above the keyboard', () => {
    viewport.height = 500;
    render(sheet());
    expect(dim().style.bottom).toBe('300px');
  });

  it('follows a resize', async () => {
    render(sheet());
    expect(dim().style.bottom).toBe('0px');
    viewport.height = 450;
    viewport.dispatchEvent(new Event('resize'));
    await vi.waitFor(() => expect(dim().style.bottom).toBe('350px'));
  });

  it('follows a scroll of the viewport and never goes below 0', async () => {
    viewport.height = 500;
    render(sheet());
    viewport.offsetTop = 400;
    viewport.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(dim().style.bottom).toBe('0px'));
    viewport.offsetTop = 100;
    viewport.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(dim().style.bottom).toBe('200px'));
  });

  it('is at the bottom with no keyboard', () => {
    render(sheet());
    expect(dim().style.bottom).toBe('0px');
  });

  it('sets nothing with no visualViewport', () => {
    vi.stubGlobal('visualViewport', undefined);
    render(sheet());
    expect(dim().style.bottom).toBe('');
  });

  it('stops listening when it closes', async () => {
    const remove = vi.spyOn(viewport, 'removeEventListener');
    render(sheet()).unmount();
    await vi.waitFor(() => expect(remove.mock.calls.map(([type]) => type).sort()).toEqual(['resize', 'scroll']));
  });

  it('scrolls a focused field into view', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const { getByLabelText } = render(sheet());
    fireEvent.focusIn(getByLabelText('Title'));
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it('takes the focus, keeps the page behind it still, and gives the focus back', async () => {
    document.body.innerHTML = '<div id="app"><button>Open</button></div>';
    const button = document.querySelector('button')!;
    button.focus();
    expect(document.activeElement).toBe(button);
    const back = vi.spyOn(button, 'focus');
    const { getByLabelText, unmount } = render(sheet());
    expect(document.activeElement).toBe(getByLabelText('Title'));
    expect(document.getElementById('app')!.hasAttribute('inert')).toBe(true);
    unmount();
    await vi.waitFor(() => expect(document.getElementById('app')!.hasAttribute('inert')).toBe(false));
    expect(back).toHaveBeenCalledOnce();
  });
});
