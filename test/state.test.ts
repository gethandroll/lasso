import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { STAGES, type UnitPut } from '../src/shared/records';
import { View } from '../src/shared/views';
import { FakeStore } from '../src/worker/fake-store';
import { nowAnswer, searchPlans } from '../src/worker/now';
import { SqliteStore } from '../src/worker/store/sqlite';
import type { Store } from '../src/worker/store/types';

const HOUR = 3_600_000;
/** `h` hours after the day these tests start on. */
const at = (h: number) => new Date(Date.parse('2026-12-01T00:00:00.000Z') + h * HOUR).toISOString();
let named = 0;
/** Runs `test` on both stores, so that neither drifts from the other: the one in memory, and SQLite inside a new object. */
const onStore = async (test: (store: Store) => void) => {
  test(new FakeStore());
  await runInDurableObject(env.LASSO.get(env.LASSO.idFromName(`state-test-${named++}`)), (_instance, state) => test(new SqliteStore(state.storage.sql)));
};

const PLAN = 'acme/app/alpha';
const made = (store: Store, stage: (typeof STAGES)[number] = 'building', key = PLAN) => store.putPlan({ key, repo: 'acme/app', title: 'Alpha', stage }, at(0));
const unit = (store: Store, h: number, state: UnitPut['state'], more: Partial<UnitPut> = {}) =>
  store.putUnit({ key: `${PLAN}/u1`, plan: PLAN, title: 'Unit one', state, ...more }, at(h));
const decision = (name: string, more: object = {}) => ({
  key: `${PLAN}/${name}`,
  on: { plan: PLAN },
  type: 'decision' as const,
  summary: 'Chooses how the work goes on. Each option says where it leads, and the first is the one recommended.',
  question: `Go on with ${name}?`,
  options: [{ label: 'Yes', detail: 'It ships today.' }, { label: 'No' }],
  recommended: 0,
  ...more,
});
const task = (name: string, more: object = {}) => ({ key: `${PLAN}/${name}`, on: { plan: PLAN }, type: 'sitting' as const, question: `Do ${name}.`, ...more });

/** A plan `h` hours in, as its page and its row in a list both give it: they never differ. */
function read(store: Store, h: number, key = PLAN) {
  const row = store
    .plans(View.parse({ group: 'none', filters: { stage: [...STAGES] } }), at(h))
    .groups.flatMap((group) => group.plans)
    .find((plan) => plan.key === key)!;
  const { plan } = store.plan(key, at(h))!;
  expect([plan.state, plan.cause]).toEqual([row.state, row.cause]);
  return plan;
}
const state = (store: Store, h: number) => read(store, h).state;
const pending = (store: Store) => store.dispatches({ status: ['pending'], plan: PLAN });

describe('moving', () => {
  it('is a working unit that wrote in the last 24 hours, with a session or without', () =>
    onStore((store) => {
      made(store);
      for (const session of [undefined, 's1']) {
        unit(store, 1, 'working', { session });
        expect(state(store, 24.9)).toBe('moving');
        expect(state(store, 25)).toBe('quiet');
      }
    }));
  it('is not a unit that is idle or done', () =>
    onStore((store) => {
      made(store);
      unit(store, 1, 'idle');
      expect(state(store, 1)).toBe('quiet');
      unit(store, 1, 'done');
      expect(state(store, 1)).toBe('quiet');
    }));
  it('is an answer for its first hour, then for a day once an agent took it up', () =>
    onStore((store) => {
      made(store);
      store.fileAsk(decision('q'), at(1));
      store.answerAsk(`${PLAN}/q`, 0, at(2));
      expect(state(store, 2.9)).toBe('moving');
      store.claimDispatch(pending(store)[0]!.id, 'session', at(2.9));
      expect(state(store, 26)).toBe('moving');
      expect(state(store, 27)).toBe('quiet');
    }));
  it('goes before an open ask: something in it still moves', () =>
    onStore((store) => {
      made(store);
      unit(store, 1, 'working');
      store.fileAsk(decision('q'), at(1));
      expect(state(store, 2)).toBe('moving');
      expect(state(store, 26)).toBe('waits on you');
    }));
});

