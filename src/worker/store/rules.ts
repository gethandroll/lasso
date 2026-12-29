import {
  AskInput,
  KIND_MOVES,
  PlanEdit,
  PlanInput,
  PARKABLE,
  STAGES,
  STATES,
  PRIORITIES,
  RISKS,
  type Ask,
  type Dispatch,
  type Landing,
  type Option,
  type ParkInput,
  type Parked,
  type Plan,
  type StoredPlan,
  type PlanEvent,
  type Stage,
  type Unit,
  type WaveView,
} from '../../shared/records';
import type { Caller } from '../../shared/caller';
import { NO_PROJECT, PROJECT_NAMES } from '../../shared/projects';
import { optionLabel, sameRule, standingWords, type Rule, type Standing } from '../../shared/standing';
import type { AsksFilter, AskDispatchInfo, AskSessionInfo, InboxAsk, PlanRow, PlanUnitSummary, PlansAnswer, View } from '../../shared/views';
import type { z } from 'zod';
import { Refused, type AnswerPayload } from './types';

/** The rules every store shares, so the SQLite store and the in-memory one cannot drift. */

export const DAY = 86_400_000;
const MAX_EVENTS = 30;
const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY;
/** The time a unit with a session, `idle` or `working`, turns 24 hours quiet; null for a unit the alarm leaves alone. */
export const quietAt = (unit: Unit): number | null =>
  unit.session !== undefined && (unit.state === 'idle' || unit.state === 'working') ? Date.parse(unit.last_at) + DAY : null;
/** Whether a snoozed ask opens at `now`: its `until` has come, or it has none. One parked with its plan waits for the plan. */
export const due = (ask: Ask, now: string) => ask.status === 'snoozed' && !ask.parked && (ask.until === undefined || Date.parse(ask.until) <= Date.parse(now));
/** Snoozed asks as the inbox lists them: the soonest `until` first, an ask with none before all. */
export const byUntil = (a: Ask, b: Ask) => (a.until ?? '').localeCompare(b.until ?? '') || a.asked.localeCompare(b.asked) || a.key.localeCompare(b.key);
/** Standard oldest-first ordering for asks. */
export const byAsked = (a: Ask, b: Ask) => a.asked.localeCompare(b.asked) || a.key.localeCompare(b.key);
/** Inbox decision ordering: due within 24h, then plan priority, then risk, then oldest first. */
export function byUrgency(a: InboxAsk, b: InboxAsk, now?: string): number {
  if (now) {
    const aDue = a.plan_due !== undefined && days(now, a.plan_due) <= 1 ? 0 : 1;
    const bDue = b.plan_due !== undefined && days(now, b.plan_due) <= 1 ? 0 : 1;
    if (aDue !== bDue) return aDue - bDue;
  }
  const prio = PRIORITIES.indexOf(a.plan_priority) - PRIORITIES.indexOf(b.plan_priority);
  if (prio !== 0) return prio;
  const riskScore = (r?: Ask['risk']) => (r === undefined ? 3 : 2 - RISKS.indexOf(r));
  const risk = riskScore(a.risk) - riskScore(b.risk);
  if (risk !== 0) return risk;
  return byAsked(a, b);
}

/**
 * The earliest time the alarm has work: a snoozed ask's `until` (`now` when it has none), a unit turning quiet, an idea
 * expiring, a pending dispatch going stale, or one of `others`: a reminder of a dated task, or a silent plan to ask after.
 */
export function earliest(
  asks: Ask[],
  units: Unit[],
  now: string,
  ideas: Pick<Plan, 'stage' | 'moved'>[] = [],
  dispatches: Pick<Dispatch, 'status' | 'created_at'>[] = [],
  others: (number | undefined)[] = [],
): string | undefined {
  const times = [
    ...others.filter((time): time is number => time !== undefined),
    ...asks.filter((ask) => ask.status === 'snoozed' && !ask.parked).map((ask) => Date.parse(ask.until ?? now)),
    ...units.map(quietAt).filter((time): time is number => time !== null),
    ...ideas.filter((plan) => plan.stage === 'idea').map((plan) => Date.parse(plan.moved) + 30 * DAY),
    ...dispatches.filter((dispatch) => dispatch.status === 'pending').map((dispatch) => Date.parse(dispatch.created_at) + STALE_DISPATCH_DAYS * DAY),
  ];
  return times.length > 0 ? new Date(Math.min(...times)).toISOString() : undefined;
}
/** The day a task must be done by: its own date, or else its plan's. A decision has none of its own. */
export const dueOf = (ask: Pick<Ask, 'type' | 'due'>, planDue: string | undefined) => (ask.type === 'sitting' ? (ask.due ?? planDue) : undefined);
/** How long before its day begins, in UTC, the owner is told of a dated task: 16:00 the day before. */
const REMIND_BEFORE = 8 * 3_600_000;
/** When the owner is told of a task due on `day`, or undefined when they were, when it has no date, or when that day is over. */
export function remindAt(ask: Ask, day: string | undefined, now: string): number | undefined {
  if (day === undefined || ask.reminded === day || ask.parked || (ask.status !== 'open' && ask.status !== 'snoozed')) return undefined;
  return Date.parse(now) < Date.parse(day) + DAY ? Date.parse(day) - REMIND_BEFORE : undefined;
}
/**
 * When a unit last wrote, and when it last began to work. The swarm runner sends a failed row again each time it writes
 * its swarm, which is no news: the same failure keeps its time, or an old one would pass for the last thing that happened.
 */
