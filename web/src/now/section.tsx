import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

/** One answer of the Now screen: a heading, and its list cut short with the rest one tap away. Nothing when the list is empty. */
export function Section<T>(props: {
  id: string;
  title: string;
  side?: string;
  items: T[];
  cap: number;
  row: (item: T) => ComponentChildren;
  folded?: (items: T[]) => string;
  foot?: string;
}) {
  const { items, cap } = props;
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, cap);
  const left = items.length - shown.length;
  return (
    <section aria-labelledby={`now-${props.id}`}>
      <h2 id={`now-${props.id}`} tabIndex={-1}>
        <span>{props.title}</span>
        <span>{props.side ?? items.length}</span>
      </h2>
      <div class="grp">
        {shown.map(props.row)}
        {(left > 0 || all) && items.length > cap && (
          <button type="button" class="more" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : shown.length === 0 && props.folded ? props.folded(items) : `${left} more`}
          </button>
        )}
        {props.foot && <p class="held">{props.foot}</p>}
      </div>
    </section>
  );
}
