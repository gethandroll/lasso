import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Failed, client } from '../src/client';
import type { Ask, Dispatch, Plan } from '../../src/shared/records';
import type { PlanDetail } from '../../src/shared/views';
import { detail, gate, iosApp } from '../src/fixtures';
import { Toast } from '../src/ui/toast';
import { DetailScreen } from '../src/detail/index';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T12:00:00.000Z'));
  vi.spyOn(client, 'plan').mockResolvedValue(detail);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const shown = async () => {
  render(<DetailScreen changed={0} plan={iosApp.key} />);
  await screen.findByRole('heading', { name: 'iOS app' });
};

describe('a plan detail', () => {
  it('draws the title, project and state as a word, with a link back to Now', async () => {
    await shown();
    expect(client.plan).toHaveBeenCalledWith(iosApp.key);
    expect(document.querySelector('.dt-head')!.textContent).toContain('Kite');
    expect(screen.getByText('acme/kite').closest('details')).toBeTruthy();
    expect(document.querySelector('.dt-head .tag')!.textContent).toBe('waits on you');
    expect(screen.getByRole('link', { name: /Now/ }).getAttribute('href')).toBe('#/');
  });

  it('marks the current stage on the stage path', async () => {
    await shown();
    const items = within(screen.getByRole('list', { name: 'Stage' })).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['idea', 'proposal', 'planned', 'building', 'done']);
    expect(items.filter((item) => item.getAttribute('aria-current') === 'step').map((item) => item.textContent)).toEqual(['building']);
  });

  it('says in its activity who moved the stage', async () => {
    const texts = ['Moved to planned', 'Moved to building by an agent'];
    const events = texts.map((text) => ({ at: '2026-12-09T10:00:00.000Z', kind: 'stage' as const, text }));
    vi.mocked(client.plan).mockResolvedValue({ ...detail, plan: { ...iosApp, events } });
    await shown();
    expect([...document.querySelectorAll('.dt-timeline li span')].map((span) => span.textContent)).toEqual([...texts].reverse());
  });

  it('says dropped for a dropped plan', async () => {
    vi.mocked(client.plan).mockResolvedValue({ ...detail, plan: { ...iosApp, stage: 'dropped', state: 'idle' } });
    await shown();
    expect(screen.getByText('dropped')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Stage' })).toBeNull();
  });

  it('shows the estimates, leaving out what is missing', async () => {
    await shown();
    const kv = document.querySelector('.dt-kv')!;
    const pairs = [...kv.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling!.textContent]);
    expect(pairs).toEqual([
      ['Repository', 'acme/kite'],
      ['Priority', 'high'],
      ['Due', '2026-12-18'],
      ['Agent hours', '4.5 of 6 h'],
      ['Captured', '2026-12-09'],
      ['Last moved', '2026-12-09'],
    ]);
    expect(screen.queryByText('over')).toBeNull();
    expect(screen.getByText('Kite on the App Store.')).toBeTruthy();
  });

  it('says "over" when the hours taken exceed the estimate', async () => {
    vi.mocked(client.plan).mockResolvedValue({ ...detail, plan: { ...iosApp, agent_hours: 7 } });
    await shown();
    expect(screen.getByText('over')).toBeTruthy();
    expect(screen.getByText(/7 of 6 h/)).toBeTruthy();
  });

  it('draws each open ask with its Decision/Task badge and plan-context link', async () => {
    await shown();
    const gate = screen.getByRole('link', { name: /Gate 2 passed 9 of 10 items/ });
    expect(gate.getAttribute('href')).toBe(`#/ask/acme%2Fkite%2Fios-app%2Fgate-2?from=${encodeURIComponent(`plan:${iosApp.key}`)}`);
    expect(gate.textContent).toContain('Decision · gate');
    expect(gate.textContent).toContain('2 min');
    const step = screen.getByRole('link', { name: /Install the TestFlight build/ });
    expect(step.getAttribute('href')).toBe(`#/ask/acme%2Fkite%2Fios-app%2Ftestflight?from=${encodeURIComponent(`plan:${iosApp.key}`)}`);
    expect(step.textContent).toContain('Task · iPhone');
    expect(step.textContent).toContain('5 min');
  });

  it('draws the running wave open by default and expands other waves on tap', async () => {
    await shown();
    const push = screen.getByText('Push registration').closest('li')!;
    expect(within(push).getByText('done')).toBeTruthy();
    expect(within(push).getByText('Landed.')).toBeTruthy();
    expect(within(push).getByRole('link', { name: /390/ }).getAttribute('href')).toBe('https://github.com/acme/kite/pull/390');
    expect(within(push).queryByText(/attempt/)).toBeNull();
    const links = screen.getByText(/Universal links/).closest('li')!;
    expect(within(links).getByText('working').className).toContain('leaf');
    expect(within(links).getByText('attempt 2')).toBeTruthy();
    expect(within(links).getByText('Fix round 1: the association file.')).toBeTruthy();
    expect(screen.queryByText('App shell')).toBeNull();
    // Clicking the done "Shell" wave expands its units too!
    fireEvent.click(screen.getByText('Shell', { selector: '.name' }));
    expect(screen.getByText('App shell')).toBeTruthy();
  });

  it('lists the waves with their state and gate', async () => {
    await shown();
    const waves = [...document.querySelectorAll('.dt-wave')].map((wave) => wave.querySelector('.dt-wave-btn')!.textContent);
    expect(waves).toEqual(['Contractdone', 'ShellGate 1done', 'Push and linksGate 2running', 'Store listingwaiting']);
  });

  it('linked holds units, pull requests and files', async () => {
    const loose = {
      ...detail.units[2],
      key: 'acme/kite/ios-app/loose',
      title: 'Loose end',
      wave: undefined,
      pulls: ['https://github.com/acme/kite/pull/401'],
    };
    vi.mocked(client.plan).mockResolvedValue({ ...detail, units: [...detail.units, loose] });
    await shown();
    const heading = screen.getByRole('heading', { name: /Linked/ });
    expect(heading.textContent).toBe('Linked6');
    const section = within(heading.closest('section')!);
    expect(section.getByText('Loose end')).toBeTruthy();
    expect(section.getByRole('link', { name: /390/ }).getAttribute('href')).toBe('https://github.com/acme/kite/pull/390');
    expect(section.getByRole('link', { name: /401/ })).toBeTruthy();
    expect(section.getByRole('img', { name: 'wave-chart.svg' })).toBeTruthy();
  });

  it('no Other units or Attached heading', async () => {
    await shown();
    expect(screen.queryByRole('heading', { name: /Other units/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: /Attached/ })).toBeNull();
    expect(screen.getByRole('heading', { name: /Linked/ }).textContent).toBe('Linked4');
  });

  it('has no Linked section with nothing to link', async () => {
    vi.mocked(client.plan).mockResolvedValue({ ...detail, units: [], asks: [], plan: { ...iosApp, attachments: [] } });
    await shown();
    expect(screen.queryByRole('heading', { name: /Linked/ })).toBeNull();
  });

  it('the current stage has its colour', async () => {
    await shown();
    const current = within(screen.getByRole('list', { name: 'Stage' }))
      .getByRole('button', { name: 'building' })
      .closest('li')!;
    expect(current.style.background).toBe('var(--leaf)');
  });

  it('copy prompt is shown once', async () => {
    await shown();
    expect(screen.getAllByRole('button', { name: 'Copy prompt' })).toHaveLength(1);
    expect(screen.getAllByText('Copy prompt')).toHaveLength(1);
  });

  it('detail shows priority as a word', async () => {
    await shown();
    const dt = [...document.querySelectorAll('.dt-kv dt')].find((el) => el.textContent === 'Priority')!;
    expect(dt.nextElementSibling!.textContent).toBe('high');
  });

  it("detail opens with the plan's summary", async () => {
    vi.mocked(client.plan).mockResolvedValue({ ...detail, plan: { ...iosApp, summary: 'Ship the app to the store.' } });
    await shown();
    const summary = screen.getByText('Ship the app to the store.');
    expect(summary.className).toBe('dt-summary');
    const path = screen.getByRole('list', { name: 'Stage' });
    expect(summary.compareDocumentPosition(path) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector('.dt-head')!.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('no summary, no gap', async () => {
    await shown();
    expect(document.querySelector('.dt-summary')).toBeNull();
  });

  it('says archived for an archived plan', async () => {
    vi.mocked(client.plan).mockResolvedValue({ ...detail, plan: { ...iosApp, stage: 'archived', state: 'idle' } });
    await shown();
    expect(screen.getByText('archived')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Stage' })).toBeNull();
  });

  it('says why a parked plan is parked and when it comes back, and unparks it', async () => {
    const parked = { from: 'planned' as const, at: '2026-12-10T00:00:00.000Z', reason: 'Agreed, not now', when: 'after launch' };
    vi.mocked(client.plan).mockResolvedValue({ ...detail, plan: { ...iosApp, stage: 'parked', state: 'idle', parked } });
    const unpark = vi.spyOn(client, 'unpark').mockResolvedValue({ ...iosApp, stage: 'planned' });
    await shown();
    expect(document.querySelector('.dt-parked')!.textContent).toBe('parked from planned · back after launchAgreed, not now');
    expect(screen.queryByRole('list', { name: 'Stage' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Drop' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Unpark' }));
    await waitFor(() => expect(unpark).toHaveBeenCalledWith(iosApp.key));
  });

  it('parks a plan with a trigger and a reason from the Park sheet', async () => {
    const park = vi.spyOn(client, 'park').mockResolvedValue({ ...iosApp, stage: 'parked' });
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Park with a reason' }));
    fireEvent.input(screen.getByLabelText('Back when'), { target: { value: 'after launch' } });
    fireEvent.input(screen.getByLabelText('Why'), { target: { value: 'Agreed, not now' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Park' }));
    await waitFor(() => expect(park).toHaveBeenCalledWith(iosApp.key, { reason: 'Agreed, not now', when: 'after launch' }));
  });

  it('parks a plan with only a trigger, or with nothing filled in', async () => {
    const park = vi.spyOn(client, 'park').mockResolvedValue({ ...iosApp, stage: 'parked' });
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Park with a reason' }));
    fireEvent.input(screen.getByLabelText('Back when'), { target: { value: 'after launch' } });
    const sheetPark = within(screen.getByRole('dialog')).getByRole('button', { name: 'Park' }) as HTMLButtonElement;
    expect(sheetPark.disabled).toBe(false);
    fireEvent.click(sheetPark);
    await waitFor(() => expect(park).toHaveBeenCalledWith(iosApp.key, { when: 'after launch' }));
    cleanup();
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Park with a reason' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Park' }));
    await waitFor(() => expect(park).toHaveBeenLastCalledWith(iosApp.key, {}));
  });

  it('draws a wave chart of all four waves, a box per wave and a diamond per gate', async () => {
    await shown();
    const chart = screen.getByRole('img', { name: /^Waves/ });
    expect(chart.getAttribute('aria-label')).toBe('Waves: Contract done; Shell done, then Gate 1; Push and links running, then Gate 2; Store listing waiting');
    expect(chart.querySelectorAll('rect').length).toBe(4);
    expect(chart.querySelectorAll('polygon').length).toBe(2);
    expect([...chart.querySelectorAll('rect')].map((rect) => rect.getAttribute('class'))).toEqual([
      'wc-box done',
      'wc-box done',
      'wc-box running',
      'wc-box waiting',
    ]);
    expect(within(chart as unknown as HTMLElement).getByText('Gate 2')).toBeTruthy();
  });

  it('draws no chart for a plan with no waves', async () => {
    vi.mocked(client.plan).mockResolvedValue({ ...detail, plan: { ...iosApp, waves: [] } });
    await shown();
    expect(screen.queryByRole('img', { name: /Waves/ })).toBeNull();
  });

  it('draws the attachment thumbnail', async () => {
    await shown();
    const image = screen.getByRole('img', { name: 'wave-chart.svg' });
    expect(image.getAttribute('src')).toBe('/api/files/acme%2Fkite%2Fios-app%2Fwave-chart.svg');
  });

  it('offers Open in: a new cloud session for the repository, and the resume command of the local working unit', async () => {
    await shown();
    const cloud = screen.getByRole('link', { name: 'New cloud session' });
    expect(cloud.getAttribute('href')).toContain('repositories=acme%2Fkite');
    expect(cloud.getAttribute('href')).toContain(encodeURIComponent(iosApp.prompt!));
    expect(screen.getByRole('link', { name: 'New desktop session' }).getAttribute('href')).toContain('folder=%2Fsrv%2Fkite');
    expect(screen.getByRole('button', { name: 'Copy resume command' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy prompt' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Open session' })).toBeNull();
  });

  it('copies and says Copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await shown();
    fireEvent.click(screen.getByRole('button', { name: 'Copy resume command' }));
    await screen.findByRole('button', { name: 'Copied' });
    expect(writeText).toHaveBeenCalledWith('claude --resume 5c1d2e');
  });

  it('names the plan in the prompt when it has none', async () => {
    vi.mocked(client.plan).mockResolvedValue({ ...detail, plan: { ...iosApp, prompt: undefined } });
    await shown();
    expect(screen.getByRole('link', { name: 'New cloud session' }).getAttribute('href')).toContain(
      encodeURIComponent('Carry on the iOS app plan in acme/kite.'),
    );
  });

  it('says "No such plan" with a link back for a 404', async () => {
    vi.mocked(client.plan).mockRejectedValue(new Failed(404, 'no such plan'));
    render(<DetailScreen changed={0} plan="nope" />);
    await screen.findByText('No such plan');
    expect(screen.getByRole('link', { name: /Now/ }).getAttribute('href')).toBe('#/');
  });

  it('says what failed and offers Try again', async () => {
    vi.mocked(client.plan).mockRejectedValueOnce(new Error('the store is asleep'));
    render(<DetailScreen changed={0} plan={iosApp.key} />);
    await screen.findByText(/Could not read the plan: the store is asleep/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('heading', { name: 'iOS app' });
  });

  it('reads again when `changed` goes up', async () => {
    const { rerender } = render(<DetailScreen changed={0} plan={iosApp.key} />);
    await screen.findByRole('heading', { name: 'iOS app' });
    expect(client.plan).toHaveBeenCalledTimes(1);
    rerender(<DetailScreen changed={1} plan={iosApp.key} />);
    await waitFor(() => expect(client.plan).toHaveBeenCalledTimes(2));
  });

  it("lists the repo's standing rules in their words, and deletes one", async () => {
    const rule = {
      key: 'acme/kite/rule-1',
      repo: 'acme/kite',
      kind: 'merge' as const,
      base: 'preview',
      paths: ['docs/**'],
      words: 'Always for acme/kite: merge a pull request into `preview` when every changed file matches `docs/**`, once CI is green.',
      ask: 'acme/kite/ios-app/land',
      set_at: '2026-12-18T00:00:00.000Z',
    };
    vi.mocked(client.plan).mockResolvedValue({ ...detail, rules: [rule] });
    const drop = vi.spyOn(client, 'dropRule').mockResolvedValue(rule);
    await shown();
    expect(screen.getByText(rule.words)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `Delete rule ${rule.key}` }));
    await waitFor(() => expect(drop).toHaveBeenCalledWith(rule.key));
  });

  describe('in five seconds', () => {
    const folded = (element: Element) => element.closest('details') !== null;
    const given = (plan: Partial<Plan>, more: Partial<PlanDetail> = {}) =>
      vi.mocked(client.plan).mockResolvedValue({ ...detail, asks: [], ...more, plan: { ...iosApp, ...plan } });
    const withToast = async () => {
      render(
        <>
          <DetailScreen changed={0} plan={iosApp.key} />
          <Toast />
        </>,
      );
      await screen.findByRole('heading', { name: 'iOS app' });
    };

    it('says where it stands and when that was written, and folds the rest away', async () => {
      given({ state: 'moving', now: 'The shell runs. Push is next.', now_at: '2026-12-09T09:00:00.000Z', summary: 'What it is.' });
      await shown();
      expect(screen.getByText(/The shell runs\. Push is next\./).textContent).toContain('Written 3 h ago.');
      expect(screen.getByText(/3 of 4: Push and links/)).toBeTruthy();
      for (const words of ['What it is.', 'Priority', 'Activity', 'Waves', 'Push registration'])
        for (const element of screen.queryAllByText(words, { selector: ':not(b)' })) expect(folded(element)).toBe(true);
    });
    it('says that no agent has said where it stands, and then shows what the plan is', async () => {
      given({ state: 'moving', summary: 'What it is.' });
      await shown();
      expect(folded(screen.getByText('No agent has said where it stands.'))).toBe(false);
      expect(folded(screen.getByText('What it is.'))).toBe(false);
    });
    it('says why it is stuck, for how long, and what stood before, and tries again', async () => {
      const nudge = vi.spyOn(client, 'nudge').mockResolvedValue({} as never);
      given({ state: 'stuck', cause: { kind: 'failed', since: '2026-12-08T21:00:00.000Z', text: 'Out of memory.' }, now: 'Half is in.' });
      await withToast();
      expect(screen.getByText(/Out of memory\./).textContent).toContain('Stuck for 15 h.');
      expect(screen.getByText(/Half is in\./).textContent).toContain('Before that');
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(nudge).toHaveBeenCalledWith(iosApp.key));
      await screen.findByText(/No agent has it yet; if none takes it within an hour/);
    });
    it('gives an open decision its consequence and its risk', async () => {
      const risky: Ask = { ...gate, risk: 'high', options: [{ label: 'Land it', detail: 'It ships today.' }, { label: 'Fix first' }] };
      given({}, { asks: [risky] });
      await shown();
      const row = screen.getByRole('link', { name: /Gate 2 passed/ });
      expect(row.textContent).toContain('Land it: It ships today.');
      expect(row.textContent).toContain('Risk high');
    });
    it('says a unit silent for a day is silent, not working', async () => {
      given({ state: 'quiet' }, { units: [{ ...detail.units[1]!, last_at: '2026-12-07T12:00:00.000Z' }] });
      await shown();
      expect(screen.getByText('silent for 2 days')).toBeTruthy();
      expect(screen.queryByText('working')).toBeNull();
    });
    it('offers to start a planned plan, but not one whose start waits for the owner’s answer', async () => {
      given({ stage: 'planned', state: 'next' });
      await shown();
      expect(screen.getByRole('button', { name: 'Start build' })).toBeTruthy();
      cleanup();
      given({ stage: 'planned', state: 'waits on you' });
      await shown();
      expect(screen.queryByRole('button', { name: 'Start build' })).toBeNull();
    });

    const answered: Ask = { ...gate, status: 'answered', answer: 0, closed: '2026-12-09T10:00:00.000Z' };
    const sent = (more: Partial<Dispatch>): Dispatch => ({
      id: 'ans-1',
      kind: 'answer',
      status: 'pending',
      plan: iosApp.key,
      repo: iosApp.repo,
      ask: gate.key,
      prompt: '',
      summary: 'Chose "Land it"',
      created_at: '2026-12-09T10:00:00.000Z',
      ...more,
    });
    it('tells a sentence older than the owner’s answer as past, after the answer', async () => {
      given(
        { state: 'moving', now: 'It starts when you answer.', said: { text: 'Land it', at: '2026-12-09T10:00:00.000Z' } },
        { recent_answers: [answered], dispatches: [sent({})] },
      );
      await shown();
      const before = screen.getByText(/It starts when you answer\./);
      expect(before.textContent).toContain('Before that');
      expect(screen.getByText('You said “Land it”').compareDocumentPosition(before) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
    it('shows the owner’s answer and that no agent has it, and takes it back before any work began', async () => {
      given({ state: 'moving' }, { recent_answers: [answered], dispatches: [sent({})] });
      const reopen = vi.spyOn(client, 'reopen').mockResolvedValue({ ask: gate });
      await withToast();
      expect(screen.getByText('You said “Land it”')).toBeTruthy();
      expect(screen.getByText('No agent has it yet')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Take back' }));
      await waitFor(() => expect(reopen).toHaveBeenCalledWith(gate.key));
      await screen.findByText(/Taken back\. No agent had it yet, so no work was started on it\./);
    });
    it('says only that an agent took it up, and that taking it back may not stop that agent', async () => {
      given({ state: 'moving' }, { recent_answers: [answered], dispatches: [sent({ status: 'claimed', claimed_at: '2026-12-09T10:05:00.000Z' })] });
      vi.spyOn(client, 'reopen').mockResolvedValue({ ask: gate, taken_at: '2026-12-09T10:05:00.000Z' });
      await withToast();
      expect(screen.getByText(/^An agent took it up at /)).toBeTruthy();
      expect(screen.queryByText(/done|worked/i, { selector: '.dt-said *' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Take back' }));
      await screen.findByText(/Lasso cannot stop that agent, and does not know whether its work stopped\./);
    });
  });
});