describe('waits on you', () => {
  it('is an open ask of either kind, on the plan or a part of it, when nothing moves', () =>
    onStore((store) => {
      made(store);
      unit(store, 0, 'idle');
      store.fileAsk(task('look', { on: { plan: PLAN, unit: `${PLAN}/u1` } }), at(1));
      expect(state(store, 100)).toBe('waits on you');
    }));
  it('is not an ask set aside, answered or closed', () =>
    onStore((store) => {
      made(store);
      store.fileAsk(decision('a'), at(1));
      store.setAskStatus(`${PLAN}/a`, 'snoozed', at(1), at(9000));
      expect(state(store, 2)).toBe('quiet');
      store.closeAsk(`${PLAN}/a`, 'dropped', 'No longer matters.', at(2));
      expect(state(store, 2)).toBe('quiet');
    }));
});

describe('stuck: the last unit failed', () => {
  const failed = (store: Store) => {
    made(store);
    unit(store, 1, 'failed', { last_line: 'Ran out of memory.' });
  };
  it('says since when, and the cause in the unit’s own words', () =>
    onStore((store) => {
      failed(store);
      expect(read(store, 2)).toMatchObject({ state: 'stuck', cause: { kind: 'failed', since: at(1), text: 'Ran out of memory.' } });
    }));
  it('is not a failure another unit wrote after', () =>
    onStore((store) => {
      failed(store);
      store.putUnit({ key: `${PLAN}/u2`, plan: PLAN, title: 'Unit two', state: 'working' }, at(2));
      expect(state(store, 3)).toBe('moving');
    }));
  it('keeps its time when the same failure is sent again, so an old one does not come back', () =>
    onStore((store) => {
      failed(store);
      store.putUnit({ key: `${PLAN}/u2`, plan: PLAN, title: 'Unit two', state: 'working' }, at(2));
      unit(store, 3, 'failed', { last_line: 'Ran out of memory.' });
      expect(state(store, 4)).toBe('moving');
      unit(store, 5, 'failed', { last_line: 'Ran out of disk.' });
      expect(state(store, 5)).toBe('stuck');
    }));
  it('waits on the owner instead once an ask is filed about it', () =>
    onStore((store) => {
      made(store);
      store.fileAsk(decision('before'), at(0));
      unit(store, 1, 'failed');
      expect(state(store, 2)).toBe('stuck');
      store.fileAsk(decision('after'), at(2));
      expect(state(store, 2)).toBe('waits on you');
    }));
  it('is settled for good once the owner answered an ask filed after it and that ask was closed', () =>
    onStore((store) => {
      failed(store);
      store.fileAsk(decision('after', { on: { plan: PLAN, unit: `${PLAN}/u1` } }), at(2));
      store.answerAsk(`${PLAN}/after`, 0, at(3));
      store.claimDispatch(pending(store)[0]!.id, 'session', at(3.1));
      expect(state(store, 4)).toBe('moving');
      // Taken up and never carried out: the failure still stands.
      expect(state(store, 28)).toBe('stuck');
      store.closeAsk(`${PLAN}/after`, 'done', 'Went on without it.', at(28));
      expect(state(store, 28.1)).toBe('quiet');
      expect(state(store, 40)).toBe('quiet');
      // Another failure is another matter.
      unit(store, 41, 'failed', { last_line: 'Ran out of disk.' });
      expect(read(store, 42)).toMatchObject({ state: 'stuck', cause: { since: at(41) } });
    }));
  it('is settled by an ask on its wave, not by one on another wave', () =>
    onStore((store) => {
      store.putPlan({ key: PLAN, repo: 'acme/app', title: 'Alpha', stage: 'building', waves: [{ name: 'One' }, { name: 'Two' }] }, at(0));
      unit(store, 1, 'failed', { wave: 'One' });
      for (const [h, wave, word] of [
        [2, 'Two', 'stuck'],
        [40, 'One', 'quiet'],
      ] as const) {
        store.fileAsk(decision(wave, { on: { plan: PLAN, wave } }), at(h));
        store.answerAsk(`${PLAN}/${wave}`, 0, at(h));
        store.closeAsk(`${PLAN}/${wave}`, 'done', 'Closed.', at(h + 1));
        expect(state(store, h + 30)).toBe(word);
      }
    }));
  it('is not settled by an answer about it that was dropped', () =>
    onStore((store) => {
      failed(store);
      store.fileAsk(decision('x', { on: { plan: PLAN, unit: `${PLAN}/u1` } }), at(2));
      store.answerAsk(`${PLAN}/x`, 0, at(2));
      store.closeAsk(`${PLAN}/x`, 'dropped', 'Overtaken.', at(3));
      expect(state(store, 30)).toBe('stuck');
    }));
  it.each([
    ['closed before the owner answered', (store: Store) => store.fileAsk(decision('x', { on: { plan: PLAN, unit: `${PLAN}/u1` } }), at(2))],
    [
      'about the plan as a whole',
      (store: Store) => {
        store.fileAsk(decision('x'), at(2));
        store.answerAsk(`${PLAN}/x`, 0, at(2));
      },
    ],
    [
      'about another unit',
      (store: Store) => {
        store.putUnit({ key: `${PLAN}/u0`, plan: PLAN, title: 'Unit zero', state: 'idle' }, at(0));
        store.fileAsk(decision('x', { on: { plan: PLAN, unit: `${PLAN}/u0` } }), at(2));
        store.answerAsk(`${PLAN}/x`, 0, at(2));
      },
    ],
    [
      'for a permission',
      (store: Store) => {
        const options = [
          { label: 'Allow', behavior: 'allow' as const },
          { label: 'Deny', behavior: 'deny' as const },
        ];
        store.fileAsk(decision('x', { on: { plan: PLAN, unit: `${PLAN}/u1` }, permission_id: 'p1', options }), at(2));
        store.answerAsk(`${PLAN}/x`, 0, at(2));
      },
    ],
  ])('is not settled by an ask %s', (_name, asked) =>
    onStore((store) => {
      failed(store);
      asked(store);
      store.closeAsk(`${PLAN}/x`, 'done', 'Closed.', at(3));
      expect(state(store, 30)).toBe('stuck');
    }),
  );
  it('is answered by Try again: moving, then stuck when nobody takes that up either', () =>
    onStore((store) => {
      failed(store);
      store.nudgePlan(PLAN, at(5));
      expect(state(store, 5.5)).toBe('moving');
      expect(read(store, 6)).toMatchObject({ state: 'stuck', cause: { kind: 'unheard', since: at(5) } });
      store.claimDispatch(pending(store)[0]!.id, 'session', at(7));
      expect(state(store, 8)).toBe('moving');
      expect(read(store, 31)).toMatchObject({ state: 'stuck', cause: { kind: 'failed' } });
    }));
  it('is any live stage, and never a finished, parked or dropped plan', () =>
    onStore((store) => {
      for (const stage of ['proposal', 'planned', 'building'] as const) {
        made(store, stage);
        unit(store, 1, 'failed');
        expect(state(store, 2)).toBe('stuck');
      }
      for (const [stage, word] of [
        ['done', 'finished'],
        ['archived', 'finished'],
        ['dropped', 'idle'],
      ] as const) {
        store.moveStage(PLAN, stage, at(2));
        expect(state(store, 3)).toBe(word);
      }
    }));
});

