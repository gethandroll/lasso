import { buildPushPayload } from '@block65/webcrypto-web-push';
import { z } from 'zod';
import { NO_PROJECT, noticeTag } from '../shared/projects';
import { PushSubscriptionInput, type Ask, type PushPayload } from '../shared/records';
import { refuse, type Ctx, type Routes } from './ctx';

/** The secret half of the push keys. Typed here because env.d.ts is generated from wrangler.jsonc, which holds no secrets. */
type PushEnv = Env & { VAPID_PRIVATE_KEY?: string };

/** How long a push service keeps a push for a browser that is away: a day. */
const TTL = 86400;

const Forget = z.object({ endpoint: z.string().min(1) });

/** The public push key a page subscribes with, or null while either half is unset. */
export const vapidPublicKey = (env: Env): string | null => (env.VAPID_PUBLIC_KEY && (env as PushEnv).VAPID_PRIVATE_KEY ? env.VAPID_PUBLIC_KEY : null);

/** POST /api/push/subscribe keeps a browser's subscription; DELETE, with `{ endpoint }`, forgets it. Only a person may call either. */
export const pushRoutes: Routes = async (request, ctx) => {
  if (new URL(request.url).pathname !== '/api/push/subscribe' || (request.method !== 'POST' && request.method !== 'DELETE')) return null;
  if (ctx.caller.kind !== 'person') return refuse(403, 'only a person');
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return refuse(400, 'send application/json');
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return refuse(400, 'the body is not JSON');
  }
  if (request.method === 'POST') ctx.store.putSubscription(PushSubscriptionInput.parse(body));
  else ctx.store.dropSubscription(Forget.parse(body).endpoint);
  return new Response(null, { status: 204 });
};

/** A project's name as a notice's tag and address take it. */
const inbox = (project: string, list: 'decisions' | 'tasks') => `/#/inbox?project=${encodeURIComponent(project)}&list=${list}`;
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const minutes = (asks: Ask[]) => Math.ceil(asks.reduce((sum, ask) => sum + ask.minutes, 0));
const toAsk = (ask: Ask) => `/#/ask/${encodeURIComponent(ask.key)}`;
const projectName = (ctx: Ctx, ask: Ask): string => ctx.store.plan(ask.on.plan, ctx.now())?.plan.project ?? NO_PROJECT;

function byProject<T>(items: T[], ask: (item: T) => Ask, ctx: Ctx): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const project = projectName(ctx, ask(item));
    map.set(project, [...(map.get(project) ?? []), item]);
  }
  return map;
}

/**
 * Tells the owner of the decisions among `opened`, asks that just became open: one notice for each project, which replaces
 * the project's last one. It sounds only when the project had no decision open before; after that its number changes
 * silently. A permission always sounds, and is what the notice says: a session stands still for it that moment. A task sends nothing here: only `notifyDated` tells of one.
 */
export async function notifyOpened(ctx: Ctx, opened: Ask[]): Promise<void> {
  const decisions = opened.filter((ask) => ask.type === 'decision');
  if (decisions.length === 0) return;
  const open = byProject(ctx.store.inbox(ctx.now()).decisions, (ask) => ask, ctx);
  for (const [project, news] of byProject(decisions, (ask) => ask, ctx)) {
    const all = open.get(project) ?? news;
    const permission = news.find((ask) => ask.permission_id !== undefined);
    const first = permission ?? all[0]!;
    const alone = permission !== undefined || all.length === 1;
    await send(ctx, {
      key: first.key,
      question: alone ? first.question : `${count(all.length, 'decision')}, first: ${first.question}`,
      minutes: minutes(alone ? [first] : all),
      where: project,
      tag: noticeTag(project),
      url: alone ? toAsk(first) : inbox(project, 'decisions'),
      silent: permission === undefined && all.length > news.length,
    });
  }
}

const dayName = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Tells the owner of the tasks that must be done by a day that is about to come: one notice for each project and day. */
export async function notifyDated(ctx: Ctx, due: { ask: Ask; day: string }[]): Promise<void> {
  for (const [project, items] of byProject(due, ({ ask }) => ask, ctx)) {
    for (const day of new Set(items.map((item) => item.day))) {
      const tasks = items.filter((item) => item.day === day).map(({ ask }) => ask);
      const first = tasks[0]!;
      await send(ctx, {
        key: first.key,
        question: `By ${dayName(day)}: ${tasks.length === 1 ? '' : `${count(tasks.length, 'task')}, first: `}${first.question}`,
        minutes: minutes(tasks),
        where: project,
        tag: `dated:${project}:${day}`,
        url: tasks.length === 1 ? toAsk(first) : inbox(project, 'tasks'),
        silent: false,
      });
    }
  }
}

/**
 * Sends one notice to every kept subscription. RFC 8292 asks that a push service be told who sends: the owner's Access team,
 * since an alarm has no request to read the app's own address from. Never throws: what it tells of is kept whatever a push service says.
 */
async function send(ctx: Ctx, data: PushPayload): Promise<void> {
  const publicKey = ctx.env.VAPID_PUBLIC_KEY;
  const privateKey = (ctx.env as PushEnv).VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) return;
  try {
    const subscriptions = ctx.store.subscriptions();
    await Promise.allSettled(
      subscriptions.map(async (subscription) => {
        try {
          const init = await buildPushPayload(
            { data, options: { ttl: TTL, urgency: 'high' } },
            { ...subscription, expirationTime: null },
            { subject: `https://${ctx.env.ACCESS_TEAM_DOMAIN}`, publicKey, privateKey },
          );
          const response = await fetch(subscription.endpoint, init);
          if (response.status === 404 || response.status === 410) ctx.store.dropSubscription(subscription.endpoint);
          else if (!response.ok) console.warn(`push to ${new URL(subscription.endpoint).origin} answered ${response.status}`);
        } catch (error) {
          console.warn(`push to ${new URL(subscription.endpoint).origin} failed: ${error instanceof Error ? error.name : 'unknown'}`);
        }
      }),
    );
  } catch {
    // The subscriptions could not be read: the ask is filed all the same.
  }
}
