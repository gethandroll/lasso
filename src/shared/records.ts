import { z } from 'zod';
import type { Caller } from './caller';
import { pullLink } from './github';
import { PROJECTS } from './projects';
import { Standing, type Rule } from './standing';

// The record shapes agents write and the owner reads. The agreed design is docs/design/DESIGN.md.

/**
 * `parked` is a plan kept, with its document and decisions, but out of view until the owner brings it back;
 * `archived` a done plan the owner no longer wants to see; `dropped` one that was never finished.
 */
export const STAGES = ['idea', 'proposal', 'planned', 'building', 'done', 'parked', 'archived', 'dropped'] as const;
/** The stages a plan can be parked from, and so the stages unparking puts it back at. */
export const PARKABLE = ['idea', 'proposal', 'planned', 'building'] as const;
/**
 * Where a plan stands, worked out on read (`standing` in src/worker/store/state.ts), distinct from its lifecycle stage:
 * - `stuck`: its last unit failed, an answer was not picked up within an hour, or nobody wrote for a day after Lasso's nudge
 * - `waits on you`: an open ask, and nothing in it moves
 * - `moving`: a unit is working and wrote in the last 24 hours, or an answer is fresh
 * - `quiet`: building, and none of these
 * - `next`: planned or proposed, and none of these
 * - `finished`: done or archived, whatever its units say
 * - `idle`: an idea, or parked or dropped: nobody is meant to be on it
 */
export const STATES = ['stuck', 'waits on you', 'moving', 'quiet', 'next', 'idle', 'finished'] as const;
export const UNIT_STATES = ['working', 'idle', 'done', 'failed'] as const;
export const WAVE_STATES = ['waiting', 'running', 'done'] as const;
export const ASK_TYPES = ['decision', 'sitting'] as const;
/** `idea` asks "Worth a write-up?", `proposal` "Take it on?", `plan` "Agree the plan?", `release` "Release?". */
export const ASK_KINDS = ['idea', 'proposal', 'plan', 'gate', 'release', 'question'] as const;
export const ASK_STATUSES = ['open', 'snoozed', 'answered', 'done', 'dropped'] as const;
export const PRIORITIES = ['high', 'med', 'low'] as const;
export const RISKS = ['low', 'med', 'high'] as const;
/** How easily a decision is taken back once made. */
export const UNDOS = ['easy', 'hard', 'never'] as const;
export const PLACES = ['phone', 'desk', 'device'] as const;
export const LANDING_WHERES = ['branch', 'pr', 'preview', 'main'] as const;
export const DISPATCH_KINDS = ['answer', 'permission', 'kickoff', 'nudge'] as const;
export const DISPATCH_STATUSES = ['pending', 'claimed', 'done', 'cancelled'] as const;
export const EVENT_KINDS = ['stage', 'doc', 'ask', 'answer', 'pickup', 'landing', 'kickoff', 'rule'] as const;

/** The stage an ask of each kind moves its plan out of, when the answer chosen advances. */
export const KIND_MOVES: Partial<Record<(typeof ASK_KINDS)[number], [from: Stage, to: Stage]>> = {
  idea: ['idea', 'proposal'],
  proposal: ['proposal', 'planned'],
  plan: ['planned', 'building'],
  release: ['building', 'done'],
};

/** QuickTime is left out: Chrome does not play it. */
export const FILE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
  'video/mp4',
  'video/webm',
  'application/pdf',
  'text/html',
  'text/markdown',
] as const;
/** Room for about two minutes of a filmed screen as mp4, or 40 seconds as webm; an upload is held whole in the object's memory. */
export const FILE_MAX_BYTES = 10 * 1024 * 1024;

const key = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w.@-]+(\/[\w.@-]+)*$/, 'a key is words joined by "/"');
const line = z.string().min(1).max(300);
/**
 * A name an agent gives itself, shown to the owner between quotes: nothing that could end the quotes or hide is let in. Marks
 * sit on a letter or a digit; the second pattern holds the letters that are invisible or look like quotes.
 */