describe('stuck: an answer nobody picked up', () => {
  const answered = (store: Store) => {
    made(store);
    unit(store, 0, 'idle');
    store.fileAsk(decision('q'), at(1));
    store.answerAsk(`${PLAN}/q`, { answer: 0, note: 'Carefully.' }, at(2));
  };
  it('is stuck from an hour on, with what the owner said, and stays so after the answer is closed as stale', () =>
    onStore((store) => {
      answered(store);
      expect(state(store, 2.99)).toBe('moving');
      const cause = { kind: 'unheard', since: at(2), text: 'Yes: Carefully.' };
      expect(read(store, 3)).toMatchObject({ state: 'stuck', cause });
      expect(store.settle(at(74))).toBe(true);
      expect(pending(store)).toEqual([]);
      expect(read(store, 80)).toMatchObject({ state: 'stuck', cause });
      unit(store, 81, 'working');
      expect(state(store, 82)).toBe('stuck');
      store.claimDispatch(store.nudgePlan(PLAN, at(82)).dispatch.id, 'session', at(82));
      expect(state(store, 83)).toBe('moving');
    }));
  it('is not mended by an agent that writes on without it', () =>
    onStore((store) => {
      answered(store);
      unit(store, 4, 'working');
      expect(state(store, 5)).toBe('stuck');
    }));
  it('is sent again with the first answer in it', () =>
    onStore((store) => {
      answered(store);
      const { dispatch } = store.nudgePlan(PLAN, at(5));
      expect(dispatch.prompt).toContain('Nobody picked this up when it was sent: Chose "Yes" · Note: Carefully.');
      expect(state(store, 5.5)).toBe('moving');
      expect(read(store, 6.5)).toMatchObject({ state: 'stuck', cause: { since: at(2) } });
      store.claimDispatch(dispatch.id, 'session', at(7));
      expect(state(store, 8)).toBe('moving');
    }));
  it('is not a permission the session went on without', () =>
    onStore((store) => {
      made(store);
      unit(store, 0, 'working');
      const options = [
        { label: 'Allow', behavior: 'allow' as const },
        { label: 'Deny', behavior: 'deny' as const },
      ];
      store.fileAsk(decision('p', { permission_id: 'p1', options }), at(1));
      store.answerAsk(`${PLAN}/p`, 0, at(1));
      expect(state(store, 3)).toBe('stuck');
      unit(store, 3, 'working');
      expect(state(store, 4)).toBe('moving');
    }));
});

