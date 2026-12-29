import { describe, expect, it } from 'vitest';
import { View } from '../src/shared/views';
import { BRIEF_CAP, brief } from '../src/worker/brief';
import type { Store } from '../src/worker/store/types';

const T0 = '2026-12-01T00:00:00.000Z';
const T1 = '2026-12-02T00:00:00.000Z';
const day = (n: number) => new Date(Date.parse(T0) + n * 86_400_000).toISOString();

/** A store with three plans, two units and three asks, the same whichever Store is under test. */
function filled(make: () => Store) {
  const store = make();
  store.putPlan(
    {
      key: 'acme/app/alpha',
      repo: 'acme/app',
      title: 'Alpha',
      stage: 'building',
      priority: 'high',
      due: '2026-12-05',
      est_agent_hours: 2,
      agent_hours: 3,
      waves: [{ name: 'One' }],
    },
    T0,
  );
  store.putPlan({ key: 'acme/app/beta', repo: 'acme/app', title: 'Beta', stage: 'planned', priority: 'med' }, T1);
  store.putPlan({ key: 'acme/site/gamma', repo: 'acme/site', title: 'Gamma', stage: 'building', priority: 'low' }, T0);
  store.putPlan({ key: 'acme/site/old', repo: 'acme/site', title: 'Old', stage: 'done' }, T0);
  store.addIdea('acme/app', 'Share sheet', T0);
  store.putUnit({ key: 'acme/app/alpha/u1', plan: 'acme/app/alpha', wave: 'One', title: 'Unit one', state: 'working' }, T0);
  store.putUnit({ key: 'acme/site/gamma/u1', plan: 'acme/site/gamma', title: 'Unit one', state: 'working' }, T0);
  store.fileAsk(
    {
      key: 'acme/app/alpha/gate',
      on: { plan: 'acme/app/alpha', wave: 'One' },
      type: 'decision',
      summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
      kind: 'gate',
      question: 'Land it?',
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommended: 0,
      minutes: 3,
    },
    T0,
  );
  store.fileAsk(
    {
      key: 'acme/app/alpha/install',
      on: { plan: 'acme/app/alpha', unit: 'acme/app/alpha/u1' },
      type: 'sitting',
      question: 'Install the build.',
      where: 'device',
      minutes: 5,
    },
    T1,
  );
  store.fileAsk({ key: 'acme/app/alpha/sign', on: { plan: 'acme/app/alpha' }, type: 'sitting', question: 'Sign the form.', where: 'device', minutes: 2 }, T1);
  return store;
}
const names = (answer: ReturnType<Store['plans']>) => answer.groups.map((group) => [group.name, group.plans.map((plan) => plan.title)]);

