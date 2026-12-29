import { NO_PROJECT } from '../../../src/shared/projects';
import type { AskLine, PlanLine } from '../../../src/shared/views';
import { href } from '../app';
import { Score } from '../inbox/parts';
import { dayWords, names, plural } from '../plan/words';
import { Row, Tag } from '../ui/index';
import { Section } from './section';

const minutes = (asks: AskLine[]) => `${Math.ceil(asks.reduce((sum, ask) => sum + ask.minutes, 0))} min`;

/** The tasks that must be done by a day, soonest first. */
export function Dated({ tasks }: { tasks: AskLine[] }) {
  return (
    <Section
      id="dated"
      title="By a date"
      items={tasks.filter((task) => task.due !== undefined)}
      cap={2}
      row={(task) => {
        const when = dayWords(task.due!);
        return (
          <Row
            key={task.key}
            href={href.review(task.key)}
            rail="sky"
            title={task.question}
            sub={
              <>
                <Tag tone={when.startsWith('was') ? 'clay' : 'sun'}>{when}</Tag> {task.project ?? NO_PROJECT} · {task.plan_title}
              </>
            }
            right={
              <span class="meta">
                {task.surface ?? task.where} · {minutes([task])}
              </span>
            }
          />
        );
      }}
    />
  );
}

/** A decision as a row: what the agent's pick leads to and its risk stand beside the question, and it is answered on its own page. */
function Decision({ ask }: { ask: AskLine }) {
  return (
    <Row
      href={href.review(ask.key)}
      rail="sun"
      title={ask.question}
      sub={
        <>
          {ask.project ?? NO_PROJECT} · {ask.plan_title}
          {ask.pick && (
            <span class="leads">
              <b>{ask.pick.label}</b>
              {ask.pick.leads && `: ${ask.pick.leads}`}
            </span>
          )}
        </>
      }
      right={
        <>
          <span class="meta">{minutes([ask])}</span>
          {ask.risk ? <Score name="Risk" level={ask.risk} /> : <span class="meta">Risk not said</span>}
        </>
      }
    />
  );
}

const SHOWN = 3;

/** What waits on the owner: the decisions, with only what they really hold up named as standing still, and the tasks apart. */
export function Waits(props: { decisions: AskLine[]; tasks: AskLine[]; waiting: PlanLine[]; project?: string }) {
  const { decisions, tasks, waiting, project } = props;
  if (decisions.length + tasks.length === 0) return null;
  const decided = new Set(decisions.map((ask) => ask.plan));
  const held = [...new Map(decisions.filter((ask) => ask.holds).map((ask) => [ask.plan, ask.plan_title])).values()];
  const byHand = waiting.filter((plan) => !decided.has(plan.key)).map((plan) => plan.title);
  return (
    <section aria-labelledby="now-waits">
      <h2 id="now-waits" tabIndex={-1}>
        <span>Waits on you</span>
        <span>{plural(decisions.length, 'decision')}</span>
      </h2>
      <div class="grp">
        {decisions.length > 0 && (
          <p class="held">
            {held.length === 0
              ? 'No plan stands still for a decision.'
              : `${plural(held.length, 'plan')} ${held.length === 1 ? 'stands' : 'stand'} still until you decide: ${names(held)}.`}
          </p>
        )}
        {decisions.slice(0, SHOWN).map((ask) => (
          <Decision key={ask.key} ask={ask} />
        ))}
        {decisions.length > 0 && (
          <a class="more" href={href.inbox(project, 'decisions')}>
            <span>
              {decisions.length > SHOWN ? `All ${decisions.length} decisions` : 'Decide in the inbox'}, {minutes(decisions)}
            </span>
          </a>
        )}
        {tasks.length > 0 && (
          <a class="more" href={href.inbox(project, 'tasks')}>
            <span>
              {plural(tasks.length, 'task')} for your hands, {minutes(tasks)}
            </span>
            {byHand.length > 0 && <small>Waiting for a task alone: {names(byHand)}</small>}
          </a>
        )}
      </div>
    </section>
  );
}
