import type { Ask } from '../../../src/shared/records';
import type { AskDispatchInfo } from '../../../src/shared/views';
import { href } from '../app';
import { client } from '../client';
import { say } from '../ui/toast';

/** What happens to an answer once the owner gave it, told the same in the Inbox, the review and on the plan. */

type Answered = Pick<Ask, 'key' | 'on'> & { plan_title: string };
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const toPlan = (ask: Answered) => ({ href: href.detail(ask.on.plan), label: 'See the plan' });
export const reason = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));

/** What is known of an answer sent on: whether an agent took it up. Whether it worked only the plan can say. */
export function pickup(dispatch: AskDispatchInfo | undefined): { tone: 'sky' | 'leaf' | 'plain'; text: string } {
  if (dispatch?.status === 'pending') return { tone: 'sky', text: 'No agent has it yet' };
  const at = dispatch?.claimed_at ?? (dispatch?.status === 'done' ? dispatch.done_at : undefined);
  if (at) return { tone: 'leaf', text: `An agent took it up at ${clock(at)}` };
  return { tone: 'plain', text: 'No agent took it up' };
}

/** Says where an answer went, with a link to the plan, and offers to take it back. The plan's own page says all of it. */
export function sayAnswered(ask: Answered, said: string, after: () => void) {
  say({
    told: href.detail(ask.on.plan),
    text: `You said “${said}”. It went to ${ask.plan_title}; no agent has it yet.`,
    link: toPlan(ask),
    undo: { label: 'Take back', run: () => void takeBack(ask, after) },
  });
}

/** Takes an answer back, and says what that did to work already running, or that it is not known. */
export async function takeBack(ask: Answered, after: () => void) {
  try {
    const { taken_at } = await client.reopen(ask.key);
    say({
      text: taken_at
        ? `Taken back, but an agent took it up at ${clock(taken_at)}. Lasso cannot stop that agent, and does not know whether its work stopped.`
        : 'Taken back. No agent had it yet, so no work was started on it.',
      link: toPlan(ask),
    });
  } catch (failure) {
    say({ text: `Could not take it back: ${reason(failure)}`, link: toPlan(ask) });
  }
  after();
}