export function unitTimes(old: Unit | undefined, unit: Pick<Unit, 'state' | 'last_line' | 'attempts'>, now: string): Pick<Unit, 'last_at' | 'started_at'> {
  const same = old?.state === 'failed' && unit.state === 'failed' && old.last_line === unit.last_line && old.attempts === unit.attempts;
  const started_at = unit.state === 'working' && old?.state !== 'working' ? now : old?.started_at;
  return { last_at: same ? old.last_at : now, ...(started_at ? { started_at } : {}) };
}

/** Whether nobody took a dispatch, and nobody has called it off: it waits, or Lasso closed it unheard. */
export const untaken = (dispatch: Dispatch) => dispatch.status === 'pending' || dispatch.lost === true;
/** A dispatch as Lasso itself closes it: one that nobody had taken is marked `lost`. */
export const settledBy = (dispatch: Dispatch, status: 'done' | 'cancelled', now: string): Dispatch => ({
  ...dispatch,
  status,
  done_at: now,
  ...(dispatch.status === 'pending' ? { lost: true as const } : {}),
});
/**
 * Whether what the owner said with a dispatch still needs a resend to carry it: nobody took it. One called off without
 * being taken counts too, or the owner's words would be lost; a resend called off does not, since what it carried has its own.
 */
const unsaid = (dispatch: Dispatch) => untaken(dispatch) || (dispatch.status === 'cancelled' && !dispatch.claimed_at && !dispatch.resends);
/** Whether a "Send it again" has nothing left to say: nobody waits for any of what it carries, and the owner wrote no words with it. */
const spent = (dispatch: Dispatch, waits: (id: string) => boolean) =>
  dispatch.resends !== undefined && !dispatch.summary.startsWith(NUDGE_NOTE) && !dispatch.resends.some(waits);
/**
 * A dispatch taken or closed by someone: no longer lost. `dispatches` are its plan's; what it resends is taken or done
 * with it, and each other resend that carries nothing untaken any more is called off, so that no answer goes out twice.
 * Calling a dispatch off is not taking it: that ends no other one.
 */
export function handled(dispatch: Dispatch, change: Partial<Dispatch>, dispatches: Dispatch[]): Dispatch[] {
  const put = ({ lost: _lost, done_at: _at, ...rest }: Dispatch): Dispatch => ({ ...rest, ...change });
  if (change.status === 'cancelled') return [put(dispatch)];
  const earlier = dispatches.filter((each) => dispatch.resends?.includes(each.id) && untaken(each));
  const settled = new Map([put(dispatch), ...earlier.map(put)].map((each) => [each.id, each]));
  const waits = (id: string) => !settled.has(id) && dispatches.some((each) => each.id === id && unsaid(each));
  // One resend may carry another: each one called off may be the last thing a later one waited for.
  for (const each of dispatches) {
    if (settled.has(each.id) || !untaken(each) || !spent(each, waits)) continue;
    const { lost: _lost, ...rest } = each;
    settled.set(each.id, { ...rest, status: 'cancelled', done_at: change.claimed_at ?? change.done_at });
  }
  return [...settled.values()];
}
/**
 * What ends with the answer to `ask` when it is taken back or closed: its own dispatch, and each "Send it again" that
 * carries it. One that carries more that nobody took goes only when the answer is `withdrawn`: its words must not go
 * out, and what else it carried shows as unheard again.
 */
export function endsWith(ask: string, dispatches: Dispatch[], withdrawn: boolean): Dispatch[] {
  const live = (dispatch: Dispatch) => untaken(dispatch) || dispatch.status === 'claimed';
  const own = dispatches.filter((dispatch) => dispatch.ask === ask).map((dispatch) => dispatch.id);
  const waits = (id: string) => !own.includes(id) && dispatches.some((each) => each.id === id && unsaid(each));
  const carries = (dispatch: Dispatch) => dispatch.resends?.some((id) => own.includes(id)) === true && (withdrawn || spent(dispatch, waits));
  return dispatches.filter((dispatch) => live(dispatch) && (dispatch.ask === ask || carries(dispatch)));
}
/** What waits for an agent again when a finished plan is brought back: what was lost by that very move. */
export const restored = (old: Pick<StoredPlan, 'stage' | 'moved'>, stage: Stage, dispatches: Dispatch[]): Dispatch[] =>
  FINISHED.includes(old.stage) && !FINISHED.includes(stage)
    ? dispatches
        .filter((dispatch) => dispatch.lost && dispatch.done_at === old.moved)
        .map(({ lost: _lost, done_at: _at, ...rest }) => ({ ...rest, status: 'pending' }))
    : [];
