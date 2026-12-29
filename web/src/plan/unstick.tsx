import type { PlanLine } from '../../../src/shared/views';
import { href } from '../app';
import { client } from '../client';
import { say, type Message } from '../ui/toast';
import { reason } from './answer';
import { plural } from './words';

type Stuck = Pick<PlanLine, 'key' | 'title' | 'stage' | 'cause'>;

/** Runs an act on a plan, says what came of it, and reads the screen again. */
export async function act(run: () => Promise<unknown>, done: Message, after: () => void) {
  try {
    await run();
    say(done);
  } catch (failure) {
    say({ text: `Could not do it: ${reason(failure)}` });
  }
  after();
}

const again = (plan: Stuck) => (plan.cause?.kind === 'unheard' ? 'Send it again' : 'Try again');

/** What to do with a stuck plan: have an agent try again, set it aside, or end it. */
export function Unstick({ plan, after }: { plan: Stuck; after: () => void }) {
  const link = { href: href.detail(plan.key), label: 'See the plan' };
  const undo = (run: () => Promise<unknown>) => ({ label: 'Undo', run: () => void act(run, { text: `${plan.title} is back`, link }, after) });
  return (
    <div class="unstick" role="group" aria-label={`What to do with ${plan.title}`}>
      <button
        type="button"
        class="rec"
        onClick={() =>
          void act(
            () => client.nudge(plan.key),
            { text: `Sent to ${plan.title}. No agent has it yet; if none takes it within an hour, it shows as stuck again.`, link },
            after,
          )
        }
      >
        {again(plan)}
      </button>
      <button
        type="button"
        onClick={() => void act(() => client.park(plan.key, {}), { text: `Parked ${plan.title}`, link, undo: undo(() => client.unpark(plan.key)) }, after)}
      >
        Park
      </button>
      <button
        type="button"
        onClick={() =>
          void act(
            () => client.moveStage(plan.key, 'dropped'),
            { text: `Dropped ${plan.title}`, link, undo: undo(() => client.moveStage(plan.key, plan.stage)) },
            after,
          )
        }
      >
        Drop
      </button>
    </div>
  );
}

/** One button for several plans stopped by the same thing. */
export function UnstickAll({ plans, after }: { plans: Stuck[]; after: () => void }) {
  return (
    <div class="unstick">
      <button
        type="button"
        class="rec"
        onClick={() =>
          void act(
            () => Promise.all(plans.map((plan) => client.nudge(plan.key))),
            { text: `Sent to ${plural(plans.length, 'plan')}. No agent has them yet.` },
            after,
          )
        }
      >
        {again(plans[0]!)}, all {plans.length}
      </button>
    </div>
  );
}
