import { NO_PROJECT } from '../../../src/shared/projects';
import type { PlanLine } from '../../../src/shared/views';
import { href } from '../app';
import { PlanItem } from '../plan/line';
import { Unstick, UnstickAll } from '../plan/unstick';
import { age } from '../plan/words';
import { byCause, type StuckGroup } from './group';
import { Section } from './section';

/** What several plans stopped for, said once. What the owner said differs from plan to plan, so each says its own. */
const shared = ({ plans: [first] }: StuckGroup) =>
  first!.cause!.kind === 'failed'
    ? first!.cause!.text
    : first!.cause!.kind === 'unheard'
      ? 'You answered, and no agent has picked it up.'
      : 'Nobody has written on them, and nobody answered when Lasso asked.';

function Group({ group, after }: { group: StuckGroup; after: () => void }) {
  const { plans } = group;
  return (
    <div class="stk">
      <div class="one-cause">
        <h3>{plans.length} plans, one cause</h3>
        <p>{shared(group)}</p>
        <ul>
          {plans.map((plan) => (
            <li key={plan.key}>
              <a href={href.detail(plan.key)}>{plan.title}</a>
              <span>
                {plan.project ?? NO_PROJECT} · for {age(plan.cause!.since)}
                {plan.cause!.kind === 'unheard' && ` · “${plan.cause!.text}”`}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <UnstickAll plans={plans} after={after} />
    </div>
  );
}

/** What is stuck, with why and since when: plans one cause stopped are told together, the longest first. */
export function Stuck({ plans, after }: { plans: PlanLine[]; after: () => void }) {
  return (
    <Section
      id="stuck"
      title="Stuck"
      side={String(plans.length)}
      items={byCause(plans)}
      cap={3}
      foot="Try again asks an agent to carry on. Park sets a plan aside. Drop ends it."
      row={(group) =>
        group.plans.length > 1 ? (
          <Group key={group.key} group={group} after={after} />
        ) : (
          <div class="stk" key={group.key}>
            <PlanItem plan={group.plans[0]!} />
            <Unstick plan={group.plans[0]!} after={after} />
          </div>
        )
      }
    />
  );
}
