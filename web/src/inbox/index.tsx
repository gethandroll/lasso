import { useEffect, useRef, useState } from 'preact/hooks';
import { optionLabel } from '../../../src/shared/standing';
import type { InboxAsk } from '../../../src/shared/views';
import { href, type ScreenProps } from '../app';
import { client } from '../client';
import { laterTimes } from '../later';
import { NO_PROJECT } from '../../../src/shared/projects';
import { pickup, sayAnswered, takeBack } from '../plan/answer';
import { dayWords } from '../plan/words';
import { inProject, ProjectRow } from '../ui/projects';
import { say, type Message } from '../ui/toast';
import { AskTypeBadge, LandingBadge, Tag } from '../ui/index';
import { Files } from '../ui/files';
import { Swipe } from '../ui/swipe';
import { filer, message, minutes, Options, plural, Score, useInbox, when } from './parts';

export { ReviewScreen } from './review';

/** Runs an act on an ask: its card leaves at once, and `done` is told once the store took it. `tap` is one on a button, not a swipe. */
type Act = (key: string, call: () => Promise<unknown>, done: () => void, tap?: boolean) => void;
export type List = 'decisions' | 'tasks';
type DecisionMode = 'plan' | 'effort' | 'urgent';
type TaskMode = 'batch' | 'plan';

/** After an act the next card moves up under the thumb: a tap this soon was meant for the one that left. */
const SETTLES = 600;
const STORE = 'lasso.inbox';
const DECISION_MODE_STORE = 'lasso.inbox.decisions';
const TASK_MODE_STORE = 'lasso.inbox.tasks';
const readList = (): List => (localStorage.getItem(STORE) === 'tasks' ? 'tasks' : 'decisions');
const readDecisionMode = (): DecisionMode => {
  const v = localStorage.getItem(DECISION_MODE_STORE);
  return v === 'effort' || v === 'urgent' ? v : 'plan';
};
const readTaskMode = (): TaskMode => (localStorage.getItem(TASK_MODE_STORE) === 'plan' ? 'plan' : 'batch');

function railOf(ask: InboxAsk): 'sun' | 'sky' | 'clay' | 'plum' {
  if (ask.type === 'sitting') return 'sky';
  if (ask.risk === 'high' || ask.kind === 'gate' || ask.kind === 'release') return 'clay';
  if (ask.kind === 'plan' || ask.kind === 'proposal') return 'plum';
  return 'sun';
}

/** One ask as a card: consistent type badge, plan context, summary, and answers or Done. Swiped at 60fps to act. `after` reads the list again. */
function Card({ ask, task, failed, hidePlan, act, after }: { ask: InboxAsk; task: boolean; failed?: string; hidePlan?: boolean; act: Act; after: () => void }) {
  const pick = ask.recommended === undefined ? undefined : ask.options[ask.recommended];
  const link = { href: href.detail(ask.on.plan), label: 'See the plan' };
  const answer = (index: number, tap = false) =>
    act(
      ask.key,
      () => client.answer(ask.key, index),
      () => sayAnswered(ask, optionLabel(ask.options[index]!), after),
      tap,
    );
  const finish = (tap = false) =>
    act(
      ask.key,
      () => client.done(ask.key),
      () => say({ text: `Done, and noted on ${ask.plan_title}.`, link }),
      tap,
    );
  const later = (until: string) =>
    act(
      ask.key,
      () => client.snooze(ask.key, until),
      () => say({ text: `Set aside until ${when(until)}.`, undo: { label: 'Undo', run: () => void client.open(ask.key).finally(after) } } satisfies Message),
    );
  const right = task
    ? { label: 'Done', tone: 'leaf' as const, run: () => finish() }
    : pick && { label: `Take: ${optionLabel(pick)}`, tone: 'leaf' as const, run: () => answer(ask.recommended!) };
  const left = { steps: laterTimes(new Date()).map(({ label, until }) => ({ label, value: until })), tone: 'sky' as const, run: later };
  const due = task ? (ask.due ?? ask.plan_due) : undefined;
  const hasDoc = Boolean(ask.plan_doc || ask.attachments.some((f) => f.type === 'text/markdown'));
  const body = (
    <div class="body">
      <div class="lab">
        <AskTypeBadge ask={ask} />
        {!hidePlan && <b>{ask.plan_title}</b>}
        {!hidePlan && <span>{ask.project ?? NO_PROJECT}</span>}
        {due && <Tag tone="sun">{dayWords(due)}</Tag>}
        {ask.plan_landing && <LandingBadge landing={ask.plan_landing} />}
        <span class="m">
          {hasDoc && <Tag tone="plum">Plan doc</Tag>}
          {ask.attachments.length > 0 && `${plural(ask.attachments.length, 'file')} · `}
          {minutes(ask.minutes)}
          {ask.risk && <Score name="Risk" level={ask.risk} />}
        </span>
      </div>
      <div class="q">
        <a href={href.review(ask.key)}>{ask.question}</a>
      </div>
      {ask.filed_by && <p class="by">Filed by {filer(ask)}</p>}
      {ask.summary && <p class="sum">{ask.summary}</p>}
      {!task && <Files files={ask.attachments} />}
      {!task && <Options ask={ask} details onPick={(index) => answer(index, true)} />}
      {failed && (
        <p class="error" role="alert">
          {failed}
        </p>
      )}
    </div>
  );
  return (
    <Swipe right={right} left={left}>
      <article class={`${task ? 'it side' : 'it'} rail-${railOf(ask)}`} aria-label={ask.question}>
        {body}
        {task && (
          <button type="button" class="primary" onClick={() => finish(true)}>
            Done
          </button>
        )}
      </article>
    </Swipe>
  );
}