/** The cases every Store passes: the fake the routes are built on, and the SQLite store that replaces it. */
export function storeSuite(name: string, make: () => Store) {
  describe(`${name}: reads`, () => {
    it('groups by status in the order of the states', () => {
      expect(names(filled(make).plans(View.parse({}), T1))).toEqual([
        ['waits on you', ['Alpha']],
        ['quiet', ['Gamma']],
        ['next', ['Beta']],
        ['idle', ['Share sheet']],
        ['finished', ['Old']],
      ]);
    });
    it('gives each row its open asks, the minutes they wait and its attachments', () => {
      const alpha = filled(make).plans(View.parse({}), T1).groups[0]!.plans[0]!;
      expect(alpha).toMatchObject({ key: 'acme/app/alpha', state: 'waits on you', asks_open: 3, minutes_waiting: 10, attachments_count: 0 });
    });
    it('groups by repo, project, stage and priority', () => {
      const store = filled(make);
      const all = { stage: ['planned', 'building'] as const };
      expect(names(store.plans(View.parse({ group: 'repo', filters: all }), T1))).toEqual([
        ['acme/app', ['Alpha', 'Beta']],
        ['acme/site', ['Gamma']],
      ]);
      store.putPlan({ key: 'acme/site/gamma', project: 'Marketing' }, T1);
      expect(names(store.plans(View.parse({ group: 'project', filters: all }), T1))).toEqual([
        ['Marketing', ['Gamma']],
        ['No project', ['Alpha', 'Beta']],
      ]);
      expect(names(store.plans(View.parse({ group: 'stage', filters: all }), T1))).toEqual([
        ['planned', ['Beta']],
        ['building', ['Alpha', 'Gamma']],
      ]);
      expect(names(store.plans(View.parse({ group: 'priority', filters: all }), T1)).map(([group]) => group)).toEqual(['high', 'med', 'low']);
    });
    it('sorts high first', () => {
      const flat = names(filled(make).plans(View.parse({ group: 'none', sort: 'priority', filters: { stage: ['planned', 'building'] } }), T1))[0]![1];
      expect(flat).toEqual(['Alpha', 'Beta', 'Gamma']);
    });
    it('groups by the word', () => {
      const store = filled(make);
      expect(names(store.plans(View.parse({ group: 'priority', filters: { stage: ['planned', 'building'] } }), T1))).toEqual([
        ['high', ['Alpha']],
        ['med', ['Beta']],
        ['low', ['Gamma']],
      ]);
    });
    it('filters by the word', () => {
      const store = filled(make);
      const only = (priority: ('high' | 'med' | 'low')[]) =>
        names(store.plans(View.parse({ group: 'none', filters: { priority, stage: ['planned', 'building'] } }), T1)).flatMap(([, titles]) => titles);
      expect(only(['high'])).toEqual(['Alpha']);
      expect(only(['med', 'low'])).toEqual(['Beta', 'Gamma']);
    });
    it('sorts by last moved, date due, age and agent hours', () => {
      const store = filled(make);
      const flat = (sort: View['sort']) => names(store.plans(View.parse({ group: 'none', sort, filters: { stage: ['planned', 'building'] } }), T1))[0]![1];
      expect(flat('last moved')).toEqual(['Beta', 'Alpha', 'Gamma']);
      expect(flat('date due')).toEqual(['Alpha', 'Beta', 'Gamma']);
      expect(flat('age')).toEqual(['Alpha', 'Gamma', 'Beta']);
      expect(flat('agent hours')).toEqual(['Alpha', 'Beta', 'Gamma']);
    });
    it('filters by over estimate, has a date, repo, project and untouched days', () => {
      const store = filled(make);
      const only = (filters: View['filters']) => names(store.plans(View.parse({ group: 'none', filters }), day(8))).flatMap(([, titles]) => titles);
      expect(only({ over_estimate: true })).toEqual(['Alpha']);
      expect(only({ has_date: true })).toEqual(['Alpha']);
      expect(only({ repo: ['acme/site'] })).toEqual(['Old', 'Gamma']);
      expect(only({ repo: ['site'] })).toEqual(['Old', 'Gamma']);
      expect(only({ project: ['No project'], stage: ['planned'] })).toEqual(['Beta']);
      expect(only({ project: ['Dev'] })).toEqual([]);
      expect(only({ untouched_days: 8, stage: ['building', 'planned'] })).toEqual(['Alpha', 'Gamma']);
    });
    it('gives a plan with its units and its open asks, and null for one it does not have', () => {
      const store = filled(make);
      const detail = store.plan('acme/app/alpha', T0)!;
      expect(detail.plan).toMatchObject({ title: 'Alpha', state: 'moving', captured: T0 });
      expect(detail.units.map((unit) => unit.key)).toEqual(['acme/app/alpha/u1']);
      expect(detail.asks.map((ask) => ask.key).sort()).toEqual(['acme/app/alpha/gate', 'acme/app/alpha/install', 'acme/app/alpha/sign']);
      expect(store.plan('acme/app/none', T0)).toBeNull();
    });
    it('splits the inbox into decisions, and sittings gathered by place with their minutes summed', () => {
      const inbox = filled(make).inbox();
      expect(inbox.decisions.map((ask) => [ask.key, ask.plan_title, ask.repo])).toEqual([['acme/app/alpha/gate', 'Alpha', 'acme/app']]);
      expect(inbox.sittings).toHaveLength(1);
      expect(inbox.sittings[0]).toMatchObject({ where: 'device', minutes: 7 });
      expect(inbox.sittings[0]!.steps.map((step) => step.key)).toEqual(['acme/app/alpha/install', 'acme/app/alpha/sign']);
    });
    it('lists later asks soonest first', () => {
      const store = filled(make);
      store.setAskStatus('acme/app/alpha/gate', 'snoozed', T1, day(9));
      store.setAskStatus('acme/app/alpha/install', 'snoozed', T1, day(5));
      const later = store.inbox().later;
      expect(later.map((ask) => [ask.key, ask.status, ask.until, ask.plan_title, ask.repo])).toEqual([
        ['acme/app/alpha/install', 'snoozed', day(5), 'Alpha', 'acme/app'],
        ['acme/app/alpha/gate', 'snoozed', day(9), 'Alpha', 'acme/app'],
      ]);
      expect(store.inbox().decisions).toEqual([]);
      expect(store.inbox().sittings.flatMap((place) => place.steps.map((step) => step.key))).toEqual(['acme/app/alpha/sign']);
    });
    it('an opened ask has no until', () => {
      const store = filled(make);
      store.setAskStatus('acme/app/alpha/sign', 'snoozed', T1, day(5));
      expect(store.setAskStatus('acme/app/alpha/sign', 'open', T1)).not.toHaveProperty('until');
      store.setAskStatus('acme/app/alpha/sign', 'snoozed', T1, day(5));
      const sitting = { key: 'acme/app/alpha/sign', on: { plan: 'acme/app/alpha' }, type: 'sitting', question: 'Sign the form.' } as const;
      expect(store.fileAsk(sitting, day(2)).ask).not.toHaveProperty('until');
      expect(store.inbox().later).toEqual([]);
      expect(store.asks({ status: ['open'] }).find((ask) => ask.key === sitting.key)).not.toHaveProperty('until');
    });
    it('lists the inbox and the asks oldest first, whatever order they were filed in', () => {
      const store = filled(make);
      store.fileAsk(
        {
          key: 'acme/app/alpha/early',
          on: { plan: 'acme/app/alpha' },
          type: 'decision',
          summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
          question: 'Start?',
          options: [{ label: 'Yes' }, { label: 'No' }],
          recommended: 0,
        },
        '2026-11-30T00:00:00.000Z',
      );
      expect(store.inbox().decisions.map((ask) => ask.key)).toEqual(['acme/app/alpha/early', 'acme/app/alpha/gate']);
      expect(store.asks({ status: ['open'] }).map((ask) => ask.key)).toEqual([
        'acme/app/alpha/early',
        'acme/app/alpha/gate',
        'acme/app/alpha/install',
        'acme/app/alpha/sign',
      ]);
    });
    it('lists asks by status and by plan', () => {
      const store = filled(make);
      store.answerAsk('acme/app/alpha/gate', 0, T1);
      expect(store.asks({ status: ['open'] }).map((ask) => ask.key)).toEqual(['acme/app/alpha/install', 'acme/app/alpha/sign']);
      expect(store.asks({ status: ['answered'], plan: 'acme/app/alpha' }).map((ask) => [ask.key, ask.answer])).toEqual([['acme/app/alpha/gate', 0]]);
      expect(store.asks({ plan: 'acme/site/gamma' })).toEqual([]);
      expect(store.asks({ repos: ['acme/app', 'app'] })).toEqual(store.asks({}));
      expect(store.asks({ repos: ['acme/site'] })).toEqual([]);
    });
  });

  describe(`${name}: a session's own plan`, () => {
    const PLAN = 'acme/app/mine';
    const made = (store: Store, extra: { session_made?: boolean; stage?: 'building' | 'dropped' } = {}) =>
      store.putPlan({ key: PLAN, repo: 'acme/app', title: 'Mine', stage: 'building', session_made: true, ...extra }, T0);
    const unit = (store: Store, key: string, state: 'working' | 'idle' | 'done' | 'failed', at = T0) =>
      store.putUnit({ key: `${PLAN}/${key}`, plan: PLAN, title: key, state }, at);
    const stage = (store: Store) => store.plan(PLAN, T0)!.plan;
    const view = (store: Store, filters: View['filters'] = {}) => names(store.plans(View.parse({ group: 'stage', filters }), T1));
    it('moves a session-made plan to done', () => {
      const store = make();
      made(store);
      unit(store, 'a', 'working');
      expect(stage(store)).toMatchObject({ stage: 'building', moved: T0 });
      unit(store, 'b', 'done');
      expect(stage(store).stage).toBe('building');
      unit(store, 'a', 'done', T1);
      expect(stage(store)).toMatchObject({ stage: 'done', moved: T1 });
      expect(stage(store).events.at(-1)).toEqual({ at: T1, kind: 'stage', text: 'Moved to done by Lasso: every unit is done' });
    });
    it('does not move a plan with no unit', () => {
      const store = make();
      made(store);
      expect(stage(store).stage).toBe('building');
    });
    it('keeps it building while an ask is open', () => {
      const store = make();
      made(store);
      store.fileAsk({ key: `${PLAN}/look`, on: { plan: PLAN }, type: 'sitting', question: 'Look.' }, T0);
      unit(store, 'a', 'done');
      expect(stage(store).stage).toBe('building');
      store.setAskStatus(`${PLAN}/look`, 'snoozed', T0, day(9));
      unit(store, 'a', 'done', T1);
      expect(stage(store).stage).toBe('building');
      store.setAskStatus(`${PLAN}/look`, 'done', T1);
      unit(store, 'a', 'done', T1);
      expect(stage(store).stage).toBe('done');
    });
    it('never moves a done plan back, whatever its sessions do', () => {
      const store = make();
      made(store);
      unit(store, 'a', 'done');
      expect(stage(store)).toMatchObject({ stage: 'done', moved: T0 });
      unit(store, 'a', 'failed', T1);
      unit(store, 'a', 'idle', day(2));
      unit(store, 'a', 'working', day(3));
      unit(store, 'b', 'working', day(4));
      expect(stage(store)).toMatchObject({ stage: 'done', moved: T0 });
    });
    it('leaves a plan the owner moved to done or archived, while a session still works on it', () => {
      const store = make();
      made(store);
      unit(store, 'a', 'working');
      store.moveStage(PLAN, 'done', T1);
      unit(store, 'a', 'idle', day(2));
      expect(stage(store).stage).toBe('done');
      store.moveStage(PLAN, 'archived', day(3));
      unit(store, 'a', 'working', day(4));
      expect(stage(store).stage).toBe('archived');
    });
    it('leaves a dropped session-made plan', () => {
      const store = make();
      made(store);
      unit(store, 'a', 'working');
      store.moveStage(PLAN, 'dropped', T0);
      unit(store, 'a', 'done', T1);
      expect(stage(store).stage).toBe('dropped');
      unit(store, 'a', 'working', day(2));
      expect(stage(store).stage).toBe('dropped');
    });
    it('leaves a session-made plan that is not building', () => {
      const store = make();
      made(store, { stage: 'dropped' });
      store.putPlan({ key: 'acme/app/early', repo: 'acme/app', title: 'Early', stage: 'planned', session_made: true }, T0);
      store.putUnit({ key: 'acme/app/early/a', plan: 'acme/app/early', title: 'a', state: 'done' }, T0);
      unit(store, 'a', 'done');
      expect([stage(store).stage, store.plan('acme/app/early', T0)!.plan.stage]).toEqual(['dropped', 'planned']);
    });
    it('never moves a plan a session did not make', () => {
      const store = make();
      made(store, { session_made: false });
      unit(store, 'a', 'done');
      expect(stage(store)).toMatchObject({ stage: 'building', moved: T0 });
      store.moveStage(PLAN, 'done', T0);
      unit(store, 'a', 'working', T1);
      expect(stage(store).stage).toBe('done');
    });
    it('a plan put again stays session-made', () => {
      const store = make();
      made(store);
      expect(store.putPlan({ key: PLAN, repo: 'acme/app', title: 'Mine two' }, T1)).toMatchObject({ title: 'Mine two', session_made: true });
      expect(stage(store).session_made).toBe(true);
      unit(store, 'a', 'done', T1);
      expect(stage(store).stage).toBe('done');
    });
    it('put again by its hook, always at building, stays where it is and is not refused, parked or not', () => {
      const store = make();
      for (const at of ['idea', 'planned', 'done', 'dropped', 'archived', 'parked'] as const) {
        const put = { key: `acme/app/${at}`, repo: 'acme/app', title: 'Mine', stage: 'building' as const, session_made: true };
        expect(store.putPlan(put, T0, 'agent').stage).toBe('building');
        const before = at === 'parked' ? store.parkPlan(put.key, { reason: 'Not now' }, T0) : store.moveStage(put.key, at, T0);
        const again = store.putPlan({ ...put, title: 'Mine two' }, T1, 'agent');
        expect(again).toEqual({ ...before, title: 'Mine two', wrote_at: T1, last_at: T1 });
      }
    });
    it('is moved by an agent that sends another stage, with `session_made` or without', () => {
      const store = make();
      made(store);
      expect(store.putPlan({ key: PLAN, stage: 'done', session_made: true }, T1, 'agent').stage).toBe('done');
      expect(store.putPlan({ key: PLAN, stage: 'building' }, day(2), 'agent').stage).toBe('building');
    });
    it("the alarm's settle moves the plan too", () => {
      const store = make();
      made(store);
      store.putUnit({ key: `${PLAN}/a`, plan: PLAN, title: 'a', session: 's1' }, T0);
      unit(store, 'b', 'done');
      expect(store.settle(day(1))).toBe(true);
      expect(stage(store)).toMatchObject({ stage: 'done', moved: day(1) });
      expect(store.settle(day(2))).toBe(false);
    });
    it('the alarm leaves a plan with an open ask', () => {
      const store = make();
      made(store);
      store.putUnit({ key: `${PLAN}/a`, plan: PLAN, title: 'a', session: 's1' }, T0);
      store.fileAsk({ key: `${PLAN}/look`, on: { plan: PLAN }, type: 'sitting', question: 'Look.' }, T0);
      expect(store.settle(day(1))).toBe(true);
      expect(stage(store).stage).toBe('building');
    });
    it('shows done plans in their own group', () => {
      const store = filled(make);
      made(store);
      unit(store, 'a', 'done');
      expect(names(store.plans(View.parse({ group: 'status' }), T1)).at(-1)).toEqual(['finished', ['Mine', 'Old']]);
      expect(view(store).map(([group]) => group)).toEqual(['idea', 'planned', 'building', 'done']);
      store.putUnit({ key: 'acme/site/gamma/u1', plan: 'acme/site/gamma', title: 'Unit one', state: 'idle' }, T0);
      store.fileAsk({ key: `${PLAN}/look`, on: { plan: PLAN }, type: 'sitting', question: 'Look.' }, T1);
      expect(names(store.plans(View.parse({ group: 'status' }), T1)).map(([group]) => group)).toEqual(['waits on you', 'quiet', 'next', 'idle', 'finished']);
    });
    it('leaves out archived and dropped plans', () => {
      const store = filled(make);
      store.putPlan({ key: 'acme/app/shelf', repo: 'acme/app', title: 'Shelf', stage: 'building' }, T0);
      store.putPlan({ key: 'acme/app/gone', repo: 'acme/app', title: 'Gone', stage: 'building' }, T0);
      store.moveStage('acme/app/shelf', 'archived', T1);
      store.moveStage('acme/app/gone', 'dropped', T1);
      const all = view(store).flatMap(([, titles]) => titles);
      expect(all).not.toContain('Shelf');
      expect(all).not.toContain('Gone');
      expect(view(store, { stage: ['archived', 'dropped'] })).toEqual([
        ['archived', ['Shelf']],
        ['dropped', ['Gone']],
      ]);
    });
  });

  describe(`${name}: session`, () => {
    const query = { repo: 'acme/app', branch: 'main', session: 'sess-u2' };
    /** `filled`, plus a second unit on alpha that is the session sess-u2, last reported at `last`. */
    function withSession(last: string) {
      const store = filled(make);
      store.putUnit({ key: 'acme/app/alpha/u2', plan: 'acme/app/alpha', title: 'Unit two', session: 'sess-u2' }, last);
      return store;
    }
    it('matches a session only to a plan in the repo of the checkout it is in', () => {
      const store = withSession(T1);
      // The same session now in another repo's checkout, pinned to a plan of the first repo: neither carries over.
      const elsewhere = store.session({ repo: 'acme/site', branch: 'main', session: 'sess-u2', plan: 'acme/app/alpha' }, T1);
      expect(elsewhere).toMatchObject({ unit: null, plan: null });
      expect(elsewhere.repo_plans.map((plan) => plan.key)).toEqual(['acme/site/gamma']);
      // Back in its own repo, it finds its unit again; a pin to its own repo's plan holds.
      expect(store.session(query, T1).unit?.key).toBe('acme/app/alpha/u2');
      expect(store.session({ repo: 'acme/app', branch: 'feat', session: 'sess-new', plan: 'acme/app/beta' }, T1).plan?.key).toBe('acme/app/beta');
    });
    it('finds the unit by session id, with its plan and the asks open on the plan or the unit, oldest first, leaving out an ask on another unit', () => {
      const view = withSession(T0).session(query, T1);
      expect(view.unit).toMatchObject({ key: 'acme/app/alpha/u2', session: 'sess-u2' });
      expect(view.plan).toMatchObject({ key: 'acme/app/alpha', title: 'Alpha', state: 'waits on you' });
      expect(view.open.map((ask) => ask.key)).toEqual(['acme/app/alpha/gate', 'acme/app/alpha/sign']);
      expect(view.settled).toEqual([]);
    });
    it('takes an ask on the unit itself', () => {
      const store = withSession(T0);
      store.fileAsk({ key: 'acme/app/alpha/mine', on: { plan: 'acme/app/alpha', unit: 'acme/app/alpha/u2' }, type: 'sitting', question: 'Look.' }, day(2));
      expect(store.session(query, day(3)).open.map((ask) => ask.key)).toEqual(['acme/app/alpha/gate', 'acme/app/alpha/sign', 'acme/app/alpha/mine']);
    });
    it('finds the unit by repo and branch when no unit has the session id, a branch feature/x finding acme/app/feature-x/session', () => {
      const store = filled(make);
      store.putPlan({ key: 'acme/app/feature-x', repo: 'acme/app', title: 'Feature x', stage: 'building' }, T0);
      store.putUnit({ key: 'acme/app/feature-x/session', plan: 'acme/app/feature-x', title: 'On feature/x' }, T1);
      const view = store.session({ repo: 'acme/app', branch: 'feature/x', session: 'sess-new' }, T1);
      expect(view.unit?.key).toBe('acme/app/feature-x/session');
      expect(view.plan?.key).toBe('acme/app/feature-x');
      expect(view.open).toEqual([]);
    });
    it('prefers the session id to the branch', () => {
      const store = withSession(T0);
      store.putPlan({ key: 'acme/app/feature-x', repo: 'acme/app', title: 'Feature x', stage: 'building' }, T0);
      store.putUnit({ key: 'acme/app/feature-x/session', plan: 'acme/app/feature-x', title: 'On feature/x' }, T0);
      expect(store.session({ ...query, branch: 'feature/x' }, T1).unit?.key).toBe('acme/app/alpha/u2');
    });
    it('answers the empty view, not an error, when the session has no unit', () => {
      const view = filled(make).session({ repo: 'acme/app', branch: 'nowhere', session: 'nobody' }, T1);
      expect(view).toMatchObject({ unit: null, plan: null, open: [], settled: [], dispatches: [] });
      expect(view.repo_plans.map((p) => p.key)).toEqual(['acme/app/beta', 'acme/app/alpha']);
    });
    it('settles the asks answered, done or dropped after since, and leaves out older ones', () => {
      const store = withSession(T0);
      store.answerAsk('acme/app/alpha/gate', 0, day(2));
      store.setAskStatus('acme/app/alpha/sign', 'done', day(4));
      store.closeAsk('acme/app/alpha/install', 'dropped', 'Replaced.', day(5));
      expect(store.session({ ...query, since: day(3) }, day(6)).settled.map((ask) => ask.key)).toEqual(['acme/app/alpha/sign']);
      expect(store.session({ ...query, since: day(1) }, day(6)).settled.map((ask) => ask.key)).toEqual(['acme/app/alpha/gate', 'acme/app/alpha/sign']);
      expect(store.session({ ...query, since: day(2) }, day(6)).settled.map((ask) => ask.key)).toEqual(['acme/app/alpha/sign']);
      expect(store.session({ ...query, since: day(1) }, day(6)).open).toEqual([]);
    });
    it("takes the unit's last_at as since when the query has none", () => {
      const store = withSession(day(3));
      store.answerAsk('acme/app/alpha/gate', 0, day(2));
      store.setAskStatus('acme/app/alpha/sign', 'done', day(4));
      expect(store.session(query, day(6)).settled.map((ask) => ask.key)).toEqual(['acme/app/alpha/sign']);
    });
  });

  describe(`${name}: the alarm`, () => {
    const HOUR = 3_600_000;
    const at = (last: string, hours: number) => new Date(Date.parse(last) + hours * HOUR).toISOString();
    const unit = (store: Store, key: string, extra: Partial<Parameters<Store['putUnit']>[0]>, last = T0) =>
      store.putUnit({ key, plan: 'acme/app/beta', title: 'A unit', ...extra }, last);
    const stateOf = (store: Store, key: string) => store.plan('acme/app/beta', T0)!.units.find((each) => each.key === key)!;
    it('marks a quiet session unit done', () => {
      const store = filled(make);
      unit(store, 'acme/app/beta/idle', { session: 's1', state: 'idle' });
      unit(store, 'acme/app/beta/busy', { session: 's2', state: 'working' });
      expect(store.settle(at(T0, 24))).toBe(true);
      expect(stateOf(store, 'acme/app/beta/idle')).toMatchObject({ state: 'done', last_at: T0 });
      expect(stateOf(store, 'acme/app/beta/busy')).toMatchObject({ state: 'done', last_at: T0 });
      expect(store.settle(at(T0, 47))).toBe(false);
    });
    it('leaves a unit with no session', () => {
      const store = filled(make);
      unit(store, 'acme/app/beta/bare', { state: 'working' });
      expect(store.settle(at(T0, 47))).toBe(false);
      expect(stateOf(store, 'acme/app/beta/bare').state).toBe('working');
    });
    it('leaves a unit 23 hours quiet', () => {
      const store = filled(make);
      unit(store, 'acme/app/beta/near', { session: 's1' });
      expect(store.settle(at(T0, 23))).toBe(false);
      expect(stateOf(store, 'acme/app/beta/near').state).toBe('working');
    });
    it('leaves a failed unit', () => {
      const store = filled(make);
      unit(store, 'acme/app/beta/failed', { session: 's1', state: 'failed' });
      unit(store, 'acme/app/beta/done', { session: 's2', state: 'done' });
      expect(store.settle(at(T0, 47))).toBe(false);
      expect(stateOf(store, 'acme/app/beta/failed').state).toBe('failed');
      expect(stateOf(store, 'acme/app/beta/done').state).toBe('done');
    });
    it('a plan with every unit done keeps its stage', () => {
      const store = filled(make);
      unit(store, 'acme/app/beta/one', { session: 's1' });
      expect(store.plan('acme/app/beta', T0)!.plan).toMatchObject({ stage: 'planned', state: 'moving' });
      store.settle(at(T0, 30));
      expect(store.plan('acme/app/beta', T0)!.plan).toMatchObject({ stage: 'planned', state: 'next', moved: T1 });
    });
    it('wakes the snoozed asks that are due, and those with no time, and no others', () => {
      const store = filled(make);
      store.setAskStatus('acme/app/alpha/gate', 'snoozed', T0, day(5));
      store.setAskStatus('acme/app/alpha/install', 'snoozed', T0, day(3));
      store.setAskStatus('acme/app/alpha/sign', 'snoozed', T0, day(9));
      expect(store.wake(day(2))).toEqual([]);
      expect(store.wake(day(5)).map((ask) => [ask.key, ask.status])).toEqual([
        ['acme/app/alpha/install', 'open'],
        ['acme/app/alpha/gate', 'open'],
      ]);
      expect(store.wake(day(5))).toEqual([]);
      expect(store.asks({ status: ['open'] }).map((ask) => ask.key)).toEqual(['acme/app/alpha/gate', 'acme/app/alpha/install']);
      expect(store.asks({ status: ['open'] })).not.toContainEqual(expect.objectContaining({ until: expect.anything() }));
      expect(store.inbox().later.map((ask) => ask.key)).toEqual(['acme/app/alpha/sign']);
    });
    it('answers the earliest of the next until and the next quiet time, now for a snoozed ask with no until, and nothing when nothing waits', () => {
      const store = filled(make);
      store.moveStage('acme/app/share-sheet', 'dropped', T1);
      expect(store.nextAlarm(T1)).toBe(day(2)); // Gamma is building and silent since T0.
      store.moveStage('acme/site/gamma', 'done', T1);
      expect(store.nextAlarm(T1)).toBe('2026-12-04T16:00:00.000Z'); // Alpha's tasks are due on Dec 5.
      store.putPlan({ key: 'acme/app/alpha', due: null }, T1);
      expect(store.nextAlarm(T1)).toBeUndefined();
      unit(store, 'acme/app/beta/one', { session: 's1' }, day(3));
      expect(store.nextAlarm(T1)).toBe(day(4));
      store.setAskStatus('acme/app/alpha/gate', 'snoozed', T0, day(5));
      expect(store.nextAlarm(T1)).toBe(day(4));
      store.setAskStatus('acme/app/alpha/sign', 'snoozed', T0, at(day(3), 6));
      expect(store.nextAlarm(T1)).toBe(at(day(3), 6));
      store.wake(day(6));
      store.settle(day(6));
      expect(store.nextAlarm(day(6))).toBeUndefined();
    });
  });

  describe(`${name}: writes`, () => {
    it('edits a record put again under its key, keeping when it was captured and a stage it leaves out', () => {
      const store = filled(make);
      const again = store.putPlan({ key: 'acme/app/beta', repo: 'acme/app', title: 'Beta two' }, day(3));
      expect(again).toMatchObject({ title: 'Beta two', stage: 'planned', captured: T1, moved: T1 });
    });
    it('merges an edit: a field left out keeps its value, null clears it, and the defaults fill only a new plan', () => {
      const store = filled(make);
      const key = 'acme/app/alpha';
      store.putPlan(
        {
          key,
          summary: 'What it does.',
          outcome: 'Why.',
          attachments: [{ name: 'Mockup', type: 'image/png', key: 'acme/app/alpha/mock.png' }],
        },
        T1,
      );
      const edited = store.putPlan({ key, title: 'Alpha two' }, day(2));
      expect(edited).toMatchObject({
        title: 'Alpha two',
        repo: 'acme/app',
        summary: 'What it does.',
        outcome: 'Why.',
        priority: 'high',
        due: '2026-12-05',
        waves: [{ name: 'One' }],
        attachments: [{ name: 'Mockup' }],
        moved: T0,
      });
      const cleared = store.putPlan({ key, summary: null, due: null, waves: null }, day(2));
      expect(cleared.summary).toBeUndefined();
      expect(cleared.due).toBeUndefined();
      expect(cleared).toMatchObject({ waves: [], outcome: 'Why.', priority: 'high' });
      expect(store.putPlan({ key: 'acme/app/fresh', repo: 'acme/app', title: 'Fresh' }, T1)).toMatchObject({ stage: 'idea', priority: 'med', waves: [] });
      expect(() => store.putPlan({ key: 'acme/app/nameless' }, T1)).toThrow();
    });
    it('moves `moved` on an edit only when the document or the landing changes', () => {
      const store = filled(make);
      const key = 'acme/app/beta';
      expect(store.putPlan({ key, summary: 'Same work.' }, day(2)).moved).toBe(T1);
      expect(store.putPlan({ key, doc: { path: 'docs/plans/PLAN-beta.md' } }, day(3)).moved).toBe(day(3));
      expect(store.putPlan({ key, landing: { where: 'pr', url: 'https://github.com/acme/app/pull/1' } }, day(4)).moved).toBe(day(4));
      expect(store.putPlan({ key, title: 'Beta' }, day(5)).moved).toBe(day(4));
    });
    describe('a stage put on a plan', () => {
      const key = 'acme/app/beta';
      it('moves the plan when it differs, records the move and updates `moved`', () => {
        const store = filled(make);
        const before = store.plan(key, T0)!.plan.events;
        const put = store.putPlan({ key, stage: 'building' }, day(3));
        expect(put).toMatchObject({ title: 'Beta', stage: 'building', captured: T1, moved: day(3) });
        expect(put.events).toEqual([...before, { at: day(3), kind: 'stage', text: 'Moved to building' }]);
        expect(store.plan(key, T0)!.plan).toEqual(put);
      });
      it('says an agent moved it when an agent did, and not when a person did', () => {
        const store = filled(make);
        store.putPlan({ key, stage: 'building' }, day(3), 'agent');
        store.putPlan({ key, stage: 'done' }, day(4), 'person');
        store.moveStage(key, 'archived', day(5));
        expect(
          store
            .plan(key, day(5))!
            .plan.events.slice(-3)
            .map((event) => event.text),
        ).toEqual(['Moved to building by an agent', 'Moved to done', 'Moved to archived']);
      });
      it('records what else the same edit changes after the move, and notes the new stage on the document', () => {
        const store = filled(make);
        const put = store.putPlan({ key, stage: 'done', doc: { path: 'docs/plans/PLAN-beta.md' }, landing: { where: 'main' } }, day(3));
        expect(put.events.slice(-3).map((event) => [event.kind, event.text])).toEqual([
          ['stage', 'Moved to done'],
          ['doc', 'Plan doc updated (docs/plans/PLAN-beta.md)'],
          ['landing', 'Landed on main'],
        ]);
        expect(put.doc!.stage).toBe('done');
      });
      it('left out or the same as stored, adds no event and leaves `moved`', () => {
        const store = filled(make);
        const before = store.plan(key, T0)!.plan;
        for (const edit of [
          { key, summary: 'Same work.' },
          { key, stage: undefined },
          { key, stage: 'planned' as const },
        ])
          expect(store.putPlan(edit, day(3))).toMatchObject({ stage: 'planned', moved: T1, events: before.events });
      });
      it('is refused when it parks the plan or moves a parked one, and changes nothing', () => {
        const store = filled(make);
        const before = store.plan(key, T0)!.plan;
        expect(() => store.putPlan({ key, title: 'Beta two', stage: 'parked' }, day(2))).toThrow(/with a reason/);
        expect(store.plan(key, T0)!.plan).toEqual(before);
        const parked = store.parkPlan(key, { reason: 'Not now' }, day(2));
        expect(() => store.putPlan({ key, title: 'Beta two', stage: 'building' }, day(3))).toThrow(/unpark it first/);
        expect(store.plan(key, T0)!.plan).toEqual(parked);
        expect(store.putPlan({ key, title: 'Beta two', stage: 'parked' }, day(3))).toMatchObject({
          title: 'Beta two',
          stage: 'parked',
          moved: day(2),
          events: parked.events,
        });
      });
      it('sets where a new plan starts', () => {
        const put = make().putPlan({ key: 'acme/app/fresh', repo: 'acme/app', title: 'Fresh', stage: 'building' }, T1);
        expect(put).toMatchObject({ stage: 'building', moved: T1, events: [{ kind: 'stage', text: 'Created at building' }] });
      });
      it('cancels the pending dispatches of a plan it finishes, and none when it moves nothing', () => {
        const store = filled(make);
        store.moveStage(key, 'done', T1);
        store.nudgePlan(key, T1, 'Carry on');
        store.putPlan({ key, stage: 'done', title: 'Beta two' }, T1);
        expect(store.dispatches({ plan: key })).toMatchObject([{ status: 'pending' }]);
        store.putPlan({ key, stage: 'building' }, T1);
        expect(store.dispatches({ plan: key })).toMatchObject([{ status: 'pending' }]);
        store.putPlan({ key, stage: 'dropped' }, day(2));
        expect(store.dispatches({ plan: key })).toMatchObject([{ status: 'cancelled', done_at: day(2) }]);
      });
      it('is not sent by an idea of the same name as a plan already there', () => {
        const store = filled(make);
        expect(store.addIdea('acme/app', 'Beta', day(3))).toMatchObject({ key, stage: 'planned', moved: T1 });
      });
    });
    it("keeps a unit's title when an edit leaves it out, and refuses a new unit with none", () => {
      const store = filled(make);
      expect(store.putUnit({ key: 'acme/app/alpha/u1', plan: 'acme/app/alpha', state: 'done' }, T1)).toMatchObject({ title: 'Unit one', state: 'done' });
      expect(() => store.putUnit({ key: 'acme/app/alpha/u9', plan: 'acme/app/alpha' }, T1)).toThrow(/give it a title/);
    });
    it('refuses a unit or an ask that hangs on what is not there', () => {
      const store = filled(make);
      expect(() => store.putUnit({ key: 'acme/x/u', plan: 'acme/x/none', title: 'Lost' }, T0)).toThrow(/no plan/);
      expect(() => store.fileAsk({ key: 'acme/app/beta/q', on: { plan: 'acme/app/beta', wave: 'Nine' }, type: 'sitting', question: 'Look.' }, T0)).toThrow(
        /no wave/,
      );
      expect(() =>
        store.fileAsk({ key: 'acme/app/beta/q', on: { plan: 'acme/app/beta', unit: 'acme/app/alpha/u1' }, type: 'sitting', question: 'Look.' }, T0),
      ).toThrow(/no unit/);
    });
    it('refuses to answer an ask twice, or with an option it does not have', () => {
      const store = filled(make);
      expect(() => store.answerAsk('acme/app/alpha/gate', 5, T1)).toThrow(/no option/);
      store.answerAsk('acme/app/alpha/gate', 1, T1);
      expect(() => store.answerAsk('acme/app/alpha/gate', 0, T1)).toThrow(/answered/);
      expect(() => store.answerAsk('acme/app/none', 0, T1)).toThrow(/no ask/);
    });
    it('says an ask opened when it is new or was snoozed, and not when it was already open', () => {
      const store = filled(make);
      const sitting = { key: 'acme/app/beta/look', on: { plan: 'acme/app/beta' }, type: 'sitting', question: 'Look.' } as const;
      expect(store.fileAsk(sitting, T0)).toMatchObject({ ask: { status: 'open', asked: T0 }, opened: true });
      expect(store.fileAsk({ ...sitting, question: 'Look again.' }, T1)).toMatchObject({ ask: { question: 'Look again.', asked: T0 }, opened: false });
      store.setAskStatus(sitting.key, 'snoozed', T1, '2999-01-01T00:00:00.000Z');
      expect(store.fileAsk(sitting, day(2))).toMatchObject({ ask: { status: 'open', asked: T0 }, opened: true });
      expect(store.inbox().sittings.flatMap((place) => place.steps.map((step) => step.key))).toContain(sitting.key);
    });
    it('keeps who filed an ask, and on an edit who made the edit; nothing when the store is not told', () => {
      const store = filled(make);
      const ask = { key: 'acme/app/beta/look', on: { plan: 'acme/app/beta' }, type: 'sitting', question: 'Look.' } as const;
      const read = () => store.asks({ plan: 'acme/app/beta' })[0]!;
      store.fileAsk({ ...ask, stated_name: 'Grok Bot' }, T0, 'agent');
      expect(read()).toMatchObject({ stated_name: 'Grok Bot', filed_by: 'agent' });
      store.setAskStatus(ask.key, 'snoozed', T0, T1);
      store.wake(T1);
      expect(read()).toMatchObject({ stated_name: 'Grok Bot', filed_by: 'agent' });
      store.fileAsk(ask, T1, 'person');
      expect(read().filed_by).toBe('person');
      expect(read()).not.toHaveProperty('stated_name');
      expect(store.asks({ plan: 'acme/app/alpha' })[0]).not.toHaveProperty('filed_by');
    });
    describe('an ask that lands a pull request', () => {
      const PULL = 'https://github.com/acme/app/pull/7';
      const land = (key: string, lands = PULL) => ({
        key: `acme/app/${key}`,
        on: { plan: `acme/app/${key.split('/')[0]}` },
        type: 'decision' as const,
        summary: 'Lands the pull request into main: the first lands it now, the second leaves it open for another look.',
        question: 'Land it?',
        options: [{ label: 'Land it' }, { label: 'Wait' }],
        recommended: 0,
        lands,
      });
      it('is refused while another, on any plan, open or snoozed, lands the same one however it is spelled', () => {
        const store = filled(make);
        store.fileAsk(land('alpha/land-7'), T0);
        for (const spelled of [PULL, `${PULL}/`, `${PULL}/files`, 'https://github.com/Acme/APP/pull/7'])
          expect(() => store.fileAsk(land('beta/land-7', spelled), T1), spelled).toThrow(/^ask acme\/app\/alpha\/land-7 \(open\) already asks to land/);
        store.setAskStatus('acme/app/alpha/land-7', 'snoozed', T0, '2999-01-01T00:00:00.000Z');
        expect(() => store.fileAsk(land('beta/land-7'), T1)).toThrow(/land-7 \(snoozed\)/);
        expect(store.asks({ plan: 'acme/app/beta' })).toEqual([]);
      });
      it('is edited by filing its key again, and leaves another pull request, or a repo with the same number, alone', () => {
        const store = filled(make);
        store.fileAsk(land('alpha/land-7'), T0);
        expect(store.fileAsk({ ...land('alpha/land-7'), question: 'Land it now?' }, T1).ask.question).toBe('Land it now?');
        store.fileAsk(land('alpha/land-8', 'https://github.com/acme/app/pull/8'), T1);
        store.fileAsk(land('beta/land-7', 'https://github.com/acme/site/pull/7'), T1);
        expect(() => store.fileAsk(land('alpha/land-8'), T1)).toThrow(/alpha\/land-7/);
      });
      it('is still edited when an undo has brought a second one back, and no third is let in', () => {
        const store = filled(make);
        store.fileAsk(land('alpha/one'), T0);
        store.answerAsk('acme/app/alpha/one', 1, T0);
        store.fileAsk(land('alpha/two'), T0);
        store.reopenAsk('acme/app/alpha/one', T1);
        for (const key of ['alpha/one', 'alpha/two'])
          expect(store.fileAsk({ ...land(key, `${PULL}/files`), question: 'Land it now?' }, T1).ask.question).toBe('Land it now?');
        expect(() => store.fileAsk(land('beta/three'), T1)).toThrow(/already asks to land/);
      });
      it('does not hold up a new one once it is answered, done or dropped', () => {
        const store = filled(make);
        store.fileAsk(land('alpha/one'), T0);
        store.answerAsk('acme/app/alpha/one', 1, T1);
        store.fileAsk(land('alpha/two'), T1);
        store.closeAsk('acme/app/alpha/two', 'done', 'Landed.', T1);
        store.fileAsk(land('alpha/three'), T1);
        store.closeAsk('acme/app/alpha/three', 'dropped', 'Replaced.', T1);
        expect(store.fileAsk(land('alpha/four'), T1).opened).toBe(true);
      });
    });
    it('lists the asks answered or closed since a time', () => {
      const store = filled(make);
      store.answerAsk('acme/app/alpha/gate', 0, day(2));
      store.closeAsk('acme/app/alpha/install', 'dropped', 'Replaced.', day(4));
      expect(store.asks({ closed_since: day(3) }).map((ask) => ask.key)).toEqual(['acme/app/alpha/install']);
      expect(store.asks({ status: ['answered'], closed_since: day(1) }).map((ask) => ask.key)).toEqual(['acme/app/alpha/gate']);
    });
    it("drops a landing's link when it lands on another pull request with none of its own", () => {
      const store = filled(make);
      const one = 'https://github.com/acme/app/pull/1';
      const two = 'https://github.com/acme/app/pull/2';
      store.recordLanding('acme/app/beta', { where: 'pr', url: one, pr: one }, T1);
      expect(store.recordLanding('acme/app/beta', { where: 'pr' }, day(2), two).landing).toEqual({ where: 'pr', pr: two, at: day(2) });
      const preview = store.recordLanding('acme/app/beta', { where: 'preview', url: 'https://beta.acme.pages.dev' }, day(3)).landing;
      expect(preview).toEqual({ where: 'preview', pr: two, url: 'https://beta.acme.pages.dev', at: day(3) });
      expect(store.recordLanding('acme/app/beta', { where: 'main' }, day(4)).landing).toMatchObject({
        where: 'main',
        pr: two,
        url: 'https://beta.acme.pages.dev',
      });
    });
    it('keeps a push subscription once per endpoint and forgets it', () => {
      const store = make();
      const one = { endpoint: 'https://push.example/one', keys: { p256dh: 'p1', auth: 'a1' } };
      const two = { endpoint: 'https://push.example/two', keys: { p256dh: 'p2', auth: 'a2' } };
      store.putSubscription(one);
      store.putSubscription(two);
      store.putSubscription({ ...one, keys: { p256dh: 'p3', auth: 'a3' } });
      expect(store.subscriptions()).toEqual([{ ...one, keys: { p256dh: 'p3', auth: 'a3' } }, two]);
      store.dropSubscription(one.endpoint);
      store.dropSubscription('https://push.example/never');
      expect(store.subscriptions()).toEqual([two]);
      expect(() => store.putSubscription({ endpoint: 'not a url', keys: { p256dh: 'p', auth: 'a' } })).toThrow();
    });
    it('snoozes an ask out of the inbox and back, marks a sitting step done, and lets an agent close one with a reason', () => {
      const store = filled(make);
      store.setAskStatus('acme/app/alpha/gate', 'snoozed', T1, '2999-01-01T00:00:00.000Z');
      expect(store.inbox().decisions).toEqual([]);
      store.setAskStatus('acme/app/alpha/gate', 'open', T1);
      expect(store.inbox().decisions).toHaveLength(1);
      expect(() => store.setAskStatus('acme/app/alpha/gate', 'done', T1)).toThrow(/answered, not marked done/);
      expect(store.setAskStatus('acme/app/alpha/sign', 'done', T1)).toMatchObject({ status: 'done', closed: T1 });
      expect(store.closeAsk('acme/app/alpha/install', 'dropped', 'The build was replaced.', T1)).toMatchObject({
        status: 'dropped',
        reason: 'The build was replaced.',
      });
    });
  });

  describe(`${name}: dispatches`, () => {
    const decision = (key: string, on: { plan: string; unit?: string }, extra: object = {}) => ({
      key,
      on,
      type: 'decision' as const,
      summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
      question: 'Go on?',
      options: [{ label: 'Yes', effect: 'advance' as const }, { label: 'No' }],
      recommended: 0,
      ...extra,
    });
    /** Plan beta with two units, each held by its own session. */
    function two(store: Store) {
      store.putPlan({ key: 'acme/app/beta', repo: 'acme/app', title: 'Beta', stage: 'building' }, T0);
      store.putUnit({ key: 'acme/app/beta/u1', plan: 'acme/app/beta', title: 'One', session: 'sess-a', branch: 'beta' }, T0);
      store.putUnit({ key: 'acme/app/beta/u2', plan: 'acme/app/beta', title: 'Two', session: 'sess-b', branch: 'beta' }, T0);
      store.fileAsk(decision('acme/app/beta/q1', { plan: 'acme/app/beta', unit: 'acme/app/beta/u1' }), T0);
      store.answerAsk('acme/app/beta/q1', 1, T1);
      return store.dispatches({ status: ['pending'] })[0]!;
    }
    const pending = (store: Store, session: string) =>
      store.session({ repo: 'acme/app', branch: 'beta', session, plan: 'acme/app/beta' }, T1).dispatches.map((d) => d.id);

    it('sends a dispatch for every answer, carrying the stage it moved the plan to', () => {
      const store = make();
      store.putPlan({ key: 'acme/app/beta', repo: 'acme/app', title: 'Beta', stage: 'building' }, T0);
      store.putUnit({ key: 'acme/app/beta/u1', plan: 'acme/app/beta', title: 'One', session: 'sess-a', branch: 'beta' }, T0);
      store.fileAsk(
        decision(
          'acme/app/beta/m1',
          { plan: 'acme/app/beta' },
          { question: 'Close it?', options: [{ label: 'Close it, follow up', stage: 'done' }, { label: 'Leave it' }] },
        ),
        T0,
      );
      store.answerAsk('acme/app/beta/m1', 0, T1);
      expect(store.plan('acme/app/beta', T0)!.plan.stage).toBe('done');
      expect(store.dispatches({})).toMatchObject([
        { ask: 'acme/app/beta/m1', status: 'pending', target_stage: 'done', summary: 'Chose "Close it, follow up" · Plan moved to done' },
      ]);
      // Settling the plan's dispatches keeps the one that carries its move to done.
      store.putUnit({ key: 'acme/app/beta/u1', plan: 'acme/app/beta', title: 'One', session: 'sess-a', branch: 'beta' }, T1);
      expect(store.dispatches({ status: ['pending'] })).toHaveLength(1);
      // Dropping the plan is an answer too: the agent closes what it left open.
      store.putPlan({ key: 'acme/app/gamma', repo: 'acme/app', title: 'Gamma', stage: 'building' }, T0);
      store.fileAsk(decision('acme/app/gamma/d1', { plan: 'acme/app/gamma' }, { options: [{ label: 'Drop it', effect: 'drop' }, { label: 'Keep it' }] }), T0);
      store.answerAsk('acme/app/gamma/d1', 0, T1);
      expect(store.plan('acme/app/gamma', T0)!.plan.stage).toBe('dropped');
      expect(store.dispatches({ plan: 'acme/app/gamma' })).toMatchObject([{ status: 'pending', target_stage: 'dropped' }]);
    });
    it('closes an answered ask as carried out, keeping the answer, and completes its dispatch with it', () => {
      const store = make();
      const job = two(store);
      const closed = store.closeAsk('acme/app/beta/q1', 'done', 'Merged it.', day(3));
      expect(closed).toMatchObject({ status: 'done', answer: 1, reason: 'Merged it.', closed: T1 });
      expect(store.dispatches({})).toMatchObject([{ id: job.id, status: 'done', done_at: day(3) }]);
      expect(store.plan('acme/app/beta', T0)!.recent_answers.map((ask) => ask.key)).toEqual(['acme/app/beta/q1']);
      expect(() => store.closeAsk('acme/app/beta/q1', 'done', 'Again.', day(3))).toThrow(/is done/);
    });
    it('refuses to file an ask again once it is answered or closed, and says to take a new key', () => {
      const store = make();
      two(store);
      const again = () => store.fileAsk(decision('acme/app/beta/q1', { plan: 'acme/app/beta' }), day(4));
      expect(again).toThrow('ask acme/app/beta/q1 is answered, so its key is used: file a new ask under a new key, such as acme/app/beta/q1-2');
      store.closeAsk('acme/app/beta/q1', 'dropped', 'Overtaken.', day(3));
      expect(again).toThrow('ask acme/app/beta/q1 is dropped, so its key is used: file a new ask under a new key, such as acme/app/beta/q1-2');
      expect(store.fileAsk(decision('acme/app/beta/q1-2', { plan: 'acme/app/beta' }), day(4)).ask.status).toBe('open');
    });
    it('drops an answered ask that later work overtook, and cancels its dispatch', () => {
      const store = make();
      const job = two(store);
      store.claimDispatch(job.id, 'session:sess-a', T1, 'sess-a');
      expect(store.closeAsk('acme/app/beta/q1', 'dropped', 'Overtaken by the rewrite.', day(3))).toMatchObject({ status: 'dropped', answer: 1 });
      expect(store.dispatches({})).toMatchObject([{ id: job.id, status: 'cancelled' }]);
    });
    it('cancels a pending dispatch when its unit goes done after it was made, and completes a claimed one', () => {
      const store = make();
      const job = two(store);
      store.fileAsk(decision('acme/app/beta/q2', { plan: 'acme/app/beta', unit: 'acme/app/beta/u2' }), T1);
      store.answerAsk('acme/app/beta/q2', 1, T1);
      const second = store.dispatches({ status: ['pending'] }).find((d) => d.unit === 'acme/app/beta/u2')!;
      store.claimDispatch(second.id, 'session:sess-b', T1, 'sess-b');
      store.putUnit({ key: 'acme/app/beta/u1', plan: 'acme/app/beta', title: 'One', state: 'done' }, day(2));
      store.putUnit({ key: 'acme/app/beta/u2', plan: 'acme/app/beta', title: 'Two', state: 'done' }, day(2));
      const status = Object.fromEntries(store.dispatches({}).map((d) => [d.id, d.status]));
      expect(status).toEqual({ [job.id]: 'cancelled', [second.id]: 'done' });
    });
    it('leaves a pending dispatch made after its unit was already done, until it goes stale', () => {
      const store = make();
      store.putPlan({ key: 'acme/app/beta', repo: 'acme/app', title: 'Beta', stage: 'building' }, T0);
      store.putUnit({ key: 'acme/app/beta/u1', plan: 'acme/app/beta', title: 'One', state: 'done' }, T0);
      store.fileAsk(decision('acme/app/beta/q1', { plan: 'acme/app/beta', unit: 'acme/app/beta/u1' }), T0);
      store.answerAsk('acme/app/beta/q1', 1, T1);
      expect(store.settle(day(3))).toBe(false);
      expect(store.dispatches({ status: ['pending'] })).toHaveLength(1);
      expect(store.nextAlarm(day(3))).toBe(day(4));
      expect(store.settle(day(4))).toBe(true);
      expect(store.dispatches({})).toMatchObject([{ status: 'cancelled', done_at: day(4) }]);
    });
    it('cancels pending dispatches when the plan is done, but keeps the one that carries the move to done', () => {
      const store = make();
      store.putPlan({ key: 'acme/app/beta', repo: 'acme/app', title: 'Beta', stage: 'building' }, T0);
      store.nudgePlan('acme/app/beta', T0, 'Carry on');
      store.fileAsk(decision('acme/app/beta/ship', { plan: 'acme/app/beta' }, { kind: 'release' }), T0);
      store.answerAsk('acme/app/beta/ship', 0, T1);
      expect(store.plan('acme/app/beta', T0)!.plan.stage).toBe('done');
      store.settle(day(2));
      expect(store.dispatches({}).map((d) => [d.kind, d.status])).toEqual([
        ['nudge', 'cancelled'],
        ['answer', 'pending'],
      ]);
      store.moveStage('acme/app/beta', 'archived', day(2));
      expect(store.dispatches({ status: ['pending'] })).toEqual([]);
    });
    it("gives a dispatch sent to one session to that session only, and refuses another's claim", () => {
      const store = make();
      const job = two(store);
      expect(job).toMatchObject({ session: 'sess-a', unit: 'acme/app/beta/u1' });
      expect(pending(store, 'sess-a')).toEqual([job.id]);
      expect(pending(store, 'sess-b')).toEqual([]);
      expect(() => store.claimDispatch(job.id, 'session:sess-b', T1, 'sess-b')).toThrow(/another session/);
      expect(store.claimDispatch(job.id, 'session:sess-a', T1, 'sess-a')).toMatchObject({ status: 'claimed' });
    });
    it('gives it to the session that has since taken over its unit', () => {
      const store = make();
      const job = two(store);
      store.putUnit({ key: 'acme/app/beta/u1', plan: 'acme/app/beta', title: 'One', session: 'sess-c' }, T1);
      expect(pending(store, 'sess-c')).toEqual([job.id]);
      expect(store.claimDispatch(job.id, 'session:sess-c', T1, 'sess-c')).toMatchObject({ status: 'claimed' });
    });
    it("completes only a done unit's own claimed dispatches", () => {
      const store = make();
      const job = two(store);
      store.claimDispatch(job.id, 'session:sess-a', T1, 'sess-a');
      store.putUnit({ key: 'acme/app/beta/u2', plan: 'acme/app/beta', title: 'Two', session: 'sess-b', state: 'done' }, T1);
      expect(store.dispatches({})[0]).toMatchObject({ id: job.id, status: 'claimed' });
      store.putUnit({ key: 'acme/app/beta/u1', plan: 'acme/app/beta', title: 'One', session: 'sess-a', state: 'done' }, T1);
      expect(store.dispatches({})[0]).toMatchObject({ id: job.id, status: 'done' });
    });
    it('cancels a picked-up dispatch on undo, and moves the plan back only while nothing has moved it since', () => {
      const store = make();
      store.putPlan({ key: 'acme/app/beta', repo: 'acme/app', title: 'Beta', stage: 'building' }, T0);
      store.fileAsk(decision('acme/app/beta/ship', { plan: 'acme/app/beta' }, { kind: 'release' }), T0);
      store.answerAsk('acme/app/beta/ship', 0, T1);
      expect(store.plan('acme/app/beta', T0)!.plan.stage).toBe('done');
      const [job] = store.dispatches({});
      store.claimDispatch(job!.id, 'channel:x', T1);
      store.reopenAsk('acme/app/beta/ship', T1);
      expect(store.dispatches({})[0]).toMatchObject({ id: job!.id, status: 'cancelled' });
      expect(store.plan('acme/app/beta', T0)!.plan.stage).toBe('building');

      store.answerAsk('acme/app/beta/ship', 0, day(2));
      store.moveStage('acme/app/beta', 'archived', day(2));
      store.reopenAsk('acme/app/beta/ship', day(3));
      expect(store.plan('acme/app/beta', T0)!.plan.stage).toBe('archived');
    });
    it('tells Claude Code what the chosen option says, not what its place or label suggests, and denies on a note alone', () => {
      const store = make();
      store.putPlan({ key: 'acme/app/beta', repo: 'acme/app', title: 'Beta', stage: 'building' }, T0);
      const perm = (key: string) =>
        decision(
          key,
          { plan: 'acme/app/beta' },
          {
            permission_id: key.slice(-6),
            options: [
              { label: 'Yes, block it', behavior: 'deny' },
              { label: 'Run it', behavior: 'allow' },
            ],
          },
        );
      store.fileAsk(perm('acme/app/beta/perm-1'), T0);
      store.answerAsk('acme/app/beta/perm-1', 0, T1);
      store.fileAsk(perm('acme/app/beta/perm-2'), T0);
      store.answerAsk('acme/app/beta/perm-2', 1, T1);
      store.fileAsk(perm('acme/app/beta/perm-3'), T0);
      store.answerAsk('acme/app/beta/perm-3', { note: 'Ask me later' }, T1);
      expect(store.dispatches({}).map((d) => [d.ask, d.behavior])).toEqual([
        ['acme/app/beta/perm-1', 'deny'],
        ['acme/app/beta/perm-2', 'allow'],
        ['acme/app/beta/perm-3', 'deny'],
      ]);
      expect(() => store.fileAsk(decision('acme/app/beta/perm-4', { plan: 'acme/app/beta' }, { permission_id: 'r4' }), T0)).toThrow(/allows or denies/);
    });
  });

  describe(`${name}: parking`, () => {
    const BETA = 'acme/app/beta';
    const step = (store: Store) => store.asks({ plan: BETA }).find((ask) => ask.key.startsWith(`${BETA}/return-`));
    /** `filled`, with an open sitting step on beta, which is at planned. */
    function withAsk() {
      const store = filled(make);
      store.fileAsk({ key: `${BETA}/look`, on: { plan: BETA }, type: 'sitting', question: 'Look.' }, T0);
      return store;
    }

    it('parks a plan with its reason and the stage it came from, and snoozes its asks with it', () => {
      const store = withAsk();
      const parked = store.parkPlan(BETA, { reason: 'Agreed, not now', when: 'after launch' }, T1);
      expect(parked).toMatchObject({ stage: 'parked', state: 'idle', parked: { from: 'planned', reason: 'Agreed, not now', when: 'after launch', at: T1 } });
      expect(parked.events.at(-1)!.text).toBe('Parked: Agreed, not now, back after launch');
      expect(store.asks({ plan: BETA })).toMatchObject([{ key: `${BETA}/look`, status: 'snoozed', parked: true }]);
      expect(store.wake(day(400))).toEqual([]);
      expect(store.nextAlarm(T1)).not.toBe(T1);
      expect(store.inbox(T1).later.map((ask) => ask.key)).not.toContain(`${BETA}/look`);
    });
    it('parks a plan with no reason and no return', () => {
      const parked = withAsk().parkPlan(BETA, {}, T1);
      expect(parked).toMatchObject({ stage: 'parked', parked: { from: 'planned', at: T1 } });
      expect(parked.parked!.reason).toBeUndefined();
      expect(parked.events.at(-1)!.text).toBe('Parked');
    });
    it('leaves a parked plan out, unless the stage is asked for', () => {
      const store = withAsk();
      store.parkPlan(BETA, { reason: 'Not now' }, T1);
      expect(names(store.plans(View.parse({}), T1)).flatMap(([, titles]) => titles)).not.toContain('Beta');
      expect(names(store.plans(View.parse({ filters: { stage: ['parked'] } }), T1))).toEqual([['idle', ['Beta']]]);
    });
    it('keeps the record a parked plan already had when an agent puts it', () => {
      const store = withAsk();
      store.parkPlan(BETA, { reason: 'Not now' }, T1);
      expect(store.putPlan({ key: BETA, repo: 'acme/app', title: 'Beta', summary: 'Edited.' }, day(2))).toMatchObject({
        stage: 'parked',
        parked: { from: 'planned' },
      });
    });
    it('unparks a plan back to the stage it was parked from, with its asks open again', () => {
      const store = withAsk();
      store.parkPlan(BETA, { reason: 'Not now' }, T1);
      const back = store.unparkPlan(BETA, day(2));
      expect(back).toMatchObject({ stage: 'planned', state: 'waits on you' });
      expect(back.parked).toBeUndefined();
      expect(back.events.at(-1)!.text).toBe('Unparked to planned');
      const look = store.asks({ plan: BETA })[0]!;
      expect(look).toMatchObject({ status: 'open' });
      expect(look.parked).toBeUndefined();
    });
    it('a plan with a return date waits on the owner on that date, and unparking closes the step', () => {
      const store = filled(make);
      store.moveStage('acme/site/gamma', 'done', T0);
      store.putPlan({ key: 'acme/app/alpha', due: null }, T0);
      store.parkPlan(BETA, { reason: 'After launch', until: day(5) }, T1);
      expect(step(store)).toMatchObject({ type: 'sitting', status: 'snoozed', until: day(5) });
      expect(store.nextAlarm(T1)).toBe(day(5));
      expect(store.wake(day(4))).toEqual([]);
      expect(store.wake(day(5)).map((ask) => ask.key)).toEqual([step(store)!.key]);
      expect(names(store.plans(View.parse({ filters: { state: ['waits on you'] } }), day(5))).flatMap(([, titles]) => titles)).toContain('Beta');
      store.unparkPlan(BETA, day(6));
      expect(step(store)).toMatchObject({ status: 'done', reason: 'Unparked' });
    });
    it('parking again changes the return and closes the old step', () => {
      const store = filled(make);
      store.parkPlan(BETA, { reason: 'After launch', until: day(5) }, T1);
      const first = step(store)!.key;
      const again = store.parkPlan(BETA, { reason: 'After the next launch', when: 'after v2' }, day(2));
      expect(again.parked).toMatchObject({ from: 'planned', reason: 'After the next launch', when: 'after v2' });
      expect(again.parked!.until).toBeUndefined();
      expect(store.asks({ plan: BETA }).find((ask) => ask.key === first)).toMatchObject({ status: 'done', reason: 'Parked again' });
    });
    it('refuses what a parked plan cannot do', () => {
      const store = filled(make);
      expect(() => store.parkPlan('acme/site/old', { reason: 'Not now' }, T1)).toThrow(/at done cannot be parked/);
      expect(() => store.parkPlan(BETA, { reason: 'Not now', until: T0 }, T1)).toThrow(/after now/);
      expect(() => store.unparkPlan(BETA, T1)).toThrow(/not parked/);
      expect(() => store.moveStage(BETA, 'parked', T1)).toThrow(/with a reason/);
      expect(() => store.putPlan({ key: 'acme/app/new', repo: 'acme/app', title: 'New', stage: 'parked' }, T1)).toThrow(/with a reason/);
      store.parkPlan(BETA, { reason: 'Not now' }, T1);
      expect(() => store.moveStage(BETA, 'dropped', T1)).toThrow(/unpark it first/);
      expect(() => store.kickoffPlan(BETA, 'building', T1)).toThrow(/unpark it first/);
    });
  });

  describe(`${name}: wave state, worked out on read`, () => {
    const KEY = 'acme/app/waves';
    /** A building plan with waves One (gated), Two and Three, and units on One and Two. */
    function waved(oneStates: ('working' | 'idle' | 'done' | 'failed')[], twoState: 'working' | 'idle' | 'done' | 'failed' = 'working') {
      const store = make();
      store.putPlan(
        { key: KEY, repo: 'acme/app', title: 'Waves', stage: 'building', waves: [{ name: 'One', gate: 'Gate 1' }, { name: 'Two' }, { name: 'Three' }] },
        T0,
      );
      oneStates.forEach((state, i) => store.putUnit({ key: `${KEY}/one-${i}`, plan: KEY, wave: 'One', title: `One ${i}`, state }, T0));
      store.putUnit({ key: `${KEY}/two`, plan: KEY, wave: 'Two', title: 'Two', state: twoState }, T0);
      return store;
    }
    const gate = (store: Store, type: 'decision' | 'sitting' = 'decision') =>
      store.fileAsk(
        type === 'decision'
          ? {
              key: `${KEY}/gate`,
              on: { plan: KEY, wave: 'One' },
              type,
              kind: 'gate',
              summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
              question: 'Land wave one?',
              options: [{ label: 'Yes' }, { label: 'No' }],
              recommended: 0,
            }
          : { key: `${KEY}/gate`, on: { plan: KEY, wave: 'One' }, type, kind: 'gate', question: 'Check what wave one left.', where: 'desk' },
        T1,
      );
    /** Each wave's state on the plan's detail and on its row in the list, which must agree. */
    const states = (store: Store) => {
      const detail = store.plan(KEY, T0)!.plan.waves.map((wave) => wave.state);
      const row = store
        .plans(View.parse({ filters: { stage: ['building', 'done', 'archived'] } }), T1)
        .groups.flatMap((group) => group.plans)
        .find((plan) => plan.key === KEY)!;
      expect(row.waves.map((wave) => wave.state)).toEqual(detail);
      return detail;
    };

    it('is waiting for a wave with no units', () => expect(states(waved(['working']))[2]).toBe('waiting'));
    it('is running while a unit works', () => expect(states(waved(['working', 'done']))[0]).toBe('running'));
    it('is running while a unit idles', () => expect(states(waved(['idle', 'done']))[0]).toBe('running'));
    it('is running while a unit failed', () => expect(states(waved(['failed', 'done']))[0]).toBe('running'));
    it('is running, not stalled, when every unit failed', () => expect(states(waved(['failed', 'failed']))[0]).toBe('running'));
    it('is done when every unit is done and it has no gate', () => expect(states(waved(['done'], 'done'))[1]).toBe('done'));
    it('is running while its gate has no ask, or the ask is still open', () => {
      const store = waved(['done', 'done']);
      expect(states(store)[0]).toBe('running');
      gate(store);
      expect(states(store)[0]).toBe('running');
    });
    it('is done once the gate ask is answered', () => {
      const store = waved(['done', 'done']);
      gate(store);
      store.answerAsk(`${KEY}/gate`, 0, T1);
      expect(states(store)[0]).toBe('done');
    });
    it('is done once the gate step is closed done', () => {
      const store = waved(['done', 'done']);
      gate(store, 'sitting');
      store.setAskStatus(`${KEY}/gate`, 'done', T1);
      expect(states(store)[0]).toBe('done');
    });
    it('is done for every wave once the plan is done or archived, units or none', () => {
      const store = waved(['failed']);
      store.moveStage(KEY, 'done', T1);
      expect(states(store)).toEqual(['done', 'done', 'done']);
      store.moveStage(KEY, 'archived', T1);
      expect(states(store)).toEqual(['done', 'done', 'done']);
    });
    it('keeps no state a writer sends', () => {
      const store = make();
      const put = store.putPlan({ key: KEY, repo: 'acme/app', title: 'Waves', waves: [{ name: 'One', state: 'done' } as { name: string }] }, T0);
      expect(put.waves).toEqual([{ name: 'One', state: 'waiting' }]);
    });
  });

  describe(`${name}: standing rules`, () => {
    const LAND = 'acme/app/alpha/land';
    const land = (store: Store, key = LAND, paths = ['docs/**', '*.md'], lands = 'https://github.com/acme/app/pull/7') =>
      store.fileAsk(
        {
          key,
          on: { plan: 'acme/app/alpha' },
          type: 'decision',
          kind: 'gate',
          summary: 'Lands the docs pull request into preview: the first lands this one, the second lands it and every such one after it.',
          question: 'Land the docs pull request?',
          lands,
          options: [{ label: 'Land it' }, { label: 'Docs only, honest', detail: 'Just docs', standing: { base: 'preview', paths } }],
          recommended: 0,
        },
        T0,
      );
    it("an answer that picks a standing option sets the rule for the repo, in Lasso's words", () => {
      const store = filled(make);
      land(store);
      store.answerAsk(LAND, 1, T1);
      const [rule] = store.rules('acme/app');
      expect(rule).toMatchObject({ repo: 'acme/app', kind: 'merge', base: 'preview', paths: ['docs/**', '*.md'], ask: LAND, set_at: T1 });
      expect(rule!.key).toMatch(/^acme\/app\/rule-/);
      expect(rule!.words).toBe('Always for acme/app: merge a pull request into `preview` when every changed file matches `docs/**`, `*.md`, once CI is green.');
      expect(store.rules('acme/site')).toEqual([]);
      const plan = store.plan('acme/app/alpha', T0)!;
      expect(plan.rules).toEqual([rule]);
      expect(plan.plan.events.map((event) => event.text)).toContain(`Set rule ${rule!.key}: ${rule!.words}`.slice(0, 300));
      expect(plan.plan.events.map((event) => event.text)).toContain('Answered "Land the docs pull request?": Land, and always');
      const dispatch = store.dispatches({ plan: 'acme/app/alpha', status: ['pending'] }).find((each) => each.ask === LAND)!;
      expect(dispatch.prompt).toContain(`standing rule ${rule!.key}`);
      expect(dispatch.summary).toContain('Land, and always');
    });
    it('the same rule set again is kept once, and undoing an answer deletes only the rule it set', () => {
      const store = filled(make);
      land(store);
      store.answerAsk(LAND, 1, T1);
      land(store, 'acme/app/alpha/land-2', ['*.md', 'docs/**']);
      store.answerAsk('acme/app/alpha/land-2', 1, T1);
      expect(store.rules('acme/app')).toHaveLength(1);
      store.reopenAsk('acme/app/alpha/land-2', T1);
      expect(store.rules('acme/app')).toHaveLength(1);
      store.reopenAsk(LAND, T1);
      expect(store.rules('acme/app')).toEqual([]);
    });
    it("a rule is deleted by key, with a line in the plan's activity, and an unknown key is refused", () => {
      const store = filled(make);
      land(store);
      store.answerAsk(LAND, 1, T1);
      const [rule] = store.rules('acme/app');
      expect(store.dropRule(rule!.key, T1)).toEqual(rule);
      expect(store.rules()).toEqual([]);
      expect(store.plan('acme/app/alpha', T0)!.plan.events.at(-1)).toMatchObject({ kind: 'rule', text: `Deleted rule ${rule!.key}` });
      expect(() => store.dropRule(rule!.key, T1)).toThrow(/no rule/);
    });
    it('a landing names the rule it was merged under, and one the repo lacks is refused', () => {
      const store = filled(make);
      land(store);
      store.answerAsk(LAND, 1, T1);
      const [rule] = store.rules('acme/app');
      expect(() => store.putPlan({ key: 'acme/app/alpha', landing: { where: 'preview', rule: 'acme/app/rule-none' } }, T1)).toThrow(/no standing rule/);
      expect(() => store.recordLanding('acme/site/gamma', { where: 'preview', rule: rule!.key }, T1)).toThrow(/no standing rule/);
      const landed = store.putPlan({ key: 'acme/app/alpha', landing: { where: 'preview', pr: 'https://github.com/acme/app/pull/7', rule: rule!.key } }, T1);
      expect(landed.events.at(-1)!.text).toBe(`Landed on preview under rule ${rule!.key}`);
      const next = store.recordLanding('acme/app/alpha', { where: 'preview', pr: 'https://github.com/acme/app/pull/8' }, T1);
      expect(next.landing!.rule).toBeUndefined();
    });
    it("a session is told its repo's rules, bound or not", () => {
      const store = filled(make);
      land(store);
      store.answerAsk(LAND, 1, T1);
      expect(store.session({ repo: 'acme/app', branch: 'nowhere', session: 's-none' }, T1).rules).toEqual(store.rules('acme/app'));
      expect(store.session({ repo: 'acme/site', branch: 'nowhere', session: 's-none' }, T1).rules).toEqual([]);
    });
  });
  describe(`${name}: the coordinator's brief`, () => {
    it('lists the units that owe something, with their repo', () => {
      const store = filled(make);
      store.putUnit({ key: 'acme/app/beta/coordinator', plan: 'acme/app/beta', title: 'Coordinator', state: 'idle', owes: 'land #12 after CI' }, T1);
      store.putUnit({ key: 'acme/site/gamma/u1', plan: 'acme/site/gamma', title: 'Unit one', owes: '' }, T1);
      expect(store.owing().map((unit) => [unit.key, unit.repo, unit.owes])).toEqual([['acme/app/beta/coordinator', 'acme/app', 'land #12 after CI']]);
      store.putUnit({ key: 'acme/app/beta/coordinator', plan: 'acme/app/beta', state: 'done' }, T1);
      expect(store.owing()).toEqual([]);
    });
    it('gives each repo its asks, unsent answers, owed steps and plans, one line each', () => {
      const store = filled(make);
      store.putUnit({ key: 'acme/app/beta/coordinator', plan: 'acme/app/beta', title: 'Coordinator', state: 'idle', owes: 'land #12 after CI' }, T1);
      store.putUnit({ key: 'acme/app/alpha/u1', plan: 'acme/app/alpha', title: 'Unit one', last_line: 'Opened #12' }, T1);
      store.putPlan({ key: 'acme/app/alpha', landing: { where: 'pr' } }, T1);
      store.answerAsk('acme/app/alpha/gate', 0, T1);
      const id = store.dispatches({ status: ['pending'] })[0]!.id;
      expect(brief(store, [], day(2)).split('\n')).toEqual([
        'acme/app',
        '  ask alpha/install (device 5m, 24h): Install the build.',
        '  ask alpha/sign (device 2m, 24h): Sign the form.',
        `  sent ${id} alpha/gate: ${store.dispatches({ status: ['pending'] })[0]!.summary}`,
        '  owes beta/coordinator: land #12 after CI',
        '  plan building alpha [pr] · stuck · no now · Alpha · Unit one silent: Opened #12',
        '  plan planned beta · next · no now · Beta · Coordinator idle',
        'acme/site',
        '  plan building gamma · quiet · no now · Gamma · Unit one silent',
        'Put `now` on the 3 marked: where each plan stands and what comes next, in plain words.',
      ]);
      expect(brief(store, ['site'], day(2))).toContain('acme/site\n  plan building gamma · quiet · no now · Gamma · Unit one silent');
      expect(brief(store, ['acme/other'], day(2))).toBe('Nothing in motion.');
    });
    it('caps each kind of line per repo and counts the rest', () => {
      const store = make();
      store.putPlan({ key: 'acme/app/p', repo: 'acme/app', title: 'P', stage: 'building' }, T0);
      for (let n = 0; n < BRIEF_CAP + 2; n++)
        store.putUnit({ key: `acme/app/p/u${n}`, plan: 'acme/app/p', title: `U${n}`, owes: `step ${n} ${'x'.repeat(200)}` }, T0);
      const lines = brief(store, [], T1).split('\n');
      expect(lines.filter((line) => line.startsWith('  owes ')).length).toBe(BRIEF_CAP + 1);
      expect(lines).toContain('  owes +2 more');
      expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(120);
    });
  });
}