const statedName = z
  .string()
  .trim()
  .max(40)
  .refine(
    (name) =>
      /[\p{L}\p{N}]/u.test(name) && /^(?:[\p{L}\p{N}]\p{M}*|[ .,'()/_&+:-])+$/u.test(name) && !/[\p{Default_Ignorable_Code_Point}\u02B0-\u02FF]|''/u.test(name),
    "a name has a letter or a digit, and only letters, digits, spaces or marks like - . ' ( ) /: no quotes, line breaks or hidden characters",
  );
/** A link Lasso shows or opens: http or https only, never `javascript:` or `data:`. */
export const webUrl = z.url({ protocol: /^https?$/ });
const words = (max: number) => line.refine((text) => text.trim().split(/\s+/).length <= max, `at most ${max} words`);

/** A file kept by Lasso (`key`, read at /api/files/<key>) or a link to one kept elsewhere (`url`). */
export const Attachment = z
  .object({ name: line, type: z.string().min(1).max(100), key: key.optional(), url: webUrl.optional() })
  .refine((file) => Boolean(file.key) !== Boolean(file.url), 'an attachment has a key or a url, not both');
export type Attachment = z.infer<typeof Attachment>;

/** A plan's ordered step as written: its name and an optional gate. Its state is never written: `waveStates` works it out on read. */
export const Wave = z.object({ name: line, gate: line.optional() });
export type Wave = z.infer<typeof Wave>;
export type WaveState = (typeof WAVE_STATES)[number];
/** A wave as read, with the state its units and gate give it. */
export type WaveView = Wave & { state: WaveState };

/** Where the plan's code has landed: branch, PR, preview deploy, or main. */
export const Landing = z.object({
  where: z.enum(LANDING_WHERES),
  url: webUrl.optional(),
  pr: webUrl.optional(),
  commit: z.string().max(64).optional(),
  at: z.string().optional(),
  /** The key of the standing rule a merge was made under, when no ask was: the plan's activity names it. */
  rule: key.optional(),
});
export type Landing = z.infer<typeof Landing>;

/** The living plan document that matures with the plan from idea through build and release. */
export const PlanDoc = z
  .object({
    key: key.optional(),
    url: webUrl.optional(),
    path: line.optional(),
    updated: z.string().optional(),
    stage: z.enum(STAGES).optional(),
  })
  .refine((doc) => Boolean(doc.key || doc.url || doc.path), 'a plan doc has a key, url, or path');
export type PlanDoc = z.infer<typeof PlanDoc>;

/** One entry in a plan's compact activity timeline, so context survives delays and session restarts. */
export const PlanEvent = z.object({
  at: z.string(),
  kind: z.enum(EVENT_KINDS),
  text: z.string().max(300),
  actor: z.string().max(120).optional(),
});
export type PlanEvent = z.infer<typeof PlanEvent>;

/** What an agent or a person writes about a plan. `state`, `captured`, `moved` and `events` are the store's. */
export const PlanInput = z.object({
  key,
  /** `<owner>/<name>`, or the project's own name for work that has no repository. */
  repo: line,
  /** The project the plan is in; left out, it is read from the repository (`projectOf`). */
  project: z.enum(PROJECTS).optional(),
  title: z.string().trim().min(1).max(100),
  stage: z.enum(STAGES).default('idea'),
  owner: line.optional(),
  /** What the plan does and how, in a few sentences: what the owner reads first on its detail. */
  summary: z.string().max(2000).optional(),
  /** Where the plan stands and what comes next, in one or two plain sentences: the line the owner reads on Now. */
  now: z.string().trim().min(1).max(160).optional(),
  priority: z.enum(PRIORITIES).default('med'),
  /** Set by the hook that makes a plan for a session: the store moves such a plan to `done` with its units when landed. Sent with stage `building`, it never moves a plan already there. */
  session_made: z.boolean().optional(),
  rank: z.number().optional(),
  outcome: z.string().max(2000).optional(),
  why_now: z.string().max(2000).optional(),
  link: webUrl.optional(),
  doc: PlanDoc.optional(),
  landing: Landing.optional(),
  waves: z.array(Wave).max(20).default([]),
  due: z.iso.date().optional(),
  est_agent_hours: z.number().nonnegative().optional(),
  agent_hours: z.number().nonnegative().optional(),
  attachments: z.array(Attachment).max(20).default([]),
  prompt: z.string().max(8000).optional(),
});
export type PlanInput = z.input<typeof PlanInput>;
/**
 * What an edit of a plan sends: the key, and only the fields it changes. A field left out keeps its stored value and
 * one sent as `null` is cleared. `repo` and `title` are needed only to create a plan; the defaults apply only then.
 */
export const PlanEdit = z.object({
  key,
  repo: PlanInput.shape.repo.optional(),
  project: PlanInput.shape.project.nullable(),
  title: PlanInput.shape.title.optional(),
  stage: PlanInput.shape.stage.unwrap().optional(),
  owner: PlanInput.shape.owner.nullable(),
  summary: PlanInput.shape.summary.nullable(),
  now: PlanInput.shape.now.nullable(),
  priority: PlanInput.shape.priority.unwrap().optional(),
  session_made: PlanInput.shape.session_made,
  rank: PlanInput.shape.rank.nullable(),
  outcome: PlanInput.shape.outcome.nullable(),
  why_now: PlanInput.shape.why_now.nullable(),
  link: PlanInput.shape.link.nullable(),
  doc: PlanInput.shape.doc.nullable(),
  landing: PlanInput.shape.landing.nullable(),
  waves: PlanInput.shape.waves.unwrap().nullable().optional(),
  due: PlanInput.shape.due.nullable(),
  est_agent_hours: PlanInput.shape.est_agent_hours.nullable(),
  agent_hours: PlanInput.shape.agent_hours.nullable(),
  attachments: PlanInput.shape.attachments.unwrap().nullable().optional(),
  prompt: PlanInput.shape.prompt.nullable(),
});
export type PlanEdit = z.input<typeof PlanEdit>;
export type Stage = (typeof STAGES)[number];
export type Priority = (typeof PRIORITIES)[number];
export type LandingWhere = (typeof LANDING_WHERES)[number];
/** The CSS variable each stage is coloured with, wherever a stage is named. */
export const STAGE_COLOURS: Record<Stage, string> = {
  idea: '--soft',
  proposal: '--sky',
  planned: '--plum',
  building: '--leaf',
  done: '--ink',
  parked: '--mute',
  archived: '--mute',
  dropped: '--clay',
};
export type State = (typeof STATES)[number];

/** What the owner says when they park a plan, all of it optional: why, and when it comes back, as a date or as a trigger in words. */
export const ParkInput = z
  .object({
    reason: z.string().trim().min(1).max(300).optional(),
    /** An ISO time after now: the page sends 8am on the day the owner picks, in their time zone. */
    until: z.iso.datetime().optional(),
    when: z.string().trim().min(1).max(300).optional(),
  })
  .refine((park) => !(park.until && park.when), 'a plan comes back on a date or on a trigger, not both');
export type ParkInput = z.input<typeof ParkInput>;
/**
 * A parked plan's record of it: the stage it was parked from and goes back to, when it was parked, why if the owner said, and, for a plan
 * with a date, `step`, the key of the sitting step that opens in the inbox on that date.
 */
export const Parked = z.object({
  from: z.enum(PARKABLE),
  at: z.string(),
  reason: z.string().max(300).optional(),
  until: z.iso.datetime().optional(),
  when: z.string().max(300).optional(),
  step: z.string().optional(),
});
export type Parked = z.infer<typeof Parked>;

/** A plan as the store keeps it: what was written, and the store's own `captured`, `moved`, `wrote_at` (the last edit), `now_at` (when `now` was written), `events` and `parked`. */
export type StoredPlan = z.output<typeof PlanInput> & {
  captured: string;
  moved: string;
  wrote_at?: string;
  now_at?: string;
  events: PlanEvent[];
  parked?: Parked;
};
/**
 * Why a plan is stuck, and since when. `failed` carries the failed unit's own last line, `unheard` what the owner said that
 * nobody picked up; `silent` is a plan nobody wrote on for a day after Lasso asked.
 */
export type Cause = { kind: 'failed' | 'unheard' | 'silent'; since: string; text?: string };
/** The last thing the owner said on a plan that its `now` does not speak of yet; `taken_at` once an agent took it up. */
export type Said = { text: string; at: string; taken_at?: string };
/**
 * A plan as read: the stored plan with its project, its state and each wave's state worked out. `last_at` is when
 * anyone last wrote on it.
 */
export type Plan = Omit<StoredPlan, 'waves'> & { state: State; waves: WaveView[]; last_at: string; cause?: Cause; said?: Said };

/** One agent's share of a plan's wave. Sessions and fix rounds are attempts on it, not records of their own. */
export const UnitInput = z.object({
  key,
  plan: key,
  wave: line.optional(),
  title: line,
  state: z.enum(UNIT_STATES).default('working'),
  host: z.enum(['cloud', 'local']).optional(),
  session: z.string().max(200).optional(),
  /** Exact Claude Code session name, so units match the user's session list. */
  session_title: z.string().max(200).optional(),
  /** Current live tool breadcrumb (e.g. "Running pnpm test", "Editing swipe.tsx"). */
  activity: z.string().max(200).optional(),
  branch: z.string().max(200).optional(),
  folder: z.string().max(500).optional(),
  attempts: z.number().int().nonnegative().default(1),
  last_line: z.string().max(500).optional(),
  pulls: z.array(webUrl).max(20).default([]),
  owes: z.string().max(500).optional(),
});
export type UnitInput = z.input<typeof UnitInput>;
/** What `put_unit` takes: a unit whose `title` is needed only to create it, and kept on an edit that leaves it out. */
export const UnitPut = UnitInput.extend({ title: UnitInput.shape.title.optional() });
export type UnitPut = z.input<typeof UnitPut>;
/** `started_at` is when it last began to work, for a unit that has. */
export type Unit = z.output<typeof UnitInput> & { last_at: string; started_at?: string };

export const Option = z.object({
  label: words(6),
  detail: z.string().max(300).optional(),
  /** What choosing it does to the plan the ask hangs on: move it on a stage, or drop it. */
  effect: z.enum(['advance', 'drop']).optional(),
  /**
   * The stage choosing it moves the plan straight to, whatever stage it is at: how an agent proposes a move the
   * evidence shows, such as a plan whose work has landed to `done`, for the owner to confirm with one tap. Never `parked`.
   */
  stage: z.enum(STAGES.filter((stage) => stage !== 'parked') as [Stage, ...Stage[]]).optional(),
  /** Optional thumbnail attachment representing this option. */
  attachment: Attachment.optional(),
  /** On a permission relay, what choosing it tells Claude Code: run the tool or block it. */
  behavior: z.enum(['allow', 'deny']).optional(),
  /**
   * On a land ask: choosing it also sets a standing rule for the plan's repo. Lasso shows its own label and words for
   * such an option, never the agent's, and it is never the recommended one, so only a deliberate tick sets a rule.
   */
  standing: Standing.optional(),
});
export type Option = z.infer<typeof Option>;
const OptionMove = Option.refine((option) => !(option.effect && option.stage), 'an option moves the plan by effect or to a stage, not both');

/** The fewest characters a decision's summary may have: a floor against an empty one, not a measure of a good one. */
export const SUMMARY_MIN = 80;
export const SUMMARY_RULE = 'a decision carries a summary of what is decided, what each option leads to and what the agent recommends';

/** What the owner is asked. It hangs on exactly one plan, wave or unit, and is never free text. */
export const AskInput = z
  .object({
    key,
    on: z
      .object(
        { plan: key, wave: line.optional(), unit: key.optional() },
        'an object naming what the ask hangs on: {"plan": "<plan key>"}, with "wave" or "unit" beside it if narrower',
      )
      .refine((on) => !(on.wave && on.unit), 'an ask hangs on one thing'),
    type: z.enum(ASK_TYPES),
    kind: z.enum(ASK_KINDS).default('question'),
    /** The name the filer gives itself, such as "Grok Bot": its own word, which Lasso cannot check and never shows as checked. */
    stated_name: statedName.optional(),
    /** On a land ask, the pull request it asks to land, kept in one spelling: at most one ask waiting on the owner has it. */
    lands: z
      .string()
      .transform((url, ctx) => {
        const link = pullLink(url);
        if (link) return link;
        ctx.addIssue({ code: 'custom', message: 'give the full link of the pull request: https://github.com/<owner>/<repo>/pull/<number>' });
        return z.NEVER;
      })
      .optional(),
    question: line.refine((text) => !/[.?!]\s+\S/.test(text.trim()), 'one sentence'),
    options: z.array(OptionMove).max(4).default([]),
    recommended: z.number().int().nonnegative().optional(),
    summary: z.string().max(2000).optional(),
    /** Why the decision matters: what goes wrong, or waits, if it is made badly or late. */
    why: z.string().max(500).optional(),
    risk: z.enum(RISKS).optional(),
    undo: z.enum(UNDOS).optional(),
    attachments: z.array(Attachment).max(20).default([]),
    prompt: z.string().max(8000).optional(),
    where: z.enum(PLACES).default('phone'),
    /** Tool/context tag for batching hands-on tasks (e.g. "GitHub", "Mac", "Cloudflare", "iPhone"). */
    surface: z.string().trim().min(1).max(60).optional(),
    /** Present for Claude Code Channel permission relays (`claude/channel/permission`). */
    permission_id: z.string().min(1).max(120).optional(),
    minutes: z.number().positive().max(480).default(1),
    /** The day a task must be done by, when there is a real one. The owner is told the day before. */
    due: z.iso.date().optional(),
    closes_when: z.string().max(500).optional(),
  })
  .superRefine((ask, ctx) => {
    if (ask.type === 'decision') {
      if (ask.due !== undefined) ctx.addIssue({ code: 'custom', path: ['due'], message: "only a sitting step has a due date: a decision takes its plan's" });
      if (ask.options.length < 2) ctx.addIssue({ code: 'custom', path: ['options'], message: 'a decision has 2 to 4 options' });
      if (ask.recommended === undefined || ask.recommended >= ask.options.length)
        ctx.addIssue({ code: 'custom', path: ['recommended'], message: 'a decision names the option the agent recommends' });
      if ((ask.summary?.trim().length ?? 0) < SUMMARY_MIN) ctx.addIssue({ code: 'custom', path: ['summary'], message: SUMMARY_RULE });
    } else {
      if (ask.options.length > 0) ctx.addIssue({ code: 'custom', path: ['options'], message: 'a sitting step has no options' });
      for (const name of ['why', 'risk', 'undo'] as const)
        if (ask[name] !== undefined) ctx.addIssue({ code: 'custom', path: [name], message: `a sitting step has no ${name}: only a decision is scored` });
    }
    const standing = ask.options.findIndex((option) => option.standing);
    if (standing >= 0 && ask.options.filter((option) => option.standing).length > 1)
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'a decision offers at most one standing rule' });
    if (standing >= 0 && ask.recommended === standing)
      ctx.addIssue({ code: 'custom', path: ['recommended'], message: 'a standing rule is never the recommended option: the owner ticks it themselves' });
    if (standing >= 0 && ask.lands === undefined)
      ctx.addIssue({
        code: 'custom',
        path: ['lands'],
        message: 'a standing rule is offered only on an ask to land a pull request: name that pull request here',
      });
    if (standing >= 0 && ask.permission_id !== undefined)
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'a permission relay sets no standing rule' });
    if (ask.permission_id !== undefined && ask.options.some((option) => option.behavior === undefined))
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'every option of a permission relay says whether it allows or denies' });
    if ((ask.kind === 'proposal' || ask.kind === 'plan') && ask.attachments.length === 0)
      ctx.addIssue({ code: 'custom', path: ['attachments'], message: `a ${ask.kind} is reviewed from at least one attachment` });
  });
