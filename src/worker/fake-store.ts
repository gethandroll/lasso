import {
  AskInput,
  PlanEdit,
  PushSubscriptionInput,
  UnitPut,
  sessionUnitKey,
  type Ask,
  type Dispatch,
  type Landing,
  type ParkInput,
  type Plan,
  type StoredPlan,
  type PlanEvent,
  type SessionQuery,
  type SessionView,
  type Stage,
  type Unit,
} from '../shared/records';
import type { z } from 'zod';
import type { Caller } from '../shared/caller';
import { nudgeAt, readPlan, unheard, type Facts } from './store/state';
import type { Rule } from '../shared/standing';
import { projectOf } from '../shared/projects';
import type { AsksFilter, DispatchesFilter, InboxAnswer, InboxAsk, PlanDetail, PlanRow, PlansAnswer, Reopened, View } from '../shared/views';
import {
  DAY,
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
  dispatchFor,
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
} from './store/rules';
import { Refused, type AnswerPayload, type Store } from './store/types';

/** The store in memory: what the routes, the MCP tools and the screens are built and tested against. */
export class FakeStore implements Store {
  private readonly planMap = new Map<string, StoredPlan>();
  private readonly unitMap = new Map<string, Unit>();
  private readonly askMap = new Map<string, Ask>();
  private readonly dispatchMap = new Map<string, Dispatch>();
  private readonly subscriptionMap = new Map<string, PushSubscriptionInput>();
  private readonly ruleMap = new Map<string, Rule>();

  private asksOf(plan: string) {
    return [...this.askMap.values()].filter((ask) => ask.on.plan === plan);
  }
  private unitsOf(plan: string) {
    return [...this.unitMap.values()].filter((unit) => unit.plan === plan);
  }
  private dispatchesOf(plan: string) {
    return [...this.dispatchMap.values()].filter((dispatch) => dispatch.plan === plan).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }
  private factsOf(plan: StoredPlan): Facts {
    return { plan, asks: this.asksOf(plan.key), units: this.unitsOf(plan.key), dispatches: this.dispatchesOf(plan.key) };
  }
  private whole(plan: StoredPlan, now: string): Plan {
    return readPlan(plan, this.factsOf(plan), now);
  }

  private saveDispatch(dispatch: Dispatch) {
    this.dispatchMap.set(dispatch.id, dispatch);
    return dispatch;
  }
  private need(key: string) {
    const plan = this.planMap.get(key);
    if (!plan) throw new Refused(`no plan ${key}`, true);
    return plan;
  }
  private needAsk(key: string) {
    const ask = this.askMap.get(key);
    if (!ask) throw new Refused(`no ask ${key}`, true);
    return ask;
  }
  private needDispatch(id: string) {
    const dispatch = this.dispatchMap.get(id);
    if (!dispatch) throw new Refused(`no dispatch ${id}`, true);
    return dispatch;
  }
  private recordEvent(plan: StoredPlan, event: PlanEvent): StoredPlan {
    const next = { ...plan, events: appendEvent(plan.events, event) };
    this.planMap.set(plan.key, next);
    return next;
  }

  /** Moves the plan by the session rule, when it says to. */
  private applyRule(key: string, now: string, silent = false) {
    const plan = this.need(key);
    const stage = sessionStage(plan, this.unitsOf(key), this.asksOf(key), this.dispatchesOf(key));
    if (stage) {
      const next = {
        ...plan,
        stage,
        moved: now,
        events: appendEvent(plan.events, { at: now, kind: 'stage', text: ruleMoveText(stage, silent) }),
      };
      this.planMap.set(key, next);
    }
    this.settleDispatches(key, now);
  }
  /** Closes the plan's open dispatches that `dispatchSettles` says are handled or moot; true when it closed any. */
  private settleDispatches(key: string, now: string): boolean {
    const plan = this.need(key);
    let closed = false;
    for (const dispatch of this.dispatchesOf(key)) {
      const status = dispatchSettles(dispatch, plan, dispatch.unit ? this.unitMap.get(dispatch.unit) : undefined, now);
      if (!status) continue;
      this.dispatchMap.set(dispatch.id, settledBy(dispatch, status, now));
      closed = true;
    }
    return closed;
  }