export const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'item';

export const appendEvent = (events: PlanEvent[], event: PlanEvent): PlanEvent[] => [...events, event].slice(-MAX_EVENTS);

/**
 * The plan `put_plan` keeps: `input` laid over `old`, the plan stored under its key, if any. A field the input leaves
 * out keeps its stored value and one sent as `null` is cleared; the schema's defaults fill only a new plan. A `stage`
 * that differs from the stored one moves the plan there, by the rules of `moveStage`: never to `parked`, and never a
 * parked plan. `moved` changes only when the plan is new, or its stage, document or landing changes.
 * `building` sent with `session_made` moves nothing: a session's hook puts its branch's plan so each time, without
 * knowing whether the plan is there, so that stage only says where a new plan starts.
 * `by` is who put it: a move an agent makes says so in its event.
 */
export function editedPlan(old: StoredPlan | undefined, input: PlanEdit, now: string, by?: Caller['kind']): StoredPlan {
  const edit = PlanEdit.parse(input);
  const laid = Object.fromEntries(Object.entries({ ...old, ...edit }).filter(([, value]) => value !== null && value !== undefined));
  const parsed = PlanInput.parse(laid);
  const fromHook = edit.session_made === true && edit.stage === 'building';
  const stage = old && (fromHook || edit.stage === undefined) ? old.stage : parsed.stage;
  const moves = old !== undefined && stage !== old.stage;
  if (!old || moves) notToParked(stage);
  if (moves) notParked(old);
  let events = old?.events ?? [{ at: now, kind: 'stage' as const, text: `Created at ${stage}` }];
  if (moves) events = appendEvent(events, { at: now, kind: 'stage', text: `Moved to ${stage}${by === 'agent' ? ' by an agent' : ''}` });
  const docChanged = parsed.doc !== undefined && JSON.stringify(parsed.doc) !== JSON.stringify(old?.doc);
  const landed =
    parsed.landing !== undefined &&
    (parsed.landing.where !== old?.landing?.where ||
      parsed.landing.url !== old?.landing?.url ||
      (parsed.landing.rule !== undefined && (parsed.landing.rule !== old?.landing?.rule || parsed.landing.pr !== old?.landing?.pr)));
  if (docChanged) events = appendEvent(events, { at: now, kind: 'doc', text: `Plan doc updated (${parsed.doc!.path ?? parsed.doc!.key ?? 'link'})` });
  if (landed) events = appendEvent(events, { at: now, kind: 'landing', text: landingText(parsed.landing!) });
  return {
    ...parsed,
    doc: parsed.doc && { ...parsed.doc, updated: parsed.doc.updated ?? now, stage: parsed.doc.stage ?? stage },
    landing: parsed.landing && { ...parsed.landing, at: parsed.landing.at ?? now },
    stage,
    ...(parsed.now === undefined ? {} : { now_at: edit.now ? now : old?.now_at }),
    wrote_at: now,
    captured: old?.captured ?? now,
    moved: !old || moves || docChanged || landed ? now : old.moved,
    events,
    ...(old?.parked ? { parked: old.parked } : {}),
  };
}

/**
 * Each wave of a plan with its state, worked out on read from the plan's units and asks. Shared by every store.
 * - `done`: the plan is done or archived; or the wave has units, all `done`, and its gate, if it has one, has a gate
 *   ask on the wave that is answered or closed `done`, with none still open.
 * - `running`: it has units and is not done: one is working, idle or failed, or the gate is still open.
 * - `waiting`: it has no units yet.
 */
export function waveStates(plan: Pick<StoredPlan, 'waves' | 'stage'>, units: Unit[], asks: Ask[]): WaveView[] {
  return plan.waves.map((wave): WaveView => {
    if (plan.stage === 'done' || plan.stage === 'archived') return { ...wave, state: 'done' };
    const own = units.filter((unit) => unit.wave === wave.name);
    if (own.length === 0) return { ...wave, state: 'waiting' };
    const gates = asks.filter((ask) => ask.kind === 'gate' && ask.on.wave === wave.name && !ask.on.unit);
    const passed =
      !wave.gate ||
      (gates.some((ask) => ask.status === 'answered' || ask.status === 'done') && !gates.some((ask) => ask.status === 'open' || ask.status === 'snoozed'));
    return { ...wave, state: passed && own.every((unit) => unit.state === 'done') ? 'done' : 'running' };
  });
}

/**
 * Whether a dispatch is `session`'s to take. One sent to a session goes to that session, or to the session that has
 * since taken over its unit; one sent to no session goes to any session on its unit, or on its plan when it names no unit.
 */
