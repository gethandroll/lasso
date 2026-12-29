import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { UnitPut } from '../src/shared/records';
import { brief } from '../src/worker/brief';
import { FakeStore } from '../src/worker/fake-store';
import { SqliteStore } from '../src/worker/store/sqlite';
import type { Store } from '../src/worker/store/types';

const at = (h: number) => new Date(Date.parse('2026-12-01T00:00:00.000Z') + h * 3_600_000).toISOString();
let named = 0;
const onStore = async (test: (store: Store) => void) => {
  test(new FakeStore());
  await runInDurableObject(env.LASSO.get(env.LASSO.idFromName(`answers-test-${named++}`)), (_instance, state) => test(new SqliteStore(state.storage.sql)));
};
const PLAN = 'acme/app/alpha';
const Q = `${PLAN}/q`;
const made = (store: Store, more: object = {}) => store.putPlan({ key: PLAN, repo: 'acme/app', title: 'Alpha', stage: 'building', ...more }, at(0), 'agent');
const unit = (store: Store, h: number, state: UnitPut['state'], name = 'u1', more: Partial<UnitPut> = {}) =>
  store.putUnit({ key: `${PLAN}/${name}`, plan: PLAN, title: name, state, ...more }, at(h));
const ask = (store: Store, h: number, key = Q) =>
  store.fileAsk(
    {
      key,
      on: { plan: PLAN },
      type: 'decision',
      question: 'Go on?',
      summary: 'Chooses how the work goes on. Each option says where it leads, and the first is the one recommended.',
      options: [{ label: 'Yes' }, { label: 'No' }],
      recommended: 0,
    },
    at(h),
  );
const read = (store: Store, h: number) => store.plan(PLAN, at(h))!.plan;
const pending = (store: Store) => store.dispatches({ status: ['pending'], plan: PLAN });

describe('an answer sent again, then taken back', () => {
  /** Answered at 2, sent again at 5. */
  const resent = (store: Store) => {
    made(store);
    unit(store, 0, 'idle');
    ask(store, 1);
    store.answerAsk(Q, 0, at(2));
    return store.nudgePlan(PLAN, at(5)).dispatch;
  };
  it('goes out no more', () =>
    onStore((store) => {
      resent(store);
      expect(store.reopenAsk(Q, at(5.5)).taken_at).toBeUndefined();
      expect(pending(store)).toEqual([]);
    }));
  it('says so when an agent took it the second time, and reads as taken up until then', () =>
    onStore((store) => {
      store.claimDispatch(resent(store).id, 'session', at(5.2));
      expect(pending(store)).toEqual([]);
      expect(store.inbox(at(5.3)).recent[0]!.dispatch).toMatchObject({ status: 'claimed', claimed_at: at(5.2) });
      expect(store.reopenAsk(Q, at(5.5)).taken_at).toBe(at(5.2));
      expect(store.dispatches({ plan: PLAN }).map((dispatch) => dispatch.status)).toEqual(['cancelled', 'cancelled']);
    }));
  it('is handled when the second is closed as done without a claim', () =>
    onStore((store) => {
      store.closeDispatch(resent(store).id, 'done', at(5.2));
      expect(store.dispatches({ plan: PLAN }).map((dispatch) => dispatch.status)).toEqual(['done', 'done']);
      expect(read(store, 9).state).toBe('quiet');
    }));
});

