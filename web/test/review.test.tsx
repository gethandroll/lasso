import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../src/client';
import { gate, inbox } from '../src/fixtures';
import { ReviewScreen } from '../src/inbox/index';
import { openLinks } from '../src/openin';

vi.stubEnv('TZ', 'America/Los_Angeles');

const copyPrompt = () => [{ label: 'Copy prompt', copy: gate.prompt }];
vi.mock('../src/openin', () => ({ openLinks: vi.fn(() => []) }));

const writeText = vi.fn((_text: string) => Promise.resolve());
beforeEach(() => {
  vi.mocked(openLinks).mockReturnValue(copyPrompt());
  location.hash = `#/ask/${encodeURIComponent(gate.key)}`;
  vi.spyOn(client, 'inbox').mockResolvedValue(inbox);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  writeText.mockClear();
  vi.mocked(openLinks).mockReturnValue(copyPrompt());
});

const shown = async (key = gate.key) => {
  render(<ReviewScreen changed={0} ask={key} />);
  await screen.findByRole('heading', { level: 1, name: gate.question });
};
const facts = () =>
  Object.fromEntries([...document.querySelectorAll('.facts div')].map((row) => [row.querySelector('dt')!.textContent, row.querySelector('dd')!.textContent]));
const deeper = () => within(screen.getByRole('heading', { name: 'Go deeper' }).closest('section')!);

