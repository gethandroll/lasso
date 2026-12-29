import { z } from 'zod';
import { AskInput, Landing, ParkInput, PlanEdit, STAGES, UnitPut } from '../../shared/records';
import { json, refuse, type Ctx, type Routes } from '../ctx';
import { notifyOpened } from '../push';
import { Refused } from '../store/types';

const Idea = z.object({ repo: z.string().min(1), title: z.string().min(1), kickoff: z.boolean().optional() });
const Answer = z
  .object({ answer: z.number().int().nonnegative().optional(), note: z.string().max(2000).optional() })
  .refine((a) => a.answer !== undefined || Boolean(a.note?.trim()), 'choose an option or write a note');
const Status = z.union([z.object({ status: z.enum(['open', 'done']) }), z.object({ status: z.literal('snoozed'), until: z.iso.datetime() })]);
const Close = z.object({ status: z.enum(['done', 'dropped']), reason: z.string().min(1) });
const Stage = z.object({ stage: z.enum(STAGES) });
const Kickoff = z.object({ stage: z.enum(STAGES), note: z.string().max(500).optional() });
const Nudge = z.object({ note: z.string().max(500).optional() });

function sameKey<T extends { key: string }>(record: T, key: string): T {
  if (record.key !== key) throw new Refused(`the body's key ${record.key} is not the path's ${key}`);
  return record;
}

type Write = {
  method: string;
  path: RegExp;
  person?: true;
  noBody?: true;
  run: (ctx: Ctx, body: unknown, key: string, now: string) => unknown | Promise<unknown>;
};

/** Every write route. A path's one capture is a key, sent encodeURIComponent-encoded in a single segment. */
const writes: Write[] = [
  { method: 'PUT', path: /^\/api\/plans\/([^/]+)$/, run: (ctx, body, key, now) => ctx.store.putPlan(sameKey(PlanEdit.parse(body), key), now, ctx.caller.kind) },
  { method: 'PUT', path: /^\/api\/units\/([^/]+)$/, run: (ctx, body, key, now) => ctx.store.putUnit(sameKey(UnitPut.parse(body), key), now) },
  {
    method: 'POST',
    path: /^\/api\/plans\/([^/]+)\/landing$/,
    run: (ctx, body, key, now) => ctx.store.recordLanding(key, Landing.parse(body), now),
  },
  {
    method: 'POST',
    path: /^\/api\/asks$/,
    run: async (ctx, body, _key, now) => {
      const { ask, opened } = ctx.store.fileAsk(AskInput.parse(body), now, ctx.caller.kind);
      if (opened) await notifyOpened(ctx, [ask]);
      return ask;
    },
  },
  {
    method: 'POST',
    path: /^\/api\/asks\/([^/]+)\/close$/,
    run: (ctx, body, key, now) => {
      const { status, reason } = Close.parse(body);
      return ctx.store.closeAsk(key, status, reason, now);
    },
  },
  {
    method: 'POST',
    path: /^\/api\/ideas$/,
    person: true,
    run: (ctx, body, _key, now) => {
      const { repo, title, kickoff } = Idea.parse(body);
      return ctx.store.addIdea(repo, title, now, kickoff);
    },
  },
  {
    method: 'POST',
    path: /^\/api\/asks\/([^/]+)\/answer$/,
    person: true,
    run: (ctx, body, key, now) => ctx.store.answerAsk(key, Answer.parse(body), now),
  },
  {
    method: 'POST',
    path: /^\/api\/asks\/([^/]+)\/reopen$/,
    person: true,
    noBody: true,
    run: (ctx, _body, key, now) => ctx.store.reopenAsk(key, now),
  },
  {
    method: 'POST',
    path: /^\/api\/asks\/([^/]+)\/status$/,
    person: true,
    run: (ctx, body, key, now) => {
      const status = Status.parse(body);
      return ctx.store.setAskStatus(key, status.status, now, 'until' in status ? status.until : undefined);
    },
  },
  {
    method: 'POST',
    path: /^\/api\/plans\/([^/]+)\/stage$/,
    person: true,
    run: (ctx, body, key, now) => ctx.store.moveStage(key, Stage.parse(body).stage, now),
  },
  {
    method: 'POST',
    path: /^\/api\/plans\/([^/]+)\/park$/,
    person: true,
    run: (ctx, body, key, now) => ctx.store.parkPlan(key, ParkInput.parse(body), now),
  },
  {
    method: 'POST',
    path: /^\/api\/plans\/([^/]+)\/unpark$/,
    person: true,
    noBody: true,
    run: (ctx, _body, key, now) => ctx.store.unparkPlan(key, now),
  },
  {
    method: 'POST',
    path: /^\/api\/plans\/([^/]+)\/kickoff$/,
    person: true,
    run: (ctx, body, key, now) => {
      const { stage, note } = Kickoff.parse(body);
      return ctx.store.kickoffPlan(key, stage, now, note);
    },
  },
  {
    method: 'POST',
    path: /^\/api\/plans\/([^/]+)\/nudge$/,
    person: true,
    run: (ctx, body, key, now) => {
      const { note } = Nudge.parse(body ?? {});
      return ctx.store.nudgePlan(key, now, note);
    },
  },
  {
    method: 'DELETE',
    path: /^\/api\/rules\/([^/]+)$/,
    person: true,
    noBody: true,
    run: (ctx, _body, key, now) => ctx.store.dropRule(key, now),
  },
];

/** The PUT, POST and DELETE routes. An agent may put, file, close and record landing; answering, reopening, snoozing, ideas, the stage route, parking, kickoffs and deleting a standing rule are a person's. */
export const writeRoutes: Routes = async (request, ctx) => {
  const { pathname } = new URL(request.url);
  for (const write of writes) {
    const match = request.method === write.method ? write.path.exec(pathname) : null;
    if (!match) continue;

    if (write.person && ctx.caller.kind !== 'person') return refuse(403, 'only a person');
    let body: unknown = {};
    if (!write.noBody) {
      if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return refuse(400, 'send application/json');
      try {
        body = await request.json();
      } catch {
        return refuse(400, 'the body is not JSON');
      }
    }
    const result = await write.run(ctx, body, decodeURIComponent(match[1] ?? ''), ctx.now());
    ctx.announce();
    return json(result);
  }
  return null;
};