describe('an answer sent again, then taken by itself', () => {
  const second = `${PLAN}/q2`;
  /** Two answers at 2, both sent again at 5: the two, then what sends them again. */
  const resent = (store: Store, note?: string) => {
    made(store);
    unit(store, 0, 'idle');
    for (const key of [Q, second]) {
      ask(store, 1, key);
      store.answerAsk(key, 0, at(2));
    }
    const answers = pending(store);
    return [...answers, store.nudgePlan(PLAN, at(5), note).dispatch].map((dispatch) => dispatch.id) as [string, string, string];
  };
  const statuses = (store: Store) => store.dispatches({ plan: PLAN }).map((dispatch) => dispatch.status);
  it('goes out once: the second sending ends when all it carries is taken, and not before', () =>
    onStore((store) => {
      const [one, two] = resent(store);
      store.claimDispatch(one, 's1', at(5.1));
      expect(statuses(store)).toEqual(['claimed', 'pending', 'pending']);
      store.claimDispatch(two, 's1', at(5.2));
      expect(statuses(store)).toEqual(['claimed', 'claimed', 'cancelled']);
      expect(read(store, 5.3)).toMatchObject({ state: 'moving', said: { text: 'Yes', taken_at: at(5.2) } });
      expect(read(store, 20).state).toBe('moving');
    }));
  it('ends every sending that carried it, one sent again itself included', () =>
    onStore((store) => {
      const [one, two] = resent(store);
      store.nudgePlan(PLAN, at(7));
      store.claimDispatch(one, 's1', at(7.1));
      store.closeDispatch(two, 'done', at(7.2));
      expect(statuses(store)).toEqual(['claimed', 'done', 'cancelled', 'cancelled']);
    }));
  it('ends it when one is taken and the ask of the other is closed', () =>
    onStore((store) => {
      const [one] = resent(store);
      store.claimDispatch(one, 's1', at(5.1));
      store.closeAsk(second, 'done', 'Did it.', at(5.2));
      expect(pending(store)).toEqual([]);
    }));
  it('goes out still when an agent only calls the first sending off', () =>
    onStore((store) => {
      made(store);
      unit(store, 0, 'idle');
      ask(store, 1);
      store.answerAsk(Q, 0, at(2));
      const first = pending(store)[0]!.id;
      const again = store.nudgePlan(PLAN, at(5)).dispatch.id;
      store.closeDispatch(first, 'cancelled', at(5.1));
      expect(pending(store).map((dispatch) => dispatch.id)).toEqual([again]);
      expect(read(store, 5.2).state).toBe('moving');
      expect(read(store, 7)).toMatchObject({ state: 'stuck', cause: { kind: 'unheard' } });
      expect(brief(store, [], at(7))).toContain(again);
    }));
  it('goes out still when one of two was called off and the other is taken or its ask closed', () =>
    onStore((store) => {
      const [one, two, again] = resent(store);
      store.closeDispatch(one, 'cancelled', at(5.1));
      store.claimDispatch(two, 's1', at(5.2));
      expect(pending(store).map((dispatch) => dispatch.id)).toEqual([again]);
      store.closeAsk(second, 'done', 'Did it.', at(5.3));
      expect(pending(store).map((dispatch) => dispatch.id)).toEqual([again]);
    }));
  it('ends still when an agent took one and then called it off, and the other is taken', () =>
    onStore((store) => {
      const [one, two] = resent(store);
      store.claimDispatch(one, 's1', at(5.1));
      store.closeDispatch(one, 'cancelled', at(5.2));
      store.claimDispatch(two, 's1', at(5.3));
      expect(pending(store)).toEqual([]);
    }));
  it('still goes out when the owner wrote words of their own with it', () =>
    onStore((store) => {
      const [one, two, again] = resent(store, 'And hurry.');
      store.claimDispatch(one, 's1', at(5.1));
      store.claimDispatch(two, 's1', at(5.2));
      expect(pending(store).map((dispatch) => dispatch.id)).toEqual([again]);
    }));
});

describe('an answer nobody took', () => {
  it.each([true, false])('keeps its plan from finishing or going quiet when the session ends (its own plan: %s)', (session_made) =>
    onStore((store) => {
      made(store, { session_made });
      unit(store, 0, 'idle', 'u1', { session: 's1' });
      ask(store, 1);
      store.answerAsk(Q, 0, at(2));
      unit(store, 2.5, 'done', 'u1', { session: 's1' });
      expect(read(store, 3)).toMatchObject({ stage: 'building', state: 'stuck', cause: { kind: 'unheard', since: at(2), text: 'Yes' } });
      unit(store, 4, 'done', 'u1', { session: 's1' });
      expect(read(store, 5)).toMatchObject({ stage: 'building', state: 'stuck' });
      expect(brief(store, [], at(5))).toContain('sent ');
    }),
  );
  it('keeps its plan from finishing when the session only falls silent', () =>
    onStore((store) => {
      made(store, { session_made: true });
      unit(store, 0, 'idle', 'u1', { session: 's1' });
      ask(store, 1);
      store.answerAsk(Q, 0, at(2));
      store.settle(at(25));
      expect(read(store, 26)).toMatchObject({ stage: 'building', state: 'stuck' });
      store.settle(at(100));
      expect(read(store, 101)).toMatchObject({ stage: 'building', state: 'stuck' });
    }));
  it('lets the plan finish once an agent takes it, or closes its ask as carried out', () =>
    onStore((store) => {
      for (const settle of [
        () => store.claimDispatch(store.nudgePlan(PLAN, at(5)).dispatch.id, 's2', at(5)),
        () => store.closeAsk(Q, 'done', 'Did it.', at(5)),
      ]) {
        made(store, { session_made: true });
        unit(store, 0, 'idle');
        ask(store, 1);
        store.answerAsk(Q, 0, at(2));
        unit(store, 3, 'done');
        settle();
        unit(store, 6, 'done');
        expect(read(store, 7).stage).toBe('done');
        if (store.asks({ status: ['answered'] }).length === 0) return;
        store.reopenAsk(Q, at(7));
        store.putPlan({ key: PLAN, stage: 'building' }, at(7));
      }
    }));
  it('is back on its way when a drop is undone', () =>
    onStore((store) => {
      made(store);
      ask(store, 1);
      store.answerAsk(Q, 0, at(2));
      store.moveStage(PLAN, 'dropped', at(4));
      expect(pending(store)).toEqual([]);
      store.moveStage(PLAN, 'building', at(4.1));
      expect(pending(store)).toMatchObject([{ ask: Q }]);
      expect(read(store, 5)).toMatchObject({ state: 'stuck', cause: { kind: 'unheard' } });
    }));
});