export function dispatchFor(dispatch: Dispatch, session: string, unit: Unit | undefined): boolean {
  if (dispatch.session) return dispatch.session === session || (unit !== undefined && unit.session === session && dispatch.unit === unit.key);
  return dispatch.unit === undefined || dispatch.unit === unit?.key;
}

/** Days a dispatch waits unclaimed before it is taken as stale: no session that could still act on it is left. */
export const STALE_DISPATCH_DAYS = 3;
export const FINISHED: readonly Stage[] = ['done', 'dropped', 'archived'];

/**
 * What becomes of an open dispatch as its plan and unit stand at `now`, or null while it still waits for an agent.
 * - Claimed, on a unit that is done: `done`, as the session that took it finished. Not a kickoff or a nudge of the owner's:
 *   it has no ask that still reads answered, so this would hide the owner's words with nobody having carried them out. It stays
 *   claimed until someone closes it.
 * - Pending, on a plan that is done, dropped or archived: `cancelled`, unless it carries the move to that very stage.
 * - Pending, on a unit that went done after it was made: `cancelled`, as the session it was for has ended.
 * - Pending for STALE_DISPATCH_DAYS: `cancelled`. The owner's answer stays on its ask.
 * What is cancelled here was taken by nobody: `settledBy` marks it so, and the plan shows it as unheard.
 */
export function dispatchSettles(dispatch: Dispatch, plan: Pick<Plan, 'stage'>, unit: Unit | undefined, now: string): 'done' | 'cancelled' | null {
  if (dispatch.status === 'claimed') {
    const only = (dispatch.kind === 'kickoff' || dispatch.kind === 'nudge') && dispatch.by !== 'lasso';
    return !only && unit?.state === 'done' && dispatch.unit === unit.key ? 'done' : null;
  }
  if (dispatch.status !== 'pending') return null;
  if (FINISHED.includes(plan.stage) && dispatch.target_stage !== plan.stage) return 'cancelled';
  if (unit?.state === 'done' && dispatch.unit === unit.key && unit.last_at >= dispatch.created_at) return 'cancelled';
  if (days(dispatch.created_at, now) >= STALE_DISPATCH_DAYS) return 'cancelled';
  return null;
}

/** The stage an answer moved its plan to, or null when it moved nothing: what an undo checks before it moves the plan back. */
export function stageAnswered(ask: Ask): Stage | null {
  if (!ask.previous_stage) return null;
  const option = ask.answer !== undefined ? ask.options[ask.answer] : undefined;
  return option ? stageAfter(ask.previous_stage, ask.kind, option) : null;
}

/** Picks the most relevant unit of a plan (working > failed > idle > done, most recent last_at first). */
export function bestUnit(units: Unit[]): Unit | undefined {
  if (units.length === 0) return undefined;
  const rank: Record<Unit['state'], number> = { working: 0, failed: 1, idle: 2, done: 3 };
  return [...units].sort((a, b) => rank[a.state] - rank[b.state] || b.last_at.localeCompare(a.last_at))[0];
}

export function unitSummary(unit: Unit | undefined): PlanUnitSummary | undefined {
  if (!unit) return undefined;
  return {
    title: unit.title,
    session_title: unit.session_title,
    state: unit.state,
    activity: unit.activity,
    last_line: unit.last_line,
    last_at: unit.last_at,
  };
}

export function sessionInfo(unit: Unit | undefined): AskSessionInfo | undefined {
  if (!unit?.session || !unit.host) return undefined;
  return { id: unit.session, host: unit.host, title: unit.session_title ?? unit.title, folder: unit.folder };
}

export function dispatchInfo(dispatch: Dispatch | undefined): AskDispatchInfo | undefined {
  if (!dispatch) return undefined;
  return { id: dispatch.id, status: dispatch.status, claimed_at: dispatch.claimed_at, claimed_by: dispatch.claimed_by, done_at: dispatch.done_at };
}

/**
 * The stage the rule for a session's own plan moves it to, or null when it stays.
 * A plan with `session_made` goes from `building` to `done` when it has units, all are done,
 * no ask on it is open or snoozed, no answer waits for an agent, and it is not sitting unmerged on a PR or preview deploy.
 * This rule never moves a plan out of `done`, `dropped` or `archived`: only an answer, a person or a `stage` put on the plan does.
 */
export function sessionStage(plan: Pick<Plan, 'stage' | 'session_made' | 'landing'>, units: Unit[], asks: Ask[], dispatches: Dispatch[]): Stage | null {
  if (!plan.session_made || dispatches.some((dispatch) => dispatch.kind === 'answer' && untaken(dispatch))) return null;
  const unmerged = plan.landing !== undefined && plan.landing.where !== 'main';
  const finished =
    !unmerged && units.length > 0 && units.every((unit) => unit.state === 'done') && !asks.some((ask) => ask.status === 'open' || ask.status === 'snoozed');
  return plan.stage === 'building' && finished ? 'done' : null;
}

