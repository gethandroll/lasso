import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxAnswer, InboxAsk } from '../../src/shared/views';
import { client } from '../src/client';
import { deskStep, gate, inbox, proposal, step } from '../src/fixtures';
import { InboxScreen } from '../src/inbox/index';
import { laterTimes } from '../src/later';
import { Toast } from '../src/ui/toast';

vi.stubEnv('TZ', 'America/Los_Angeles');

const asleep: InboxAsk = {
  ...proposal,
  key: 'acme/lasso/mvp/later-one',
  question: 'Rename the repo?',
  status: 'snoozed',
  until: '2026-12-10T16:00:00.000Z',
  plan_title: 'Lasso MVP',
  repo: 'acme/lasso',
  plan_priority: 'high',
  plan_stage: 'planned',
};

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(client, 'inbox').mockResolvedValue(inbox);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const shown = async () => {
  render(<InboxScreen changed={0} />);
  await screen.findByText(gate.question);
};
const toTasks = async () => {
  fireEvent.click(screen.getByRole('button', { name: /^Tasks/ }));
  await screen.findByText(step.question);
};
const block = (question: string) => within(screen.getByRole('article', { name: question }));
const answers = (question: string) =>
  block(question)
    .getAllByRole('button')
    .filter((button) => button.closest('[role="group"]'));
const never = () => new Promise<InboxAnswer>(() => {});
const wrapperOf = (question: string) => screen.getByRole('article', { name: question }).closest<HTMLElement>('.swipe')!;
/** Press, drag by `dx` and let go. */
const swipe = (question: string, dx: number) => {
  const wrapper = wrapperOf(question);
  fireEvent.pointerDown(wrapper, { clientX: 300, clientY: 100, pointerId: 1 });
  fireEvent.pointerMove(wrapper, { clientX: 300 + dx / 2, clientY: 100, pointerId: 1 });
  fireEvent.pointerMove(wrapper, { clientX: 300 + dx, clientY: 100, pointerId: 1 });
  fireEvent.pointerUp(wrapper, { pointerId: 1 });
};

