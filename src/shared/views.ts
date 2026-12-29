import { z } from 'zod';
import {
  LANDING_WHERES,
  PRIORITIES,
  STAGES,
  STATES,
  type Ask,
  type Dispatch,
  type Landing,
  type Plan,
  type PlanDoc,
  type Priority,
  type Stage,
  type Unit,
} from './records';
import { NO_PROJECT, PROJECTS } from './projects';
import type { Rule } from './standing';

export const GROUPS = ['status', 'stage', 'project', 'repo', 'priority', 'none'] as const;
export const SORTS = ['priority', 'last moved', 'date due', 'my minutes waiting', 'age', 'agent hours'] as const;

export const Filters = z.object({
  stage: z.array(z.enum(STAGES)).optional(),
  state: z.array(z.enum(STATES)).optional(),
  project: z.array(z.enum([...PROJECTS, NO_PROJECT])).optional(),
  /** Repos, as `<owner>/<name>` or the bare name. */
  repo: z.array(z.string()).optional(),
  priority: z.array(z.enum(PRIORITIES)).optional(),
  landing: z.array(z.enum(LANDING_WHERES)).optional(),
  has_date: z.boolean().optional(),
  over_estimate: z.boolean().optional(),
  untouched_days: z.number().optional(),
  due_within_days: z.number().optional(),
});
export const View = z.object({ group: z.enum(GROUPS).default('status'), sort: z.enum(SORTS).default('priority'), filters: Filters.default({}) });
export type View = z.output<typeof View>;

/** Compact summary of the most relevant unit on a plan row, so in-flight status is visible in a list. */
export type PlanUnitSummary = {
  title: string;
  session_title?: string;
  state: Unit['state'];
  activity?: string;
  last_line?: string;
  last_at: string;
};

/** A plan as a row: the plan, what it waits on, its active/latest unit, and its pending dispatches. */
export type PlanRow = Plan & {
  asks_open: number;
  minutes_waiting: number;
  attachments_count: number;
  pending_dispatches: number;
  in_motion_dispatches: number;
  last_unit?: PlanUnitSummary;
};
export type PlansAnswer = { groups: { name: string; plans: PlanRow[] }[]; repos: string[] };
/** `rules` are the standing rules of the plan's repo, which the owner can delete from its page. */
export type PlanDetail = { plan: Plan; units: Unit[]; asks: Ask[]; recent_answers: Ask[]; dispatches: Dispatch[]; rules: Rule[] };

/** Live session info attached to an Inbox ask so Review's "Open in" can jump straight into the asking session. */
export type AskSessionInfo = { id: string; host: 'cloud' | 'local'; title?: string; folder?: string };
/** Live delivery status of an answered ask's dispatch job. */
export type AskDispatchInfo = { id: string; status: Dispatch['status']; claimed_at?: string; claimed_by?: string; done_at?: string };

export type InboxAsk = Ask & {
  plan_title: string;
  repo: string;
  project?: string;
  plan_priority: Priority;
  plan_due?: string;
  plan_stage: Stage;
  plan_doc?: PlanDoc;
  plan_landing?: Landing;
  unit_session?: AskSessionInfo;
  dispatch?: AskDispatchInfo;
};
/**
 * `later` is what the owner set aside (snoozed, soonest first).
 * `recent` is asks answered in the last 24 hours, with live dispatch pickup status so the owner knows unblocked work is in motion.
 */
export type InboxAnswer = {
  decisions: InboxAsk[];
  sittings: { where: string; minutes: number; steps: InboxAsk[] }[];
  later: InboxAsk[];
  recent: InboxAsk[];
  open_count: number;
};
/** A plan as one line of a list: Now and search. */
export type PlanLine = Pick<Plan, 'key' | 'title' | 'project' | 'repo' | 'stage' | 'state' | 'now' | 'now_at' | 'cause' | 'said' | 'last_at'> & {
  /** When it was finished, for a finished plan. */
  finished_at?: string;
  /** Set when Lasso closed the plan because its sessions fell silent: nobody said that it was done. */
  silent?: true;
};
/** An open ask as Now shows it. `due` is the day a task must be done by: its own, or its plan's. */
export type AskLine = Pick<Ask, 'key' | 'question' | 'minutes' | 'risk' | 'where' | 'surface' | 'due'> & {
  plan: string;
  plan_title: string;
  project?: string;
  /** For a decision: the option the agent recommends and what it leads to, in one line. */
  pick?: { label: string; leads?: string };
  /** For a decision: whether its plan stands still until it is answered. */
  holds?: boolean;
};
/**
 * The Now screen, across projects: the page narrows it to one. Every live plan is in exactly one list. `stuck` is longest
 * first, `finished` holds two days so that the page can cut at its own midnight.
 */
export type NowAnswer = {
  stuck: PlanLine[];
  waiting: PlanLine[];
  moving: PlanLine[];
  quiet: PlanLine[];
  finished: PlanLine[];
  next: PlanLine[];
  decisions: AskLine[];
  tasks: AskLine[];
};
export type SearchAnswer = { plans: PlanLine[]; total: number };
/** A reopened ask, and when an agent had taken its answer up, if one had: Lasso cannot stop that agent. */
export type Reopened = { ask: Ask; taken_at?: string };
/** `closed_since`: only asks answered or closed at or after this time. */
export type AsksFilter = { status?: Ask['status'][]; plan?: string; repos?: string[]; closed_since?: string };
export type DispatchesFilter = { status?: Dispatch['status'][]; plan?: string; session?: string; repo?: string };