export type AskInput = z.input<typeof AskInput>;
export const AskStatus = z.enum(ASK_STATUSES);
export type AskStatus = (typeof ASK_STATUSES)[number];
/**
 * `until` is when a snoozed ask opens again; `note` holds the owner's custom reply ("Say something else");
 * `previous_stage` records the plan's prior stage when an answer advanced it, enabling undo/reopen;
 * `parked` marks an ask snoozed because its plan was parked: it does not wake on its own, and opens when the plan is unparked.
 * `filed_by` is all Lasso itself knows of who filed last: an agent's service token, which several agents share, or a
 * person's sign-in. It is absent on an ask filed before it was kept.
 * `reminded` is the due date the owner was last told of: a task whose date moves is told of again.
 */
export type Ask = z.output<typeof AskInput> & {
  status: AskStatus;
  asked: string;
  filed_by?: Caller['kind'];
  answer?: number;
  note?: string;
  reason?: string;
  closed?: string;
  until?: string;
  previous_stage?: Stage;
  parked?: true;
  reminded?: string;
};

/** One queued handoff from a person's action in Lasso to a live channel session, foreman, or hook. */
export const Dispatch = z.object({
  id: z.string().min(1).max(120),
  kind: z.enum(DISPATCH_KINDS),
  status: z.enum(DISPATCH_STATUSES),
  plan: key,
  repo: line,
  unit: key.optional(),
  ask: key.optional(),
  session: z.string().max(200).optional(),
  folder: z.string().max(500).optional(),
  branch: z.string().max(200).optional(),
  target_stage: z.enum(STAGES).optional(),
  permission_id: z.string().max(120).optional(),
  behavior: z.enum(['allow', 'deny']).optional(),
  prompt: z.string().max(8000),
  summary: z.string().max(500),
  /** Set on a nudge Lasso sent by itself: it is nothing the owner said, so it makes no plan move. */
  by: z.literal('lasso').optional(),
  /** On "Send it again": the ids of what the owner said before that nobody took, handed on with this one and taken with it. */
  resends: z.array(z.string()).optional(),
  /** Set when Lasso closed it with nobody having taken it: its session ended, its plan did, or it waited too long. */
  lost: z.literal(true).optional(),
  created_at: z.string(),
  claimed_at: z.string().optional(),
  claimed_by: z.string().optional(),
  done_at: z.string().optional(),
});
export type Dispatch = z.infer<typeof Dispatch>;
export type DispatchStatus = (typeof DISPATCH_STATUSES)[number];