describe('a swarm row that failed', () => {
  it('is stuck once the rows beside it are done, and not while one still works', () =>
    onStore((store) => {
      made(store);
      unit(store, 1, 'working', 'r1', { wave: 'One' });
      unit(store, 1, 'working', 'r2', { wave: 'One' });
      unit(store, 2, 'failed', 'r1', { wave: 'One', last_line: 'No memory.' });
      unit(store, 3, 'working', 'r2', { wave: 'One' });
      expect(read(store, 3).state).toBe('moving');
      unit(store, 4, 'done', 'r2', { wave: 'One' });
      expect(read(store, 4)).toMatchObject({ state: 'stuck', cause: { kind: 'failed', since: at(2), text: 'No memory.' } });
      store.putUnit({ key: `${PLAN}/coordinator`, plan: PLAN, title: 'Coordinator', state: 'idle', owes: 'look at r1' }, at(5));
      expect(read(store, 5).state).toBe('stuck');
    }));
  it('is stuck though the rows beside it were first told of in the same writing', () =>
    onStore((store) => {
      made(store);
      unit(store, 2, 'failed', 'r1', { wave: 'One' });
      unit(store, 2.01, 'working', 'r2', { wave: 'One' });
      unit(store, 3, 'done', 'r2', { wave: 'One' });
      expect(read(store, 3).state).toBe('stuck');
    }));
  it('is behind the plan once a later wave, or the row itself, has started since', () =>
    onStore((store) => {
      made(store);
      unit(store, 2, 'failed', 'r1', { wave: 'One' });
      unit(store, 3, 'working', 'r3', { wave: 'Two' });
      unit(store, 4, 'done', 'r3', { wave: 'Two' });
      expect(read(store, 4).state).toBe('quiet');
      unit(store, 5, 'failed', 'r1', { wave: 'One', attempts: 2 });
      unit(store, 6, 'done', 'r1', { wave: 'One', attempts: 3 });
      expect(read(store, 6).state).toBe('quiet');
    }));
});

describe('Lasso’s nudge', () => {
  const nudges = (store: Store) => store.dispatches({ plan: PLAN }).filter((dispatch) => dispatch.by === 'lasso');
  /** Runs the alarm every six hours, the coordinator answering each nudge with `reply`. */
  const weeks = (store: Store, from: number, to: number, reply: (h: number) => void) => {
    for (let h = from; h <= to; h += 6) {
      const before = nudges(store).length;
      store.settle(at(h));
      if (nudges(store).length > before) reply(h + 1);
    }
  };
  it('is sent once for a plan that said why it waits, and again only after work began anew', () =>
    onStore((store) => {
      made(store);
      unit(store, 0, 'idle');
      weeks(store, 6, 336, (h) => store.putPlan({ key: PLAN, now: 'It waits for the new phones.' }, at(h), 'agent'));
      expect(nudges(store)).toHaveLength(1);
      expect(read(store, 336).state).toBe('quiet');
      expect(store.nextAlarm(at(336))).toBeUndefined();
      unit(store, 340, 'working');
      weeks(store, 342, 500, (h) => store.putPlan({ key: PLAN, now: 'It waits again.' }, at(h), 'agent'));
      expect(nudges(store)).toHaveLength(2);
    }));
  it('taken by an agent that then writes nothing leaves the plan stuck a day after that', () =>
    onStore((store) => {
      made(store);
      unit(store, 0, 'idle');
      store.settle(at(48));
      store.claimDispatch(nudges(store)[0]!.id, 'coordinator', at(60));
      expect(read(store, 83).state).toBe('quiet');
      expect(read(store, 84)).toMatchObject({ state: 'stuck', cause: { kind: 'silent', since: at(0) } });
      store.putPlan({ key: PLAN, now: 'It waits for the new phones.' }, at(90), 'agent');
      expect(read(store, 300).state).toBe('quiet');
    }));
  it.each([
    ['a summary alone', (store: Store) => store.putPlan({ key: PLAN, summary: 'What it does.' }, at(60), 'agent')],
    ['a unit of its own', (store: Store) => store.putUnit({ key: `${PLAN}/coordinator`, plan: PLAN, title: 'C', state: 'idle' }, at(60))],
    ['closing it', (store: Store) => store.closeDispatch(nudges(store)[0]!.id, 'cancelled', at(60))],
  ])('is answered by %s', (_name, reply) =>
    onStore((store) => {
      made(store);
      unit(store, 0, 'idle');
      store.settle(at(48));
      expect(nudges(store)).toHaveLength(1);
      reply(store);
      expect(read(store, 100).state).toBe('quiet');
    }),
  );
});

