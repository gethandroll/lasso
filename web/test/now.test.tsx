import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskLine, NowAnswer, PlanLine } from '../../src/shared/views';
import { client } from '../src/client';
import { iosApp, line, quiet } from '../src/fixtures';
import { byCause } from '../src/now/group';
import { NowScreen } from '../src/now/index';
import { Toast } from '../src/ui/toast';

vi.stubEnv('TZ', 'America/Los_Angeles');
/** Noon on a Thursday, in Los Angeles. */
const NOW = new Date('2026-12-10T20:00:00.000Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ask = (over: Partial<AskLine>): AskLine => ({
  key: `acme/kite/ios-app/${over.question}`,
  question: 'Go on?',
  minutes: 2,
  where: 'phone',
  plan: iosApp.key,
  plan_title: 'iOS app',
  project: 'Kite',
  ...over,
});
const failed = (title: string, hours: number, text: string, more: Partial<PlanLine> = {}) =>
  line({ title, state: 'stuck', cause: { kind: 'failed', since: ago(hours), text }, ...more });
const shown = async (answer: Partial<NowAnswer>, project?: 'Dev' | 'Kite' | 'No project') => {
  vi.spyOn(client, 'now').mockResolvedValue({ ...quiet, ...answer });
  render(
    <>
      <NowScreen changed={0} project={project} />
      <Toast />
    </>,
  );
  await waitFor(() => expect(document.querySelector('.counts')).toBeTruthy());
};
const section = (name: RegExp) => within(screen.getByRole('region', { name }));
const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.firstElementChild!.textContent);