describe('stuck: silent after Lasso asked', () => {
  it('asks once after two days, and is stuck a day later unless someone wrote', () =>
    onStore((store) => {
      made(store);
      unit(store, 1, 'idle');
      expect(store.nextAlarm(at(2))).toBe(at(49));
      expect(store.settle(at(48))).toBe(false);
      expect(store.settle(at(49))).toBe(true);
      expect(store.settle(at(50))).toBe(false);
      expect(pending(store)).toMatchObject([{ kind: 'nudge', by: 'lasso', created_at: at(49) }]);
      expect(pending(store)[0]!.session).toBeUndefined();
      expect(state(store, 72)).toBe('quiet');
      expect(read(store, 73)).toMatchObject({ state: 'stuck', cause: { kind: 'silent', since: at(1) } });
      store.settle(at(200));
      expect(pending(store)).toEqual([]);
      expect(state(store, 201)).toBe('stuck');
      store.putPlan({ key: PLAN, now: 'It waits for the new phones, due next week.' }, at(202));
      expect(state(store, 203)).toBe('quiet');
      expect(store.nextAlarm(at(203))).toBeUndefined();
    }));
  it('does not ask about a plan whose ask is open or set aside, one not building, or one already stuck', () =>
    onStore((store) => {
      made(store);
      store.fileAsk(decision('q'), at(0));
      expect(store.settle(at(100))).toBe(false);
      store.setAskStatus(`${PLAN}/q`, 'snoozed', at(100), at(9000));
      expect(store.settle(at(200))).toBe(false);
      store.closeAsk(`${PLAN}/q`, 'dropped', 'Overtaken.', at(200));
      store.moveStage(PLAN, 'planned', at(200));
      expect(store.settle(at(300))).toBe(false);
      store.moveStage(PLAN, 'building', at(300));
      unit(store, 300, 'failed');
      expect(store.settle(at(400))).toBe(false);
      expect(store.nextAlarm(at(400))).toBeUndefined();
    }));
});

describe('quiet, next, finished and idle', () => {
  it('follow the stage when nothing else holds', () =>
    onStore((store) => {
      for (const [stage, word] of [
        ['building', 'quiet'],
        ['planned', 'next'],
        ['proposal', 'next'],
        ['idea', 'idle'],
        ['done', 'finished'],
      ] as const) {
        store.putPlan({ key: `acme/app/${stage}`, repo: 'acme/app', title: stage, stage }, at(0));
        expect(read(store, 1, `acme/app/${stage}`).state).toBe(word);
      }
    }));
  it('a done plan is finished though a unit still says it works and an ask is open', () =>
    onStore((store) => {
      made(store, 'done');
      unit(store, 1, 'working');
      store.fileAsk(decision('q'), at(1));
      expect(state(store, 1)).toBe('finished');
    }));
});

