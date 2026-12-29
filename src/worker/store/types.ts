import type { z } from 'zod';
import type {
  Ask,
  AskInput,
  AskStatus,
  Dispatch,
  Landing,
  ParkInput,
  Plan,
  PlanEdit,
  PushSubscriptionInput,
  SessionQuery,
  SessionView,
  Stage,
  Unit,
  UnitPut,
} from '../../shared/records';
import type { Caller } from '../../shared/caller';
import type { Rule } from '../../shared/standing';
import type { AsksFilter, DispatchesFilter, InboxAnswer, PlanDetail, PlansAnswer, Reopened, View } from '../../shared/views';

/** Thrown for a write the records' rules refuse; a handler answers it 400 (or 404 for `missing`). */
export class Refused extends Error {
  constructor(
    message: string,
    readonly missing = false,
  ) {
    super(message);
  }
}

/** Input to `answerAsk`: an option index, a custom reply note ("Say something else"), or both. */
export type AnswerPayload = { answer?: number; note?: string };

/** The one store of work in motion. Inputs are already parsed by the schemas; every time is an ISO string. */
export interface Store {
  /**
   * Creates or edits. An edit that sends another `stage` moves the plan there as `moveStage` does, settling its
   * dispatches: refused to `parked`, and for a parked plan. One that leaves `stage` out, or sends the stored one, or
   * sends `building` with `session_made` as a session's hook does, moves nothing. `by` names who put it, for the move's event.
   */
  putPlan(input: PlanEdit, now: string, by?: Caller['kind']): Plan;
  /** A one-line idea from the owner: a plan at stage `idea`, optionally immediately kicked off to `proposal`. */
  addIdea(repo: string, title: string, now: string, kickoff?: boolean): Plan;
  putUnit(input: UnitPut, now: string): Unit;
  /**
   * Creates, or edits an ask that is not yet closed; a snoozed ask put again is open. Refused when what it hangs on
   * does not exist, or when another open or snoozed ask lands the same pull request. (Undoing an answer is never
   * refused, so it can bring a second one back.) `opened` is true when the ask was not open before: that is when the owner
   * is told. `by` is who files it, kept as `filed_by`; an edit keeps who made the edit.
   */
  fileAsk(input: AskInput, now: string, by?: Caller['kind']): { ask: Ask; opened: boolean };
  /**
   * The owner picks option `answer` and/or writes a custom `note`. Creates a pending dispatch for pickup. An option with
   * `standing` also sets that rule for the plan's repo, or renews the same rule set before.
   */
  answerAsk(key: string, payload: number | AnswerPayload, now: string): Ask;
  /**
   * Reopens a recently answered ask (Undo): cancels its dispatch, pending or already picked up, and moves the plan back
   * to the stage before the answer when the answer moved it and nothing has moved it since. A standing rule the answer
   * set is deleted with it. `taken_at` says when an agent had taken the answer up: Lasso cannot stop that agent.
   */
  reopenAsk(key: string, now: string): Reopened;
  /**
   * `open` or `snoozed`, for an ask not yet closed; `done` closes a sitting step. `snoozed` needs `until`, an ISO time
   * after `now`, and is refused without one; any other status clears it.
   */
  setAskStatus(key: string, status: Extract<AskStatus, 'open' | 'snoozed' | 'done'>, now: string, until?: string): Ask;
  /** Opens every snoozed ask whose `until` is not after `now`, and every snoozed ask with no `until`; answers them. */
  wake(now: string): Ask[];
  /** Marks `done` every unit with a session that is `idle` or `working` and 24 hours quiet, closes the dispatches `dispatchSettles` says are handled or stale, and asks the coordinator of a plan silent for two days how it stands (`nudgeAt`). Answers whether anything changed. */
  settle(now: string): boolean;
  /** The dated tasks the owner is to be told of now (`remindAt`), each with its day, marked so that they are told once for each date. */
  remind(now: string): { ask: Ask; day: string }[];
  /**
   * When the object's alarm should next run: the earliest of the next `until`, quiet session time, stale idea sweep, task to remind of, or silent plan to ask after,
   * `now` while a snoozed ask has no `until`, and undefined when there is none.
   */
  nextAlarm(now: string): string | undefined;
  /** An agent closes its own ask at source: the thing it asked about happened, or no longer matters. */
  closeAsk(key: string, status: Extract<AskStatus, 'done' | 'dropped'>, reason: string, now: string): Ask;
  /** Moves a plan to any stage but `parked`; refused for a parked plan, which moves only by `unparkPlan`. */
  moveStage(key: string, stage: Stage, now: string): Plan;
  /**
   * Parks a plan at idea, proposal, planned or building, or parks a parked one again with a new reason or return.
   * Its open and snoozed asks are snoozed with it. With `until`, a sitting step is filed snoozed until then, so the plan
   * waits on the owner on that date.
   */
  parkPlan(key: string, input: z.output<typeof ParkInput>, now: string): Plan;
  /** Puts a parked plan back at the stage it was parked from, brings its asks back, and closes its return step. */
  unparkPlan(key: string, now: string): Plan;
  /** Refused for a parked plan. Advances a plan to `target` stage and enqueues a `kickoff` dispatch so an agent matures it without chat. */
  kickoffPlan(key: string, target: Stage, now: string, note?: string): { plan: Plan; dispatch: Dispatch };
  /** Enqueues a `nudge` dispatch on a stuck or quiet plan to resume it, handing on any answer nobody picked up. */
  nudgePlan(key: string, now: string, note?: string): { plan: Plan; dispatch: Dispatch };
  /** Updates a plan's landing state (branch / PR / preview / main) and records a timeline event. */
  recordLanding(key: string, landing: Landing, now: string, pr?: string): Plan;
  /** Lists dispatches matching the filter, oldest first. */
  dispatches(filter: DispatchesFilter): Dispatch[];
  /**
   * Marks a pending dispatch as claimed by a channel or session; the plan moves for a day from then.
   * With `session`, refused when the dispatch is not that session's to take (`dispatchFor`).
   */
  claimDispatch(id: string, by: string, now: string, session?: string): Dispatch;
  /** Closes a pending or claimed dispatch: `done` when its work is done, `cancelled` when it no longer needs doing. */
  closeDispatch(id: string, status: 'done' | 'cancelled', now: string): Dispatch;
  plans(view: View, now: string): PlansAnswer;
  repos(): string[];
  plan(key: string, now: string): PlanDetail | null;
  inbox(now?: string): InboxAnswer;
  asks(filter: AsksFilter): Ask[];
  /** Every unit whose `owes` is set, oldest first, with the repo of its plan: what agents still owe. */
  owing(): (Unit & { repo: string })[];
  /** What a session is told about itself (SessionView). Never an error: empty when the session has no unit. */
  session(query: SessionQuery, now: string): SessionView;
  /** The standing rules, of one repo or all, oldest first. */
  rules(repo?: string): Rule[];
  /** Deletes a standing rule: how the owner ends one. Refused for an unknown key. */
  dropRule(key: string, now: string): Rule;
  /** Keeps a browser's push subscription; one per endpoint. */
  putSubscription(input: PushSubscriptionInput): void;
  dropSubscription(endpoint: string): void;
  subscriptions(): PushSubscriptionInput[];
  /** Drops every idea untouched for 30 days; returns their keys. */
  sweep(now: string): string[];
}
