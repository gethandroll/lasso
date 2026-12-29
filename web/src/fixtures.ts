import type { Ask, Plan, Unit } from '../../src/shared/records';
import type { InboxAnswer, InboxAsk, NowAnswer, PlanDetail, PlanLine } from '../../src/shared/views';

// Sample records for screen tests, after the mockups (docs/design/mockups.html). Made up; nothing here is live.

const at = '2026-12-09T09:00:00.000Z';
const plan = (over: Partial<Plan> & Pick<Plan, 'key' | 'title'>): Plan => ({
  repo: 'acme/kite',
  stage: 'building',
  state: 'moving',
  project: over.repo === 'acme/lasso' ? 'Dev' : 'Kite',
  last_at: at,
  priority: 'med',
  waves: [],
  attachments: [],
  captured: at,
  moved: at,
  events: [],
  ...over,
});

export const iosApp = plan({
  key: 'acme/kite/ios-app',
  title: 'iOS app',
  state: 'waits on you',
  priority: 'high',
  outcome: 'Kite on the App Store.',
  due: '2026-12-18',
  est_agent_hours: 6,
  agent_hours: 4.5,
  prompt: 'Continue the iOS app plan: read docs/plans/PLAN-ios-app.md and report where wave 2 stands.',
  waves: [
    { name: 'Contract', state: 'done' },
    { name: 'Shell', gate: 'Gate 1', state: 'done' },
    { name: 'Push and links', gate: 'Gate 2', state: 'running' },
    { name: 'Store listing', state: 'waiting' },
  ],
  attachments: [{ name: 'wave-chart.svg', type: 'image/svg+xml', key: 'acme/kite/ios-app/wave-chart.svg' }],
});
export const cron = plan({ key: 'acme/kite/script-cron', title: 'Script cron', priority: 'med', agent_hours: 2 });
export const lasso = plan({
  key: 'acme/lasso/mvp',
  title: 'Lasso MVP',
  repo: 'acme/lasso',
  state: 'next',
  stage: 'planned',
  priority: 'high',
});
export const idea = plan({ key: 'acme/kite/share-sheet', title: 'Share sheet target', stage: 'idea', state: 'idle', priority: 'low' });

export const units: Unit[] = [
  {
    key: 'acme/kite/ios-app/push',
    plan: iosApp.key,
    wave: 'Push and links',
    title: 'Push registration',
    state: 'done',
    host: 'cloud',
    session: 'session_01abc',
    attempts: 1,
    pulls: ['https://github.com/acme/kite/pull/390'],
    last_line: 'Landed.',
    last_at: at,
  },
  {
    key: 'acme/kite/ios-app/links',
    plan: iosApp.key,
    wave: 'Push and links',
    title: 'Universal links',
    session_title: 'Universal links fix',
    state: 'working',
    host: 'local',
    session: '5c1d2e',
    folder: '/srv/kite',
    attempts: 2,
    pulls: [],
    last_line: 'Fix round 1: the association file.',
    last_at: at,
  },
  { key: 'acme/kite/ios-app/shell', plan: iosApp.key, wave: 'Shell', title: 'App shell', state: 'done', attempts: 1, pulls: [], last_at: at },
];

export const gate: Ask = {
  key: 'acme/kite/ios-app/gate-2',
  on: { plan: iosApp.key, wave: 'Push and links' },
  type: 'decision',
  kind: 'gate',
  question: 'Gate 2 passed 9 of 10 items: land it with the one open?',
  options: [{ label: 'Land it', effect: 'advance' }, { label: 'Fix first' }, { label: 'Stop the plan', effect: 'drop' }],
  recommended: 0,
  summary: 'Item 7, the badge count, fails on iOS 17 only. A fix row is ready and does not block the store listing.',
  attachments: [
    { name: 'gate-2.png', type: 'image/png', key: 'acme/kite/ios-app/gate-2.png' },
    { name: 'badge.png', type: 'image/png', key: 'acme/kite/ios-app/badge.png' },
  ],
  prompt: 'Review gate 2 of the iOS app plan with me: show the failing item and the fix row.',
  where: 'phone',
  minutes: 2,
  status: 'open',
  asked: at,
};
export const proposal: Ask = {
  key: 'acme/lasso/mvp/agree',
  on: { plan: lasso.key },
  type: 'decision',
  kind: 'plan',
  question: 'Agree the plan?',
  summary: 'Starts wave 1 of Lasso MVP once agreed. Send back keeps it in planned for another review pass.',
  options: [{ label: 'Agree', effect: 'advance' }, { label: 'Send back' }],
  recommended: 0,
  attachments: [{ name: 'PLAN-mvp.md', type: 'text/markdown', url: 'https://example.com/PLAN-mvp.md' }],
  where: 'phone',
  minutes: 5,
  status: 'open',
  asked: at,
};
export const step: Ask = {
  key: 'acme/kite/ios-app/testflight',
  on: { plan: iosApp.key },
  type: 'sitting',
  kind: 'question',
  question: 'Install the TestFlight build and open a shared link.',
  options: [],
  attachments: [],
  where: 'device',
  surface: 'iPhone',
  minutes: 5,
  status: 'open',
  asked: at,
};
export const deskStep: Ask = {
  ...step,
  key: 'acme/kite/ios-app/signing',
  question: 'Approve the signing certificate in Xcode.',
  where: 'desk',
  surface: 'Xcode',
  minutes: 10,
};

const inboxAsk = (ask: Ask, of: Plan): InboxAsk => ({
  ...ask,
  plan_title: of.title,
  repo: of.repo,
  project: of.project,
  plan_priority: of.priority,
  plan_due: of.due,
  plan_stage: of.stage,
  plan_doc: of.doc,
  plan_landing: of.landing,
});
export const inbox: InboxAnswer = {
  decisions: [inboxAsk(gate, iosApp), inboxAsk(proposal, lasso)],
  sittings: [
    { where: 'device', minutes: 5, steps: [inboxAsk(step, iosApp)] },
    { where: 'desk', minutes: 10, steps: [inboxAsk(deskStep, iosApp)] },
  ],
  later: [],
  recent: [],
  open_count: 4,
};
export const detail: PlanDetail = { plan: iosApp, units, asks: [gate, step], recent_answers: [], dispatches: [], rules: [] };

/** A plan as Now lists it. */
export const line = (over: Partial<PlanLine> & Pick<PlanLine, 'title' | 'state'>): PlanLine => ({
  key: `acme/kite/${over.title.toLowerCase().replace(/\W+/g, '-')}`,
  repo: 'acme/kite',
  project: 'Kite',
  stage: 'building',
  last_at: at,
  ...over,
});
export const quiet: NowAnswer = { stuck: [], waiting: [], moving: [], quiet: [], finished: [], next: [], decisions: [], tasks: [] };
