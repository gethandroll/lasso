import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment } from '../../src/shared/records';
import { client } from '../src/client';
import { gate, inbox } from '../src/fixtures';
import { InboxScreen, ReviewScreen } from '../src/inbox/index';

const file = (name: string, type: string): Attachment => ({ name, type, key: `acme/app/${name}` });
const film = file('tab.mp4', 'video/mp4');
const picture = (n: number) => file(`shot-${n}.png`, 'image/png');

/** What the page watches for coming into view, and `see` to bring one there. */
let watched: Map<Element, IntersectionObserverCallback>;
const see = async (element: Element) => {
  await waitFor(() => expect(watched.has(element)).toBe(true));
  await act(() => watched.get(element)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
};

beforeEach(() => {
  watched = new Map();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly told: IntersectionObserverCallback) {}
      observe(element: Element) {
        watched.set(element, this.told);
      }
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const card = async (...attachments: Attachment[]) => {
  vi.spyOn(client, 'inbox').mockResolvedValue({ ...inbox, decisions: [{ ...inbox.decisions[0]!, attachments }] });
  render(<InboxScreen changed={0} />);
  await screen.findByText(gate.question);
  return screen.getByRole('article', { name: gate.question });
};

describe('the files on a decision’s card', () => {
  it('shows a picture as a picture, which opens full size', async () => {
    const shown = within(await card(picture(1)));
    expect(shown.getByRole('img', { name: 'shot-1.png' }).getAttribute('src')).toBe(client.fileUrl(picture(1)));
    fireEvent.click(shown.getByRole('button', { name: 'Open shot-1.png' }));
    const sheet = screen.getByRole('dialog', { name: 'shot-1.png' });
    expect(within(sheet).getByRole('img', { name: 'shot-1.png' })).toBeTruthy();
    // A swiped row is a layer of its own and would clip a sheet drawn inside it.
    expect(sheet.closest('.swipe')).toBeNull();
  });

  it('plays a film in place, muted and with controls, and reads it only once it is seen', async () => {
    const video = (await card(film)).querySelector('video')!;
    expect(video.controls).toBe(true);
    expect(video.muted).toBe(true);
    expect(video.autoplay).toBe(true);
    expect(video.hasAttribute('playsinline')).toBe(true);
    expect(video.hasAttribute('src')).toBe(false);
    await see(video);
    expect(video.getAttribute('src')).toBe(client.fileUrl(film));
  });

  it('does not start a film for someone who asked for less motion', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }));
    expect((await card(film)).querySelector('video')!.autoplay).toBe(false);
  });

  it('a drag along a film’s timeline does not swipe the card, which would answer it', async () => {
    const answer = vi.spyOn(client, 'answer');
    const video = (await card(film)).querySelector('video')!;
    fireEvent.pointerDown(video, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(video, { clientX: 250, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(video, { pointerId: 1 });
    expect(answer).not.toHaveBeenCalled();
    expect(screen.getByRole('article', { name: gate.question })).toBeTruthy();
  });

  it('a tap on a film counts, even just after a swipe that was let go', async () => {
    const article = await card(film);
    const row = article.closest('.swipe')!;
    fireEvent.pointerDown(row, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(row, { clientX: 130, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(row, { pointerId: 1 });
    const video = article.querySelector('video')!;
    const tapped = vi.fn();
    video.addEventListener('click', tapped);
    fireEvent.pointerDown(video, { clientX: 100, clientY: 100, pointerId: 2 });
    fireEvent.click(video);
    expect(tapped).toHaveBeenCalled();
  });

  it('two fingers on a picture do not swipe the card, which would answer it', async () => {
    const answer = vi.spyOn(client, 'answer');
    const shot = within(await card(picture(1))).getByRole('img');
    fireEvent.pointerDown(shot, { clientX: 150, clientY: 100, pointerId: 1 });
    fireEvent.pointerDown(shot, { clientX: 230, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(shot, { clientX: 250, clientY: 100, pointerId: 2 });
    fireEvent.pointerMove(shot, { clientX: 260, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(shot, { pointerId: 2 });
    fireEvent.pointerUp(shot, { pointerId: 1 });
    expect(answer).not.toHaveBeenCalled();
    expect(screen.getByRole('article', { name: gate.question })).toBeTruthy();
  });

  it('names every other file in a row that opens it', async () => {
    vi.spyOn(client, 'fileText').mockResolvedValue('# The plan');
    const shown = within(await card(file('costs.pdf', 'application/pdf'), file('PLAN.md', 'text/markdown')));
    const pdf = shown.getByRole('link', { name: /costs\.pdf/ });
    expect(pdf.getAttribute('href')).toBe(client.fileUrl(file('costs.pdf', 'application/pdf')));
    expect(pdf.getAttribute('target')).toBe('_blank');
    fireEvent.click(shown.getByRole('button', { name: /PLAN\.md/ }));
    await waitFor(() => expect(within(screen.getByRole('dialog', { name: 'PLAN.md' })).getByText('The plan')).toBeTruthy());
  });

  it('shows two to look at and two others, and the rest on a tap, so the answers stay near', async () => {
    const others = ['a.pdf', 'b.pdf', 'c.pdf'].map((name) => file(name, 'application/pdf'));
    const article = await card(picture(1), film, picture(2), picture(3), ...others);
    const names = () => [...article.querySelectorAll('.look, .files .go')].map((each) => each.getAttribute('data-name'));
    expect(names()).toEqual(['shot-1.png', 'tab.mp4', 'a.pdf', 'b.pdf']);
    fireEvent.click(within(article).getByRole('button', { name: 'Show 3 more files' }));
    expect(names()).toEqual(['shot-1.png', 'tab.mp4', 'shot-2.png', 'shot-3.png', 'a.pdf', 'b.pdf', 'c.pdf']);
    expect(within(article).queryByRole('button', { name: /more file/ })).toBeNull();
  });

  it('a card with no files draws none', async () => {
    expect((await card()).querySelector('.files')).toBeNull();
  });

  it('the review of the ask shows them the same way', async () => {
    vi.spyOn(client, 'inbox').mockResolvedValue({ ...inbox, decisions: [{ ...inbox.decisions[0]!, attachments: [film, picture(1), picture(2)] }] });
    render(<ReviewScreen changed={0} ask={gate.key} />);
    await screen.findByRole('heading', { level: 1, name: gate.question });
    expect(document.querySelectorAll('.look')).toHaveLength(2);
    expect(document.querySelector('.look video')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show 1 more file' })).toBeTruthy();
  });

  it('the next ask reviewed starts folded again', async () => {
    const attachments = [picture(1), picture(2), picture(3)];
    const next = { ...inbox.decisions[0]!, key: 'acme/app/next', question: 'And the next one?', attachments };
    vi.spyOn(client, 'inbox').mockResolvedValue({ ...inbox, decisions: [{ ...inbox.decisions[0]!, attachments }, next] });
    const { rerender } = render(<ReviewScreen changed={0} ask={gate.key} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show 1 more file' }));
    expect(document.querySelectorAll('.look')).toHaveLength(3);
    rerender(<ReviewScreen changed={0} ask={next.key} />);
    await screen.findByRole('heading', { level: 1, name: next.question });
    expect(document.querySelectorAll('.look')).toHaveLength(2);
  });
});
