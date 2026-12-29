import { NO_PROJECT } from '../../../src/shared/projects';
import type { PlanLine } from '../../../src/shared/views';
import { href } from '../app';
import { Row, Tag } from '../ui/index';
import { age, ago, RAILS, stands, stateTag } from './words';

/** A plan as one row: its name, its project, where it stands, and how long since anyone wrote on it. `state` adds its state as a word, where the list does not say it. */
export function PlanItem({ plan, state = false }: { plan: PlanLine; state?: boolean }) {
  const { tone, word } = stateTag(plan);
  const when = plan.cause ? `for ${age(plan.cause.since)}` : ago(plan.finished_at ?? plan.last_at);
  return (
    <Row
      href={href.detail(plan.key)}
      rail={RAILS[plan.state]}
      title={plan.title}
      sub={
        <>
          {plan.project ?? NO_PROJECT} · <span class="stands">{stands(plan)}</span>
        </>
      }
      right={
        <>
          {state && <Tag tone={tone}>{word}</Tag>}
          <span class="meta">{when}</span>
        </>
      }
    />
  );
}
