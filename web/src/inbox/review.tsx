import { useState } from 'preact/hooks';
import { optionLabel } from '../../../src/shared/standing';
import type { InboxAsk } from '../../../src/shared/views';
import { href, type ScreenProps } from '../app';
import { client } from '../client';
import { laterTimes } from '../later';
import { openLinks } from '../openin';
import { NO_PROJECT } from '../../../src/shared/projects';
import { lastPlace } from '../place';
import { pickup, sayAnswered, takeBack } from '../plan/answer';
import { dayWords } from '../plan/words';
import { say } from '../ui/toast';
import { AskTypeBadge, LandingBadge, Tag } from '../ui/index';
import { Files } from '../ui/files';
import { Markdown } from '../ui/markdown';
import { PlanDocCard } from '../ui/viewer';
import { allAsks, filer, message, minutes, openAsks, Options, Score, useInbox, when } from './parts';

/** What the ask hangs on, in words: its unit, its wave, or its plan. */
const hangsOn = (ask: InboxAsk) => (ask.on.unit ? `unit ${ask.on.unit}` : ask.on.wave ? `wave ${ask.on.wave}` : `plan ${ask.plan_title}`);

function Facts({ ask }: { ask: InboxAsk }) {
  const facts: [string, string][] = [
    ...(ask.due ? [['Due', dayWords(ask.due)] as [string, string]] : []),
    ['On', hangsOn(ask)],
    ['Kind', ask.kind],
    ['Where', ask.surface ? `${ask.surface} (${ask.where})` : ask.where],
    ['Takes', minutes(ask.minutes)],
    ['Asked', when(ask.asked)],
  ];
  const by = filer(ask);
  if (by) facts.push(['Filed by', by]);
  if (ask.closes_when) facts.push(['Closes when', ask.closes_when]);
  return (
    <dl class="facts">
      {facts.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Why the ask matters and how risky and how undoable the answer is, or that it is not scored. */
function Why({ ask }: { ask: InboxAsk }) {
  const scored = ask.why || ask.risk || ask.undo;
  return (
    <section>
      <h2>
        <span>Why it matters</span>
      </h2>
      {ask.why && <p class="summary">{ask.why}</p>}
      {(ask.risk || ask.undo) && (
        <div class="scores">
          {ask.risk && <Score name="Risk" level={ask.risk} />}
          {ask.undo && <Score name="Undo" level={ask.undo} />}
        </div>
      )}
      {!scored && <p class="summary">not scored</p>}
    </section>
  );
}

/** "Go deeper": the ways into a Claude session for this ask, including the live asking session when known. */
function Deeper({ ask }: { ask: InboxAsk }) {
  const prompt = ask.prompt ?? ask.question;
  const [copied, setCopied] = useState<string>();
  const copy = (label: string, text: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(label),
      () => setCopied(undefined),
    );
  const entries = openLinks({
    prompt,
    repo: ask.repo,
    session: ask.unit_session ? { id: ask.unit_session.id, host: ask.unit_session.host } : undefined,
    folder: ask.unit_session?.folder,
  });
  return (
    <section>
      <h2>
        <span>Go deeper</span>
        {ask.unit_session?.title && <span>{ask.unit_session.title}</span>}
      </h2>
      <div class="grp">
        {entries.map((entry) =>
          entry.href ? (
            <a class="go" key={entry.label} href={entry.href} target="_blank" rel="noreferrer">
              <span>{entry.label}</span>
              <span class="ar">↗</span>
            </a>
          ) : (
            <button type="button" class="go" key={entry.label} onClick={() => copy(entry.label, entry.copy ?? prompt)}>
              <span>{entry.label}</span>
              <span class="ar">{copied === entry.label ? 'Copied' : '⧉'}</span>
            </button>
          ),
        )}
      </div>
    </section>
  );
}

/** Replies begun and not sent, by ask, so that a look at the plan loses no words. Closing the app does. */
const drafts = new Map<string, string>();

/** "Say something else": a reply in the owner's own words. */
function Reply({ ask, sending, onSend }: { ask: string; sending: boolean; onSend: (text: string) => void }) {
  const [open, setOpen] = useState(drafts.has(ask));
  const [text, setText] = useState(drafts.get(ask) ?? '');
  const write = (words: string) => {
    setText(words);
    if (words.trim()) drafts.set(ask, words);
    else drafts.delete(ask);
  };
  return (
    <div class="custom-reply">
      {!open ? (
        <button type="button" style={{ width: '100%' }} disabled={sending} onClick={() => setOpen(true)}>
          Say something else…
        </button>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim() && !sending) onSend(text.trim());
          }}
        >
          <label>
            Your steer or reply
            <textarea
              value={text}
              maxLength={2000}
              placeholder="Tell the agent what to do instead…"
              onInput={(event) => write(event.currentTarget.value)}
              autoFocus
            />
          </label>
          <div class="row-btns">
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button type="submit" class="primary" disabled={sending || !text.trim()}>
              Send reply
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * One ask on its own:
 * - Context-aware Back button (returns to the Plan if opened from a Plan, else the list the app was on last)
 * - Auto-advances to the next open ask on the same Plan when entered from a Plan
 * - Inline rendered Markdown summary + living Plan Doc reader + in-app image/doc lightbox
 * - "Say something else" custom text reply alongside option buttons
 * - Supports snoozed Later asks and recently answered asks without saying "This ask is closed"
 */
export function ReviewScreen({ changed, ask: key, from }: ScreenProps & { ask: string; from?: string }) {
  const { answer, error, retry } = useInbox(changed);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string>();

  const ask = answer && allAsks(answer).find((each) => each.key === key);
  const fromPlanKey = from?.startsWith('plan:') ? from.slice(5) : undefined;
  const place = lastPlace({ href: href.inbox(), label: 'Inbox' });
  const backHref = fromPlanKey ? href.detail(fromPlanKey) : place.href;
  const backLabel = `‹ ${fromPlanKey ? (ask?.plan_title ?? 'Plan') : place.label}`;

  // Queue for contextual auto-advance: all open asks on this plan (when entered from a plan) or open inbox asks.
  const queue = answer ? (fromPlanKey ? openAsks(answer).filter((a) => a.on.plan === fromPlanKey) : openAsks(answer)) : [];
  const queueIndex = queue.findIndex((a) => a.key === key);
  const nextInPlan = fromPlanKey ? queue.find((a) => a.key !== key) : undefined;

  /** Sends an act on the ask, says what came of it, then goes to the plan's next ask, or back. */
  const send = (call: () => Promise<unknown>, done: () => void) => {
    setSending(true);
    setFailed(undefined);
    call().then(
      () => {
        setSending(false);
        drafts.delete(key);
        done();
        location.hash = nextInPlan ? href.review(nextInPlan.key, from) : backHref;
      },
      (failure) => {
        setSending(false);
        setFailed(`Could not send: ${message(failure)}`);
      },
    );
  };

  const docAttachment = ask?.attachments.find((file) => file.type === 'text/markdown');
  const inlineDoc = docAttachment ? { key: docAttachment.key, url: docAttachment.url, path: docAttachment.name } : ask?.plan_doc;
  // An answer an agent has closed since is still what the owner said.
  const isAnswered = ask !== undefined && ask.status !== 'open' && ask.status !== 'snoozed';
  const known = pickup(ask?.dispatch);
  const isSnoozed = ask?.status === 'snoozed';

  return (
    <main>
      <div class="back-bar">
        <a class="back" href={backHref}>
          {backLabel}
        </a>
        {queueIndex >= 0 && queue.length > 1 && (
          <span class="queue-pos">
            {queueIndex + 1} of {queue.length}
            {fromPlanKey ? ` in ${ask?.plan_title}` : ''}
          </span>
        )}
      </div>

      {error !== undefined && (
        <p class="note" role="alert">
          Could not read the ask: {error}
          <button type="button" class="btn" onClick={retry}>
            Try again
          </button>
        </p>
      )}
      {error === undefined && !answer && <p class="note">Reading the ask…</p>}
      {answer && !ask && (
        <p class="note">
          This ask is closed
          <a class="btn" href={backHref}>
            {fromPlanKey ? 'Back to the plan' : `Back to ${place.label === 'Inbox' ? 'the ' : ''}${place.label}`}
          </a>
        </p>
      )}
      {ask && (
        <>
          <div class="ttl">
            <div class="lab">
              <AskTypeBadge ask={ask} />
              <a href={href.detail(ask.on.plan)}>
                <b>{ask.plan_title}</b>
              </a>
              <span>{ask.project ?? NO_PROJECT}</span>
              {ask.plan_landing && <LandingBadge landing={ask.plan_landing} />}
            </div>
            <h1>{ask.question}</h1>
          </div>

          {isSnoozed && (
            <div class="status-banner">
              <span>Snoozed{ask.until ? ` until ${when(ask.until)}` : ''}</span>
              <button
                type="button"
                disabled={sending}
                onClick={() => {
                  setSending(true);
                  void client.open(ask.key).then(() => {
                    setSending(false);
                    retry();
                  });
                }}
              >
                Bring back now
              </button>
            </div>
          )}

          {isAnswered && (
            <div class={`status-banner ${known.tone === 'leaf' ? 'leaf' : ''}`}>
              <div>
                <strong>You said</strong>{' '}
                {[ask.answer !== undefined && ask.options[ask.answer] && optionLabel(ask.options[ask.answer]!), ask.note].filter(Boolean).join(': ')}
                <p>
                  <Tag tone={known.tone}>{known.text}</Tag> <a href={href.detail(ask.on.plan)}>See what came of it on the plan</a>
                </p>
              </div>
              {ask.status === 'answered' && (
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => {
                    setSending(true);
                    void takeBack(ask, () => {
                      setSending(false);
                      retry();
                    });
                  }}
                >
                  Take back
                </button>
              )}
            </div>
          )}

          <Facts ask={ask} />
          {ask.summary && (
            <div class="summary">
              <Markdown text={ask.summary} />
            </div>
          )}
          {inlineDoc && <PlanDocCard doc={inlineDoc} label={docAttachment ? docAttachment.name : 'Plan document'} />}
          <Why ask={ask} />

          {ask.attachments.length > 0 && (
            <section>
              <h2>
                <span>To look at</span>
                <span>{ask.attachments.length}</span>
              </h2>
              <Files key={ask.key} files={ask.attachments} />
            </section>
          )}

          {!isAnswered && (
            <>
              {ask.type === 'decision' && (
                <>
                  <Options
                    ask={ask}
                    details
                    disabled={sending}
                    onPick={(index) =>
                      send(
                        () => client.answer(ask.key, index),
                        () => sayAnswered(ask, optionLabel(ask.options[index]!), retry),
                      )
                    }
                  />
                  <Reply
                    key={ask.key}
                    ask={ask.key}
                    sending={sending}
                    onSend={(text) =>
                      send(
                        () => client.answer(ask.key, { note: text }),
                        () => sayAnswered(ask, text, retry),
                      )
                    }
                  />
                </>
              )}
              {ask.type === 'sitting' && (
                <div class="btns aside">
                  <button
                    type="button"
                    class="primary"
                    disabled={sending}
                    onClick={() =>
                      send(
                        () => client.done(ask.key),
                        () => say({ text: `Done, and noted on ${ask.plan_title}.`, link: { href: href.detail(ask.on.plan), label: 'See the plan' } }),
                      )
                    }
                  >
                    Done
                  </button>
                </div>
              )}
              <section>
                <h2>
                  <span>Later</span>
                </h2>
                <div class="btns" role="group" aria-label="Later">
                  {laterTimes(new Date()).map(({ label, until }) => (
                    <button
                      type="button"
                      key={label}
                      disabled={sending}
                      onClick={() =>
                        send(
                          () => client.snooze(ask.key, until),
                          () =>
                            say({ text: `Set aside: ${label.toLowerCase()}.`, undo: { label: 'Undo', run: () => void client.open(ask.key).finally(retry) } }),
                        )
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}

          {failed && (
            <p class="error" role="alert">
              {failed}
            </p>
          )}
          <Deeper ask={ask} />
        </>
      )}
    </main>
  );
}