/** What was set aside: each ask opens its full Review screen when tapped (never "closed") or can be brought back in one tap. */
function LaterList(props: { asks: InboxAsk[]; failed: Record<string, string>; back: () => void; bring: (key: string) => void }) {
  const { asks, failed, back, bring } = props;
  return (
    <section>
      <button type="button" class="back-list" onClick={back}>
        ‹ Back to the list
      </button>
      <h2>
        <span>Later</span>
        <span>{asks.length}</span>
      </h2>
      {asks.length === 0 && <p class="note">Nothing is set aside</p>}
      <div class="grp">
        {asks.map((ask) => (
          <article class={`it side rail-${railOf(ask)}`} key={ask.key} aria-label={ask.question}>
            <div class="body">
              <div class="lab">
                <AskTypeBadge ask={ask} />
                <b>{ask.plan_title}</b>
                {ask.until && <span class="m">Back {when(ask.until)}</span>}
              </div>
              <div class="q">
                <a href={href.review(ask.key)}>{ask.question}</a>
              </div>
              {failed[ask.key] && (
                <p class="error" role="alert">
                  {failed[ask.key]}
                </p>
              )}
            </div>
            <button type="button" onClick={() => bring(ask.key)}>
              Bring back
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}

/** What the owner answered in the last day: what they said, on which plan, and whether an agent took it up. */
function AnsweredList(props: { asks: InboxAsk[]; back: () => void; after: () => void }) {
  const { asks, back, after } = props;
  return (
    <section>
      <button type="button" class="back-list" onClick={back}>
        ‹ Back to the list
      </button>
      <h2>
        <span>Answered in the last day</span>
        <span>{asks.length}</span>
      </h2>
      <div class="grp">
        {asks.map((ask) => {
          const { tone, text } = pickup(ask.dispatch);
          const said = [ask.answer !== undefined && ask.options[ask.answer] && optionLabel(ask.options[ask.answer]!), ask.note].filter(Boolean).join(': ');
          return (
            <article class="it side rail-leaf" key={ask.key} aria-label={ask.question}>
              <div class="body">
                <div class="lab">
                  <a href={href.detail(ask.on.plan)}>
                    <b>{ask.plan_title}</b>
                  </a>
                  <Tag tone={tone}>{text}</Tag>
                </div>
                <div class="q">
                  <a href={href.review(ask.key)}>{ask.question}</a>
                </div>
                <p class="sum">You said “{said}”</p>
              </div>
              {ask.status === 'answered' && (
                <button type="button" onClick={() => void takeBack(ask, after)}>
                  Take back
                </button>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** The Inbox: decisions organized by plan/effort/urgency, batchable tasks, Later, and what became of recent answers, across projects or for one. */
export function InboxScreen({ changed, project, show }: ScreenProps & { project?: string; show?: List }) {
  const { answer, error, retry } = useInbox(changed);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [list, setList] = useState<List>(show ?? readList);
  useEffect(() => {
    if (show) setList(show);
  }, [show]);
  const [decisionMode, setDecisionMode] = useState<DecisionMode>(readDecisionMode);
  const [taskMode, setTaskMode] = useState<TaskMode>(readTaskMode);
  const [drawer, setDrawer] = useState<'later' | 'answered' | null>(null);

  const choose = (next: List) => {
    localStorage.setItem(STORE, next);
    setList(next);
    setDrawer(null);
  };
  const chooseDecisionMode = (next: DecisionMode) => {
    localStorage.setItem(DECISION_MODE_STORE, next);
    setDecisionMode(next);
  };
  const chooseTaskMode = (next: TaskMode) => {
    localStorage.setItem(TASK_MODE_STORE, next);
    setTaskMode(next);
  };

  const call = (key: string, run: () => Promise<unknown>, onFail: (failure: unknown) => void, onSuccess?: () => void) => {
    setGone((keys) => new Set(keys).add(key));
    setFailed(({ [key]: _, ...rest }) => rest);
    run().then(
      () => {
        onSuccess?.();
        retry();
      },
      (failure) => {
        setGone((keys) => {
          const next = new Set(keys);
          next.delete(key);
          return next;
        });
        onFail(failure);
      },
    );
  };

  const acted = useRef(-SETTLES);
  const act: Act = (key, run, done, tap = false) => {
    if (tap && performance.now() - acted.current < SETTLES) return;
    acted.current = performance.now();
    const fail = (failure: unknown) => {
      // The card is back where it was: a tap on it is meant, so it may be tried again at once.
      acted.current = -SETTLES;
      setFailed((all) => ({ ...all, [key]: `Could not send: ${message(failure)}` }));
    };
    call(key, run, fail, done);
  };
  /** After an act was undone: its card may show again, once the list is read. */
  const after = () => {
    setGone(new Set());
    retry();
  };

  const mine = inProject(project);
  const steps = (answer?.sittings ?? []).flatMap((s) => s.steps);
  const decisions = answer?.decisions.filter((ask) => mine(ask) && !gone.has(ask.key)) ?? [];
  const allSteps = steps.filter((ask) => mine(ask) && !gone.has(ask.key));
  const later = (answer?.later ?? []).filter((ask) => mine(ask) && !gone.has(ask.key));
  const recent = (answer?.recent ?? []).filter(mine);
  const listed = (list === 'decisions' ? (answer?.decisions ?? []) : steps).filter((ask) => !gone.has(ask.key));
  const decisionMinutes = decisions.reduce((sum, ask) => sum + ask.minutes, 0);
  const pendingPickup = recent.filter((ask) => ask.dispatch?.status === 'pending').length;

  // Group decisions according to chosen mode
  const decisionGroups: { key: string; title: string; planKey?: string; sub?: string; items: InboxAsk[] }[] = [];
  if (decisionMode === 'plan') {
    const byPlan = new Map<string, InboxAsk[]>();
    for (const ask of decisions) byPlan.set(ask.on.plan, [...(byPlan.get(ask.on.plan) ?? []), ask]);
    for (const [planKey, items] of byPlan) {
      const mins = items.reduce((s, a) => s + a.minutes, 0);
      decisionGroups.push({
        key: planKey,
        title: items[0]!.plan_title,
        planKey,
        sub: `${items[0]!.project ?? NO_PROJECT} · ${plural(items.length, 'decision')} · ${minutes(mins)}`,
        items,
      });
    }
  } else if (decisionMode === 'effort') {
    const quick = decisions.filter((a) => a.minutes <= 2 && a.kind !== 'plan' && a.kind !== 'proposal');
    const deep = decisions.filter((a) => !quick.includes(a));
    if (quick.length)
      decisionGroups.push({
        key: 'quick',
        title: 'Quick calls',
        sub: `${plural(quick.length, 'decision')} · ${minutes(quick.reduce((s, a) => s + a.minutes, 0))}`,
        items: quick,
      });
    if (deep.length)
      decisionGroups.push({
        key: 'deep',
        title: 'Plan & gate reviews',
        sub: `${plural(deep.length, 'decision')} · ${minutes(deep.reduce((s, a) => s + a.minutes, 0))}`,
        items: deep,
      });
  } else {
    if (decisions.length) decisionGroups.push({ key: 'all', title: '', items: decisions });
  }

  // Group tasks by tool/place batch or by plan
  const taskGroups: { key: string; title: string; minutes: number; items: InboxAsk[] }[] = [];
  const bucketMap = new Map<string, { title: string; items: InboxAsk[] }>();
  for (const step of allSteps) {
    const key = taskMode === 'plan' ? step.on.plan : (step.surface ?? step.where);
    const title = taskMode === 'plan' ? step.plan_title : (step.surface ?? step.where);
    const existing = bucketMap.get(key);
    if (existing) existing.items.push(step);
    else bucketMap.set(key, { title, items: [step] });
  }
  for (const [key, group] of bucketMap) {
    taskGroups.push({ key, title: group.title, minutes: group.items.reduce((s, a) => s + a.minutes, 0), items: group.items });
  }

  return (
    <main>
      <div class="hd">
        <div>
          <h1>Inbox</h1>
          {list === 'decisions' && decisions.length > 0 && <p>{minutes(decisionMinutes)} clears your decisions.</p>}
          {list === 'tasks' && allSteps.length > 0 && <p>{minutes(allSteps.reduce((s, a) => s + a.minutes, 0))} of batched tasks.</p>}
        </div>
        <div class="toggle" role="group" aria-label="List">
          <button type="button" aria-pressed={list === 'decisions'} onClick={() => choose('decisions')}>
            Decisions {decisions.length}
          </button>
          <button type="button" aria-pressed={list === 'tasks'} onClick={() => choose('tasks')}>
            Tasks {allSteps.length}
          </button>
        </div>
      </div>

      <ProjectRow
        value={project}
        stray={listed.some((ask) => ask.project === undefined)}
        href={href.inbox}
        count={(name) => listed.filter(inProject(name)).length}
      />

      {error !== undefined && (
        <p class="note" role="alert">
          Could not read the inbox: {error}
          <button type="button" class="btn" onClick={retry}>
            Try again
          </button>
        </p>
      )}
      {error === undefined && !answer && <p class="note">Reading the inbox…</p>}

      {answer && drawer === 'later' && (
        <LaterList
          asks={later}
          failed={failed}
          back={() => setDrawer(null)}
          bring={(key) =>
            call(
              key,
              () => client.open(key),
              (failure) => setFailed((all) => ({ ...all, [key]: `Could not bring back: ${message(failure)}` })),
            )
          }
        />
      )}

      {answer && drawer === 'answered' && <AnsweredList asks={recent} back={() => setDrawer(null)} after={after} />}

      {answer && !drawer && (
        <>
          {list === 'decisions' && decisions.length > 0 && (
            <div class="subbar" role="group" aria-label="Organize decisions">
              <button type="button" aria-pressed={decisionMode === 'plan'} onClick={() => chooseDecisionMode('plan')}>
                By plan
              </button>
              <button type="button" aria-pressed={decisionMode === 'effort'} onClick={() => chooseDecisionMode('effort')}>
                Quick first
              </button>
              <button type="button" aria-pressed={decisionMode === 'urgent'} onClick={() => chooseDecisionMode('urgent')}>
                Urgent
              </button>
            </div>
          )}

          {list === 'tasks' && allSteps.length > 0 && (
            <div class="subbar" role="group" aria-label="Organize tasks">
              <button type="button" aria-pressed={taskMode === 'batch'} onClick={() => chooseTaskMode('batch')}>
                By tool / place
              </button>
              <button type="button" aria-pressed={taskMode === 'plan'} onClick={() => chooseTaskMode('plan')}>
                By plan
              </button>
            </div>
          )}

          {list === 'decisions' && decisions.length === 0 && <p class="note">No decisions wait on you{project && ` in ${project}`}</p>}
          {list === 'decisions' &&
            decisionGroups.map((group) => (
              <section class="grp plan-group" key={group.key}>
                {group.title && (
                  <h3>
                    {group.planKey ? <a href={href.detail(group.planKey)}>{group.title}</a> : <span>{group.title}</span>}
                    {group.sub && <span class="meta">{group.sub}</span>}
                  </h3>
                )}
                {group.items.map((ask) => (
                  <Card key={ask.key} ask={ask} task={false} hidePlan={decisionMode === 'plan'} failed={failed[ask.key]} act={act} after={after} />
                ))}
              </section>
            ))}

          {list === 'tasks' && taskGroups.length === 0 && <p class="note">No tasks wait on you{project && ` in ${project}`}</p>}
          {list === 'tasks' &&
            taskGroups.map((group) => (
              <section class="grp sitting" key={group.key}>
                <h3 class="sky-hd">
                  <span>
                    {group.title} · {minutes(group.minutes)}
                  </span>
                  <span>{plural(group.items.length, 'task')}</span>
                </h3>
                {group.items.map((ask) => (
                  <Card key={ask.key} ask={ask} task hidePlan={taskMode === 'plan'} failed={failed[ask.key]} act={act} after={after} />
                ))}
              </section>
            ))}

          {(later.length > 0 || recent.length > 0) && (
            <div class="footer-bars">
              {later.length > 0 && (
                <button type="button" class="later-row" onClick={() => setDrawer('later')}>
                  <span>Later {later.length}</span>
                  <span class="meta">Snoozed ›</span>
                </button>
              )}
              {recent.length > 0 && (
                <button type="button" class="later-row" onClick={() => setDrawer('answered')}>
                  <span>Answered {recent.length}</span>
                  <span class="meta">{pendingPickup > 0 ? `${pendingPickup} no agent has yet ›` : 'In the last day ›'}</span>
                </button>
              )}
            </div>
          )}
        </>
      )}
    </main>
  );
}