/** The event of a move `sessionStage` makes, told apart from one a person or an agent made: `silent` when its sessions only stopped writing. */
export const ruleMoveText = (stage: Stage, silent = false) =>
  `Moved to ${stage} by Lasso: ${silent ? 'its sessions wrote nothing for a day' : 'every unit is done'}`;

/** A landing as the plan's activity tells it, naming the standing rule it was made under. */
export const landingText = (landing: Landing) =>
  `Landed on ${landing.where}${landing.url ? ` (${landing.url})` : ''}${landing.rule ? ` under rule ${landing.rule}` : ''}`.slice(0, 300);

/** Refused when a landing names a standing rule that `repo` does not have. */
export function ruleNamed(landing: Pick<Landing, 'rule'> | null | undefined, repo: string, rules: Rule[]) {
  if (landing?.rule && !rules.some((rule) => rule.key === landing.rule && rule.repo === repo))
    throw new Refused(`${repo} has no standing rule ${landing.rule}`);
}

/**
 * The rule an answer that chose `standing` leaves in `repo`: the same rule already set, unchanged, so undoing this
 * answer leaves it be; or a new one in Lasso's own words, keyed under the repo.
 */
export function ruleSet(rules: Rule[], repo: string, standing: Standing, ask: string, now: string): { rule: Rule; added: boolean } {
  const same = rules.find((rule) => sameRule(rule, { repo, ...standing }));
  if (same) return { rule: same, added: false };
  const rule: Rule = {
    key: `${repo}/rule-${crypto.randomUUID().slice(0, 8)}`,
    repo,
    kind: 'merge',
    ...standing,
    words: standingWords(repo, standing),
    ask,
    set_at: now,
  };
  return { rule, added: true };
}

/** What an answer adds to its plan's activity: the answer, and the standing rule it set when it set a new one. */
export function answerEvents(
  events: PlanEvent[],
  ask: Ask,
  option: Option | undefined,
  note: string | undefined,
  nextStage: Stage | null,
  set: { rule: Rule; added: boolean } | undefined,
  now: string,
): PlanEvent[] {
  const label = option ? optionLabel(option) : note!;
  const answered = appendEvent(events, {
    at: now,
    kind: 'answer',
    text: `Answered "${ask.question}": ${label}${nextStage ? ` -> ${nextStage}` : ''}`.slice(0, 300),
  });
  return set?.added ? appendEvent(answered, { at: now, kind: 'rule', text: `Set rule ${set.rule.key}: ${set.rule.words}`.slice(0, 300) }) : answered;
}

const makeId = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 12)}`;

/**
 * The dispatch every answer sends, so the session or coordinator acting for the plan always hears it. A stage the
 * answer moved the plan to rides on it: the move is often what the agent carries out, such as closing the issue.
 */
export function makeAnswerDispatch(plan: StoredPlan, ask: Ask, unit: Unit | undefined, nextStage: Stage | null, now: string, rule?: Rule): Dispatch {
  const option = ask.answer !== undefined ? ask.options[ask.answer] : undefined;
  const chosen = option ? optionLabel(option) : undefined;
  const parts: string[] = [];
  if (chosen) parts.push(`Chose "${chosen}"`);
  if (ask.note) parts.push(`Note: ${ask.note}`);
  if (nextStage) parts.push(`Plan moved to ${nextStage}`);
  if (rule) parts.push(`Rule ${rule.key} set`);
  const summary = parts.join(' · ').slice(0, 500) || 'Answered';
  const isPerm = Boolean(ask.permission_id);
  // A note alone, with no option chosen, never allows a tool.
  const behavior = isPerm ? ((ask.answer !== undefined ? ask.options[ask.answer]?.behavior : undefined) ?? 'deny') : undefined;
  const prompt = [
    `The owner answered ask "${ask.question}" (${ask.key}) on plan "${plan.title}" (${plan.key}).`,
    chosen ? `Selected option: ${chosen}.` : '',
    ask.note ? `The owner's note: ${ask.note}` : '',
    nextStage ? `The plan is now at stage: ${nextStage}.` : '',
    rule
      ? `The owner set standing rule ${rule.key}: ${rule.words} Land this pull request, and from now on merge under the rule without asking; name the rule in landing.rule and the merge comment.`
      : '',
    plan.doc?.path ? `Plan document: ${plan.doc.path}.` : '',
    'Proceed with this decision and keep Lasso updated.',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    id: makeId(isPerm ? 'perm' : 'ans'),
    kind: isPerm ? 'permission' : 'answer',
    status: 'pending',
    plan: plan.key,
    repo: plan.repo,
    unit: ask.on.unit ?? unit?.key,
    ask: ask.key,
    session: unit?.session,
    folder: unit?.folder,
    branch: unit?.branch,
    target_stage: nextStage ?? undefined,
    permission_id: ask.permission_id,
    behavior,
    prompt: prompt.slice(0, 8000),
    summary,
    created_at: now,
  };
}