  putPlan(input: PlanEdit, now: string, by?: Caller['kind']): Plan {
    const old = this.planMap.get(input.key);
    const plan = editedPlan(old, input, now, by);
    if (input.landing) ruleNamed(plan.landing, plan.repo, this.rules(plan.repo));
    this.planMap.set(plan.key, plan);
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
    const old = this.unitMap.get(parsed.key);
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
    this.unitMap.set(unit.key, unit);
    this.applyRule(parsed.plan, now);
    return unit;
  }
  fileAsk(input: AskInput, now: string, by?: Caller['kind']): { ask: Ask; opened: boolean } {
    const parsed = AskInput.parse(input);
    const plan = this.need(parsed.on.plan);
    if (parsed.on.wave && !plan.waves.some((wave) => wave.name === parsed.on.wave)) throw new Refused(`plan ${plan.key} has no wave ${parsed.on.wave}`);
    if (parsed.on.unit && this.unitMap.get(parsed.on.unit)?.plan !== plan.key) throw new Refused(`plan ${plan.key} has no unit ${parsed.on.unit}`);
    const old = this.askMap.get(parsed.key);
    refilable(old);
    landsOnce(parsed, old, this.asks({ status: ['open', 'snoozed'] }));
    const ask: Ask = {
      ...parsed,
      ...(by ? { filed_by: by } : {}),
      ...(old?.reminded ? { reminded: old.reminded } : {}),
      status: 'open',
      asked: old?.asked ?? now,
    };
    this.askMap.set(ask.key, ask);
    // If a proposal/plan ask carries a markdown attachment, promote it as the plan's living doc too.
    const md = parsed.attachments.find((file) => file.type === 'text/markdown');
    if ((parsed.kind === 'proposal' || parsed.kind === 'plan') && md) {
      const updatedPlan = this.need(plan.key);
      this.planMap.set(plan.key, {
        ...updatedPlan,
        doc: { key: md.key, url: md.url, path: updatedPlan.doc?.path, updated: now, stage: updatedPlan.stage },
        events: appendEvent(updatedPlan.events, { at: now, kind: 'doc', text: `Attached ${md.name}` }),
      });
    }
    return { ask, opened: old?.status !== 'open' };
  }
  answerAsk(key: string, raw: number | AnswerPayload, now: string): Ask {
    const ask = this.needAsk(key);
    if (ask.status !== 'open' && ask.status !== 'snoozed') throw new Refused(`ask ${key} is ${ask.status}`);
    if (ask.type !== 'decision') throw new Refused(`ask ${key} is not a decision`);
    const { answer, note } = normalizeAnswer(raw);
    const trimmedNote = note?.trim() || undefined;
    if (answer === undefined && !trimmedNote) throw new Refused('choose an option or write a note');
    const option = answer !== undefined ? ask.options[answer] : undefined;
    if (answer !== undefined && !option) throw new Refused(`ask ${key} has no option ${answer}`);
    const plan = this.need(ask.on.plan);
    const nextStage = option ? stageAfter(plan.stage, ask.kind, option) : null;
    const set = option?.standing ? ruleSet(this.rules(plan.repo), plan.repo, option.standing, key, now) : undefined;
    if (set?.added) this.ruleMap.set(set.rule.key, set.rule);
    const answered: Ask = {
      ...ask,
      status: 'answered',
      ...(answer !== undefined ? { answer } : {}),
      ...(trimmedNote ? { note: trimmedNote } : {}),
      ...(nextStage ? { previous_stage: plan.stage } : {}),
      closed: now,
    };
    delete answered.until;
    this.askMap.set(key, answered);
    const updatedPlan: StoredPlan = {
      ...plan,
      ...(nextStage ? { stage: nextStage, moved: now } : {}),
      events: answerEvents(plan.events, ask, option, trimmedNote, nextStage, set, now),
    };
    this.planMap.set(plan.key, updatedPlan);
    const targetUnit = ask.on.unit ? this.unitMap.get(ask.on.unit) : bestUnit(this.unitsOf(plan.key));
    const dispatch = makeAnswerDispatch(updatedPlan, answered, targetUnit, nextStage, now, set?.rule);
    this.dispatchMap.set(dispatch.id, dispatch);
    return answered;
  }
  reopenAsk(key: string, now: string): Reopened {
    const ask = this.needAsk(key);
    if (ask.status !== 'answered') throw new Refused(`ask ${key} is ${ask.status}, not answered`);
    const { answer: _a, note: _n, closed: _c, previous_stage, ...rest } = ask;
    const reopened: Ask = { ...rest, status: 'open' };
    this.askMap.set(key, reopened);
    const dispatches = this.dispatchesOf(ask.on.plan);
    const own = dispatches.findLast((dispatch) => dispatch.ask === key);
    const taken_at = own?.claimed_at ?? (own?.status === 'done' ? own.done_at : undefined);
    for (const dispatch of endsWith(key, dispatches, true)) this.saveDispatch(handled(dispatch, { status: 'cancelled', done_at: now }, [])[0]!);
    for (const rule of [...this.ruleMap.values()].filter((each) => each.ask === key)) this.dropRule(rule.key, now);
    const plan = this.need(ask.on.plan);
    // The plan goes back only while it still sits where the answer put it: a later move is not undone.
    if (previous_stage && plan.stage === stageAnswered(ask)) {
      this.planMap.set(plan.key, {
        ...plan,
        stage: previous_stage,
        moved: now,
        events: appendEvent(plan.events, { at: now, kind: 'stage', text: `Undid answer; restored to ${previous_stage}` }),
      });
    }
    return { ask: reopened, ...(taken_at ? { taken_at } : {}) };
  }
  setAskStatus(key: string, status: 'open' | 'snoozed' | 'done', now: string, until?: string): Ask {
    const ask = this.needAsk(key);
    if (ask.status !== 'open' && ask.status !== 'snoozed') throw new Refused(`ask ${key} is ${ask.status}`);
    if (status === 'done' && ask.type !== 'sitting') throw new Refused('a decision is answered, not marked done');
    if (status === 'snoozed' && !(until !== undefined && Date.parse(until) > Date.parse(now)))
      throw new Refused('a snooze names a time after now to come back at');
    const { until: _was, parked: _parked, ...rest } = ask;
    const next: Ask = { ...rest, status, ...(status === 'snoozed' ? { until } : {}), ...(status === 'done' ? { closed: now } : {}) };
    this.askMap.set(key, next);
    if (status === 'done') {
      const plan = this.need(ask.on.plan);
      this.recordEvent(plan, { at: now, kind: 'answer', text: `Completed task: ${ask.question}`.slice(0, 300) });
    }
    return next;
  }
  wake(now: string): Ask[] {
    const woken = [...this.askMap.values()].filter((ask) => due(ask, now)).sort(byUntil);
    return woken.map((ask) => {
      const { until: _was, ...rest } = ask;
      const open: Ask = { ...rest, status: 'open' };
      this.askMap.set(open.key, open);
      return open;
    });
  }
  settle(now: string): boolean {
    const quiet = [...this.unitMap.values()].filter((unit) => (quietAt(unit) ?? Infinity) <= Date.parse(now));
    for (const unit of quiet) this.unitMap.set(unit.key, { ...unit, state: 'done' });
    for (const plan of new Set(quiet.map((unit) => unit.plan))) this.applyRule(plan, now, true);
    const waiting = new Set([...this.dispatchMap.values()].filter((d) => d.status === 'pending' || d.status === 'claimed').map((d) => d.plan));
    const closed = [...waiting].filter((plan) => this.planMap.has(plan) && this.settleDispatches(plan, now));
    const silent = [...this.planMap.values()]
      .filter((plan) => plan.stage === 'building')
      .filter((plan) => (nudgeAt(this.factsOf(plan), now) ?? Infinity) <= Date.parse(now));
    for (const plan of silent) {
      const dispatch = makeSilenceDispatch(plan, now);
      this.dispatchMap.set(dispatch.id, dispatch);
      this.recordEvent(plan, { at: now, kind: 'kickoff', text: 'Lasso asked how it stands: nobody wrote for two days' });
    }
    return quiet.length > 0 || closed.length > 0 || silent.length > 0;
  }
  /** The open and snoozed tasks with a date, each with it. */
  private dated() {
    return [...this.askMap.values()].flatMap((ask) => {
      const day = ask.type === 'sitting' ? dueOf(ask, this.need(ask.on.plan).due) : undefined;
      return day === undefined ? [] : [{ ask, day }];
    });
  }
  remind(now: string): { ask: Ask; day: string }[] {
    const due = this.dated().filter(({ ask, day }) => (remindAt(ask, day, now) ?? Infinity) <= Date.parse(now));
    return due.map(({ ask, day }) => {
      const told: Ask = { ...ask, reminded: day };
      this.askMap.set(told.key, told);
      return { ask: told, day };
    });
  }
  nextAlarm(now: string): string | undefined {
    return earliest(
      [...this.askMap.values()],
      [...this.unitMap.values()],
      now,
      [...this.planMap.values()],
      [...this.dispatchMap.values()],
      [
        ...this.dated().map(({ ask, day }) => remindAt(ask, day, now)),
        ...[...this.planMap.values()].filter((plan) => plan.stage === 'building').map((plan) => nudgeAt(this.factsOf(plan), now)),
      ],
    );
  }
  closeAsk(key: string, status: 'done' | 'dropped', reason: string, now: string): Ask {
    const ask = this.needAsk(key);
    const next = closedAsk(ask, status, reason, now);
    this.askMap.set(key, next);
    if (ask.status === 'answered') {
      for (const dispatch of endsWith(key, this.dispatchesOf(ask.on.plan), false))
        this.saveDispatch(handled(dispatch, { status: dispatchClosed(status), done_at: now }, [])[0]!);
    }
    return next;
  }
  moveStage(key: string, stage: Stage, now: string): Plan {
    notToParked(stage);
    const old = this.need(key);
    notParked(old);
    const plan: StoredPlan = {
      ...old,
      stage,
      moved: now,
      events: appendEvent(old.events, { at: now, kind: 'stage', text: `Moved to ${stage}` }),
    };
    this.planMap.set(key, plan);
    for (const dispatch of restored(old, stage, this.dispatchesOf(key))) this.saveDispatch(dispatch);
    this.settleDispatches(key, now);
    return this.whole(plan, now);
  }
  /** Closes the plan's return step, if it has one still open or snoozed. */
  private closeStep(plan: StoredPlan, reason: string, now: string) {
    const step = plan.parked?.step ? this.askMap.get(plan.parked.step) : undefined;
    if (step && (step.status === 'open' || step.status === 'snoozed')) this.closeAsk(step.key, 'done', reason, now);
  }
  parkPlan(key: string, input: z.output<typeof ParkInput>, now: string): Plan {
    const old = this.need(key);
    const parked = parking(old, input, now);
    this.closeStep(old, 'Parked again', now);
    for (const ask of this.asksOf(key).filter((each) => each.status === 'open' || each.status === 'snoozed')) this.askMap.set(ask.key, parkAsk(ask));
    const step = parked.until ? returnStep(old, parked.until, now) : undefined;
    if (step) this.askMap.set(step.key, step);
    const back = parked.until ? `, back ${parked.until.slice(0, 10)}` : parked.when ? `, back ${parked.when}` : '';
    const plan: StoredPlan = {
      ...old,
      stage: 'parked',
      moved: now,
      parked: { ...parked, ...(step ? { step: step.key } : {}) },
      events: appendEvent(old.events, { at: now, kind: 'stage', text: `Parked${parked.reason ? `: ${parked.reason}` : ''}${back}`.slice(0, 300) }),
    };
    this.planMap.set(key, plan);
    return this.whole(plan, now);
  }
  unparkPlan(key: string, now: string): Plan {
    const old = this.need(key);
    if (old.stage !== 'parked' || !old.parked) throw new Refused(`plan ${key} is not parked`);
    this.closeStep(old, 'Unparked', now);
    for (const ask of this.asksOf(key).filter((each) => each.status === 'snoozed' && each.parked)) this.askMap.set(ask.key, unparkAsk(ask, now));
    const { parked, ...rest } = old;
    const plan: StoredPlan = {
      ...rest,
      stage: parked.from,
      moved: now,
      events: appendEvent(old.events, { at: now, kind: 'stage', text: `Unparked to ${parked.from}` }),
    };
    this.planMap.set(key, plan);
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
    this.planMap.set(key, updated);
    const dispatch = makeKickoffDispatch(updated, target, bestUnit(this.unitsOf(key)), now, note);
    this.dispatchMap.set(dispatch.id, dispatch);
    return { plan: this.whole(updated, now), dispatch };
  }
  nudgePlan(key: string, now: string, note?: string): { plan: Plan; dispatch: Dispatch } {
    const old = this.need(key);
    const missed = unheard(this.factsOf(old), now);
    const updated = this.recordEvent(old, { at: now, kind: 'kickoff', text: note ? `Nudged: ${note}`.slice(0, 300) : 'Nudged to resume' });
    const dispatch = makeNudgeDispatch(updated, bestUnit(this.unitsOf(key)), now, note, missed);
    this.dispatchMap.set(dispatch.id, dispatch);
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
    this.planMap.set(key, updated);
    this.applyRule(key, now);
    return this.whole(this.need(key), now);
  }
  dispatches(filter: DispatchesFilter): Dispatch[] {
    return [...this.dispatchMap.values()]
      .filter(
        (d) =>
          (!filter.status || filter.status.includes(d.status)) &&
          (!filter.plan || d.plan === filter.plan) &&
          (!filter.session || d.session === filter.session) &&
          (!filter.repo || d.repo === filter.repo),
      )
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }
  claimDispatch(id: string, by: string, now: string, session?: string): Dispatch {
    const dispatch = this.needDispatch(id);
    if (dispatch.status !== 'pending') throw new Refused(`dispatch ${id} is ${dispatch.status}`);
    if (session !== undefined && !dispatchFor(dispatch, session, dispatch.unit ? this.unitMap.get(dispatch.unit) : undefined))
      throw new Refused(`dispatch ${id} is for another session`);
    const [claimed, ...earlier] = handled(dispatch, { status: 'claimed', claimed_at: now, claimed_by: by }, this.dispatchesOf(dispatch.plan));
    for (const each of [claimed!, ...earlier]) this.saveDispatch(each);
    const plan = this.planMap.get(dispatch.plan);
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
    const rows = [...this.planMap.values()].map((plan): PlanRow => {
      const asks = this.asksOf(plan.key);
      const open = asks.filter((ask) => ask.status === 'open');
      const units = this.unitsOf(plan.key);
      const dispatches = this.dispatchesOf(plan.key);
      return {
        ...this.whole(plan, now),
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
    return [...this.unitMap.values()].flatMap((unit) => {
      const plan = this.planMap.get(unit.plan);
      return unit.owes && plan ? [{ ...unit, repo: plan.repo }] : [];
    });
  }
  repos(): string[] {
    return [...new Set([...this.planMap.values()].map((plan) => plan.repo))].sort();
  }
  plan(key: string, now: string): PlanDetail | null {
    const plan = this.planMap.get(key);
    if (!plan) return null;
    const allAsks = this.asksOf(key);
    const asks = allAsks.filter((ask) => ask.status === 'open' || ask.status === 'snoozed').sort(byAsked);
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
    const dispatchByAsk = new Map<string, Dispatch>();
    for (const dispatch of this.dispatchMap.values()) {
      if (dispatch.ask) dispatchByAsk.set(dispatch.ask, dispatch);
    }
    const enrich = (ask: Ask): InboxAsk => {
      const plan = this.need(ask.on.plan);
      const unit = ask.on.unit ? this.unitMap.get(ask.on.unit) : bestUnit(this.unitsOf(plan.key));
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
    const open = [...this.askMap.values()].filter((ask) => ask.status === 'open').map(enrich);
    const decisions = open.filter((ask) => ask.type === 'decision').sort((a, b) => byUrgency(a, b, now));
    const places = new Map<string, InboxAsk[]>();
    for (const step of open.filter((ask) => ask.type === 'sitting').sort(byAsked)) {
      places.set(step.where, [...(places.get(step.where) ?? []), step]);
    }
    const sittings = [...places].map(([where, steps]) => ({ where, minutes: steps.reduce((sum, step) => sum + step.minutes, 0), steps }));
    const later = [...this.askMap.values()]
      .filter((ask) => ask.status === 'snoozed' && !ask.parked)
      .sort(byUntil)
      .map(enrich);
    const cutoff = now ? Date.parse(now) - DAY : 0;
    const recent = [...this.askMap.values()]
      .filter((ask) => decided(ask) && (!now || Date.parse(ask.closed ?? '') >= cutoff))
      .sort((a, b) => (b.closed ?? '').localeCompare(a.closed ?? ''))
      .slice(0, 12)
      .map(enrich);
    return { decisions, sittings, later, recent, open_count: open.length };
  }
  asks(filter: AsksFilter): Ask[] {
    return [...this.askMap.values()].filter(asksFilter(filter, (plan) => this.need(plan).repo)).sort(byAsked);
  }
  session(query: SessionQuery, now: string): SessionView {
    const repo_plans = [...this.planMap.values()]
      .filter((p) => p.repo === query.repo && (p.stage === 'proposal' || p.stage === 'planned' || p.stage === 'building'))
      .sort((a, b) => b.moved.localeCompare(a.moved))
      .slice(0, 8)
      .map((p) => ({ key: p.key, title: p.title, stage: p.stage }));
    const here = (key: string) => this.planMap.get(key)?.repo === query.repo;
    const pinned = query.plan && here(query.plan) ? query.plan : undefined;
    let unit = [...this.unitMap.values()].find((each) => each.session === query.session && here(each.plan));
    if (!unit && pinned) {
      unit = this.unitMap.get(`${pinned}/session`) ?? bestUnit(this.unitsOf(pinned));
    }
    if (!unit) unit = this.unitMap.get(sessionUnitKey(query.repo, query.branch));
    if (!unit) {
      unit = [...this.unitMap.values()].find((each) => each.branch === query.branch && this.planMap.get(each.plan)?.repo === query.repo);
    }
    const plan = unit ? this.planMap.get(unit.plan) : pinned ? this.planMap.get(pinned) : undefined;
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
    return [...this.ruleMap.values()].filter((rule) => repo === undefined || rule.repo === repo);
  }
  dropRule(key: string, now: string): Rule {
    const rule = this.ruleMap.get(key);
    if (!rule) throw new Refused(`no rule ${key}`, true);
    this.ruleMap.delete(key);
    const ask = this.askMap.get(rule.ask);
    const plan = ask && this.planMap.get(ask.on.plan);
    if (plan) this.recordEvent(plan, { at: now, kind: 'rule', text: `Deleted rule ${key}`.slice(0, 300) });
    return rule;
  }
  putSubscription(input: PushSubscriptionInput): void {
    const parsed = PushSubscriptionInput.parse(input);
    this.subscriptionMap.set(parsed.endpoint, parsed);
  }
  dropSubscription(endpoint: string): void {
    this.subscriptionMap.delete(endpoint);
  }
  subscriptions(): PushSubscriptionInput[] {
    return [...this.subscriptionMap.values()];
  }
  sweep(now: string): string[] {
    const swept = [...this.planMap.values()].filter((plan) => stale(plan, now));
    for (const plan of swept) {
      this.planMap.set(plan.key, { ...plan, stage: 'dropped', moved: now });
      this.settleDispatches(plan.key, now);
    }
    return swept.map((plan) => plan.key);
  }
}
