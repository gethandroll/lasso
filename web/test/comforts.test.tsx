import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ask } from '../../src/shared/records';
import type { InboxAnswer } from '../../src/shared/views';
import { App, href } from '../src/app';
import { client } from '../src/client';
import { detail, gate, inbox, iosApp, lasso, line, proposal, quiet } from '../src/fixtures';
import ui from '../src/ui/ui.css?raw';
import { Markdown } from '../src/ui/markdown';

/** The small things met while clearing twenty asks on a phone and looking for one plan. */

let y = 0;
beforeEach(() => {
  localStorage.clear();
  y = 0;
  vi.spyOn(window, 'scrollTo').mockImplementation(((_x: number, top: number) => void (y = top)) as typeof window.scrollTo);
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y);
  vi.spyOn(client, 'inbox').mockResolvedValue(inbox);
  vi.spyOn(client, 'plan').mockResolvedValue(detail);
  vi.spyOn(client, 'now').mockResolvedValue(quiet);
  vi.spyOn(client, 'repos').mockResolvedValue(['acme/lasso']);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const go = async (hash: string, seen: () => Promise<unknown>) => {
  location.hash = hash;
  await seen();
};
const app = async (hash: string, seen: () => Promise<unknown>) => {
  location.hash = hash;
  render(<App />);
  await seen();
};
const list = () => screen.findByRole('article', { name: gate.question });
const review = () => screen.findByRole('heading', { level: 1, name: gate.question });
const planPage = () => screen.findByRole('heading', { level: 1, name: iosApp.title });
const bar = () => document.querySelector('.toast');

describe('the bar after an answer', () => {
  const answered: Ask = { ...gate, status: 'answered', answer: 0, closed: '2026-12-09T10:00:00.000Z' };
  const alone: InboxAnswer = { ...inbox, decisions: [inbox.decisions[0]!], sittings: [] };
  const answer = async (from?: string) => {
    vi.mocked(client.inbox).mockResolvedValue(alone);
    vi.spyOn(client, 'answer').mockResolvedValue(answered);
    await app(href.inbox(), list);
    await go(href.review(gate.key, from), review);
    vi.mocked(client.plan).mockResolvedValue({ ...detail, asks: [], recent_answers: [answered] });
    fireEvent.click(screen.getByRole('button', { name: /Land it/ }));
  };
  it('is not drawn over the plan’s own page, which says the same: only a screen reader hears it', async () => {
    await answer(`plan:${iosApp.key}`);
    await planPage();
    await screen.findByText('You said “Land it”');
    expect(bar()).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('You said “Land it”. It went to iOS app');
    expect(within(screen.getByRole('status')).queryByRole('button')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Take back' })).toHaveLength(1);
    await go(href.now(), () => screen.findByRole('heading', { level: 1, name: 'Now' }));
    expect(bar()).toBeNull();
  });
  it('is drawn on every other screen, and goes when the plan is opened', async () => {
    await answer();
    await list();
    await waitFor(() => expect(bar()?.textContent).toContain('You said “Land it”'));
    await go(href.detail(iosApp.key), planPage);
    expect(bar()).toBeNull();
  });
  it('does not offer the page it is on', async () => {
    vi.spyOn(client, 'reopen').mockResolvedValue({ ask: gate });
    await answer(`plan:${iosApp.key}`);
    await planPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Take back' }));
    await waitFor(() => expect(bar()?.textContent).toContain('Taken back.'));
    expect(within(screen.getByRole('status')).queryByRole('link')).toBeNull();
  });
});

describe('coming back to a list', () => {
  it('finds it where it was left, by the link and by an answer', async () => {
    vi.spyOn(client, 'answer').mockResolvedValue({ ...gate, status: 'answered' });
    await app(href.inbox(), list);
    y = 2333;
    await go(href.review(gate.key), review);
    await waitFor(() => expect(y).toBe(0));
    fireEvent.click(screen.getByRole('button', { name: /Land it/ }));
    await list();
    await waitFor(() => expect(y).toBe(2333));
  });
  it('starts at the top when gone to from another list', async () => {
    await app(href.inbox(), list);
    y = 900;
    await go(href.now(), () => screen.findByRole('heading', { level: 1, name: 'Now' }));
    await waitFor(() => expect(y).toBe(0));
    y = 300;
    await go(href.inbox(), list);
    await new Promise((done) => setTimeout(done, 60));
    expect(y).toBe(0);
  });
  it('leaves the page be once it is moved by hand', async () => {
    let read: (answer: InboxAnswer) => void = () => {};
    await app(href.inbox(), list);
    y = 2333;
    await go(href.review(gate.key), review);
    // The page is too short to go there until the list is read.
    vi.mocked(window.scrollTo).mockImplementation((() => void (y = 0)) as typeof window.scrollTo);
    vi.mocked(client.inbox).mockReturnValue(new Promise((done) => (read = done)));
    location.hash = href.inbox();
    await screen.findByText('Reading the inbox…');
    await waitFor(() => expect(vi.mocked(window.scrollTo).mock.calls.at(-1)).toEqual([0, 2333]));
    fireEvent.touchStart(window);
    const before = vi.mocked(window.scrollTo).mock.calls.length;
    read(inbox);
    await list();
    await new Promise((done) => setTimeout(done, 60));
    expect(vi.mocked(window.scrollTo).mock.calls.length).toBe(before);
  });
  it('goes back to the search a plan was found by, with its words', async () => {
    vi.spyOn(client, 'search').mockResolvedValue({ plans: [{ ...line({ title: 'iOS app', state: 'moving' }), key: iosApp.key }], total: 1 });
    await app(href.search(), async () => screen.findByRole('searchbox'));
    fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'ios' } });
    await screen.findByRole('link', { name: /iOS app/ });
    await go(href.detail(iosApp.key), planPage);
    expect(screen.getByRole('link', { name: '‹ Search' }).getAttribute('href')).toBe(href.search('ios'));
  });
});