describe('the two fields', () => {
  it('a plan’s project is the one it names, or its repository’s, or none', () =>
    onStore((store) => {
      const project = (key: string, repo: string, more: object = {}) => store.putPlan({ key, repo, title: 'P', ...more }, at(0)).project;
      expect(project('acme/kite/a', 'acme/kite')).toBe('Kite');
      expect(project('acme/lasso/a', 'Acme/Lasso')).toBe('Dev');
      expect(project('Marketing/a', 'Marketing')).toBe('Marketing');
      expect(project('acme/app/a', 'acme/app')).toBeUndefined();
      expect(project('acme/lasso/b', 'acme/lasso', { project: 'Operations' })).toBe('Operations');
      expect(store.putPlan({ key: 'acme/lasso/b', project: null }, at(1)).project).toBe('Dev');
      expect(() => store.putPlan({ key: 'acme/lasso/b', project: 'Gardening' as never }, at(1))).toThrow();
    }));
  it('`now` keeps when it was written, is refused past 160 characters, and goes when cleared', () =>
    onStore((store) => {
      made(store);
      expect(store.putPlan({ key: PLAN, now: 'Half is in. The rest comes next.' }, at(3))).toMatchObject({
        now: 'Half is in. The rest comes next.',
        now_at: at(3),
      });
      expect(store.putPlan({ key: PLAN, summary: 'Same.' }, at(4)).now_at).toBe(at(3));
      expect(store.putPlan({ key: PLAN, now: 'Half is in. The rest comes next.' }, at(5)).now_at).toBe(at(5));
      expect(() => store.putPlan({ key: PLAN, now: 'x'.repeat(161) }, at(5))).toThrow();
      const cleared = store.putPlan({ key: PLAN, now: null }, at(6));
      expect([cleared.now, cleared.now_at]).toEqual([undefined, undefined]);
    }));
  it('shows what the owner said until `now` is written after it', () =>
    onStore((store) => {
      made(store);
      store.putPlan({ key: PLAN, now: 'It waits for a yes.' }, at(1));
      store.fileAsk(decision('q'), at(1));
      store.answerAsk(`${PLAN}/q`, 0, at(2));
      expect(read(store, 2).said).toEqual({ text: 'Yes', at: at(2) });
      store.claimDispatch(pending(store)[0]!.id, 'session', at(2.5));
      expect(read(store, 3).said).toEqual({ text: 'Yes', at: at(2), taken_at: at(2.5) });
      store.putPlan({ key: PLAN, now: 'Shipping it.' }, at(3));
      expect(read(store, 3).said).toBeUndefined();
    }));
  it('a stored project that is no longer on the list reads as none', () =>
    runInDurableObject(env.LASSO.get(env.LASSO.idFromName(`state-test-${named++}`)), (_instance, object) => {
      const store = new SqliteStore(object.storage.sql);
      made(store);
      object.storage.sql.exec("UPDATE plan SET record = json_set(record, '$.project', 'Gone')");
      expect(store.plan(PLAN, at(1))!.plan.project).toBeUndefined();
    }));
});

describe('taking an answer back', () => {
  it('says whether an agent had taken it up', () =>
    onStore((store) => {
      made(store);
      store.fileAsk(decision('q'), at(1));
      store.answerAsk(`${PLAN}/q`, 0, at(2));
      expect(store.reopenAsk(`${PLAN}/q`, at(3)).taken_at).toBeUndefined();
      expect(state(store, 3)).toBe('waits on you');
      store.answerAsk(`${PLAN}/q`, 1, at(4));
      store.claimDispatch(pending(store)[0]!.id, 'session', at(5));
      expect(store.reopenAsk(`${PLAN}/q`, at(6))).toMatchObject({ ask: { status: 'open' }, taken_at: at(5) });
    }));
});

