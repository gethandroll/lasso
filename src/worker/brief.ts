import { View } from '../shared/views';
import { DAY, FINISHED, inRepos, untaken } from './store/rules';
import { works } from './store/state';
import type { Store } from './store/types';

/** The most lines of each kind a repo shows; the rest are counted on one line. */
export const BRIEF_CAP = 6;
/** The longest line after its indent, so the brief reads on a phone. */
const WIDTH = 118;

type Section = { name: string; lines: string[] };

const clip = (text: string) => {
  const flat = text.split(/\s+/).filter(Boolean).join(' ');
  return flat.length <= WIDTH ? flat : `${flat.slice(0, WIDTH - 1)}…`;
};

/** A key without its repo, which the heading already says. */
const short = (key: string, repo: string) => (key.startsWith(`${repo}/`) ? key.slice(repo.length + 1) : key);

const age = (from: string, now: string) => {
  const minutes = Math.max(0, Math.round((Date.parse(now) - Date.parse(from)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
};

/**
 * What a coordinator needs to pick up its work, rebuilt from the records alone: per repo, the asks that wait on the owner,
 * the dispatches no session has picked up, what each unit owes, and the plans planned or building with their state, their
 * last unit and whether their `now` still holds. One line each, at most `BRIEF_CAP` of each kind per repo. `repos` narrows it; empty means every repo.
 */
export function brief(store: Store, repos: string[], now: string): string {
  const byRepo = new Map<string, { asks: string[]; dispatches: string[]; owes: string[]; plans: string[] }>();
  const of = (repo: string) => {
    let entry = byRepo.get(repo);
    if (!entry) byRepo.set(repo, (entry = { asks: [], dispatches: [], owes: [], plans: [] }));
    return entry;
  };

  const inbox = store.inbox(now);
  for (const ask of [...inbox.decisions, ...inbox.sittings.flatMap((sitting) => sitting.steps)]) {
    if (!inRepos(ask.repo, repos)) continue;
    const kind = ask.type === 'sitting' ? `${ask.where} ${ask.minutes}m` : ask.kind;
    of(ask.repo).asks.push(`${short(ask.key, ask.repo)} (${kind}, ${age(ask.asked, now)}): ${ask.question}`);
  }
  for (const dispatch of store.dispatches({ status: ['pending', 'cancelled'] })) {
    if (!untaken(dispatch) || !inRepos(dispatch.repo, repos)) continue;
    if (dispatch.lost && FINISHED.includes(store.plan(dispatch.plan, now)?.plan.stage ?? 'dropped')) continue;
    of(dispatch.repo).dispatches.push(`${dispatch.id} ${short(dispatch.ask ?? dispatch.plan, dispatch.repo)}: ${dispatch.summary}`);
  }
  for (const unit of store.owing()) {
    if (!inRepos(unit.repo, repos)) continue;
    of(unit.repo).owes.push(`${short(unit.key, unit.repo)}: ${unit.owes}`);
  }
  let toWrite = 0;
  const view = View.parse({ group: 'none', sort: 'priority', filters: { stage: ['building', 'planned'], ...(repos.length ? { repo: repos } : {}) } });
  for (const plan of store.plans(view, now).groups.flatMap((group) => group.plans)) {
    const unit = plan.last_unit;
    const landing = plan.landing ? ` [${plan.landing.where}]` : '';
    // A unit that has written nothing for a day is not at work, whatever it last said of itself.
    const doing = unit?.state === 'working' && !works(unit, now) ? 'silent' : unit?.state;
    const last = unit ? ` · ${unit.title} ${doing}${unit.last_line || unit.activity ? `: ${unit.last_line ?? unit.activity}` : ''}` : '';
    const stale =
      plan.now_at === undefined ? ' · no now' : Date.parse(plan.last_at) - Date.parse(plan.now_at) >= DAY ? ` · now is ${age(plan.now_at, now)} old` : '';
    if (stale) toWrite++;
    of(plan.repo).plans.push(`${plan.stage} ${short(plan.key, plan.repo)}${landing} · ${plan.state}${stale} · ${plan.title}${last}`);
  }

  if (byRepo.size === 0) return 'Nothing in motion.';
  const out: string[] = [];
  for (const [repo, entry] of [...byRepo].sort(([a], [b]) => a.localeCompare(b))) {
    out.push(repo);
    const sections: Section[] = [
      { name: 'ask', lines: entry.asks },
      { name: 'sent', lines: entry.dispatches },
      { name: 'owes', lines: entry.owes },
      { name: 'plan', lines: entry.plans },
    ];
    for (const { name, lines } of sections) {
      for (const line of lines.slice(0, BRIEF_CAP)) out.push(`  ${clip(`${name} ${line}`)}`);
      if (lines.length > BRIEF_CAP) out.push(`  ${name} +${lines.length - BRIEF_CAP} more`);
    }
  }
  if (toWrite > 0) out.push(`Put \`now\` on the ${toWrite} marked: where each plan stands and what comes next, in plain words.`);
  return out.join('\n');
}
