import { z } from 'zod';
import {
  AskInput,
  PRIORITIES,
  Parked,
  PlanEvent,
  PlanEdit,
  PlanInput,
  PushSubscriptionInput,
  UnitPut,
  sessionUnitKey,
  type Ask,
  type Dispatch,
  type Landing,
  type ParkInput,
  type Plan,
  type StoredPlan,
  type SessionQuery,
  type SessionView,
  type Stage,
  type Unit,
} from '../../shared/records';
import type { Caller } from '../../shared/caller';
import { projectOf } from '../../shared/projects';
import type { AsksFilter, DispatchesFilter, InboxAnswer, InboxAsk, PlanDetail, PlanRow, PlansAnswer, Reopened, View } from '../../shared/views';
import {
  appendEvent,
  asksFilter,
  answerEvents,
  landed,
  landsOnce,
  landingText,
  ruleNamed,
  ruleSet,
  arrange,
  bestUnit,
  byAsked,
  byUntil,
  byUrgency,
  closedAsk,
  decided,
  dispatchClosed,
  DAY,
  dispatchInfo,
  editedPlan,
  dispatchSettles,
  due,
  earliest,
  makeAnswerDispatch,
  makeKickoffDispatch,
  makeNudgeDispatch,
  makeSilenceDispatch,
  dueOf,
  remindAt,
  normalizeAnswer,
  notParked,
  notToParked,
  parkAsk,
  parking,
  quietAt,
  refilable,
  dispatchFor,
  returnStep,
  unitTimes,
  settledBy,
  handled,
  endsWith,
  restored,
  sessionInfo,
  ruleMoveText,
  sessionStage,
  slug,
  stageAfter,
  stageAnswered,
  stale,
  unitSummary,
  unparkAsk,
} from './rules';
import { nudgeAt, readPlan, unheard, type Facts } from './state';
import type { Rule } from '../../shared/standing';
import { migrate } from './migrate';
import { Refused, type AnswerPayload, type Store } from './types';

/**
 * A plan as stored. Parsing strips obsolete keys, reads a priority stored as a number (1, 2, 3)
 * as the word at that place in `PRIORITIES`, and defaults `events` to `[]` for legacy records.
 */
const StoredPlanRecord = PlanInput.extend({
  priority: z.preprocess((value) => (typeof value === 'number' ? PRIORITIES[value - 1] : value), z.enum(PRIORITIES)),
  captured: z.string(),
  moved: z.string(),
  // A project since renamed or taken off the list reads as none, so that a stored plan is never unreadable.
  project: PlanInput.shape.project.catch(undefined),
  now_at: z.string().optional(),
  wrote_at: z.string().optional(),
  events: z.array(PlanEvent).default([]),
  parked: Parked.optional(),
});
const OPEN = ['open', 'snoozed'] as const;
const closable = (ask: Ask) => (OPEN as readonly string[]).includes(ask.status);

/** The store kept in the Durable Object's SQLite: each table a key, the columns read in queries, and the whole record as JSON. */
export class SqliteStore implements Store {
  constructor(private readonly sql: SqlStorage) {
    migrate(sql);
  }

  private records<T>(query: string, ...bindings: SqlStorageValue[]): T[] {
    return this.sql
      .exec<{ record: string }>(query, ...bindings)
      .toArray()
      .map((row) => JSON.parse(row.record) as T);
  }
  private plansWhere(query: string, ...bindings: SqlStorageValue[]): StoredPlan[] {
    return this.records<unknown>(query, ...bindings).map((record) => StoredPlanRecord.parse(record));
  }
  private findPlan(key: string) {
    return this.plansWhere('SELECT record FROM plan WHERE key = ?', key)[0];
  }
  private findUnit(key: string) {
    return this.records<Unit>('SELECT record FROM unit WHERE key = ?', key)[0];
  }
  private findAsk(key: string) {
    return this.records<Ask>('SELECT record FROM ask WHERE key = ?', key)[0];
  }
  private findDispatch(id: string) {
    return this.records<Dispatch>('SELECT record FROM dispatch WHERE id = ?', id)[0];
  }
  private need(key: string) {
    const plan = this.findPlan(key);
    if (!plan) throw new Refused(`no plan ${key}`, true);
    return plan;
  }
  private needAsk(key: string) {
    const ask = this.findAsk(key);
    if (!ask) throw new Refused(`no ask ${key}`, true);
    return ask;
  }
  private needDispatch(id: string) {
    const dispatch = this.findDispatch(id);
    if (!dispatch) throw new Refused(`no dispatch ${id}`, true);
    return dispatch;
  }
  private asksOf(plan: string) {
    return this.records<Ask>('SELECT record FROM ask WHERE plan = ? ORDER BY rowid', plan);
  }
  private unitsOf(plan: string) {
    return this.records<Unit>('SELECT record FROM unit WHERE plan = ? ORDER BY rowid', plan);
  }
  private dispatchesOf(plan: string) {
    return this.records<Dispatch>('SELECT record FROM dispatch WHERE plan = ? ORDER BY created_at, rowid', plan);
  }
  private factsOf(plan: StoredPlan): Facts {
    return { plan, asks: this.asksOf(plan.key), units: this.unitsOf(plan.key), dispatches: this.dispatchesOf(plan.key) };
  }
  private whole(plan: StoredPlan, now: string): Plan {
    return readPlan(plan, this.factsOf(plan), now);
  }

