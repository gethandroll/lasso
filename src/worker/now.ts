import { STAGES, type Ask } from '../shared/records';
import { NO_PROJECT } from '../shared/projects';
import { optionDetail, optionLabel } from '../shared/standing';
import { View, type AskLine, type InboxAsk, type NowAnswer, type PlanLine, type PlanRow, type SearchAnswer } from '../shared/views';
import { DAY, dueOf, ruleMoveText } from './store/rules';
import type { Store } from './store/types';

/** The most plans one search answers; the rest are counted. */
export const SEARCH_CAP = 30;

/** When a finished plan was finished: its last move to done, since a later landing or document also moves `moved`. */
const finishedAt = (plan: PlanRow) =>
  [...plan.events].reverse().find((event) => /(?:Moved to|->|Created at|Kicked off) done\b/.test(event.text))?.at ?? plan.moved;

/** Whether the plan's last move is the one Lasso makes when its sessions stop writing. */
const fellSilent = (plan: PlanRow) =>
  plan.stage === 'done' && [...plan.events].reverse().find((event) => event.kind === 'stage')?.text === ruleMoveText('done', true);

function line(plan: PlanRow): PlanLine {
  const { key, title, project, repo, stage, state, now, now_at, cause, said, last_at } = plan;
  return {
    key,
    title,
    project,
    repo,
    stage,
    state,
    now,
    now_at,
    cause,
    said,
    last_at,
    ...(state === 'finished' ? { finished_at: finishedAt(plan) } : {}),
    ...(fellSilent(plan) ? { silent: true } : {}),
  };
}

/** What a decision's recommended option leads to, in one line: its own detail, or else the first sentence of the summary. */
function pickOf(ask: InboxAsk): AskLine['pick'] {
  const option = ask.recommended === undefined ? undefined : ask.options[ask.recommended];
  if (!option) return undefined;
  const leads = optionDetail(option, ask.repo) ?? ask.summary?.trim().split(/(?<=[.!?])\s/)[0];
  return { label: optionLabel(option), ...(leads ? { leads } : {}) };
}

function askLine(ask: InboxAsk, due: Ask['due'], rest: Partial<AskLine> = {}): AskLine {
  const { key, question, minutes, risk, where, surface, plan_title, project } = ask;
  return { key, question, minutes, risk, where, surface, due, plan: ask.on.plan, plan_title, project, ...rest };
}

const every = (store: Store, now: string): PlanRow[] =>
  store.plans(View.parse({ group: 'none', sort: 'last moved', filters: { stage: [...STAGES] } }), now).groups.flatMap((group) => group.plans);
const newest = (a: PlanLine, b: PlanLine) => b.last_at.localeCompare(a.last_at);

/** The Now screen, across projects. A plan stands still for a decision only when it waits, and for a decision, not a task. */
export function nowAnswer(store: Store, now: string): NowAnswer {
  const rows = every(store, now);
  const lines = rows.map(line);
  const at = (state: PlanLine['state']) => lines.filter((plan) => plan.state === state);
  const inbox = store.inbox(now);
  const still = new Set(rows.filter((plan) => plan.state === 'waits on you' && plan.stage !== 'idea' && plan.stage !== 'parked').map((plan) => plan.key));
  const decisions = inbox.decisions.map((ask) => askLine(ask, undefined, { pick: pickOf(ask), holds: still.has(ask.on.plan) }));
  const tasks = inbox.sittings.flatMap((sitting) => sitting.steps).map((ask) => askLine(ask, dueOf(ask, ask.plan_due)));
  return {
    stuck: at('stuck').sort((a, b) => a.cause!.since.localeCompare(b.cause!.since)),
    waiting: at('waits on you').sort(newest),
    moving: at('moving').sort(newest),
    quiet: at('quiet').sort(newest),
    finished: at('finished')
      .filter((plan) => plan.stage === 'done' && Date.parse(now) - Date.parse(plan.finished_at!) < 2 * DAY)
      .sort((a, b) => b.finished_at!.localeCompare(a.finished_at!)),
    // By priority, then by the rank an agent gave: the order they are to be started in.
    next: store
      .plans(View.parse({ group: 'none', sort: 'priority', filters: { state: ['next'] } }), now)
      .groups.flatMap((group) => group.plans)
      .map(line),
    // What holds work up comes first; within each, the order of the inbox.
    decisions: [...decisions.filter((ask) => ask.holds), ...decisions.filter((ask) => !ask.holds)],
    tasks: tasks.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999')),
  };
}

/** Every plan, whatever its stage, that has each word of `text` in its name, project, repository, state, stage or sentences. */
export function searchPlans(store: Store, text: string, now: string): SearchAnswer {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { plans: [], total: 0 };
  const has = (parts: (string | undefined)[]) => {
    const hay = parts.filter(Boolean).join('\n').toLowerCase();
    return words.every((word) => hay.includes(word));
  };
  const found = every(store, now).filter((plan) =>
    has([plan.title, plan.key, plan.project ?? NO_PROJECT, plan.state, plan.stage, plan.now, plan.summary, plan.outcome]),
  );
  const named = found.filter((plan) => has([plan.title]));
  const plans = [named, found.filter((plan) => !named.includes(plan))].flatMap((list) => list.map(line).sort(newest));
  return { plans: plans.slice(0, SEARCH_CAP), total: plans.length };
}
