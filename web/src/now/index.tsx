import { useEffect, useState } from 'preact/hooks';
import type { NowAnswer, PlanLine } from '../../../src/shared/views';
import { href, type ScreenProps } from '../app';
import { client } from '../client';
import { reason } from '../plan/answer';
import { PlanItem } from '../plan/line';
import { names } from '../plan/words';
import { Notify } from '../ui/notify';
import { inProject, ProjectRow } from '../ui/projects';
import { IdeaSheet } from './idea';
import './now.css';
import { Section } from './section';
import { Stuck } from './stuck';
import { Dated, Waits } from './waits';

/** Midnight at the start of yesterday, where the page is read. */
const yesterday = () => {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - 1);
  return day.toISOString();
};

/** What the chosen project holds of the answer, and only what finished since yesterday. */
function narrow(answer: NowAnswer, project?: string): NowAnswer {
  const mine = inProject(project);
  const lists = Object.fromEntries(Object.entries(answer).map(([name, list]) => [name, (list as PlanLine[]).filter(mine)])) as unknown as NowAnswer;
  return { ...lists, finished: lists.finished.filter((plan) => plan.finished_at! >= yesterday()) };
}

/** A count at the head of the screen that leads to its section. */
function Count(props: { n: number; word: string; to: string; tone?: 'clay' | 'sun' }) {
  const go = () => {
    const heading = document.getElementById(`now-${props.to}`);
    heading?.scrollIntoView?.({ block: 'start' });
    heading?.focus({ preventScroll: true });
  };
  return (
    <button type="button" class={props.n > 0 ? props.tone : undefined} disabled={props.n === 0} onClick={go}>
      <b>{props.n}</b> {props.word}
    </button>
  );
}

/** Now: what is stuck, what waits on the owner, what moves, what finished and what is next, across projects or for one. */
export function NowScreen({ changed, project }: ScreenProps & { project?: string }) {
  const [answer, setAnswer] = useState<NowAnswer>();
  const [error, setError] = useState<string>();
  const [reload, setReload] = useState(0);
  const [adding, setAdding] = useState(false);
  const again = () => setReload((n) => n + 1);

  useEffect(() => {
    let current = true;
    client.now().then(
      (read) => {
        if (!current) return;
        setAnswer(read);
        setError(undefined);
      },
      (failure) => {
        if (!current) return;
        setAnswer(undefined);
        setError(reason(failure));
      },
    );
    return () => void (current = false);
  }, [changed, reload]);

  const now = answer && narrow(answer, project);
  const stray = Object.values(answer ?? {}).some((list) => (list as { project?: string }[]).some((item) => item.project === undefined));
  const row = (plan: PlanLine) => <PlanItem key={plan.key} plan={plan} />;
  const empty = now && Object.values(now).every((list) => list.length === 0);

  return (
    <main>
      <div class="hd">
        <div>
          <h1>Now</h1>
          <p>{new Date().toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' })}</p>
        </div>
        <div class="act">
          <Notify />
          <a class="btn icon" href={href.search()} aria-label="Search every plan">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="M15.5 15.5 21 21" />
            </svg>
          </a>
          <button type="button" class="primary" onClick={() => setAdding(true)}>
            + Idea
          </button>
        </div>
      </div>
      <ProjectRow value={project} stray={stray} href={href.now} />

      {error !== undefined && (
        <p class="note" role="alert">
          Could not read what is going on: {error}
          <button type="button" class="btn" onClick={again}>
            Try again
          </button>
        </p>
      )}
      {error === undefined && !now && <p class="note">Reading…</p>}
      {now && (
        // Another project is another screen: its lists start cut short again.
        <div key={project}>
          <div class="counts">
            <Count n={now.stuck.length} word="stuck" to="stuck" tone="clay" />
            <Count n={now.decisions.length} word="to decide" to="waits" tone="sun" />
            <Count n={now.moving.length} word="moving" to="moving" />
            <Count n={now.finished.length} word="finished" to="finished" />
          </div>
          {empty && <p class="note">Nothing in motion{project && ` in ${project}`}</p>}
          <Dated tasks={now.tasks} />
          <Stuck plans={now.stuck} after={again} />
          <Waits decisions={now.decisions} tasks={now.tasks} waiting={now.waiting} project={project} />
          <Section id="moving" title="Moving" items={now.moving} cap={5} row={row} />
          <Section
            id="quiet"
            title="Quiet: nobody at work on it"
            items={now.quiet}
            cap={0}
            row={row}
            folded={(plans) => names(plans.map((plan) => plan.title))}
          />
          <Section id="finished" title="Finished since yesterday" items={now.finished} cap={4} row={row} />
          <Section id="next" title="Next" items={now.next} cap={4} row={row} />
        </div>
      )}
      {adding && (
        <IdeaSheet
          onAdded={() => {
            setAdding(false);
            again();
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </main>
  );
}
