import type { Ask, Cause, Dispatch, Plan, Said, Stage, State, StoredPlan, Unit } from '../../shared/records';
import { projectOf } from '../../shared/projects';
import { optionLabel } from '../../shared/standing';
import { decided, untaken, waveStates } from './rules';

/** Where a plan stands, worked out on read from its records. Every store shares it. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How long an answer may wait for an agent before the plan is stuck. */
export const PICKUP = HOUR;
/** How long a plan is silent before Lasso asks its coordinator, and how long after that it is stuck. */
export const NUDGE_AFTER = 2 * DAY;
export const NUDGE_WAIT = DAY;

export type Facts = { plan: Pick<StoredPlan, 'stage' | 'moved' | 'now_at' | 'wrote_at'>; asks: Ask[]; units: Unit[]; dispatches: Dispatch[] };

/** The stages a plan can be stuck or moving at. */
const LIVE: readonly Stage[] = ['idea', 'proposal', 'planned', 'building'];
const since = (at: string, now: string) => Date.parse(now) - Date.parse(at);
const latest = (times: (string | undefined)[]) => times.reduce<string>((max, at) => (at !== undefined && at > max ? at : max), '');
const fromOwner = (dispatch: Dispatch) => dispatch.by !== 'lasso';
const waitsOnHim = (ask: Ask) => ask.status === 'open' || ask.status === 'snoozed';

/** When an agent took a dispatch up, if one did. */
const takenAt = (dispatch: Dispatch) =>
  dispatch.status === 'cancelled' ? undefined : (dispatch.claimed_at ?? (dispatch.status === 'done' ? dispatch.done_at : undefined));

/** When an agent last wrote on the plan's work. */
const agentWrote = ({ plan, units }: Facts) => latest([plan.wrote_at, ...units.map((unit) => unit.last_at)]);
/**
 * When anyone last wrote on the plan. A nudge Lasso sent is not a word from anyone, nor is an agent only taking it up:
 * it may die before it writes. Closing it is.
 */
export const lastWrite = (facts: Facts) =>
  latest([
    facts.plan.moved,
    agentWrote(facts),
    ...facts.asks.flatMap((ask) => [ask.asked, ask.closed]),
    ...facts.dispatches.flatMap((dispatch) => [
      fromOwner(dispatch) ? dispatch.created_at : undefined,
      fromOwner(dispatch) ? dispatch.claimed_at : undefined,
      dispatch.lost ? undefined : dispatch.done_at,
    ]),
  ]);

/** What the owner said with a dispatch, in their words or the label they pressed. */
function saidWith(dispatch: Dispatch, asks: Ask[]): string {
  if (dispatch.kind === 'nudge') return 'Try again';
  if (dispatch.kind === 'kickoff') return `Move to ${dispatch.target_stage ?? 'the next stage'}`;
  const ask = asks.find((each) => each.key === dispatch.ask);
  const option = ask?.answer !== undefined ? ask.options[ask.answer] : undefined;
  return [option && optionLabel(option), ask?.note].filter(Boolean).join(': ') || dispatch.summary;
}

/**
 * What the owner said that nobody picked up within an hour, oldest first: it waits still, or it was lost with its session.
 * An agent that writes on has not heard it, but for a permission: the session went on without that. Sending it again
 * covers what went before for as long as that is fresh.
 */
