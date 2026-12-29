import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { AskInput, STAGES, type Option, type Stage } from '../src/shared/records';
import { SqliteStore } from '../src/worker/store/sqlite';
import type { Store } from '../src/worker/store/types';

const T0 = '2026-12-01T00:00:00.000Z';
const T1 = '2026-12-02T00:00:00.000Z';
const day = (n: number) => new Date(Date.parse(T0) + n * 86_400_000).toISOString();
let named = 0;
/** Runs `test` on a fresh SQLite store, inside a new object of its own. */
const onStore = (test: (store: Store) => void) =>
  runInDurableObject(env.LASSO.get(env.LASSO.idFromName(`stages-test-${named++}`)), (_instance, state) => test(new SqliteStore(state.storage.sql)));

const KEY = 'acme/app/alpha';
/** Every stage a plan can be created at or moved to directly: `parked` is reached only by parking. */
const PLAIN = STAGES.filter((stage) => stage !== 'parked');
const plan = (store: Store, stage: Stage, key = KEY) => store.putPlan({ key, repo: 'acme/app', title: 'Alpha', stage }, T0);
/** Files a decision of `kind` on the plan and answers it with an option of `effect`; gives the plan's stage after. */
function answer(store: Store, kind: AskInput['kind'], effect: Option['effect'], key = KEY) {
  store.fileAsk(
    {
      key: `${key}/${kind}`,
      on: { plan: key },
      type: 'decision',
      summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
      kind,
      question: 'Go on?',
      options: [{ label: 'Yes', ...(effect ? { effect } : {}) }, { label: 'No' }],
      recommended: 0,
      attachments: [{ name: 'The write-up', type: 'text/markdown', url: 'https://example.com/write-up.md' }],
    },
    T0,
  );
  store.answerAsk(`${key}/${kind}`, 0, T1);
  return store.plan(key, T0)!.plan;
}

describe('a stage moves when the ask of its kind is answered with advance', () => {
  const moves: [AskInput['kind'], Stage, Stage][] = [
    ['idea', 'idea', 'proposal'],
    ['proposal', 'proposal', 'planned'],
    ['plan', 'planned', 'building'],
    ['release', 'building', 'done'],
  ];
  for (const [kind, from, to] of moves)
    it(`an answered ${kind} ask moves ${from} to ${to}`, () =>
      onStore((store) => {
        plan(store, from);
        expect(answer(store, kind, 'advance')).toMatchObject({ stage: to, moved: T1 });
      }));
});

describe('an answer moves a stage only then', () => {
  it('an answer whose option has no effect moves nothing', () =>
    onStore((store) => {
      plan(store, 'idea');
      expect(answer(store, 'idea', undefined)).toMatchObject({ stage: 'idea', moved: T0 });
    }));
  it('an advance on an ask whose kind does not match the plan stage moves nothing', () =>
    onStore((store) => {
      plan(store, 'planned');
      expect(answer(store, 'idea', 'advance').stage).toBe('planned');
      expect(answer(store, 'release', 'advance').stage).toBe('planned');
      expect(answer(store, 'gate', 'advance').stage).toBe('planned');
      expect(answer(store, 'question', 'advance').stage).toBe('planned');
    }));
});

describe('putting a plan again with another stage moves it there', () => {
  it('between any two stages but parked', () =>
    onStore((store) => {
      for (const from of PLAIN)
        for (const to of PLAIN) {
          const key = `acme/app/${from}-${to}`;
          plan(store, from, key);
          expect(store.putPlan({ key, stage: to }, T1)).toMatchObject({ stage: to, moved: from === to ? T0 : T1 });
        }
    }));
  it('and undoing an earlier answer leaves it where it was put', () =>
    onStore((store) => {
      plan(store, 'idea');
      answer(store, 'idea', 'advance');
      store.putPlan({ key: KEY, stage: 'building' }, T1);
      store.reopenAsk(`${KEY}/idea`, day(2));
      expect(store.plan(KEY, T0)!.plan.stage).toBe('building');
    }));
});

describe('any stage but parked can be dropped', () => {
  for (const stage of PLAIN)
    it(`an answer with drop drops a plan at ${stage}`, () =>
      onStore((store) => {
        plan(store, stage);
        expect(answer(store, 'question', 'drop')).toMatchObject({ stage: 'dropped', moved: T1 });
      }));
  it('a person moves a plan at any stage to dropped', () =>
    onStore((store) => {
      for (const stage of PLAIN) plan(store, stage, `acme/app/${stage}`);
      for (const stage of PLAIN) expect(store.moveStage(`acme/app/${stage}`, 'dropped', T1).stage).toBe('dropped');
    }));
});

