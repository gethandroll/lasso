import type { Cause, Said, State } from '../../../src/shared/records';
import type { PlanLine } from '../../../src/shared/views';
import type { TagTone } from '../ui/index';

/** The words a plan is told in, the same on Now, in search and on its page. */

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** The first two names, and how many more there are. */
export const names = (list: string[]) => (list.length > 3 ? `${list.slice(0, 2).join(', ')} and ${list.length - 2} more` : list.join(', '));

/** How long since `iso`: "14 h". */
export function age(iso: string, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return 'a moment';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 60 * 48) return `${Math.floor(minutes / 60)} h`;
  const days = Math.floor(minutes / (60 * 24));
  return days < 60 ? plural(days, 'day') : plural(Math.floor(days / 30), 'month');
}
export const ago = (iso: string, now?: number) => `${age(iso, now)} ago`;

/** A day as written (YYYY-MM-DD), in words, and whether it is over. */
export function dayWords(day: string, now = new Date()) {
  const at = (add: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + add).toLocaleDateString('en-CA');
  const name = new Date(`${day}T12:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  if (day < at(0)) return `was due ${name}`;
  if (day === at(0)) return `today, ${name}`;
  return day === at(1) ? `by tomorrow, ${name}` : `by ${name}`;
}

const TONES: Record<State, TagTone> = { stuck: 'clay', 'waits on you': 'sun', moving: 'leaf', quiet: 'plain', next: 'plum', idle: 'plain', finished: 'ink' };
export const RAILS: Record<State, 'clay' | 'sun' | 'leaf' | 'soft' | 'plum' | 'ink'> = {
  stuck: 'clay',
  'waits on you': 'sun',
  moving: 'leaf',
  quiet: 'soft',
  next: 'plum',
  idle: 'soft',
  finished: 'ink',
};
/** A plan's state as a word and its colour. An idle plan says why it is: an idea, parked or dropped. */
export const stateTag = (plan: Pick<PlanLine, 'state' | 'stage'>): { tone: TagTone; word: string } => ({
  tone: TONES[plan.state],
  word: plan.state === 'idle' ? plan.stage : plan.state,
});

export const causeWords = (cause: Cause): string => {
  if (cause.kind === 'unheard') return `You said “${cause.text}”, and no agent has picked it up.`;
  if (cause.kind === 'silent') return 'Nobody has written on it, and nobody answered when Lasso asked.';
  return cause.text!;
};

/** What is known of an answer: that an agent took it up, never that it worked. */
export const saidWords = (said: Said) => `You said “${said.text}”. ${said.taken_at ? `An agent took it up ${ago(said.taken_at)}.` : 'No agent has it yet.'}`;

/** What Lasso itself can say of a plan whose agents have written no `now`. */
export function unsaid(plan: Pick<PlanLine, 'state' | 'stage' | 'silent'>): string {
  if (plan.silent) return 'Lasso closed it: its session wrote nothing for a day. No agent said that it was done.';
  if (plan.stage === 'idea') return 'An idea nobody has taken up.';
  if (plan.stage === 'parked') return 'You set it aside.';
  if (plan.stage === 'dropped') return 'Dropped.';
  if (plan.state === 'next') return plan.stage === 'planned' ? 'Planned, not started.' : 'A proposal, not agreed yet.';
  if (plan.state === 'finished') return 'Finished. No agent has said what came of it.';
  return 'No agent has said where it stands.';
}

/** The one sentence on where a plan stands: why it is stuck, else what the owner said that is newer than its `now`, else its `now`. */
export function stands(plan: Pick<PlanLine, 'state' | 'stage' | 'silent' | 'cause' | 'said' | 'now'>): string {
  if (plan.cause) return causeWords(plan.cause);
  if (plan.said && plan.state !== 'finished' && plan.state !== 'idle') return saidWords(plan.said);
  return plan.now ?? unsaid(plan);
}