export function unheard(facts: Facts, now: string): Dispatch[] {
  const wrote = agentWrote(facts);
  const fresh = (dispatch: Dispatch) => dispatch.status === 'pending' && since(dispatch.created_at, now) < PICKUP;
  return facts.dispatches
    .filter((dispatch) => fromOwner(dispatch) && untaken(dispatch) && !fresh(dispatch))
    .filter((dispatch) => dispatch.kind !== 'permission' || wrote <= dispatch.created_at)
    .filter((first) => !facts.dispatches.some((dispatch) => dispatch.resends?.includes(first.id) && fresh(dispatch)))
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/** Whether an ask is about a failure: filed after it, on the unit or its wave, and not for a permission. One on the plan may be about anything. */
const about = (ask: Ask, failed: Unit) =>
  ask.asked >= failed.last_at && ask.permission_id === undefined && (ask.on.unit === failed.key || (ask.on.wave !== undefined && ask.on.wave === failed.wave));
/**
 * Whether nothing has answered a unit's failure yet: no ask filed since is open, none about it was answered by the owner and
 * then closed as done, which settles it for good, and no word from them is still fresh.
 */
const unanswered = (facts: Facts, failed: Unit, now: string) =>
  !facts.asks.some((ask) => about(ask, failed) && decided(ask) && ask.status === 'done') &&
  !facts.asks.some((ask) => ask.status === 'open' && ask.asked >= failed.last_at) &&
  !facts.dispatches.some((dispatch) => {
    const taken = takenAt(dispatch);
    return fromOwner(dispatch) && dispatch.created_at >= failed.last_at && (dispatch.status === 'pending' || (taken !== undefined && since(taken, now) < DAY));
  });
/** The unit that wrote last, when it failed. */
function lastFailed(facts: Facts, now: string): Unit | undefined {
  const last = facts.units.reduce<Unit | undefined>((best, unit) => (!best || unit.last_at >= best.last_at ? unit : best), undefined);
  return last?.state === 'failed' && unanswered(facts, last, now) ? last : undefined;
}
/**
 * A failure the work has not got past, though others wrote after it: the rows beside a failed one end later. It is past
 * once another unit began to work since. One of the same wave does not count: the runner may tell of it only then.
 */
const leftFailed = (facts: Facts, now: string): Unit | undefined =>
  facts.units
    .filter((unit) => unit.state === 'failed' && unanswered(facts, unit, now))
    .filter((failed) => !facts.units.some((unit) => (unit.started_at ?? '') > failed.last_at && (unit.wave === undefined || unit.wave !== failed.wave)))
    .sort((a, b) => b.last_at.localeCompare(a.last_at))[0];
const failure = (failed: Unit): Cause => ({ kind: 'failed', since: failed.last_at, text: failed.last_line ?? `${failed.title} failed and did not say why.` });

/** The nudge Lasso sent that nobody has written after. */
const nudged = (facts: Facts) => facts.dispatches.find((dispatch) => !fromOwner(dispatch) && dispatch.created_at >= lastWrite(facts));

function causeOf(facts: Facts, now: string): Cause | undefined {
  const [missed] = unheard(facts, now);
  if (missed) return { kind: 'unheard', since: missed.created_at, text: saidWith(missed, facts.asks) };
  const failed = lastFailed(facts, now);
  if (failed) return failure(failed);
  const nudge = nudged(facts);
  // An agent that took it up has as long again to write.
  if (facts.plan.stage === 'building' && nudge && since(nudge.claimed_at ?? nudge.created_at, now) >= NUDGE_WAIT && !facts.asks.some(waitsOnHim))
    return { kind: 'silent', since: lastWrite(facts) };
  return undefined;
}

/** Whether a unit that says it works has written in the last 24 hours. */
export const works = (unit: Pick<Unit, 'state' | 'last_at'>, now: string) => unit.state === 'working' && since(unit.last_at, now) < DAY;
const moves = ({ units, dispatches }: Facts, now: string) =>
  units.some((unit) => works(unit, now)) ||
  dispatches.some(
    (dispatch) =>
      fromOwner(dispatch) &&
      ((dispatch.status === 'pending' && since(dispatch.created_at, now) < PICKUP) ||
        (dispatch.status === 'claimed' && since(dispatch.claimed_at ?? dispatch.created_at, now) < DAY)),
  );

/** The plan's state at `now`, by the rules on `STATES`, and why when it is stuck. */
export function standing(facts: Facts, now: string): { state: State; cause?: Cause } {
  const { stage } = facts.plan;
  if (stage === 'done' || stage === 'archived') return { state: 'finished' };
  if (stage === 'dropped') return { state: 'idle' };
  if (LIVE.includes(stage)) {
    const cause = causeOf(facts, now);
    if (cause) return { state: 'stuck', cause };
    if (moves(facts, now)) return { state: 'moving' };
    const left = leftFailed(facts, now);
    if (left) return { state: 'stuck', cause: failure(left) };
  }
  if (facts.asks.some((ask) => ask.status === 'open')) return { state: 'waits on you' };
  if (stage === 'building') return { state: 'quiet' };
  return { state: stage === 'planned' || stage === 'proposal' ? 'next' : 'idle' };
}

/**
 * When Lasso asks the plan's coordinator how it stands: two days after the last word on a plan that is building, once.
 * Never while it is stuck or an ask on it is open or set aside, since then it is known what it waits for; and not again
 * until work began anew, or the owner acted: a plan whose agents said why it waits is left to wait.
 */
export function nudgeAt(facts: Facts, now: string): number | undefined {
  if (facts.plan.stage !== 'building' || facts.asks.some(waitsOnHim)) return undefined;
  const asked = latest(facts.dispatches.filter((dispatch) => !fromOwner(dispatch)).map((dispatch) => dispatch.created_at));
  const anew = latest([
    facts.plan.moved,
    ...facts.units.map((unit) => unit.started_at),
    ...facts.dispatches.filter(fromOwner).map((dispatch) => dispatch.created_at),
  ]);
  if (asked && anew <= asked) return undefined;
  if (standing(facts, now).state === 'stuck') return undefined;
  return Date.parse(lastWrite(facts)) + NUDGE_AFTER;
}

/** The last thing the owner said that the plan's `now` was not written after. */
function lastSaid({ plan, asks, dispatches }: Facts): Said | undefined {
  const last = dispatches
    .filter((dispatch) => fromOwner(dispatch) && dispatch.kind !== 'permission' && (dispatch.status !== 'cancelled' || dispatch.lost))
    .reduce<Dispatch | undefined>((best, dispatch) => (!best || dispatch.created_at >= best.created_at ? dispatch : best), undefined);
  if (!last || (plan.now_at !== undefined && plan.now_at > last.created_at)) return undefined;
  const taken = takenAt(last);
  return { text: saidWith(last, asks), at: last.created_at, ...(taken ? { taken_at: taken } : {}) };
}

/** A stored plan as every reader sees it. */
export function readPlan(plan: StoredPlan, records: Omit<Facts, 'plan'>, now: string): Plan {
  const facts = { plan, ...records };
  const said = lastSaid(facts);
  const project = projectOf(plan);
  return {
    ...plan,
    ...(project ? { project } : {}),
    ...standing(facts, now),
    ...(said ? { said } : {}),
    last_at: lastWrite(facts),
    waves: waveStates(plan, records.units, records.asks),
  };
}