export function makeKickoffDispatch(plan: StoredPlan, target: Stage, unit: Unit | undefined, now: string, note?: string): Dispatch {
  const goalByStage: Partial<Record<Stage, string>> = {
    proposal: 'Write a concise proposal (outcome, why now, options, open questions), upload it as the plan doc, and file a proposal decision in Lasso.',
    planned: 'Write a full implementation plan with waves, gates, and acceptance checks, upload it as the plan doc, and file a plan decision in Lasso.',
    building: 'Start building the agreed plan from its plan document and keep units and landing status current in Lasso.',
  };
  const prompt = [
    `The owner kicked off plan "${plan.title}" (${plan.key}) in ${plan.repo} to stage "${target}".`,
    plan.summary ? `Summary: ${plan.summary}` : '',
    plan.doc?.path ? `Plan document: ${plan.doc.path}.` : '',
    note ? `Note from the owner: ${note}` : '',
    goalByStage[target] ?? `Carry the plan forward at stage "${target}".`,
  ]
    .filter(Boolean)
    .join(' ');
  return {
    id: makeId('kick'),
    kind: 'kickoff',
    status: 'pending',
    plan: plan.key,
    repo: plan.repo,
    unit: unit?.key,
    session: unit?.session,
    folder: unit?.folder,
    branch: unit?.branch,
    target_stage: target,
    prompt: prompt.slice(0, 8000),
    summary: `Kick off ${target}${note ? `: ${note}` : ''}`.slice(0, 500),
    created_at: now,
  };
}

