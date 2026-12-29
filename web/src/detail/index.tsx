import { Fragment, type ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { NO_PROJECT } from '../../../src/shared/projects';
import { PARKABLE, STAGE_COLOURS, type Ask, type Dispatch, type Parked, type Plan, type Stage, type Unit } from '../../../src/shared/records';
import { optionDetail, optionLabel } from '../../../src/shared/standing';
import type { PlanDetail } from '../../../src/shared/views';
import { href, type ScreenProps } from '../app';
import { client, Failed } from '../client';
import { Score } from '../inbox/parts';
import { openLinks, type OpenLink } from '../openin';
import { lastPlace } from '../place';
import { pickup, takeBack } from '../plan/answer';
import { act, Unstick } from '../plan/unstick';
import { age, ago, causeWords, dayWords, plural, saidWords, stateTag, unsaid } from '../plan/words';
import { say } from '../ui/toast';
import { AskTypeBadge, LandingBadge, Row, Tag, Thumb } from '../ui/index';
import { PlanDocCard } from '../ui/viewer';
import './detail.css';
import { ParkSheet } from './park';
import { Rules } from './rules';
import { WaveChart } from './wavechart';

const PATH: Stage[] = ['idea', 'proposal', 'planned', 'building', 'done'];
const day = (iso: string) => iso.slice(0, 10);
const shortTime = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function pickSessionUnit(units: Unit[]): Unit | undefined {
  const rank: Record<Unit['state'], number> = { working: 0, failed: 1, idle: 2, done: 3 };
  return [...units].filter((u) => u.session && u.host).sort((a, b) => rank[a.state] - rank[b.state] || b.last_at.localeCompare(a.last_at))[0];
}

/** When a parked plan comes back, in words: "back May 4", "back after launch", or none. */
const back = (parked: Parked) =>
  parked.until
    ? `back ${new Date(parked.until).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
    : parked.when
      ? `back ${parked.when}`
      : undefined;

/** A parked plan's stage: why it was set aside, the stage it goes back to, and when. */
function ParkedNote({ parked }: { parked: Parked }) {
  const when = back(parked);
  return (
    <p class="dt-parked">
      parked from {parked.from}
      {when && ` · ${when}`}
      {parked.reason && <span>{parked.reason}</span>}
    </p>
  );
}

function StagePath({ stage, onPick }: { stage: Stage; onPick: (next: Stage) => void }) {
  if (stage === 'parked' || stage === 'dropped' || stage === 'archived') return null;
  return (
    <ol class="dt-path" aria-label="Stage">
      {PATH.map((name) => (
        <li
          key={name}
          data-stage={name}
          aria-current={name === stage ? 'step' : undefined}
          style={name === stage ? { background: `var(${STAGE_COLOURS[name]})` } : undefined}
        >
          <button type="button" onClick={() => name !== stage && onPick(name)}>
            {name}
          </button>
        </li>
      ))}
    </ol>
  );
}

function hours(plan: Plan) {
  const { agent_hours: taken, est_agent_hours: est } = plan;
  if (taken === undefined && est === undefined) return undefined;
  const over = taken !== undefined && est !== undefined && taken > est;
  const text = taken === undefined ? `est ${est} h` : est === undefined ? `${taken} h` : `${taken} of ${est} h`;
  return (
    <>
      {text}
      {over && <span class="dt-over">over</span>}
    </>
  );
}

function Estimates({ plan }: { plan: Plan }) {
  const items: [string, ComponentChildren][] = [
    ['Repository', plan.repo],
    ['Priority', plan.priority],
    ['Due', plan.due],
    ['Agent hours', hours(plan)],
    ['Captured', day(plan.captured)],
    ['Last moved', day(plan.moved)],
  ];
  return (
    <dl class="dt-kv">
      {items
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => (
          <Fragment key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
    </dl>
  );
}

function UnitItem({ unit, pulls = true }: { unit: Unit; pulls?: boolean }) {
  const displayName = unit.session_title && unit.session_title !== unit.title ? `${unit.title} (${unit.session_title})` : unit.title;
  const silent = unit.state === 'working' && Date.now() - Date.parse(unit.last_at) >= 86_400_000;
  return (
    <li class="dt-unit">
      <div>
        <span class="t">{displayName}</span>
        {unit.attempts > 1 && <span class="sub">attempt {unit.attempts}</span>}
        {/* A unit that has written nothing for a day is not at work, whatever it last said of itself. */}
        <Tag tone={silent ? 'plain' : unit.state === 'working' ? 'leaf' : unit.state === 'failed' ? 'clay' : 'plain'}>
          {silent ? `silent for ${age(unit.last_at)}` : unit.state}
        </Tag>
      </div>
      {unit.activity && !silent && <span class="sub">Live: {unit.activity}</span>}
      {unit.last_line && <span class="sub">{unit.last_line}</span>}
      {unit.owes && <div class="owes">Owes: {unit.owes}</div>}
      {pulls && unit.pulls.map((pull) => <PullLink key={pull} pull={pull} />)}
    </li>
  );
}

function PullLink({ pull }: { pull: string }) {
  return (
    <a href={pull} target="_blank" rel="noreferrer">
      Pull request {pull.split('/').pop()}
    </a>
  );
}

function Units({ units, pulls }: { units: Unit[]; pulls?: boolean }) {
  return (
    <ul class="dt-units">
      {units.map((unit) => (
        <UnitItem key={unit.key} unit={unit} pulls={pulls} />
      ))}
    </ul>
  );
}

function OpenIn({ links }: { links: OpenLink[] }) {
  const [copied, setCopied] = useState<string>();
  const copy = async (link: OpenLink) => {
    try {
      await navigator.clipboard.writeText(link.copy!);
      setCopied(link.label);
    } catch {
      setCopied(undefined);
    }
  };
  return (
    <div class="dt-open">
      {links.map((link) =>
        link.href ? (
          <a key={link.label} class="btn" href={link.href} target="_blank" rel="noreferrer">
            {link.label}
          </a>
        ) : (
          <button key={link.label} type="button" onClick={() => copy(link)}>
            {copied === link.label ? 'Copied' : link.label}
          </button>
        ),
      )}
    </div>
  );
}

/** What the owner answered that is not carried out yet, and whether an agent took it up; or, for "Try again" and the like, just that they said so. */
function Answers({ detail, onRefresh }: { detail: PlanDetail; onRefresh: () => void }) {
  const { plan, recent_answers, dispatches } = detail;
  const answered = recent_answers.filter((ask) => ask.status === 'answered').slice(0, 2);
  const sent = (ask: Ask) => dispatches.findLast((dispatch: Dispatch) => dispatch.ask === ask.key);
  if (answered.length === 0) return plan.said && plan.cause?.kind !== 'unheard' ? <p class="dt-said">{saidWords(plan.said)}</p> : null;
  return (
    <>
      {answered.map((ask) => {
        const { tone, text } = pickup(sent(ask));
        const option = ask.answer !== undefined ? ask.options[ask.answer] : undefined;
        return (
          <div class="dt-said" key={ask.key}>
            <div>
              <b>You said “{[option && optionLabel(option), ask.note].filter(Boolean).join(': ')}”</b>
              <span>{ask.question}</span>
              <Tag tone={tone}>{text}</Tag>
            </div>
            <button type="button" onClick={() => void takeBack({ ...ask, plan_title: plan.title }, onRefresh)}>
              Take back
            </button>
          </div>
        );
      })}
    </>
  );
}

/** Where the plan stands in a sentence: why it is stuck, what the owner said since, what its agents wrote last, or that they wrote nothing. */
function Stands({ plan, children }: { plan: Plan; children: ComponentChildren }) {
  // What stood before a failure or an answer is told after it, and as past.
  const past = plan.cause !== undefined || plan.said !== undefined;
  return (
    <>
      {plan.cause && (
        <p class="dt-now">
          {causeWords(plan.cause)} <small>Stuck for {age(plan.cause.since)}.</small>
        </p>
      )}
      {children}
      {plan.now ? (
        <p class={past ? 'dt-text' : 'dt-now'}>
          {past && <b>Before that </b>}
          {plan.now} {plan.now_at && <small>Written {ago(plan.now_at)}.</small>}
        </p>
      ) : (
        !past && <p class="dt-now">{unsaid(plan)}</p>
      )}
      {!plan.now && plan.summary && <p class="dt-summary">{plan.summary}</p>}
    </>
  );
}

/** What an open ask leads to if the owner goes with the agent: they read it here before they open it. */
function Leads({ ask, repo }: { ask: Ask; repo: string }) {
  const pick = ask.recommended === undefined ? undefined : ask.options[ask.recommended];
  if (!pick) return null;
  const detail = optionDetail(pick, repo);
  return (
    <span class="leads">
      <b>{optionLabel(pick)}</b>
      {detail && `: ${detail}`}
    </span>
  );
}

function PlanBody({ detail, onRefresh }: { detail: PlanDetail; onRefresh: () => void }) {
  const { plan, units } = detail;
  const running = plan.waves.find((wave) => wave.state === 'running');
  const [openWaves, setOpenWaves] = useState<ReadonlySet<string>>(() => new Set(running ? [running.name] : []));
  const [busy, setBusy] = useState(false);
  const [parking, setParking] = useState(false);

  const toggleWave = (name: string) =>
    setOpenWaves((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const selectWaveFromChart = (name: string) => setOpenWaves((prev) => new Set(prev).add(name));

  const runAction = (run: () => Promise<unknown>, text: string, undo?: () => Promise<unknown>) => {
    setBusy(true);
    const put = undo && { label: 'Undo', run: () => void act(undo, { text: `${plan.title} is back at ${plan.stage}.` }, onRefresh) };
    void act(run, { text, undo: put }, onRefresh).finally(() => setBusy(false));
  };

  const openAsks = detail.asks.filter((ask) => ask.status === 'open');
  const snoozedAsks = detail.asks.filter((ask) => ask.status === 'snoozed');
  const visibleAsks = [...openAsks, ...snoozedAsks];
  const names = new Set(plan.waves.map((wave) => wave.name));
  const other = units.filter((unit) => !unit.wave || !names.has(unit.wave));
  const pulls = [...new Set(units.flatMap((unit) => unit.pulls))];
  const seenFiles = new Set<string>();
  const allAttachments = [...plan.attachments, ...detail.asks.flatMap((a) => a.attachments)].filter((f) => {
    const id = f.key ?? f.url ?? f.name;
    if (seenFiles.has(id)) return false;
    seenFiles.add(id);
    return true;
  });
  const linked = other.length + pulls.length + allAttachments.length;
  const targetUnit = pickSessionUnit(units);
  const links = openLinks({
    prompt: plan.prompt ?? `Carry on the ${plan.title} plan in ${plan.repo}.`,
    repo: plan.repo,
    session: targetUnit?.session && targetUnit.host ? { id: targetUnit.session, host: targetUnit.host } : undefined,
    folder: targetUnit?.folder,
  });

  // Offered only while nothing else is under way: a plan that waits on a decision is started by that decision.
  const kickoffTarget: { stage: Stage; label: string } | null =
    plan.state !== 'next' && plan.state !== 'idle'
      ? null
      : plan.stage === 'idea'
        ? { stage: 'proposal', label: 'Draft proposal' }
        : plan.stage === 'proposal'
          ? { stage: 'planned', label: 'Write plan' }
          : plan.stage === 'planned'
            ? { stage: 'building', label: 'Start build' }
            : null;

  const { tone, word } = stateTag(plan);
  const at = plan.waves.findIndex((wave) => wave.state !== 'done');
  const session = links.find((link) => link.label === 'Open session' || link.label === 'Copy resume command');

  return (
    <>
      <div class="dt-head">
        <p>
          <Tag tone={tone}>{word}</Tag>
          <b>{plan.project ?? NO_PROJECT}</b>
          <span>{ago(plan.last_at)}</span>
          {plan.landing && <LandingBadge landing={plan.landing} />}
        </p>
        <h1>{plan.title}</h1>
      </div>

      <Stands plan={plan}>
        <Answers detail={detail} onRefresh={onRefresh} />
      </Stands>
      {plan.stage === 'parked' && plan.parked && <ParkedNote parked={plan.parked} />}
      {plan.due && plan.state !== 'finished' && (
        <p class="dt-text">
          <b>Date</b> {dayWords(plan.due)}
        </p>
      )}
      {plan.waves.length > 0 && plan.state !== 'finished' && (
        <p class="dt-text">
          <b>Waves</b> {at < 0 ? `all ${plan.waves.length} done` : `${at + 1} of ${plan.waves.length}: ${plan.waves[at]!.name}`}
        </p>
      )}

      {plan.state === 'stuck' && <Unstick plan={plan} after={onRefresh} />}
      {(kickoffTarget || plan.state === 'quiet' || plan.stage === 'parked') && (
        <div class="dt-actions">
          {kickoffTarget && (
            <button
              type="button"
              class="primary"
              disabled={busy}
              onClick={() => runAction(() => client.kickoff(plan.key, kickoffTarget.stage), `${kickoffTarget.label}: sent. No agent has it yet.`)}
            >
              {kickoffTarget.label}
            </button>
          )}
          {plan.state === 'quiet' && (
            <button type="button" class="primary" disabled={busy} onClick={() => runAction(() => client.nudge(plan.key), 'Sent. No agent has it yet.')}>
              Ask an agent to carry on
            </button>
          )}
          {plan.stage === 'parked' && (
            <>
              <button
                type="button"
                class="primary"
                disabled={busy}
                onClick={() => runAction(() => client.unpark(plan.key), `Unparked to ${plan.parked?.from}`)}
              >
                Unpark
              </button>
              <button type="button" disabled={busy} onClick={() => setParking(true)}>
                Park again
              </button>
            </>
          )}
        </div>
      )}

      {visibleAsks.length > 0 && (
        <section>
          <h2>
            <span>Waits on you</span>
            <span>{visibleAsks.length}</span>
          </h2>
          <div class="grp">
            {visibleAsks.map((ask) => (
              <Row
                key={ask.key}
                href={href.review(ask.key, `plan:${plan.key}`)}
                rail={ask.type === 'sitting' ? 'sky' : ask.risk === 'high' ? 'clay' : 'sun'}
                title={ask.question}
                sub={
                  <>
                    <Leads ask={ask} repo={plan.repo} />
                    <span class="badges">
                      <AskTypeBadge ask={ask} />
                      {ask.status === 'snoozed' && <Tag tone="plain">{ask.parked ? 'parked' : 'snoozed'}</Tag>}
                      {ask.risk && <Score name="Risk" level={ask.risk} />}
                      {ask.due && <Tag tone="sun">{dayWords(ask.due)}</Tag>}
                    </span>
                  </>
                }
                right={<span class="meta">{ask.minutes} min</span>}
              />
            ))}
          </div>
        </section>
      )}

      {plan.doc && <PlanDocCard doc={plan.doc} preview={false} />}
      {session && (
        <div class="dt-session">
          <OpenIn links={[session]} />
        </div>
      )}

      <details class="dt-more">
        <summary>Everything else</summary>
        {plan.now && plan.summary && <p class="dt-summary">{plan.summary}</p>}
        <StagePath
          stage={plan.stage}
          onPick={(next) =>
            runAction(
              () => client.moveStage(plan.key, next),
              `Moved to ${next}`,
              () => client.moveStage(plan.key, plan.stage),
            )
          }
        />
        <div class="dt-actions">
          {plan.stage === 'done' && (
            <button type="button" disabled={busy} onClick={() => runAction(() => client.moveStage(plan.key, 'archived'), 'Archived plan')}>
              Archive
            </button>
          )}
          {(PARKABLE as readonly Stage[]).includes(plan.stage) && (
            <button type="button" disabled={busy} onClick={() => setParking(true)}>
              Park with a reason
            </button>
          )}
          {plan.stage !== 'dropped' && plan.stage !== 'archived' && plan.stage !== 'parked' && plan.state !== 'stuck' && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction(
                  () => client.moveStage(plan.key, 'dropped'),
                  'Dropped plan',
                  () => client.moveStage(plan.key, plan.stage),
                )
              }
            >
              Drop
            </button>
          )}
        </div>
        <Estimates plan={plan} />
        {plan.outcome && (
          <p class="dt-text">
            <b>Outcome</b> {plan.outcome}
          </p>
        )}
        {plan.why_now && (
          <p class="dt-text">
            <b>Why now</b> {plan.why_now}
          </p>
        )}
        {plan.link && (
          <p class="dt-text">
            <b>Document link</b>{' '}
            <a href={plan.link} target="_blank" rel="noreferrer" style={{ color: 'var(--sky)', textDecoration: 'underline' }}>
              {plan.link}
            </a>
          </p>
        )}

        {plan.waves.length > 0 && (
          <section>
            <WaveChart waves={plan.waves} units={units} onSelect={selectWaveFromChart} />
            <h2>
              <span>Waves</span>
              <span>{plural(plan.waves.length, 'wave')}</span>
            </h2>
            <div class="grp">
              {plan.waves.map((wave) => {
                const waveUnits = units.filter((unit) => unit.wave === wave.name);
                const isOpen = openWaves.has(wave.name);
                return (
                  <div class="dt-wave" key={wave.name}>
                    <button
                      type="button"
                      class="dt-wave-btn"
                      disabled={waveUnits.length === 0}
                      aria-expanded={isOpen && waveUnits.length > 0}
                      onClick={() => toggleWave(wave.name)}
                    >
                      <span class="name">{wave.name}</span>
                      {wave.gate && <span class="gate">{wave.gate}</span>}
                      <Tag tone={wave.state === 'running' ? 'leaf' : wave.state === 'done' ? 'ink' : 'plain'}>{wave.state}</Tag>
                    </button>
                    {isOpen && waveUnits.length > 0 && <Units units={waveUnits} />}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {linked > 0 && (
          <section>
            <h2>
              <span>Linked</span>
              <span>{linked}</span>
            </h2>
            {other.length > 0 && (
              <div class="grp">
                <div class="dt-wave">
                  <Units units={other} pulls={false} />
                </div>
              </div>
            )}
            {pulls.length > 0 && (
              <div class="dt-pulls">
                {pulls.map((pull) => (
                  <PullLink key={pull} pull={pull} />
                ))}
              </div>
            )}
            {allAttachments.length > 0 && (
              <div class="thumbs">
                {allAttachments.map((file) => (
                  <Thumb key={file.key ?? file.url ?? file.name} file={file} href={client.fileUrl(file)} />
                ))}
              </div>
            )}
          </section>
        )}

        <Rules rules={detail.rules} busy={busy} onDelete={(rule) => runAction(() => client.dropRule(rule.key), 'Deleted standing rule')} />

        {plan.events && plan.events.length > 0 && (
          <section>
            <h2>
              <span>Activity</span>
              <span>{plan.events.length}</span>
            </h2>
            <ol class="dt-timeline">
              {[...plan.events]
                .reverse()
                .slice(0, 8)
                .map((ev, i) => (
                  <li key={`${ev.at}-${i}`}>
                    <time>{shortTime(ev.at)}</time>
                    <span>{ev.text}</span>
                  </li>
                ))}
            </ol>
          </section>
        )}

        <h2>
          <span>Open in</span>
        </h2>
        <OpenIn links={links.filter((link) => link !== session)} />
      </details>

      {parking && (
        <ParkSheet
          plan={plan.key}
          parked={plan.parked}
          onParked={() => {
            setParking(false);
            say({ text: `Parked ${plan.title}` });
            onRefresh();
          }}
          onClose={() => setParking(false)}
        />
      )}
    </>
  );
}

/** A plan's page: its state, where it stands, what the owner said, what waits on them and what they can do, read in seconds. The rest is folded away. */
export function DetailScreen({ changed, plan }: ScreenProps & { plan: string }) {
  const [answer, setAnswer] = useState<PlanDetail>();
  const [error, setError] = useState<Error>();
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let current = true;
    client.plan(plan).then(
      (read) => {
        if (!current) return;
        setAnswer(read);
        setError(undefined);
      },
      (failure) => {
        if (!current) return;
        setAnswer(undefined);
        setError(failure instanceof Error ? failure : new Error(String(failure)));
      },
    );
    return () => {
      current = false;
    };
  }, [plan, changed, reload]);

  const place = lastPlace({ href: href.now(), label: 'Now' });
  return (
    <main>
      <a class="back" href={place.href}>
        ‹ {place.label}
      </a>
      {error instanceof Failed && error.status === 404 && <p class="note">No such plan</p>}
      {error && !(error instanceof Failed && error.status === 404) && (
        <p class="note" role="alert">
          Could not read the plan: {error.message}
          <button type="button" class="btn" onClick={() => setReload((n) => n + 1)}>
            Try again
          </button>
        </p>
      )}
      {!error && !answer && <p class="note">Reading the plan…</p>}
      {answer && answer.plan.key === plan && <PlanBody key={plan} detail={answer} onRefresh={() => setReload((n) => n + 1)} />}
    </main>
  );
}