describe('the Now screen', () => {
  it('answers in order: a date, stuck, waits, moving, quiet, finished, next, and leaves out what is empty', async () => {
    await shown({
      tasks: [ask({ question: 'Renew it', due: '2026-12-15' })],
      stuck: [failed('Maps', 3, 'No memory.')],
      moving: [line({ title: 'Going', state: 'moving' })],
      quiet: [line({ title: 'Still', state: 'quiet' })],
      finished: [line({ title: 'Shipped', state: 'finished', stage: 'done', finished_at: ago(2) })],
      next: [line({ title: 'Later on', state: 'next', stage: 'planned' })],
    });
    expect(headings()).toEqual(['By a date', 'Stuck', 'Waits on you', 'Moving', 'Quiet: nobody at work on it', 'Finished since yesterday', 'Next']);
    cleanup();
    await shown({ moving: [line({ title: 'Going', state: 'moving' })] });
    expect(headings()).toEqual(['Moving']);
  });

  it('counts at its head, and a count leads to its section and puts the focus there', async () => {
    await shown({ stuck: [failed('Maps', 3, 'No memory.')], moving: [line({ title: 'Going', state: 'moving' }), line({ title: 'On', state: 'moving' })] });
    expect([...document.querySelectorAll('.counts button')].map((b) => b.textContent)).toEqual(['1 stuck', '0 to decide', '2 moving', '0 finished']);
    expect((screen.getByRole('button', { name: '0 finished' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '2 moving' }));
    expect(document.activeElement!.id).toBe('now-moving');
  });

  it('gives a plan its project, its sentence, and how long ago', async () => {
    await shown({ moving: [line({ title: 'Going', state: 'moving', now: 'Half is in. The rest is next.', last_at: ago(2) })] });
    const row = screen.getByRole('link', { name: /Going/ });
    expect(row.getAttribute('href')).toBe('#/plan/acme%2Fkite%2Fgoing');
    expect(row.textContent).toContain('Kite · Half is in. The rest is next.');
    expect(row.textContent).toContain('2 h ago');
  });

  it('says so when no agent has said where a plan stands, and when Lasso only closed it', async () => {
    await shown({
      moving: [line({ title: 'Going', state: 'moving' })],
      finished: [
        line({ title: 'Shipped', state: 'finished', stage: 'done', finished_at: ago(2) }),
        line({ title: 'Fell silent', state: 'finished', stage: 'done', finished_at: ago(3), silent: true }),
      ],
    });
    expect(section(/Moving/).getByText('No agent has said where it stands.')).toBeTruthy();
    expect(section(/Finished/).getByText('Finished. No agent has said what came of it.')).toBeTruthy();
    expect(section(/Finished/).getByText(/^Lasso closed it: its session wrote nothing for a day/)).toBeTruthy();
  });

  it('shows what the owner said until the plan speaks of it: that an agent took it up, not that it worked', async () => {
    const said = { text: 'Start it', at: ago(1) };
    await shown({
      moving: [
        line({ title: 'Waiting', state: 'moving', now: 'Old words.', said }),
        line({ title: 'Taken', state: 'moving', now: 'Old words.', said: { ...said, taken_at: ago(0.5) } }),
      ],
    });
    expect(screen.getByText('You said “Start it”. No agent has it yet.')).toBeTruthy();
    expect(screen.getByText('You said “Start it”. An agent took it up 30 min ago.')).toBeTruthy();
    expect(screen.queryByText('Old words.')).toBeNull();
  });

  it('cuts each list short, with the rest one tap away', async () => {
    await shown({
      moving: Array.from({ length: 9 }, (_, n) => line({ title: `Plan ${n}`, state: 'moving' })),
      quiet: ['A', 'B', 'C', 'D'].map((title) => line({ title, state: 'quiet' })),
    });
    expect(section(/Moving/).getAllByRole('link')).toHaveLength(5);
    fireEvent.click(section(/Moving/).getByRole('button', { name: '4 more' }));
    expect(section(/Moving/).getAllByRole('link')).toHaveLength(9);
    expect(
      section(/Moving/)
        .getByRole('button', { name: 'Show fewer' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(section(/Quiet/).queryAllByRole('link')).toHaveLength(0);
    fireEvent.click(section(/Quiet/).getByRole('button', { name: 'A, B and 2 more' }));
    expect(section(/Quiet/).getAllByRole('link')).toHaveLength(4);
  });

  it('shows only what finished since the start of yesterday, where it is read', async () => {
    const done = (title: string, finished_at: string) => line({ title, state: 'finished', stage: 'done', finished_at });
    // Yesterday began at 08:00 UTC on Dec 9 in Los Angeles.
    await shown({ finished: [done('Kept', '2026-12-09T08:00:00.000Z'), done('Older', '2026-12-09T07:59:00.000Z')] });
    expect(section(/Finished/).getAllByRole('link')).toHaveLength(1);
    expect(screen.queryByText('Older')).toBeNull();
  });

  it('narrows every list and count to one project, and never hides a plan in none', async () => {
    const answer = {
      stuck: [failed('Maps', 3, 'No memory.')],
      moving: [line({ title: 'Digest', state: 'moving', project: 'Dev' }), line({ title: 'Stray', state: 'moving', project: undefined, repo: 'acme/app' })],
      decisions: [ask({ question: 'Land it?' })],
    };
    await shown(answer);
    expect(screen.getByRole('link', { name: /^Stray/ }).textContent).toContain('No project · ');
    const row = within(screen.getByRole('navigation', { name: 'Projects' }));
    expect(row.getAllByRole('link').map((link) => link.textContent)).toEqual(['All', 'Kite', 'Marketing', 'Operations', 'Dev', 'No project']);
    expect(row.getByRole('link', { name: 'Dev' }).getAttribute('href')).toBe('#/?project=Dev');
    cleanup();
    await shown(answer, 'Dev');
    expect([...document.querySelectorAll('.counts b')].map((b) => b.textContent)).toEqual(['0', '0', '1', '0']);
    expect(screen.queryByText('Stray')).toBeNull();
    cleanup();
    await shown(answer, 'No project');
    expect(screen.getByText('Stray')).toBeTruthy();
    expect(screen.queryByText('Digest')).toBeNull();
  });

  it('has no "No project" while every plan is in one, and says when a project is still', async () => {
    await shown({ stuck: [failed('Maps', 3, 'No memory.')] }, 'Dev');
    expect(screen.queryByRole('link', { name: 'No project' })).toBeNull();
    expect(screen.getByText('Nothing in motion in Dev')).toBeTruthy();
  });

  it('says what failed and offers Try again', async () => {
    vi.spyOn(client, 'now').mockRejectedValueOnce(new Error('the store is asleep')).mockResolvedValue(quiet);
    render(<NowScreen changed={0} />);
    await screen.findByText(/Could not read what is going on: the store is asleep/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('Nothing in motion');
  });
});

describe('stuck', () => {
  it('gathers plans one cause stopped, whatever the times and numbers in it, and keeps the longest first', () => {
    const groups = byCause([
      failed('Sync', 30, 'The check failed.'),
      failed('Maps', 15, 'Usage limit reached: opens at 5:00 pm.'),
      failed('Photos', 14, 'Usage limit reached: opens at 7:30 pm.'),
      failed('News', 13, 'The check never ran.'),
      line({ title: 'A', state: 'stuck', cause: { kind: 'unheard', since: ago(12), text: 'Yes' } }),
      line({ title: 'B', state: 'stuck', cause: { kind: 'unheard', since: ago(11), text: 'No' } }),
    ]);
    expect(groups.map(({ plans }) => plans.map((plan) => plan.title))).toEqual([['Sync'], ['Maps', 'Photos'], ['News'], ['A', 'B']]);
  });

  it('says a shared cause once, names each plan, and sends to all of them at once', async () => {
    const nudge = vi.spyOn(client, 'nudge').mockResolvedValue({} as never);
    await shown({ stuck: [failed('Maps', 15, 'Limit reached: opens at 5 pm.'), failed('Photos', 14, 'Limit reached: opens at 7 pm.')] });
    expect(screen.getByRole('heading', { name: '2 plans, one cause' })).toBeTruthy();
    expect(screen.getAllByText(/Limit reached/)).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Photos' }).parentElement!.textContent).toContain('for 14 h');
    fireEvent.click(screen.getByRole('button', { name: 'Try again, all 2' }));
    await screen.findByText(/^Sent to 2 plans\. No agent has them yet/);
    expect(nudge.mock.calls.map(([key]) => key)).toEqual(['acme/kite/maps', 'acme/kite/photos']);
  });

  it('tells an answer nobody took, and sends it again', async () => {
    const nudge = vi.spyOn(client, 'nudge').mockResolvedValue({} as never);
    await shown({ stuck: [line({ title: 'News', state: 'stuck', cause: { kind: 'unheard', since: ago(22), text: 'The short one' } })] });
    expect(screen.getByText('You said “The short one”, and no agent has picked it up.')).toBeTruthy();
    expect(screen.getByText('for 22 h')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send it again' }));
    await waitFor(() => expect(nudge).toHaveBeenCalledWith('acme/kite/news'));
    await screen.findByText(/^Sent to News\. No agent has it yet/);
  });

  it('parks and drops with a way back, and says why when it could not', async () => {
    const move = vi.spyOn(client, 'moveStage').mockResolvedValue(iosApp);
    vi.spyOn(client, 'park').mockRejectedValue(new Error('the store is asleep'));
    await shown({ stuck: [failed('Maps', 3, 'No memory.')] });
    fireEvent.click(screen.getByRole('button', { name: 'Drop' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(move.mock.calls).toEqual([
        ['acme/kite/maps', 'dropped'],
        ['acme/kite/maps', 'building'],
      ]),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Park' }));
    await screen.findByText(/Could not do it: the store is asleep/);
  });
});

describe('waits on you', () => {
  it('names as standing still only what a decision holds up, and counts tasks apart', async () => {
    await shown({
      decisions: [
        ask({ question: 'Start it?', holds: true, plan: 'a', plan_title: 'Sync' }),
        ask({ question: 'Which one?', holds: false, plan: 'b', plan_title: 'Page' }),
      ],
      tasks: [ask({ question: 'Swap it', plan: 'c', plan_title: 'Battery', minutes: 5 })],
      waiting: [line({ title: 'Sync', key: 'a', state: 'waits on you' }), line({ title: 'Battery', key: 'c', state: 'waits on you' })],
    });
    const waits = section(/Waits on you/);
    expect(waits.getByText('1 plan stands still until you decide: Sync.')).toBeTruthy();
    const tasks = waits.getByRole('link', { name: /1 task for your hands, 5 min/ });
    expect(tasks.textContent).toContain('Waiting for a task alone: Battery');
    expect(tasks.getAttribute('href')).toBe('#/inbox?list=tasks');
  });

  it('gives a decision its consequence and its risk, and no button to press unread', async () => {
    await shown({
      decisions: [
        ask({ question: 'Start it?', risk: 'low', pick: { label: 'Start', leads: 'The fix runs beside it.' } }),
        ask({ question: 'Which one?', pick: { label: 'The first' } }),
      ],
    });
    const waits = section(/Waits on you/);
    expect(waits.getByText('No plan stands still for a decision.')).toBeTruthy();
    const first = waits.getByRole('link', { name: /Start it\?/ });
    expect(first.textContent).toContain('Start: The fix runs beside it.');
    expect(first.textContent).toContain('Risk low');
    expect(waits.getByRole('link', { name: /Which one\?/ }).textContent).toContain('Risk not said');
    expect(waits.queryAllByRole('button')).toEqual([]);
  });

  it('shows a dated task near the top with its date, whether it is over, and one with no date nowhere there', async () => {
    await shown({
      tasks: [
        ask({ question: 'Late', due: '2026-12-09' }),
        ask({ question: 'Tomorrow', due: '2026-12-11' }),
        ask({ question: 'Next week', due: '2026-12-15' }),
        ask({ question: 'Whenever' }),
      ],
    });
    const dated = section(/By a date/);
    expect(dated.getByText('was due Dec 9').className).toContain('clay');
    expect(dated.getByText('by tomorrow, Dec 11')).toBeTruthy();
    fireEvent.click(dated.getByRole('button', { name: '1 more' }));
    expect(dated.getByText('by Dec 15')).toBeTruthy();
    expect(dated.queryByText('Whenever')).toBeNull();
    expect(headings()[0]).toBe('By a date');
  });
});

describe('+ Idea', () => {
  const open = async () => {
    vi.spyOn(client, 'repos').mockResolvedValue(['Marketing', 'acme/kite', 'acme/lasso']);
    await shown({});
    fireEvent.click(screen.getByRole('button', { name: '+ Idea' }));
    const sheet = within(screen.getByRole('dialog'));
    await sheet.findByRole('button', { name: 'acme/lasso' });
    return sheet;
  };
  it('keeps a line for a repository or a project that has none, and says where to find it', async () => {
    const add = vi.spyOn(client, 'addIdea').mockResolvedValue({ ...iosApp, title: 'Bird calls' });
    const sheet = await open();
    expect(
      within(sheet.getByRole('group', { name: 'Where it belongs' }))
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['acme/kite', 'acme/lasso', 'Marketing', 'Operations']);
    expect((sheet.getByRole('button', { name: 'Add idea' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(sheet.getByLabelText('Idea'), { target: { value: 'Bird calls' } });
    fireEvent.click(sheet.getByRole('button', { name: 'Marketing' }));
    fireEvent.click(sheet.getByRole('button', { name: 'Add idea' }));
    await waitFor(() => expect(add).toHaveBeenCalledWith('Marketing', 'Bird calls', false));
    await screen.findByText(/^Kept Bird calls\. Ideas are found by search/);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('says why the Worker refused it and keeps the sheet', async () => {
    vi.spyOn(client, 'addIdea').mockRejectedValue(new Error('too long'));
    const sheet = await open();
    fireEvent.input(sheet.getByLabelText('Idea'), { target: { value: 'x' } });
    fireEvent.input(sheet.getByLabelText(/^Repository/), { target: { value: 'someone/else' } });
    fireEvent.click(sheet.getByRole('button', { name: 'Add idea' }));
    await sheet.findByText(/too long/);
  });
});