/** Which session is asking: its repo (`owner/name`), branch, optional bound plan key, and Claude Code session id. */
export const SessionQuery = z.object({
  repo: line,
  branch: line,
  session: z.string().min(1).max(200),
  plan: key.optional(),
  since: z.iso.datetime().optional(),
});
export type SessionQuery = z.infer<typeof SessionQuery>;
/**
 * What a session is told about itself: its unit and plan, open asks, recently settled asks,
 * pending dispatches targeting it, and active plans in the same repo for linking when unbound.
 */
export type SessionView = {
  unit: Unit | null;
  plan: Plan | null;
  open: Ask[];
  settled: Ask[];
  dispatches: Dispatch[];
  repo_plans: { key: string; title: string; stage: Stage }[];
  /** The standing rules the owner set for the session's repo: the only source an agent may act on one from. */
  rules: Rule[];
};
/**
 * The plan a session on a branch belongs to: `<owner>/<repo>/<branch>`, with every character of the branch a key
 * cannot hold (a `/` among them) written as `-`. The plugin's hooklib.py makes keys by the same rule.
 */
export const sessionPlanKey = (repo: string, branch: string) => `${repo}/${branch.replace(/[^\w.@-]/g, '-')}`;
/** The unit a session on a branch is, when no unit carries its session id. */
export const sessionUnitKey = (repo: string, branch: string) => `${sessionPlanKey(repo, branch)}/session`;

/** A browser's push subscription, as `PushSubscription.toJSON()` gives it. */
export const PushSubscriptionInput = z.object({ endpoint: z.url(), keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }) });
export type PushSubscriptionInput = z.infer<typeof PushSubscriptionInput>;
/**
 * What a push carries to the service worker: the notice's words, how long and `where` (the project), the first ask it is
 * about (`key`), and the address in the app a tap opens. A notice replaces the one with its `tag`.
 */
export type PushPayload = { key: string; question: string; minutes: number; where: string; tag: string; url: string; silent: boolean };