describe('the review of an ask', () => {
  it('draws the back link, the plan, the question, the facts and the summary', async () => {
    await shown();
    expect(screen.getByRole('link', { name: '‹ Inbox' }).getAttribute('href')).toBe('#/inbox');
    expect(screen.getByRole('link', { name: 'iOS app' }).getAttribute('href')).toBe('#/plan/acme%2Fkite%2Fios-app');
    expect(facts()).toMatchObject({ On: 'wave Push and links', Kind: 'gate', Where: 'phone', Takes: '2 min' });
    expect(facts().Asked).toBeTruthy();
    expect(facts()).not.toHaveProperty(['Closes when']);
    expect(screen.getByText(gate.summary!)).toBeTruthy();
  });

  it('says who filed it, and nothing for an ask filed before Lasso kept that', async () => {
    await shown();
    expect(facts()).not.toHaveProperty(['Filed by']);
    cleanup();
    vi.mocked(client.inbox).mockResolvedValue({
      ...inbox,
      decisions: [{ ...inbox.decisions[0]!, filed_by: 'agent', stated_name: 'Grok Bot' }],
    });
    await shown();
    expect(facts()['Filed by']).toBe('an agent that calls itself “Grok Bot”');
  });

  it('draws each picture attached, opening inline in the in-app lightbox', async () => {
    await shown();
    expect(document.querySelectorAll('.look img')).toHaveLength(gate.attachments.length);
    fireEvent.click(screen.getByRole('button', { name: 'Open gate-2.png' }));
    const dialog = screen.getByRole('dialog', { name: 'gate-2.png' });
    expect(within(dialog).getByRole('img', { name: 'gate-2.png' }).getAttribute('src')).toBe(client.fileUrl(gate.attachments[0]!));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a snoozed ask from Later instead of saying it is closed', async () => {
    const snoozed = { ...inbox.decisions[0]!, key: 'acme/kite/ios-app/snoozed', status: 'snoozed' as const, until: '2026-12-12T08:00:00.000Z' };
    vi.mocked(client.inbox).mockResolvedValue({ ...inbox, later: [snoozed] });
    render(<ReviewScreen changed={0} ask={snoozed.key} from="later" />);
    await screen.findByRole('heading', { level: 1, name: snoozed.question });
    expect(screen.getByRole('button', { name: 'Bring back now' })).toBeTruthy();
  });

  it('auto-advances to the next ask on the same plan and returns to the plan when done', async () => {
    vi.spyOn(client, 'answer').mockResolvedValue({ ...gate, status: 'answered', answer: 0 });
    render(<ReviewScreen changed={0} ask={gate.key} from={`plan:${gate.on.plan}`} />);
    await screen.findByRole('heading', { level: 1, name: gate.question });
    expect(screen.getByRole('link', { name: '‹ iOS app' }).getAttribute('href')).toBe(`#/plan/${encodeURIComponent(gate.on.plan)}`);
    expect(screen.getByText(/1 of 3 in iOS app/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Land it/ }));
    await waitFor(() =>
      expect(location.hash).toBe(`#/ask/${encodeURIComponent('acme/kite/ios-app/testflight')}?from=${encodeURIComponent(`plan:${gate.on.plan}`)}`),
    );
  });

  it('supports "Say something else" custom reply', async () => {
    const answer = vi.spyOn(client, 'answer').mockResolvedValue({ ...gate, status: 'answered', note: 'Ship after fixing badge' });
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Say something else…' }));
    fireEvent.input(screen.getByLabelText('Your steer or reply'), { target: { value: 'Ship after fixing badge' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith(gate.key, { note: 'Ship after fixing badge' }));
  });

  it('draws the option buttons with the agent’s pick marked; a tap answers and returns to the Inbox', async () => {
    const answer = vi.spyOn(client, 'answer').mockResolvedValue({ ...gate, status: 'answered', answer: 2 });
    await shown();
    const buttons = within(screen.getByRole('group', { name: 'Answers' })).getAllByRole('button');
    expect(buttons).toHaveLength(gate.options.length);
    expect(buttons.filter((button) => button.classList.contains('rec'))).toEqual([buttons[gate.recommended!]]);
    expect(buttons[gate.recommended!]!.textContent).toContain("agent's pick");
    fireEvent.click(screen.getByRole('button', { name: 'Stop the plan' }));
    await waitFor(() => expect(answer).toHaveBeenCalledWith(gate.key, 2));
    await waitFor(() => expect(location.hash).toBe('#/inbox'));
  });

  it('a refused answer stays on the screen and says what failed', async () => {
    vi.spyOn(client, 'answer').mockRejectedValue(new Error('the ask is already answered'));
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Fix first' }));
    await screen.findByText(/the ask is already answered/);
    expect(location.hash).not.toBe('#/inbox');
  });

  it('"Copy prompt" copies the ask’s prompt and says so', async () => {
    await shown();
    fireEvent.click(deeper().getByRole('button', { name: /Copy prompt/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(gate.prompt));
    await deeper().findByText('Copied');
  });

  it('draws each Open in link and copy entry under "Go deeper"', async () => {
    vi.mocked(openLinks).mockReturnValue([
      { label: 'Open in Claude', href: 'https://claude.ai/new?q=x' },
      { label: 'Copy the resume command', copy: 'claude --resume abc' },
      ...copyPrompt(),
    ]);
    await shown();
    expect(openLinks).toHaveBeenCalledWith({ prompt: gate.prompt, repo: 'acme/kite' });
    expect(
      deeper()
        .getByRole('link', { name: /Open in Claude/ })
        .getAttribute('href'),
    ).toBe('https://claude.ai/new?q=x');
    fireEvent.click(deeper().getByRole('button', { name: /Copy the resume command/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('claude --resume abc'));
    expect(deeper().getByRole('button', { name: /Copy prompt/ })).toBeTruthy();
  });

  it('shows why it matters and the two scores', async () => {
    vi.mocked(client.inbox).mockResolvedValue({
      ...inbox,
      decisions: [{ ...inbox.decisions[0]!, why: 'The store listing waits on it.', risk: 'med', undo: 'hard' }],
    });
    await shown();
    const section = within(screen.getByRole('heading', { name: 'Why it matters' }).closest('section')!);
    expect(section.getByText('The store listing waits on it.')).toBeTruthy();
    expect(section.getByText('Risk med').classList.contains('tag')).toBe(true);
    expect(section.getByText('Undo hard').classList.contains('tag')).toBe(true);
    expect(screen.queryByText('not scored')).toBeNull();
    const heading = screen.getByRole('heading', { name: 'Why it matters' });
    const answers = screen.getByRole('group', { name: 'Answers' });
    expect(heading.compareDocumentPosition(answers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('an unscored ask says so', async () => {
    await shown();
    expect(screen.getAllByText('not scored')).toHaveLength(1);
    expect(within(screen.getByRole('heading', { name: 'Why it matters' }).closest('section')!).getByText('not scored')).toBeTruthy();
    expect(screen.queryByText(/^Risk /)).toBeNull();
  });

  it('later offers four times', async () => {
    await shown();
    const group = within(screen.getByRole('group', { name: 'Later' }));
    expect(group.getAllByRole('button').map((button) => button.textContent)).toEqual(['1 hour', 'This evening', 'In the morning', 'In a week']);
  });

  it('snoozes until the time picked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T03:30:00.000Z'));
    const snooze = vi.spyOn(client, 'snooze').mockResolvedValue({ ...gate, status: 'snoozed' });
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'This evening' }));
    await waitFor(() => expect(snooze).toHaveBeenCalledWith(gate.key, '2026-12-11T02:00:00.000Z'));
    await waitFor(() => expect(location.hash).toBe('#/inbox'));
  });

  it('copy prompt is shown once', async () => {
    await shown();
    expect(screen.getAllByRole('button', { name: /Copy prompt/ })).toHaveLength(1);
  });

  it('says "This ask is closed" for an ask no longer in the Inbox, with a way back', async () => {
    render(<ReviewScreen changed={0} ask="acme/kite/ios-app/gone" />);
    await screen.findByText('This ask is closed');
    expect(screen.getByRole('link', { name: 'Back to the Inbox' }).getAttribute('href')).toBe('#/inbox');
  });

  it('reads again when `changed` goes up', async () => {
    const { rerender } = render(<ReviewScreen changed={0} ask={gate.key} />);
    await screen.findByRole('heading', { level: 1, name: gate.question });
    rerender(<ReviewScreen changed={1} ask={gate.key} />);
    await waitFor(() => expect(client.inbox).toHaveBeenCalledTimes(2));
  });
});