describe('the Inbox', () => {
  it('shows decisions and the two counts', async () => {
    await shown();
    expect(screen.getByRole('button', { name: 'Decisions 2' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Tasks 2' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('article', { name: proposal.question })).toBeTruthy();
    expect(screen.queryByRole('article', { name: step.question })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Later/ })).toBeNull();
  });

  it('the toggle shows tasks, grouped by tool or place', async () => {
    vi.mocked(client.inbox).mockResolvedValue({
      decisions: [],
      sittings: [
        {
          where: 'device',
          minutes: 8,
          steps: [
            { ...step, surface: undefined, plan_title: 'iOS app', repo: 'acme/kite', plan_priority: 'high', plan_stage: 'building' },
            {
              ...step,
              surface: undefined,
              key: 'a/b/c',
              question: 'Another step',
              minutes: 3,
              plan_title: 'iOS app',
              repo: 'acme/kite',
              plan_priority: 'high',
              plan_stage: 'building',
            },
          ],
        },
        {
          where: 'desk',
          minutes: 10,
          steps: [{ ...deskStep, surface: undefined, plan_title: 'iOS app', repo: 'acme/kite', plan_priority: 'high', plan_stage: 'building' }],
        },
      ],
      later: [],
      recent: [],
      open_count: 3,
    });
    render(<InboxScreen changed={0} />);
    await screen.findByText('No decisions wait on you');
    fireEvent.click(screen.getByRole('button', { name: 'Tasks 3' }));
    await screen.findByText('device · 8 min');
    expect(screen.getByRole('button', { name: 'Tasks 3' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.firstElementChild!.textContent)).toEqual(['device · 8 min', 'desk · 10 min']);
    const device = within(screen.getByText('device · 8 min').closest('section')!);
    expect(device.getAllByRole('article')).toHaveLength(2);
    expect(device.getAllByText('5 min')).toHaveLength(1);
    expect(device.getAllByText('3 min')).toHaveLength(1);
  });

  it('keeps the toggle’s choice', async () => {
    await shown();
    await toTasks();
    expect(localStorage.getItem('lasso.inbox')).toBe('tasks');
    cleanup();
    render(<InboxScreen changed={0} />);
    await screen.findByText(step.question);
    expect(screen.getByRole('button', { name: 'Tasks 2' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Decisions 2' }));
    expect(localStorage.getItem('lasso.inbox')).toBe('decisions');
  });

  it('says so when a list is empty', async () => {
    vi.mocked(client.inbox).mockResolvedValue({ decisions: [], sittings: [], later: [], recent: [], open_count: 0 });
    render(<InboxScreen changed={0} />);
    await screen.findByText('No decisions wait on you');
    fireEvent.click(screen.getByRole('button', { name: 'Tasks 0' }));
    await screen.findByText('No tasks wait on you');
  });

  it('draws each decision with one button per option, exactly one the agent’s pick, and no Review or Later button', async () => {
    await shown();
    for (const ask of [gate, proposal]) {
      const buttons = answers(ask.question);
      expect(buttons.map((button) => button.textContent?.replace(" agent's pick", ''))).toEqual(ask.options.map((option) => option.label));
      expect(buttons.filter((button) => button.classList.contains('rec'))).toEqual([buttons[ask.recommended!]]);
      expect(block(ask.question).getByRole('button', { name: `${ask.options[ask.recommended!]!.label} agent's pick` })).toBe(buttons[ask.recommended!]);
      expect(block(ask.question).queryByText('Review')).toBeNull();
      expect(block(ask.question).queryByRole('button', { name: 'Later' })).toBeNull();
    }
    const first = block(gate.question);
    expect(first.getByText(/2 files/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'iOS app' })).toBeTruthy();
  });

  it('the title opens the ask', async () => {
    await shown();
    expect(block(gate.question).getByRole('link', { name: gate.question }).getAttribute('href')).toBe('#/ask/acme%2Fkite%2Fios-app%2Fgate-2');
  });

  it('a card shows its summary and option details', async () => {
    vi.mocked(client.inbox).mockResolvedValue({
      ...inbox,
      decisions: [{ ...inbox.decisions[0]!, options: [{ label: 'Land it', detail: 'Ships today' }, { label: 'Fix first' }] }],
    });
    await shown();
    const card = block(gate.question);
    const summary = card.getByText(gate.summary!);
    expect(summary.closest('p')).toBeTruthy();
    expect(card.getByText('Ships today')).toBeTruthy();
    expect(card.getByRole('button', { name: /Land it/ }).parentElement!.textContent).toContain('Ships today');
  });

  it("a card shows a standing option in Lasso's words, never the agent's label or detail", async () => {
    const always = { label: 'Docs only', detail: 'Just the docs', standing: { base: 'preview', paths: ['**'] } };
    vi.mocked(client.inbox).mockResolvedValue({ ...inbox, decisions: [{ ...inbox.decisions[0]!, options: [{ label: 'Land it' }, always] }] });
    await shown();
    const card = block(gate.question);
    expect(card.getByRole('button', { name: 'Land, and always' }).parentElement!.textContent).toContain(
      'Always for acme/kite: merge a pull request into `preview` when every changed file matches `**`, once CI is green.',
    );
    expect(card.queryByText('Docs only')).toBeNull();
    expect(card.queryByText('Just the docs')).toBeNull();
  });

  it.each([
    [{ filed_by: 'agent', stated_name: 'Grok Bot' }, 'Filed by an agent that calls itself “Grok Bot”'],
    [{ filed_by: 'agent' }, 'Filed by an agent that gave no name'],
    [{ filed_by: 'person', stated_name: 'Grok Bot' }, 'Filed by someone signed in as you, by the name “Grok Bot”'],
    [{ filed_by: 'person' }, 'Filed by someone signed in as you'],
  ] as const)('a card says who filed it: %j', async (filed, words) => {
    vi.mocked(client.inbox).mockResolvedValue({ ...inbox, decisions: [{ ...inbox.decisions[0]!, ...filed }, inbox.decisions[1]!] });
    await shown();
    expect(block(gate.question).getByText(/^Filed by/).textContent).toBe(words);
    expect(block(proposal.question).queryByText(/^Filed by/)).toBeNull();
  });

  it('a card shows its risk', async () => {
    vi.mocked(client.inbox).mockResolvedValue({ ...inbox, decisions: [{ ...inbox.decisions[0]!, risk: 'high' }, inbox.decisions[1]!] });
    await shown();
    const tag = block(gate.question).getByText('Risk high');
    expect(tag.classList.contains('tag')).toBe(true);
    expect(tag.parentElement!.textContent).toContain('2 min');
    expect(block(proposal.question).queryByText(/^Risk/)).toBeNull();
  });

  it('tapping an option sends the answer and the block leaves before the list is read again', async () => {
    const answer = vi.spyOn(client, 'answer').mockResolvedValue({ ...gate, status: 'answered', answer: 1 });
    await shown();
    vi.mocked(client.inbox).mockImplementation(never);
    fireEvent.click(block(gate.question).getByRole('button', { name: 'Fix first' }));
    expect(screen.queryByRole('article', { name: gate.question })).toBeNull();
    await waitFor(() => expect(answer).toHaveBeenCalledWith(gate.key, 1));
    await waitFor(() => expect(client.inbox).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('article', { name: gate.question })).toBeNull();
    expect(screen.getByRole('article', { name: proposal.question })).toBeTruthy();
  });

  it('a refused answer brings the block back with what failed', async () => {
    vi.spyOn(client, 'answer').mockRejectedValue(new Error('the ask is already answered'));
    await shown();
    fireEvent.click(block(gate.question).getByRole('button', { name: /Land it/ }));
    expect(screen.queryByRole('article', { name: gate.question })).toBeNull();
    await screen.findByText(/the ask is already answered/);
    expect(block(gate.question).getByRole('alert').textContent).toContain('the ask is already answered');
    expect(client.inbox).toHaveBeenCalledTimes(1);
  });

  it('a right swipe takes the agent’s pick', async () => {
    const answer = vi.spyOn(client, 'answer').mockResolvedValue({ ...gate, status: 'answered', answer: 0 });
    await shown();
    const wrapper = wrapperOf(gate.question);
    fireEvent.pointerDown(wrapper, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(wrapper, { clientX: 200, clientY: 100, pointerId: 1 });
    expect(screen.getByText('Take: Land it').className).toContain('swipe-label');
    fireEvent.pointerUp(wrapper, { pointerId: 1 });
    expect(screen.queryByRole('article', { name: gate.question })).toBeNull();
    await waitFor(() => expect(answer).toHaveBeenCalledWith(gate.key, 0));
  });

  it('a right swipe marks a task done', async () => {
    const done = vi.spyOn(client, 'done').mockResolvedValue({ ...step, status: 'done' });
    await shown();
    await toTasks();
    const wrapper = wrapperOf(step.question);
    fireEvent.pointerDown(wrapper, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(wrapper, { clientX: 200, clientY: 100, pointerId: 1 });
    expect(screen.getByText('Done', { selector: '.swipe-label' })).toBeTruthy();
    fireEvent.pointerUp(wrapper, { pointerId: 1 });
    await waitFor(() => expect(done).toHaveBeenCalledWith(step.key));
    expect(screen.queryByRole('article', { name: step.question })).toBeNull();
  });

  it('a task keeps its Done button', async () => {
    const done = vi.spyOn(client, 'done').mockResolvedValue({ ...step, status: 'done' });
    await shown();
    await toTasks();
    fireEvent.click(block(step.question).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(done).toHaveBeenCalledWith(step.key));
    expect(block(deskStep.question).queryByRole('button', { name: 'Later' })).toBeNull();
  });

  it('a left swipe snoozes until the step’s time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T03:30:00.000Z'));
    const snooze = vi.spyOn(client, 'snooze').mockResolvedValue({ ...gate, status: 'snoozed' });
    // 19:30 in Los Angeles: the evening is tomorrow's.
    const until = ['2026-12-10T04:30:00.000Z', '2026-12-11T02:00:00.000Z', '2026-12-10T16:00:00.000Z', '2026-12-16T16:00:00.000Z'];
    expect(laterTimes(new Date()).map((time) => time.until)).toEqual(until);
    for (const [index, time] of until.entries()) {
      await shown();
      swipe(gate.question, -(80 * (index + 1) + 5));
      expect(screen.queryByRole('article', { name: gate.question })).toBeNull();
      await waitFor(() => expect(snooze).toHaveBeenLastCalledWith(gate.key, time));
      cleanup();
    }
    expect(snooze).toHaveBeenCalledTimes(4);
  });

  it('a failed swipe brings the card back with what failed', async () => {
    vi.spyOn(client, 'snooze').mockRejectedValue(new Error('the store is asleep'));
    await shown();
    swipe(gate.question, -85);
    expect(screen.queryByRole('article', { name: gate.question })).toBeNull();
    await screen.findByText(/the store is asleep/);
    expect(block(gate.question).getByRole('alert')).toBeTruthy();
  });

  it('later lists what was set aside with its time', async () => {
    vi.mocked(client.inbox).mockResolvedValue({ ...inbox, later: [asleep] });
    await shown();
    fireEvent.click(screen.getByRole('button', { name: /Later 1/ }));
    const card = block(asleep.question);
    expect(card.getByText('Lasso MVP')).toBeTruthy();
    expect(
      card.getByText(
        new RegExp(new Date(asleep.until!).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('article', { name: gate.question })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Back to the list/ }));
    expect(screen.getByRole('article', { name: gate.question })).toBeTruthy();
  });

  it('bring back opens an ask', async () => {
    const open = vi.spyOn(client, 'open').mockResolvedValue({ ...asleep, status: 'open' });
    vi.mocked(client.inbox).mockResolvedValue({ ...inbox, later: [asleep] });
    await shown();
    fireEvent.click(screen.getByRole('button', { name: /Later 1/ }));
    fireEvent.click(block(asleep.question).getByRole('button', { name: 'Bring back' }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(asleep.key));
    expect(screen.queryByRole('article', { name: asleep.question })).toBeNull();
  });

  it('reads again when `changed` goes up', async () => {
    const { rerender } = render(<InboxScreen changed={0} />);
    await screen.findByText(gate.question);
    expect(client.inbox).toHaveBeenCalledTimes(1);
    rerender(<InboxScreen changed={1} />);
    await waitFor(() => expect(client.inbox).toHaveBeenCalledTimes(2));
  });

  it('says what failed and offers Try again', async () => {
    vi.mocked(client.inbox).mockRejectedValueOnce(new Error('the store is asleep'));
    render(<InboxScreen changed={0} />);
    await screen.findByText(/Could not read the inbox: the store is asleep/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText(gate.question);
  });

  describe('after an answer', () => {
    const both = async (project?: 'Dev' | 'Marketing') => {
      render(
        <>
          <InboxScreen changed={0} project={project} />
          <Toast />
        </>,
      );
      await screen.findByRole('heading', { name: 'Inbox' });
    };
    it('says where it went, with a link to the plan, and takes it back', async () => {
      vi.spyOn(client, 'answer').mockResolvedValue({ ...gate, status: 'answered', answer: 1 });
      const reopen = vi.spyOn(client, 'reopen').mockResolvedValue({ ask: gate });
      await both();
      fireEvent.click(await screen.findByRole('button', { name: 'Fix first' }));
      const toast = await screen.findByText(/You said “Fix first”\. It went to iOS app; no agent has it yet\./);
      expect(within(toast).getByRole('link', { name: 'See the plan' }).getAttribute('href')).toBe('#/plan/acme%2Fkite%2Fios-app');
      expect(toast.closest('[role="status"]')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Take back' }));
      await waitFor(() => expect(reopen).toHaveBeenCalledWith(gate.key));
      expect(await screen.findByRole('article', { name: gate.question })).toBeTruthy();
    });
    it('lists what the owner answered with what is known of it, and offers no way back once it is closed', async () => {
      const said = { ...inbox.decisions[0]!, status: 'answered' as const, answer: 0 };
      const claimed_at = '2026-12-09T10:05:00.000Z';
      vi.mocked(client.inbox).mockResolvedValue({
        ...inbox,
        decisions: [],
        recent: [
          { ...said, key: 'a', question: 'One?', dispatch: { id: '1', status: 'pending' } },
          { ...said, key: 'b', question: 'Two?', dispatch: { id: '2', status: 'claimed', claimed_at } },
          { ...said, key: 'c', question: 'Three?', status: 'done', dispatch: { id: '3', status: 'done', claimed_at } },
          { ...said, key: 'd', question: 'Four?', dispatch: { id: '4', status: 'cancelled' } },
        ],
      });
      await both();
      fireEvent.click(await screen.findByRole('button', { name: /^Answered 4/ }));
      const tags = ['One?', 'Two?', 'Three?', 'Four?'].map((question) =>
        screen
          .getByRole('article', { name: question })
          .querySelector('.tag')!
          .textContent!.replace(/ at .*/, ''),
      );
      expect(tags).toEqual(['No agent has it yet', 'An agent took it up', 'An agent took it up', 'No agent took it up']);
      expect(within(screen.getByRole('article', { name: 'Three?' })).queryByRole('button')).toBeNull();
      expect(within(screen.getByRole('article', { name: 'Two?' })).getByRole('button', { name: 'Take back' })).toBeTruthy();
    });
    it('shows one project, and counts the rest beside their names', async () => {
      await both('Dev');
      await screen.findByRole('article', { name: proposal.question });
      expect(screen.queryByRole('article', { name: gate.question })).toBeNull();
      const row = within(screen.getByRole('navigation', { name: 'Projects' }));
      expect(row.getAllByRole('link').map((link) => link.textContent)).toEqual(['All', 'Kite 1', 'Marketing', 'Operations', 'Dev 1']);
      cleanup();
      await both('Marketing');
      await screen.findByText('No decisions wait on you in Marketing');
    });
    it('a dated task says its day', async () => {
      const [place] = inbox.sittings;
      vi.mocked(client.inbox).mockResolvedValue({ ...inbox, sittings: [{ ...place!, steps: [{ ...place!.steps[0]!, due: '2999-12-31' }] }] });
      await both();
      fireEvent.click(await screen.findByRole('button', { name: /^Tasks/ }));
      expect(await screen.findByText('by Dec 31')).toBeTruthy();
    });
  });
});
