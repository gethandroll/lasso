import { useEffect, useState } from 'preact/hooks';
import { optionDetail, optionLabel } from '../../../src/shared/standing';
import type { InboxAnswer, InboxAsk } from '../../../src/shared/views';
import { client } from '../client';
import { Tag } from '../ui/index';
import './inbox.css';

export const minutes = (n: number) => `${Math.ceil(n)} min`;
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const message = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure));

/** A moment as a short local date and time. */
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** A score as a word in a tag: green when it is mild, yellow in between, clay when it is not. */
export function Score({ name, level }: { name: string; level: 'low' | 'easy' | 'med' | 'hard' | 'high' | 'never' }) {
  const tone = level === 'low' || level === 'easy' ? 'leaf' : level === 'med' || level === 'hard' ? 'sun' : 'clay';
  return <Tag tone={tone}>{`${name} ${level}`}</Tag>;
}

/** The Inbox as the Worker reads it, read again when `changed` goes up or `retry` is called. */
export function useInbox(changed: number) {
  const [answer, setAnswer] = useState<InboxAnswer>();
  const [error, setError] = useState<string>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    client.inbox().then(
      (read) => {
        if (!current) return;
        setAnswer(read);
        setError(undefined);
      },
      (failure) => {
        if (!current) return;
        setAnswer(undefined);
        setError(message(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [changed, reload]);
  return { answer, error, retry: () => setReload((n) => n + 1) };
}

/** Who filed the ask: what Access vouches for, then the name it gives itself, told as its own word. Nothing for an ask filed before Lasso kept it. */
export function filer({ filed_by, stated_name }: InboxAsk): string | undefined {
  if (!filed_by) return undefined;
  if (filed_by === 'person') return stated_name ? `someone signed in as you, by the name “${stated_name}”` : 'someone signed in as you';
  return stated_name ? `an agent that calls itself “${stated_name}”` : 'an agent that gave no name';
}

/** Every open ask in the Inbox: decisions then sitting steps. */
export const openAsks = (answer: InboxAnswer): InboxAsk[] => [...answer.decisions, ...answer.sittings.flatMap((sitting) => sitting.steps)];

/** Every ask reachable from Inbox: open decisions, sitting steps, snoozed Later asks, and recently answered asks. */
export const allAsks = (answer: InboxAnswer): InboxAsk[] => [...openAsks(answer), ...(answer.later ?? []), ...(answer.recent ?? [])];

/**
 * The answers of a decision as buttons, the agent's pick underlined and named for a screen reader. With `details`, each
 * option's detail sits under it. An option that sets a standing rule always shows the rule in Lasso's words, never the agent's.
 */
export function Options(props: { ask: InboxAsk; onPick: (index: number) => void; disabled?: boolean; details?: boolean }) {
  const { ask, onPick, disabled } = props;
  const details = props.details || ask.options.some((option) => option.standing);
  return (
    <div class={details ? 'btns stack' : 'btns'} role="group" aria-label="Answers">
      {ask.options.map((option, index) => {
        const button = (
          <button type="button" key={option.label} class={index === ask.recommended ? 'rec' : undefined} disabled={disabled} onClick={() => onPick(index)}>
            {option.attachment && option.attachment.type.startsWith('image/') && (
              <img class="opt-mini" src={client.fileUrl(option.attachment)} alt="" aria-hidden="true" />
            )}
            <span>{optionLabel(option)}</span>
            {index === ask.recommended && <span class="sr"> agent's pick</span>}
          </button>
        );
        const detail = optionDetail(option, ask.repo);
        return details ? (
          <div class="opt" key={option.label}>
            {button}
            {detail && <small class={option.standing ? 'standing' : undefined}>{detail}</small>}
          </div>
        ) : (
          button
        );
      })}
    </div>
  );
}