  private savePlan(plan: StoredPlan) {
    this.sql.exec(
      'INSERT INTO plan (key, stage, moved, record) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET stage = excluded.stage, moved = excluded.moved, record = excluded.record',
      plan.key,
      plan.stage,
      plan.moved,
      JSON.stringify(plan),
    );
  }
  private saveUnit(unit: Unit) {
    this.sql.exec(
      'INSERT INTO unit (key, plan, state, record) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET plan = excluded.plan, state = excluded.state, record = excluded.record',
      unit.key,
      unit.plan,
      unit.state,
      JSON.stringify(unit),
    );
  }
  private saveAsk(ask: Ask) {
    this.sql.exec(
      'INSERT INTO ask (key, plan, status, asked, record) VALUES (?, ?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET plan = excluded.plan, status = excluded.status, asked = excluded.asked, record = excluded.record',
      ask.key,
      ask.on.plan,
      ask.status,
      ask.asked,
      JSON.stringify(ask),
    );
    return ask;
  }
  private saveDispatch(dispatch: Dispatch) {
    this.sql.exec(
      'INSERT INTO dispatch (id, plan, status, created_at, record) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET plan = excluded.plan, status = excluded.status, created_at = excluded.created_at, record = excluded.record',
      dispatch.id,
      dispatch.plan,
      dispatch.status,
      dispatch.created_at,
      JSON.stringify(dispatch),
    );
    return dispatch;
  }
  private saveRule(rule: Rule) {
    this.sql.exec(
      'INSERT INTO rule (key, repo, ask, record) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET repo = excluded.repo, ask = excluded.ask, record = excluded.record',
      rule.key,
      rule.repo,
      rule.ask,
      JSON.stringify(rule),
    );
    return rule;
  }
  private recordEvent(plan: StoredPlan, event: PlanEvent): StoredPlan {
    const next = { ...plan, events: appendEvent(plan.events, event) };
    this.savePlan(next);
    return next;
  }
  private stage(plan: StoredPlan, stage: Stage, now: string, eventText = `Moved to ${stage}`): StoredPlan {
    const moved = { ...plan, stage, moved: now, events: appendEvent(plan.events, { at: now, kind: 'stage' as const, text: eventText }) };
    this.savePlan(moved);
    return moved;
  }

  /** Moves the plan by the session rule, when it says to, then settles its dispatches. */
  private applyRule(key: string, now: string, silent = false) {
    const plan = this.need(key);
    const stage = sessionStage(plan, this.unitsOf(key), this.asksOf(key), this.dispatchesOf(key));
    if (stage) this.stage(plan, stage, now, ruleMoveText(stage, silent));
    this.settleDispatches(key, now);
  }
  /** Closes the plan's open dispatches that `dispatchSettles` says are handled or moot; true when it closed any. */
  private settleDispatches(key: string, now: string): boolean {
    const plan = this.need(key);
    const units = this.unitsOf(key);
    let closed = false;
    for (const dispatch of this.dispatchesOf(key)) {
      const status = dispatchSettles(
        dispatch,
        plan,
        units.find((unit) => unit.key === dispatch.unit),
        now,
      );
      if (!status) continue;
      this.saveDispatch(settledBy(dispatch, status, now));
      closed = true;
    }
    return closed;
  }