describe('a second tap', () => {
  it('right after an answer does not answer the question that moved up under the thumb', async () => {
    const answer = vi.spyOn(client, 'answer').mockReturnValue(new Promise(() => {}));
    await app(href.inbox(), list);
    const pick = (question: string) => within(screen.getByRole('article', { name: question })).getAllByRole('button', { name: /agent's pick/ })[0]!;
    fireEvent.click(pick(gate.question));
    await waitFor(() => expect(screen.queryByRole('article', { name: gate.question })).toBeNull());
    fireEvent.click(pick(proposal.question));
    expect(answer).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('article', { name: proposal.question })).toBeTruthy();
    await new Promise((done) => setTimeout(done, 650));
    fireEvent.click(pick(proposal.question));
    expect(answer).toHaveBeenCalledTimes(2);
  });
});

describe('an act soon after another', () => {
  const swipe = (question: string) => {
    const row = screen.getByRole('article', { name: question }).closest('.swipe')!;
    fireEvent.pointerDown(row, { clientX: 100, clientY: 100, pointerId: 1 });
    for (const clientX of [200, 300]) fireEvent.pointerMove(row, { clientX, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(row, { pointerId: 1 });
  };
  it('is sent when it is a swipe, which nobody makes by accident', async () => {
    const answer = vi.spyOn(client, 'answer').mockReturnValue(new Promise(() => {}));
    await app(href.inbox(), list);
    swipe(gate.question);
    await waitFor(() => expect(screen.queryByRole('article', { name: gate.question })).toBeNull());
    swipe(proposal.question);
    expect(answer.mock.calls.map(([key]) => key)).toEqual([gate.key, proposal.key]);
  });
  it('is sent when the first one failed and it is tried again', async () => {
    const answer = vi.spyOn(client, 'answer').mockRejectedValue(new Error('no network'));
    await app(href.inbox(), list);
    const pick = () => within(screen.getByRole('article', { name: gate.question })).getAllByRole('button', { name: /agent's pick/ })[0]!;
    fireEvent.click(pick());
    await screen.findByText('Could not send: no network');
    fireEvent.click(pick());
    expect(answer).toHaveBeenCalledTimes(2);
  });
});

describe('what was typed', () => {
  it('a reply is still there after a look at the plan, and gone once sent', async () => {
    vi.spyOn(client, 'answer').mockResolvedValue({ ...gate, status: 'answered' });
    await app(href.review(gate.key), review);
    fireEvent.click(screen.getByRole('button', { name: 'Say something else…' }));
    fireEvent.input(screen.getByLabelText('Your steer or reply'), { target: { value: 'Wait for the new phones.' } });
    await go(href.detail(iosApp.key), planPage);
    await go(href.review(gate.key), review);
    expect((screen.getByLabelText('Your steer or reply') as HTMLTextAreaElement).value).toBe('Wait for the new phones.');
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(screen.queryByLabelText('Your steer or reply')).toBeNull());
    await go(href.review(gate.key), review);
    expect(screen.queryByLabelText('Your steer or reply')).toBeNull();
  });
  it('a reply to one ask is not offered on another', async () => {
    await app(href.review(gate.key), review);
    fireEvent.click(screen.getByRole('button', { name: 'Say something else…' }));
    fireEvent.input(screen.getByLabelText('Your steer or reply'), { target: { value: 'Only for this one.' } });
    await go(href.review(proposal.key), () => screen.findByRole('heading', { level: 1, name: proposal.question }));
    expect(screen.queryByLabelText('Your steer or reply')).toBeNull();
  });
  it('a form’s sheet closes with Cancel, never with a Done that keeps nothing', async () => {
    await app(href.now(), () => screen.findByRole('button', { name: '+ Idea' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Idea' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'New idea' }));
    expect(sheet.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(sheet.getByRole('button', { name: 'Cancel' }).className).not.toContain('primary');
    fireEvent.click(sheet.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();
    await app(href.detail(lasso.key), async () => {});
    vi.mocked(client.plan).mockResolvedValue({ ...detail, plan: lasso });
    cleanup();
    await app(href.detail(lasso.key), () => screen.findByRole('button', { name: 'Park with a reason' }));
    fireEvent.click(screen.getByRole('button', { name: 'Park with a reason' }));
    expect(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });
});

describe('a list of things to do in a document', () => {
  it('shows a ticked item as ticked', () => {
    render(<Markdown text={'- [x] Agreed\n- [ ] Open'} />);
    expect([...document.querySelectorAll<HTMLInputElement>('.md input')].map((box) => box.checked)).toEqual([true, false]);
    // The app draws its own boxes, so the tick is its own to draw; happy-dom draws nothing, so this holds the rule.
    expect(ui).toMatch(/\.md input:checked::before\s*{[^}]*content: '✓'/);
  });
});