/** The dispatches the coordinator's skill counts as open (plugin/skills/coordinate, Passing answers on), beside the answered asks. */
const open = (store: Store) =>
  store.dispatches({ status: ['pending', 'claimed', 'cancelled'] }).filter((dispatch) => dispatch.status !== 'cancelled' || dispatch.lost);
const carried = (store: Store, h: number) => {
  const [dispatch] = open(store);
  store.closeDispatch(dispatch!.id, 'done', at(h));
  return open(store);
};

describe('an answer nobody has carried out is among the open dispatches', () => {
  const answered = (store: Store) => {
    made(store);
    unit(store, 0, 'working');
    ask(store, 1);
    store.answerAsk(Q, 0, at(2));
  };
  it('when its plan finishes, though the brief and the pending ones show nothing', () =>
    onStore((store) => {
      answered(store);
      store.putPlan({ key: PLAN, repo: 'acme/app', title: 'Alpha', stage: 'done' }, at(3), 'agent');
      store.settle(at(3));
      expect(pending(store)).toEqual([]);
      expect(brief(store, [], at(3))).toBe('Nothing in motion.');
      expect(open(store)).toMatchObject([{ ask: Q, status: 'cancelled', lost: true }]);
      expect(carried(store, 4)).toEqual([]);
    }));
  it('when its unit ends', () =>
    onStore((store) => {
      answered(store);
      unit(store, 3, 'done');
      store.settle(at(3));
      expect(pending(store)).toEqual([]);
      expect(open(store)).toMatchObject([{ ask: Q, lost: true }]);
    }));
  it('when it waits three days', () =>
    onStore((store) => {
      answered(store);
      store.settle(at(2 + 3 * 24));
      expect(pending(store)).toEqual([]);
      expect(open(store)).toMatchObject([{ ask: Q, lost: true }]);
    }));
  it('when a session took it and has not closed it', () =>
    onStore((store) => {
      answered(store);
      store.claimDispatch(pending(store)[0]!.id, 's1', at(3));
      expect(pending(store)).toEqual([]);
      expect(open(store)).toMatchObject([{ ask: Q, status: 'claimed', claimed_by: 's1' }]);
    }));
  it('but a step marked done sends none, so whoever waits for it reads the ask', () =>
    onStore((store) => {
      made(store);
      store.fileAsk({ key: Q, on: { plan: PLAN }, type: 'sitting', question: 'Set the key in the dashboard.', where: 'desk' }, at(1));
      store.setAskStatus(Q, 'done', at(2));
      expect(open(store)).toEqual([]);
      expect(store.asks({ plan: PLAN })).toMatchObject([{ key: Q, status: 'done' }]);
    }));
  it('but one whose session took it and ended is among none, and its ask is still answered', () =>
    onStore((store) => {
      answered(store);
      store.claimDispatch(pending(store)[0]!.id, 's1', at(3));
      unit(store, 4, 'done');
      store.settle(at(4));
      expect(open(store)).toEqual([]);
      expect(store.asks({ status: ['answered'] })).toMatchObject([{ key: Q }]);
      store.closeAsk(Q, 'done', 'Carried out', at(5));
      expect(store.asks({ status: ['answered'] })).toEqual([]);
    }));
  it("and the owner's kickoff or nudge stays claimed when the session that took it ends, also on a finished plan", () =>
    onStore((store) => {
      made(store);
      unit(store, 0, 'working');
      const ids = [store.kickoffPlan(PLAN, 'building', at(1), 'Mind the old name').dispatch.id, store.nudgePlan(PLAN, at(1), 'And the tests').dispatch.id];
      for (const id of ids) store.claimDispatch(id, 's1', at(2));
      unit(store, 3, 'done');
      store.putPlan({ key: PLAN, repo: 'acme/app', title: 'Alpha', stage: 'done' }, at(4), 'agent');
      store.settle(at(5));
      expect(open(store).map((dispatch) => dispatch.id)).toEqual(ids);
      for (const id of ids) store.closeDispatch(id, 'done', at(6));
      expect(open(store)).toEqual([]);
    }));
});