describe('the Now screen', () => {
  const titled = (store: Store, title: string, stage: (typeof STAGES)[number], h = 0) =>
    store.putPlan({ key: `acme/app/${title}`, repo: 'acme/app', title, stage }, at(h));
  it('puts each live plan in one list, stuck longest first, and leaves out ideas, parked, dropped and old work', () =>
    onStore((store) => {
      for (const [title, h] of [
        ['late', 30],
        ['early', 10],
      ] as const) {
        titled(store, title, 'building');
        store.putUnit({ key: `acme/app/${title}/u`, plan: `acme/app/${title}`, title: 'U', state: 'failed', last_line: 'Limit reached.' }, at(h));
      }
      titled(store, 'going', 'building', 50);
      store.putUnit({ key: 'acme/app/going/u', plan: 'acme/app/going', title: 'U' }, at(50));
      titled(store, 'still', 'building', 49);
      titled(store, 'planned', 'planned');
      titled(store, 'proposed', 'proposal');
      titled(store, 'idea', 'idea');
      titled(store, 'gone', 'building');
      store.moveStage('acme/app/gone', 'dropped', at(50));
      titled(store, 'aside', 'planned');
      store.parkPlan('acme/app/aside', {}, at(50));
      titled(store, 'old', 'done');
      titled(store, 'shipped', 'building');
      store.moveStage('acme/app/shipped', 'done', at(49));
      const answer = nowAnswer(store, at(51));
      const titles = Object.fromEntries(
        (['stuck', 'waiting', 'moving', 'quiet', 'finished', 'next'] as const).map((list) => [list, answer[list].map((plan) => plan.title)]),
      );
      expect(titles).toEqual({
        stuck: ['early', 'late'],
        waiting: [],
        moving: ['going'],
        quiet: ['still'],
        finished: ['shipped'],
        next: ['planned', 'proposed'],
      });
      expect(answer.stuck.every((plan) => plan.project === undefined)).toBe(true);
    }));
  it('dates finished work by when it was finished, not by a landing recorded later', () =>
    onStore((store) => {
      titled(store, 'old', 'building');
      store.moveStage('acme/app/old', 'done', at(1));
      store.recordLanding('acme/app/old', { where: 'main' }, at(100));
      expect(nowAnswer(store, at(101)).finished).toEqual([]);
    }));
  it('says a decision holds work up only where its plan stands still, and never says so of a task', () =>
    onStore((store) => {
      made(store);
      store.fileAsk(decision('free'), at(1));
      unit(store, 1, 'working');
      titled(store, 'stands', 'building');
      store.fileAsk({ ...decision('held'), key: 'acme/app/stands/held', on: { plan: 'acme/app/stands' }, risk: 'high' }, at(2));
      titled(store, 'thought', 'idea');
      store.fileAsk({ ...decision('idea'), key: 'acme/app/thought/idea', on: { plan: 'acme/app/thought' } }, at(1));
      titled(store, 'handy', 'building');
      store.fileAsk({ ...task('hand'), key: 'acme/app/handy/hand', on: { plan: 'acme/app/handy' } }, at(1));
      const { decisions, tasks, waiting } = nowAnswer(store, at(3));
      expect(decisions.map((ask) => [ask.plan_title, ask.holds])).toEqual([
        ['stands', true],
        ['Alpha', false],
        ['thought', false],
      ]);
      expect(decisions[0]).toMatchObject({ risk: 'high', pick: { label: 'Yes', leads: 'It ships today.' } });
      expect(tasks).toMatchObject([{ plan_title: 'handy' }]);
      expect(tasks[0]!.holds).toBeUndefined();
      expect(waiting.map((plan) => plan.title).sort()).toEqual(['handy', 'stands', 'thought']);
    }));
  it('gives a decision with no detail the first sentence of its summary', () =>
    onStore((store) => {
      made(store);
      store.fileAsk(decision('q', { options: [{ label: 'Yes' }, { label: 'No' }] }), at(1));
      expect(nowAnswer(store, at(2)).decisions[0]!.pick).toEqual({ label: 'Yes', leads: 'Chooses how the work goes on.' });
    }));
  it('puts a dated task first, by its own date or its plan’s', () =>
    onStore((store) => {
      made(store);
      store.fileAsk(task('plain'), at(1));
      store.fileAsk(task('dated', { due: '2026-12-20' }), at(2));
      expect(nowAnswer(store, at(3)).tasks.map((ask) => [ask.key, ask.due])).toEqual([
        [`${PLAN}/dated`, '2026-12-20'],
        [`${PLAN}/plain`, undefined],
      ]);
      store.putPlan({ key: PLAN, due: '2026-12-10' }, at(3));
      expect(nowAnswer(store, at(3)).tasks.map((ask) => ask.due)).toEqual(['2026-12-10', '2026-12-20']);
    }));
  it('a session that only fell silent is not told as finished by its agent', () =>
    onStore((store) => {
      store.putPlan({ key: PLAN, repo: 'acme/app', title: 'Alpha', stage: 'building', session_made: true }, at(0));
      unit(store, 1, 'working', { session: 's1' });
      store.settle(at(25));
      expect(read(store, 25).events.at(-1)!.text).toBe('Moved to done by Lasso: its sessions wrote nothing for a day');
      expect(nowAnswer(store, at(26)).finished).toMatchObject([{ title: 'Alpha', silent: true }]);
    }));
});

describe('search', () => {
  it('finds a plan at any stage by every word given, a name before the rest', () =>
    onStore((store) => {
      store.putPlan({ key: 'acme/lasso/sync', repo: 'acme/lasso', title: 'Faster sync', stage: 'done' }, at(0));
      store.putPlan({ key: 'acme/app/maps', repo: 'acme/app', title: 'Maps', stage: 'dropped', summary: 'Needs the faster sync first.' }, at(5));
      const found = (q: string) => searchPlans(store, q, at(6)).plans.map((plan) => plan.title);
      expect(found('sync FASTER')).toEqual(['Faster sync', 'Maps']);
      expect(found('sync dev')).toEqual(['Faster sync']);
      expect(found('dropped')).toEqual(['Maps']);
      expect(found('no project')).toEqual(['Maps']);
      expect(found('  ')).toEqual([]);
      expect(searchPlans(store, 'nothing like it', at(6))).toEqual({ plans: [], total: 0 });
    }));
});