/** What the summary of a "Try again" starts with when the owner wrote words with it. */
const NUDGE_NOTE = 'Nudge: ';
/** The owner's "Try again". `missed` is what they said before that nobody picked up, which this hands on with it. */
export function makeNudgeDispatch(plan: StoredPlan, unit: Unit | undefined, now: string, note?: string, missed: Dispatch[] = []): Dispatch {
  const prompt = [
    `The owner nudged plan "${plan.title}" (${plan.key}) in ${plan.repo} (stage: ${plan.stage}).`,
    note ? `Message from the owner: ${note}` : 'Resume work from where the plan left off and report status in Lasso.',
    ...missed.map((dispatch) => `Nobody picked this up when it was sent: ${dispatch.summary}${dispatch.ask ? ` (ask ${dispatch.ask})` : ''}.`),
    plan.doc?.path ? `Plan document: ${plan.doc.path}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    id: makeId('nudge'),
    kind: 'nudge',
    status: 'pending',
    plan: plan.key,
    repo: plan.repo,
    unit: unit?.key,
    session: unit?.session,
    folder: unit?.folder,
    branch: unit?.branch,
    prompt: prompt.slice(0, 8000),
    ...(missed.length > 0 ? { resends: missed.map((dispatch) => dispatch.id) } : {}),
    summary: [note ? `${NUDGE_NOTE}${note}` : 'Resume work', ...missed.map((dispatch) => dispatch.summary)].join(' · ').slice(0, 500),
    created_at: now,
  };
}

/** What Lasso asks the coordinator of a plan nobody has written on for two days. It names no session: the last one is gone. */
export function makeSilenceDispatch(plan: StoredPlan, now: string): Dispatch {
  return {
    id: makeId('quiet'),
    kind: 'nudge',
    status: 'pending',
    by: 'lasso',
    plan: plan.key,
    repo: plan.repo,
    prompt:
      `Lasso asks, not the owner: nobody has written on plan "${plan.title}" (${plan.key}) for two days. Do one of three: carry it on, move it to done ` +
      'if it is, or say why it waits by putting its `now`. If nobody writes on it for another day, the owner sees it as stuck.',
    summary: 'Silent for two days: carry on, mark it done, or say in `now` why it waits',
    created_at: now,
  };
}

/** Whether a view with no stage filter shows the plan: not archived or dropped, and not parked unless it waits on the owner. */
const shown = (row: PlanRow) => row.stage !== 'dropped' && row.stage !== 'archived' && (row.stage !== 'parked' || row.state === 'waits on you');

/** Groups, sorts and filters rows as a view asks. Shared by every store so the two cannot drift. */
export function arrange(rows: PlanRow[], view: View, now: string): PlansAnswer {
  const repos = [...new Set(rows.map((row) => row.repo))].sort();
  const f = view.filters;
  const kept = rows.filter(
    (row) =>
      (f.stage ? f.stage.includes(row.stage) : shown(row)) &&
      (!f.state || f.state.includes(row.state)) &&
      (!f.project || f.project.includes(row.project ?? NO_PROJECT)) &&
      (!f.repo || inRepos(row.repo, f.repo)) &&
      (!f.priority || f.priority.includes(row.priority)) &&
      (!f.landing || (row.landing !== undefined && f.landing.includes(row.landing.where))) &&
      (f.has_date === undefined || Boolean(row.due) === f.has_date) &&
      (!f.over_estimate || (row.agent_hours ?? 0) > (row.est_agent_hours ?? Infinity)) &&
      (f.untouched_days === undefined || days(row.moved, now) >= f.untouched_days) &&
      (f.due_within_days === undefined || (row.due !== undefined && days(now, row.due) <= f.due_within_days)),
  );
  const by: Record<View['sort'], (a: PlanRow, b: PlanRow) => number> = {
    priority: (a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) || (a.rank ?? 0) - (b.rank ?? 0),
    'last moved': (a, b) => b.moved.localeCompare(a.moved),
    'date due': (a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'),
    'my minutes waiting': (a, b) => b.minutes_waiting - a.minutes_waiting,
    age: (a, b) => a.captured.localeCompare(b.captured),
    'agent hours': (a, b) => (b.agent_hours ?? 0) - (a.agent_hours ?? 0),
  };
  kept.sort((a, b) => by[view.sort](a, b) || a.key.localeCompare(b.key));
  const name: Record<View['group'], (row: PlanRow) => string> = {
    status: (row) => row.state,
    stage: (row) => row.stage,
    project: (row) => row.project ?? NO_PROJECT,
    repo: (row) => row.repo,
    priority: (row) => row.priority,
    none: () => '',
  };
  const order: Partial<Record<View['group'], readonly string[]>> = {
    status: STATES,
    stage: STAGES,
    project: PROJECT_NAMES,
    priority: PRIORITIES,
  };
  const groups = new Map<string, PlanRow[]>();
  for (const row of kept) groups.set(name[view.group](row), [...(groups.get(name[view.group](row)) ?? []), row]);
  const fixed = order[view.group];
  const names = [...groups.keys()].sort((a, b) => (fixed ? fixed.indexOf(a) - fixed.indexOf(b) : a.localeCompare(b)));
  return { groups: names.map((group) => ({ name: group, plans: groups.get(group)! })), repos };
}

/**
 * An ask as `close_ask` leaves it. An open or snoozed ask closes as `done` when what it asked about happened, or
 * `dropped` when it no longer matters. An answered decision closes too: `done` when an agent carried the answer out,
 * `dropped` when later work overtook it. It keeps the owner's answer and the time they gave it. Anything else is refused.
 */
export function closedAsk(ask: Ask, status: 'done' | 'dropped', reason: string, now: string): Ask {
  if (ask.status !== 'open' && ask.status !== 'snoozed' && ask.status !== 'answered') throw new Refused(`ask ${ask.key} is ${ask.status}`);
  const { until: _was, ...rest } = ask;
  return { ...rest, status, reason, closed: ask.status === 'answered' ? (ask.closed ?? now) : now };
}
/** Refused when `old`, the ask already under a key, is answered or closed: filing it again would write over what became of it. */
export function refilable(old: Ask | undefined) {
  if (old && old.status !== 'open' && old.status !== 'snoozed')
    throw new Refused(`ask ${old.key} is ${old.status}, so its key is used: file a new ask under a new key, such as ${old.key}-2`);
}
/**
 * Refused when another ask that still waits on the owner, open or snoozed, asks to land the same pull request. `waiting` is
 * every such ask. An edit of `old`, which already lands it, passes: an undone answer can leave two, and each stays editable.
 */
export function landsOnce(ask: Pick<Ask, 'lands'>, old: Ask | undefined, waiting: Ask[]) {
  if (!ask.lands || old?.lands === ask.lands) return;
  const first = waiting.find((each) => each.lands === ask.lands);
  if (first) throw new Refused(`ask ${first.key} (${first.status}) already asks to land ${ask.lands}: read that ask, and file under its key to change it`);
}
/** What closing an answered ask does to its dispatch still waiting or in hand: done with the ask, or cancelled with it. */
export const dispatchClosed = (status: 'done' | 'dropped'): 'done' | 'cancelled' => (status === 'done' ? 'done' : 'cancelled');
/** Whether the owner answered the ask, whether or not it has since been closed as carried out or overtaken. */
export const decided = (ask: Ask) =>
  ask.status === 'answered' || ((ask.status === 'done' || ask.status === 'dropped') && (ask.answer !== undefined || ask.note !== undefined));

/** Whether `repo` is one of `repos`, each given as `<owner>/<name>` or the bare name. No repos means every repo. */
export const inRepos = (repo: string, repos: string[]) => repos.length === 0 || repos.includes(repo) || repos.includes(repo.split('/').pop()!);

/** Whether an ask passes `list_asks`'s filter; `repoOf` gives a plan's repo. Shared by every store so the two cannot drift. */
export const asksFilter = (filter: AsksFilter, repoOf: (plan: string) => string) => (ask: Ask) =>
  (!filter.status || filter.status.includes(ask.status)) &&
  (!filter.plan || ask.on.plan === filter.plan) &&
  (!filter.repos || inRepos(repoOf(ask.on.plan), filter.repos)) &&
  (!filter.closed_since || (ask.closed !== undefined && Date.parse(ask.closed) >= Date.parse(filter.closed_since)));

/**
 * A plan's landing after `landing` is recorded over `old`. The link (`url`) belongs to the pull request it was recorded
 * with: a landing on another pull request that brings no link of its own drops the old one, so `url` and `pr` never
 * name two different pull requests. A standing rule belongs to the merge it was named with, and is never carried on.
 */
export function landed(old: Landing | undefined, landing: Landing, now: string, pr?: string): Landing {
  const next = pr ?? landing.pr ?? old?.pr;
  const url = landing.url ?? (next === old?.pr ? old?.url : undefined);
  const { url: _old, rule: _rule, ...kept } = { ...old, ...landing };
  return { ...kept, pr: next, ...(url ? { url } : {}), ...(landing.rule ? { rule: landing.rule } : {}), at: landing.at ?? now };
}

export function normalizeAnswer(payload: number | AnswerPayload): AnswerPayload {
  return typeof payload === 'number' ? { answer: payload } : payload;
}

/** An ask holds up only what it hangs on: whether an open ask hangs on exactly this plan, wave or unit. */
export function holdsUp(asks: Ask[], on: Ask['on']): boolean {
  return asks.some((ask) => ask.status === 'open' && ask.on.plan === on.plan && ask.on.wave === on.wave && ask.on.unit === on.unit);
}

/**
 * The stage a plan moves to when an ask of `kind` is answered with `option`, or null when it stays: the option's own
 * `stage`, or by its `effect` one stage on (or dropped). A parked plan moves only by unparking.
 */
export function stageAfter(stage: Stage, kind: Ask['kind'], option: Pick<Option, 'effect' | 'stage'>): Stage | null {
  if (stage === 'parked') return null;
  if (option.stage) return option.stage === stage ? null : option.stage;
  const { effect } = option;
  if (effect === 'drop') return 'dropped';
  const move = KIND_MOVES[kind];
  if (effect === 'advance' && move && move[0] === stage) return move[1];
  return null;
}

export const SWEEP_DAYS = 30;

/** Whether `sweep` drops this plan: an idea untouched for 30 days. */
export function stale(plan: Pick<Plan, 'stage' | 'moved'>, now: string): boolean {
  return plan.stage === 'idea' && Date.parse(now) - Date.parse(plan.moved) >= SWEEP_DAYS * DAY;
}

/**
 * What parking `plan` records, or refused: a plan is parked from idea, proposal, planned or building, or parked again
 * to change why or when it comes back, and a return date is after now. `step` is the store's to fill.
 */
export function parking(plan: Pick<Plan, 'stage' | 'parked'>, input: z.output<typeof ParkInput>, now: string): Parked {
  const parkable = (PARKABLE as readonly Stage[]).includes(plan.stage) ? (plan.stage as Parked['from']) : undefined;
  const from = plan.stage === 'parked' ? plan.parked?.from : parkable;
  if (!from) throw new Refused(`a plan at ${plan.stage} cannot be parked`);
  if (input.until !== undefined && Date.parse(input.until) <= Date.parse(now)) throw new Refused('a parked plan comes back at a time after now');
  return {
    from,
    at: now,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.until ? { until: input.until } : {}),
    ...(input.when ? { when: input.when } : {}),
  };
}

/** The sitting step that puts a parked plan with a return date in the inbox on that date: snoozed until then. */
export function returnStep(plan: Pick<Plan, 'key' | 'title'>, until: string, now: string): Ask {
  const step = AskInput.parse({
    key: `${plan.key}/return-${Date.parse(now)}`,
    on: { plan: plan.key },
    type: 'sitting',
    question: `Unpark ${plan.title}, or park it again with a new date`.slice(0, 300),
    where: 'phone',
    minutes: 1,
    closes_when: 'the plan is unparked or parked again',
  });
  return { ...step, status: 'snoozed', asked: now, until };
}

/** An open or snoozed ask set aside with its plan: snoozed, and marked so it waits for the plan, not for its time. */
export const parkAsk = (ask: Ask): Ask => ({ ...ask, status: 'snoozed', parked: true });

/** An ask parked with its plan, as unparking leaves it: snoozed still if its own time is to come, open otherwise. */
export function unparkAsk(ask: Ask, now: string): Ask {
  const { parked: _parked, until, ...rest } = ask;
  return until !== undefined && Date.parse(until) > Date.parse(now) ? { ...rest, status: 'snoozed', until } : { ...rest, status: 'open' };
}

/** Refused when `plan` is parked: a parked plan moves only by unparking. */
export function notParked(plan: Pick<Plan, 'key' | 'stage'>) {
  if (plan.stage === 'parked') throw new Refused(`plan ${plan.key} is parked: unpark it first`);
}
/** Refused for a move to `parked` by any way but parking, which takes a reason. */
export function notToParked(stage: Stage) {
  if (stage === 'parked') throw new Refused('a plan is parked with a reason, not moved there');
}