  putPlan(input: PlanEdit, now: string, by?: Caller['kind']): Plan {
    const old = this.findPlan(input.key);
    const plan = editedPlan(old, input, now, by);
    if (input.landing) ruleNamed(plan.landing, plan.repo, this.rules(plan.repo));
    this.savePlan(plan);
    if (old && old.stage !== plan.stage) this.settleDispatches(plan.key, now);
    return this.whole(plan, now);
  }
  addIdea(repo: string, title: string, now: string, kickoff = false): Plan {
    const plan = this.putPlan({ key: `${repo}/${slug(title)}`, repo, title }, now);
    if (kickoff) return this.kickoffPlan(plan.key, 'proposal', now).plan;
    return plan;
  }
  putUnit(input: UnitPut, now: string): Unit {
    const parsed = UnitPut.parse(input);
    this.need(parsed.plan);
    const old = this.findUnit(parsed.key);
    const title = parsed.title ?? old?.title;
    if (title === undefined) throw new Refused(`unit ${parsed.key} is new: give it a title`);
    const unit: Unit = {
      ...parsed,
      title,
      session_title: parsed.session_title ?? old?.session_title,
      branch: parsed.branch ?? old?.branch,
      folder: parsed.folder ?? old?.folder,
      pulls: parsed.pulls.length > 0 ? parsed.pulls : (old?.pulls ?? []),
      last_at: now,
    };
    Object.assign(unit, unitTimes(old, unit, now));
    this.saveUnit(unit);
    this.applyRule(parsed.plan, now);
    return unit;
  }
  fileAsk(input: AskInput, now: string, by?: Caller['kind']): { ask: Ask; opened: boolean } {
    const parsed = AskInput.parse(input);
    const plan = this.need(parsed.on.plan);
    if (parsed.on.wave && !plan.waves.some((wave) => wave.name === parsed.on.wave)) throw new Refused(`plan ${plan.key} has no wave ${parsed.on.wave}`);
    if (parsed.on.unit && this.findUnit(parsed.on.unit)?.plan !== plan.key) throw new Refused(`plan ${plan.key} has no unit ${parsed.on.unit}`);
    const old = this.findAsk(parsed.key);
    refilable(old);
    landsOnce(parsed, old, this.records<Ask>("SELECT record FROM ask WHERE status IN ('open', 'snoozed') ORDER BY asked, key"));
    const ask = this.saveAsk({
      ...parsed,
      ...(by ? { filed_by: by } : {}),
      ...(old?.reminded ? { reminded: old.reminded } : {}),
      status: 'open',
      asked: old?.asked ?? now,
    });
    const md = parsed.attachments.find((file) => file.type === 'text/markdown');
    if ((parsed.kind === 'proposal' || parsed.kind === 'plan') && md) {
      const latest = this.need(plan.key);
      this.savePlan({
        ...latest,
        doc: { key: md.key, url: md.url, path: latest.doc?.path, updated: now, stage: latest.stage },
        events: appendEvent(latest.events, { at: now, kind: 'doc', text: `Attached ${md.name}` }),
      });
    }
    return { ask, opened: old?.status !== 'open' };
  }
  answerAsk(key: string, raw: number | AnswerPayload, now: string): Ask {
    const ask = this.needAsk(key);
    if (!closable(ask)) throw new Refused(`ask ${key} is ${ask.status}`);
    if (ask.type !== 'decision') throw new Refused(`ask ${key} is not a decision`);
    const { answer, note } = normalizeAnswer(raw);
    const trimmedNote = note?.trim() || undefined;
    if (answer === undefined && !trimmedNote) throw new Refused('choose an option or write a note');
    const option = answer !== undefined ? ask.options[answer] : undefined;
    if (answer !== undefined && !option) throw new Refused(`ask ${key} has no option ${answer}`);
    const plan = this.need(ask.on.plan);
    const nextStage = option ? stageAfter(plan.stage, ask.kind, option) : null;
    const set = option?.standing ? ruleSet(this.rules(plan.repo), plan.repo, option.standing, key, now) : undefined;
    if (set?.added) this.saveRule(set.rule);
    const { until: _was, ...rest } = ask;
    const answered = this.saveAsk({
      ...rest,
      status: 'answered',
      ...(answer !== undefined ? { answer } : {}),
      ...(trimmedNote ? { note: trimmedNote } : {}),
      ...(nextStage ? { previous_stage: plan.stage } : {}),
      closed: now,
    });
    const updatedPlan: StoredPlan = {
      ...plan,
      ...(nextStage ? { stage: nextStage, moved: now } : {}),
      events: answerEvents(plan.events, ask, option, trimmedNote, nextStage, set, now),
    };
    this.savePlan(updatedPlan);
    const targetUnit = ask.on.unit ? this.findUnit(ask.on.unit) : bestUnit(this.unitsOf(plan.key));
    this.saveDispatch(makeAnswerDispatch(updatedPlan, answered, targetUnit, nextStage, now, set?.rule));
    return answered;
  }
  reopenAsk(key: string, now: string): Reopened {
    const ask = this.needAsk(key);
    if (ask.status !== 'answered') throw new Refused(`ask ${key} is ${ask.status}, not answered`);
    const { answer: _a, note: _n, closed: _c, previous_stage, ...rest } = ask;
    const reopened = this.saveAsk({ ...rest, status: 'open' });
    const dispatches = this.dispatchesOf(ask.on.plan);
    const own = dispatches.findLast((dispatch) => dispatch.ask === key);
    const taken_at = own?.claimed_at ?? (own?.status === 'done' ? own.done_at : undefined);
    for (const dispatch of endsWith(key, dispatches, true)) this.saveDispatch(handled(dispatch, { status: 'cancelled', done_at: now }, [])[0]!);
    for (const rule of this.records<Rule>('SELECT record FROM rule WHERE ask = ?', key)) this.dropRule(rule.key, now);
    const plan = this.need(ask.on.plan);
    // The plan goes back only while it still sits where the answer put it: a later move is not undone.
    if (previous_stage && plan.stage === stageAnswered(ask)) {
      this.stage(plan, previous_stage, now, `Undid answer; restored to ${previous_stage}`);
    }
    return { ask: reopened, ...(taken_at ? { taken_at } : {}) };
  }
  setAskStatus(key: string, status: 'open' | 'snoozed' | 'done', now: string, until?: string): Ask {
    const ask = this.needAsk(key);
    if (!closable(ask)) throw new Refused(`ask ${key} is ${ask.status}`);
    if (status === 'done' && ask.type !== 'sitting') throw new Refused('a decision is answered, not marked done');
    if (status === 'snoozed' && !(until !== undefined && Date.parse(until) > Date.parse(now)))
      throw new Refused('a snooze names a time after now to come back at');
    const { until: _was, parked: _parked, ...rest } = ask;
    const saved = this.saveAsk({ ...rest, status, ...(status === 'snoozed' ? { until } : {}), ...(status === 'done' ? { closed: now } : {}) });
    if (status === 'done') {
      this.recordEvent(this.need(ask.on.plan), { at: now, kind: 'answer', text: `Completed task: ${ask.question}`.slice(0, 300) });
    }
    return saved;
  }
  private snoozed() {
    return this.records<Ask>("SELECT record FROM ask WHERE status = 'snoozed'");
  }
  private sessionUnits() {
    return this.records<Unit>("SELECT record FROM unit WHERE state IN ('idle', 'working')");
  }
  wake(now: string): Ask[] {
    return this.snoozed()
      .filter((ask) => due(ask, now))
      .sort(byUntil)
      .map((ask) => {
        const { until: _was, ...rest } = ask;
        return this.saveAsk({ ...rest, status: 'open' });
      });
  }
  settle(now: string): boolean {
    const quiet = this.sessionUnits().filter((unit) => (quietAt(unit) ?? Infinity) <= Date.parse(now));
    for (const unit of quiet) this.saveUnit({ ...unit, state: 'done' });
    for (const plan of new Set(quiet.map((unit) => unit.plan))) this.applyRule(plan, now, true);
    const waiting = this.sql.exec<{ plan: string }>("SELECT DISTINCT plan FROM dispatch WHERE status IN ('pending', 'claimed')").toArray();
    const closed = waiting.filter(({ plan }) => this.findPlan(plan) && this.settleDispatches(plan, now));
    const silent = this.plansWhere("SELECT record FROM plan WHERE stage = 'building'").filter(
      (plan) => (nudgeAt(this.factsOf(plan), now) ?? Infinity) <= Date.parse(now),
    );
    for (const plan of silent) {
      this.saveDispatch(makeSilenceDispatch(plan, now));
      this.recordEvent(plan, { at: now, kind: 'kickoff', text: 'Lasso asked how it stands: nobody wrote for two days' });
    }
    return quiet.length > 0 || closed.length > 0 || silent.length > 0;
  }
  /** The open and snoozed tasks with a date, each with it. */
  private dated() {
    return this.records<Ask>("SELECT record FROM ask WHERE status IN ('open', 'snoozed')").flatMap((ask) => {
      const day = ask.type === 'sitting' ? dueOf(ask, this.need(ask.on.plan).due) : undefined;
      return day === undefined ? [] : [{ ask, day }];
    });
  }
  remind(now: string): { ask: Ask; day: string }[] {
    const due = this.dated().filter(({ ask, day }) => (remindAt(ask, day, now) ?? Infinity) <= Date.parse(now));
    return due.map(({ ask, day }) => {
      const told: Ask = { ...ask, reminded: day };
      this.saveAsk(told);
      return { ask: told, day };
    });
  }
  nextAlarm(now: string): string | undefined {
    const ideas = this.plansWhere("SELECT record FROM plan WHERE stage = 'idea'");
    return earliest(this.snoozed(), this.sessionUnits(), now, ideas, this.records<Dispatch>("SELECT record FROM dispatch WHERE status = 'pending'"), [
      ...this.dated().map(({ ask, day }) => remindAt(ask, day, now)),
      ...this.plansWhere("SELECT record FROM plan WHERE stage = 'building'").map((plan) => nudgeAt(this.factsOf(plan), now)),
    ]);
  }
  closeAsk(key: string, status: 'done' | 'dropped', reason: string, now: string): Ask {
    const ask = this.needAsk(key);
    const closed = this.saveAsk(closedAsk(ask, status, reason, now));
    if (ask.status === 'answered') {
      for (const dispatch of endsWith(key, this.dispatchesOf(ask.on.plan), false))
        this.saveDispatch(handled(dispatch, { status: dispatchClosed(status), done_at: now }, [])[0]!);
    }
    return closed;
  }
  moveStage(key: string, stage: Stage, now: string): Plan {
    notToParked(stage);
    const plan = this.need(key);
    notParked(plan);
    const moved = this.stage(plan, stage, now);
    for (const dispatch of restored(plan, stage, this.dispatchesOf(key))) this.saveDispatch(dispatch);
    this.settleDispatches(key, now);
    return this.whole(moved, now);
  }
  /** Closes the plan's return step, if it has one still open or snoozed. */
  private closeStep(plan: StoredPlan, reason: string, now: string) {
    const step = plan.parked?.step ? this.findAsk(plan.parked.step) : undefined;
    if (step && closable(step)) this.closeAsk(step.key, 'done', reason, now);
  }
  parkPlan(key: string, input: z.output<typeof ParkInput>, now: string): Plan {
    const old = this.need(key);
    const parked = parking(old, input, now);
    this.closeStep(old, 'Parked again', now);
    for (const ask of this.asksOf(key).filter(closable)) this.saveAsk(parkAsk(ask));
    const step = parked.until ? this.saveAsk(returnStep(old, parked.until, now)) : undefined;
    const back = parked.until ? `, back ${parked.until.slice(0, 10)}` : parked.when ? `, back ${parked.when}` : '';
    const plan: StoredPlan = {
      ...old,
      stage: 'parked',
      moved: now,
      parked: { ...parked, ...(step ? { step: step.key } : {}) },
      events: appendEvent(old.events, { at: now, kind: 'stage', text: `Parked${parked.reason ? `: ${parked.reason}` : ''}${back}`.slice(0, 300) }),
    };
    this.savePlan(plan);
    return this.whole(plan, now);
  }
  unparkPlan(key: string, now: string): Plan {
    const old = this.need(key);
    if (old.stage !== 'parked' || !old.parked) throw new Refused(`plan ${key} is not parked`);
    this.closeStep(old, 'Unparked', now);
    for (const ask of this.asksOf(key).filter((each) => each.status === 'snoozed' && each.parked)) this.saveAsk(unparkAsk(ask, now));
    const { parked, ...rest } = old;
    const plan: StoredPlan = {
      ...rest,
      stage: parked.from,
      moved: now,
      events: appendEvent(old.events, { at: now, kind: 'stage', text: `Unparked to ${parked.from}` }),
    };
    this.savePlan(plan);
    return this.whole(plan, now);
  }
  kickoffPlan(key: string, target: Stage, now: string, note?: string): { plan: Plan; dispatch: Dispatch } {
    notToParked(target);
    const old = this.need(key);
    notParked(old);
    const updated: StoredPlan = {
      ...old,
      stage: target,
      moved: now,
      events: appendEvent(old.events, { at: now, kind: 'kickoff', text: `Kicked off ${target}${note ? `: ${note}` : ''}`.slice(0, 300) }),
    };
    this.savePlan(updated);
    const dispatch = this.saveDispatch(makeKickoffDispatch(updated, target, bestUnit(this.unitsOf(key)), now, note));
    return { plan: this.whole(updated, now), dispatch };
  }
  nudgePlan(key: string, now: string, note?: string): { plan: Plan; dispatch: Dispatch } {
    const old = this.need(key);
    const missed = unheard(this.factsOf(old), now);
    const updated = this.recordEvent(old, { at: now, kind: 'kickoff', text: note ? `Nudged: ${note}`.slice(0, 300) : 'Nudged to resume' });
    const dispatch = this.saveDispatch(makeNudgeDispatch(updated, bestUnit(this.unitsOf(key)), now, note, missed));
    return { plan: this.whole(updated, now), dispatch };
  }
  recordLanding(key: string, landing: Landing, now: string, pr?: string): Plan {
    const old = this.need(key);
    const merged = landed(old.landing, landing, now, pr);
    ruleNamed(merged, old.repo, this.rules(old.repo));
    const updated: StoredPlan = {
      ...old,
      landing: merged,
      moved: now,
      events: appendEvent(old.events, { at: now, kind: 'landing', text: landingText(merged) }),
    };
    this.savePlan(updated);
    this.applyRule(key, now);
    return this.whole(this.need(key), now);
  }
  dispatches(filter: DispatchesFilter): Dispatch[] {
    const where: string[] = [];
    const bindings: string[] = [];
    if (filter.status) {
      where.push(`status IN (${filter.status.map(() => '?').join(', ')})`);
      bindings.push(...filter.status);
    }
    if (filter.plan) {
      where.push('plan = ?');
      bindings.push(filter.plan);
    }
    const all = this.records<Dispatch>(
      `SELECT record FROM dispatch${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, rowid`,
      ...bindings,
    );
    return all.filter((d) => (!filter.session || d.session === filter.session) && (!filter.repo || d.repo === filter.repo));
  }
  claimDispatch(id: string, by: string, now: string, session?: string): Dispatch {
    const dispatch = this.needDispatch(id);
    if (dispatch.status !== 'pending') throw new Refused(`dispatch ${id} is ${dispatch.status}`);
    if (session !== undefined && !dispatchFor(dispatch, session, dispatch.unit ? this.findUnit(dispatch.unit) : undefined))
      throw new Refused(`dispatch ${id} is for another session`);
    const [claimed, ...earlier] = handled(dispatch, { status: 'claimed', claimed_at: now, claimed_by: by }, this.dispatchesOf(dispatch.plan));
    for (const each of [claimed!, ...earlier]) this.saveDispatch(each);
    const plan = this.findPlan(dispatch.plan);
    if (plan) {
      this.recordEvent(plan, { at: now, kind: 'pickup', text: `Picked up by ${by}: ${dispatch.summary}`.slice(0, 300), actor: by });
    }
    return claimed!;
  }
  closeDispatch(id: string, status: 'done' | 'cancelled', now: string): Dispatch {
    const dispatch = this.needDispatch(id);
    if (dispatch.status === 'done' || (dispatch.status === 'cancelled' && !dispatch.lost)) throw new Refused(`dispatch ${id} is ${dispatch.status}`);
    const [closed, ...earlier] = handled(dispatch, { status, done_at: now }, this.dispatchesOf(dispatch.plan));
    for (const each of [closed!, ...earlier]) this.saveDispatch(each);
    return closed!;
  }
  plans(view: View, now: string): PlansAnswer {
    const by = <T>(records: T[], planOf: (record: T) => string) => {
      const map = new Map<string, T[]>();
      for (const record of records) map.set(planOf(record), [...(map.get(planOf(record)) ?? []), record]);
      return map;
    };
    // A finished or dropped plan reads the same whatever was asked and answered on it, so only its open asks are read.
    const live = "plan IN (SELECT key FROM plan WHERE stage NOT IN ('done', 'archived', 'dropped'))";
    const asksBy = by(this.records<Ask>(`SELECT record FROM ask WHERE status = 'open' OR ${live} ORDER BY rowid`), (ask) => ask.on.plan);
    const unitsBy = by(this.records<Unit>('SELECT record FROM unit ORDER BY rowid'), (unit) => unit.plan);
    const dispatchesBy = by(
      this.records<Dispatch>(`SELECT record FROM dispatch WHERE status IN ('pending', 'claimed') OR ${live} ORDER BY created_at, rowid`),
      (dispatch) => dispatch.plan,
    );
    const rows = this.plansWhere('SELECT record FROM plan').map((plan): PlanRow => {
      const asks = asksBy.get(plan.key) ?? [];
      const open = asks.filter((ask) => ask.status === 'open');
      const units = unitsBy.get(plan.key) ?? [];
      const dispatches = dispatchesBy.get(plan.key) ?? [];
      return {
        ...readPlan(plan, { asks, units, dispatches }, now),
        asks_open: open.length,
        minutes_waiting: open.reduce((sum, ask) => sum + ask.minutes, 0),
        attachments_count: plan.attachments.length + (plan.doc ? 1 : 0) + open.reduce((sum, ask) => sum + ask.attachments.length, 0),
        pending_dispatches: dispatches.filter((d) => d.status === 'pending').length,
        in_motion_dispatches: dispatches.filter((d) => d.status === 'claimed').length,
        last_unit: unitSummary(bestUnit(units)),
      };
    });
    return arrange(rows, view, now);
  }
  owing(): (Unit & { repo: string })[] {
    const units = this.records<Unit>("SELECT record FROM unit WHERE json_extract(record, '$.owes') != '' ORDER BY rowid");
    return units.flatMap((unit) => {
      const plan = this.findPlan(unit.plan);
      return plan ? [{ ...unit, repo: plan.repo }] : [];
    });
  }
  repos(): string[] {
    return [...new Set(this.plansWhere('SELECT record FROM plan').map((plan) => plan.repo))].sort();
  }
  plan(key: string, now: string): PlanDetail | null {
    const plan = this.findPlan(key);
    if (!plan) return null;
    const allAsks = this.asksOf(key);
    const asks = allAsks.filter(closable).sort(byAsked);
    const recent_answers = allAsks
      .filter(decided)
      .sort((a, b) => (b.closed ?? '').localeCompare(a.closed ?? ''))
      .slice(0, 10);
    return {
      plan: this.whole(plan, now),
      units: this.unitsOf(key),
      asks,
      recent_answers,
      dispatches: this.dispatchesOf(key).slice(-15),
      rules: this.rules(plan.repo),
    };
  }
  inbox(now?: string): InboxAnswer {
    const plans = new Map<string, StoredPlan>();
    const unitsCache = new Map<string, Unit[]>();
    const dispatchByAsk = new Map<string, Dispatch>();
    for (const dispatch of this.records<Dispatch>('SELECT record FROM dispatch ORDER BY created_at, rowid')) {
      if (dispatch.ask) dispatchByAsk.set(dispatch.ask, dispatch);
    }
    const named = (ask: Ask): InboxAsk => {
      const plan = plans.get(ask.on.plan) ?? this.need(ask.on.plan);
      plans.set(plan.key, plan);
      const units = unitsCache.get(plan.key) ?? this.unitsOf(plan.key);
      unitsCache.set(plan.key, units);
      const unit = ask.on.unit ? units.find((u) => u.key === ask.on.unit) : bestUnit(units);
      return {
        ...ask,
        plan_title: plan.title,
        repo: plan.repo,
        project: projectOf(plan),
        plan_priority: plan.priority,
        plan_due: plan.due,
        plan_stage: plan.stage,
        plan_doc: plan.doc,
        plan_landing: plan.landing,
        unit_session: sessionInfo(unit),
        dispatch: dispatchInfo(dispatchByAsk.get(ask.key)),
      };
    };
    const open = this.records<Ask>("SELECT record FROM ask WHERE status = 'open'").map(named);
    const decisions = open.filter((ask) => ask.type === 'decision').sort((a, b) => byUrgency(a, b, now));
    const places = new Map<string, InboxAsk[]>();
    for (const step of open.filter((ask) => ask.type === 'sitting').sort(byAsked)) {
      places.set(step.where, [...(places.get(step.where) ?? []), step]);
    }
    const cutoff = now ? Date.parse(now) - DAY : 0;
    const recent = this.records<Ask>("SELECT record FROM ask WHERE status IN ('answered', 'done', 'dropped')")
      .filter((ask) => decided(ask) && (!now || Date.parse(ask.closed ?? '') >= cutoff))
      .sort((a, b) => (b.closed ?? '').localeCompare(a.closed ?? ''))
      .slice(0, 12)
      .map(named);
    return {
      decisions,
      sittings: [...places].map(([where, steps]) => ({ where, minutes: steps.reduce((sum, step) => sum + step.minutes, 0), steps })),
      later: this.snoozed()
        .filter((ask) => !ask.parked)
        .sort(byUntil)
        .map(named),
      recent,
      open_count: open.length,
    };
  }
  asks(filter: AsksFilter): Ask[] {
    const where: string[] = [];
    const bindings: string[] = [];
    if (filter.status) {
      where.push(`status IN (${filter.status.map(() => '?').join(', ')})`);
      bindings.push(...filter.status);
    }
    if (filter.plan) {
      where.push('plan = ?');
      bindings.push(filter.plan);
    }
    return this.records<Ask>(`SELECT record FROM ask${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`, ...bindings)
      .filter(asksFilter(filter, (plan) => this.need(plan).repo))
      .sort(byAsked);
  }
  session(query: SessionQuery, now: string): SessionView {
    const repo_plans = this.plansWhere("SELECT record FROM plan WHERE stage IN ('proposal', 'planned', 'building')")
      .filter((p) => p.repo === query.repo)
      .sort((a, b) => b.moved.localeCompare(a.moved))
      .slice(0, 8)
      .map((p) => ({ key: p.key, title: p.title, stage: p.stage }));
    // A session is matched only to a plan in the repo of the checkout it is in, whatever it held before or was pinned to.
    const here = (key: string) => this.findPlan(key)?.repo === query.repo;
    const pinned = query.plan && here(query.plan) ? query.plan : undefined;
    let unit: Unit | undefined = this.records<Unit>("SELECT record FROM unit WHERE json_extract(record, '$.session') = ? ORDER BY rowid", query.session).find(
      (each) => here(each.plan),
    );
    if (!unit && pinned) {
      unit = this.findUnit(`${pinned}/session`) ?? bestUnit(this.unitsOf(pinned));
    }
    if (!unit) unit = this.findUnit(sessionUnitKey(query.repo, query.branch));
    if (!unit) {
      unit = this.records<Unit>("SELECT record FROM unit WHERE json_extract(record, '$.branch') = ? ORDER BY rowid", query.branch).find(
        (each) => this.findPlan(each.plan)?.repo === query.repo,
      );
    }
    const plan = unit ? this.findPlan(unit.plan) : pinned ? this.findPlan(pinned) : undefined;
    const rules = this.rules(query.repo);
    if (!plan) return { unit: null, plan: null, open: [], settled: [], dispatches: [], repo_plans, rules };
    const since = query.since ?? unit?.last_at ?? '';
    const mine = this.asksOf(plan.key)
      .filter((ask) => !unit || !ask.on.unit || ask.on.unit === unit.key)
      .sort(byAsked);
    const dispatches = this.dispatchesOf(plan.key).filter((d) => d.status === 'pending' && dispatchFor(d, query.session, unit));
    return {
      unit: unit ?? null,
      plan: this.whole(plan, now),
      open: mine.filter((ask) => ask.status === 'open'),
      settled: since ? mine.filter((ask) => ask.closed !== undefined && ask.closed > since) : [],
      dispatches,
      repo_plans,
      rules,
    };
  }
  rules(repo?: string): Rule[] {
    return repo === undefined
      ? this.records<Rule>('SELECT record FROM rule ORDER BY rowid')
      : this.records<Rule>('SELECT record FROM rule WHERE repo = ? ORDER BY rowid', repo);
  }
  dropRule(key: string, now: string): Rule {
    const rule = this.records<Rule>('SELECT record FROM rule WHERE key = ?', key)[0];
    if (!rule) throw new Refused(`no rule ${key}`, true);
    this.sql.exec('DELETE FROM rule WHERE key = ?', key);
    const ask = this.findAsk(rule.ask);
    const plan = ask && this.findPlan(ask.on.plan);
    if (plan) this.recordEvent(plan, { at: now, kind: 'rule', text: `Deleted rule ${key}`.slice(0, 300) });
    return rule;
  }
  putSubscription(input: PushSubscriptionInput): void {
    const parsed = PushSubscriptionInput.parse(input);
    this.sql.exec(
      'INSERT INTO push_subscriptions (endpoint, record) VALUES (?, ?) ON CONFLICT (endpoint) DO UPDATE SET record = excluded.record',
      parsed.endpoint,
      JSON.stringify(parsed),
    );
  }
  dropSubscription(endpoint: string): void {
    this.sql.exec('DELETE FROM push_subscriptions WHERE endpoint = ?', endpoint);
  }
  subscriptions(): PushSubscriptionInput[] {
    return this.records<PushSubscriptionInput>('SELECT record FROM push_subscriptions ORDER BY rowid');
  }
  sweep(now: string): string[] {
    const swept = this.plansWhere("SELECT record FROM plan WHERE stage = 'idea'").filter((plan) => stale(plan, now));
    for (const plan of swept) {
      this.stage(plan, 'dropped', now, 'Dropped after 30 days untouched');
      this.settleDispatches(plan.key, now);
    }
    return swept.map((plan) => plan.key);
  }
}