describe('an option that names a stage moves the plan straight there', () => {
  /** Files a proposed move to `to` on the plan and answers it with the option chosen (0 moves, 1 leaves it). */
  function propose(store: Store, to: Stage, chosen = 0) {
    store.fileAsk(
      {
        key: `${KEY}/move-${to}`,
        on: { plan: KEY },
        type: 'decision',
        summary: 'Its pull request merged to main and nothing is open on it, so the plan looks done; the first option marks it so.',
        question: `Mark it ${to}?`,
        options: [{ label: `Mark it ${to}`, stage: to }, { label: 'Leave it' }],
        recommended: 0,
      },
      T0,
    );
    store.answerAsk(`${KEY}/move-${to}`, chosen, T1);
    return store.plan(KEY, T0)!.plan;
  }
  for (const from of ['idea', 'proposal', 'planned', 'building'] as const)
    it(`a plan at ${from} goes to done`, () =>
      onStore((store) => {
        plan(store, from);
        expect(propose(store, 'done')).toMatchObject({ stage: 'done', moved: T1 });
      }));
  it('the option that leaves it moves nothing, and an option naming the stage it is at moves nothing', () =>
    onStore((store) => {
      plan(store, 'building');
      expect(propose(store, 'done', 1).stage).toBe('building');
      expect(propose(store, 'building').stage).toBe('building');
    }));
  it('undoing the answer puts the plan back', () =>
    onStore((store) => {
      plan(store, 'idea');
      propose(store, 'done');
      store.reopenAsk(`${KEY}/move-done`, day(2));
      expect(store.plan(KEY, T0)!.plan.stage).toBe('idea');
    }));
  it('a parked plan stays parked', () =>
    onStore((store) => {
      plan(store, 'building');
      store.parkPlan(KEY, { reason: 'Later' }, T0);
      expect(propose(store, 'done').stage).toBe('parked');
    }));
  it('refuses an option that parks, or that moves by effect and to a stage at once', () => {
    const ask = (option: object) =>
      AskInput.safeParse({
        key: `${KEY}/q`,
        on: { plan: KEY },
        type: 'decision',
        summary: 'Chooses how the work goes on: each option says where it leads, and the first is the one recommended.',
        question: 'Move it?',
        options: [option, { label: 'Leave it' }],
        recommended: 0,
      }).success;
    expect(ask({ label: 'Park it', stage: 'parked' })).toBe(false);
    expect(ask({ label: 'Both', effect: 'advance', stage: 'done' })).toBe(false);
    expect(ask({ label: 'Mark it done', stage: 'done' })).toBe(true);
  });
});

describe('archiving', () => {
  it('a person archives a done plan', () =>
    onStore((store) => {
      plan(store, 'done');
      expect(store.moveStage(KEY, 'archived', T1).stage).toBe('archived');
    }));
});

describe('no answer archives', () => {
  for (const kind of ['idea', 'proposal', 'plan', 'gate', 'release', 'question'] as const)
    it(`an advance on a ${kind} ask leaves a done plan done`, () =>
      onStore((store) => {
        plan(store, 'done');
        expect(answer(store, kind, 'advance').stage).toBe('done');
      }));
});

describe('sweep', () => {
  it('drops an idea untouched 30 days, and no idea touched 29 days ago or plan at another stage', () =>
    onStore((store) => {
      plan(store, 'idea', 'acme/app/stale');
      plan(store, 'proposal', 'acme/app/proposal');
      plan(store, 'building', 'acme/app/building');
      store.putPlan({ key: 'acme/app/fresh', repo: 'acme/app', title: 'Fresh', stage: 'idea' }, day(1));
      expect(store.sweep(day(30))).toEqual(['acme/app/stale']);
      const stage = (key: string) => store.plan(key, T0)!.plan.stage;
      expect(store.plan('acme/app/stale', T0)!.plan).toMatchObject({ stage: 'dropped', moved: day(30) });
      expect([stage('acme/app/fresh'), stage('acme/app/proposal'), stage('acme/app/building')]).toEqual(['idea', 'proposal', 'building']);
      expect(store.sweep(day(30))).toEqual([]);
    }));
});
