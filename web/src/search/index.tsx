import { useEffect, useRef, useState } from 'preact/hooks';
import type { SearchAnswer } from '../../../src/shared/views';
import { href, type ScreenProps } from '../app';
import { client } from '../client';
import { reason } from '../plan/answer';
import { PlanItem } from '../plan/line';
import { plural } from '../plan/words';
import '../now/now.css';

/** How long the typing rests before the store is asked. */
const REST = 150;

/** Search over every plan at any stage: the only way to ideas, parked and dropped plans, and work finished before yesterday. */
export function SearchScreen({ changed, text: first = '' }: ScreenProps & { text?: string }) {
  const [text, setText] = useState(first);
  const [found, setFound] = useState<SearchAnswer & { text: string }>();
  const [error, setError] = useState<string>();
  const asked = text.trim();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);

  useEffect(() => {
    // Kept in the address without a step in the history, so that coming back finds the same search.
    history.replaceState(null, '', href.search(asked));
    if (!asked) return setFound(undefined);
    let current = true;
    const timer = setTimeout(() => {
      client.search(asked).then(
        (answer) => {
          if (!current) return;
          setFound({ ...answer, text: asked });
          setError(undefined);
        },
        (failure) => current && setError(reason(failure)),
      );
    }, REST);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [asked, changed]);

  return (
    <main>
      <a class="back" href={href.now()}>
        ‹ Now
      </a>
      <div class="search">
        <h1>
          <label for="search">Search every plan</label>
        </h1>
        <input
          ref={field}
          id="search"
          type="search"
          value={text}
          placeholder="A name, a project or a state"
          autoComplete="off"
          onInput={(event) => setText(event.currentTarget.value)}
        />
      </div>
      {error !== undefined && (
        <p class="note" role="alert">
          Could not search: {error}
        </p>
      )}
      <p class={asked && found?.total ? 'sr' : 'note'} role="status">
        {!asked
          ? 'Finished, parked and dropped plans are here, and ideas: try “idea” or “parked”.'
          : !found
            ? 'Searching…'
            : found.total === 0
              ? `No plan has “${found.text}”`
              : `${plural(found.total, 'plan')} found`}
      </p>
      {asked && found && found.total > 0 && (
        <section>
          <h2>
            <span>Found</span>
            <span>{found.total}</span>
          </h2>
          <div class="grp">
            {found.plans.map((plan) => (
              <PlanItem key={plan.key} plan={plan} state />
            ))}
            {found.total > found.plans.length && <p class="held">{found.total - found.plans.length} more: add a word to narrow it.</p>}
          </div>
        </section>
      )}
    </main>
  );
}
