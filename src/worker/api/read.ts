import { z } from 'zod';
import { ASK_STATUSES } from '../../shared/records';
import { brief } from '../brief';
import { nowAnswer, searchPlans } from '../now';
import { json, refuse, type Routes } from '../ctx';

const AskStatuses = z.array(z.enum(ASK_STATUSES));

/** GET /api/now, GET /api/search?q=, GET /api/plans/:key, GET /api/asks?status=&plan=, GET /api/inbox, GET /api/repos, GET /api/brief?repo=…, GET /api/owing. Anyone Access lets in may read. */
export const readRoutes: Routes = async (request, ctx) => {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);
  if (url.pathname === '/api/inbox') return json(ctx.store.inbox(ctx.now()));
  if (url.pathname === '/api/now') return json(nowAnswer(ctx.store, ctx.now()));
  if (url.pathname === '/api/search') return json(searchPlans(ctx.store, url.searchParams.get('q') ?? '', ctx.now()));
  if (url.pathname === '/api/brief') return json({ text: brief(ctx.store, url.searchParams.getAll('repo'), ctx.now()) });
  if (url.pathname === '/api/owing') return json({ repos: ctx.store.repos(), units: ctx.store.owing().map(({ key, repo, owes }) => ({ key, repo, owes })) });
  if (url.pathname === '/api/repos') return json({ repos: ctx.store.repos() });
  if (url.pathname === '/api/asks') {
    const status = url.searchParams.get('status');
    const parsed = status === null ? undefined : AskStatuses.safeParse(status.split(',').filter(Boolean));
    if (parsed && !parsed.success) return refuse(400, 'status is a list of ask states');
    return json({ asks: ctx.store.asks({ status: parsed?.data, plan: url.searchParams.get('plan') ?? undefined }) });
  }
  const match = /^\/api\/plans\/([^/]+)$/.exec(url.pathname);
  if (!match) return null;
  const detail = ctx.store.plan(decodeURIComponent(match[1]!), ctx.now());
  return detail ? json(detail) : refuse(404, 'no such plan');
};
