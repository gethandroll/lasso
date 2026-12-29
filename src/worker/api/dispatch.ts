import { z } from 'zod';
import { DISPATCH_STATUSES } from '../../shared/records';
import { json, refuse, type Routes } from '../ctx';

const StatusList = z.array(z.enum(DISPATCH_STATUSES));
const Claim = z.object({ by: z.string().min(1).max(120).optional(), session: z.string().min(1).max(200).optional() });

/**
 * Dispatch queue routes for Claude Code Channels, foremen, and hooks:
 * - `GET /api/dispatch?status=&plan=&session=&repo=` lists matching dispatch jobs
 * - `POST /api/dispatch/:id/claim` claims a pending job so Lasso flips to Picked up; with `session`, only that session's job
 * - `POST /api/dispatch/:id/done` completes a job
 */
export const dispatchRoutes: Routes = async (request, ctx) => {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/api/dispatch') {
    const statusParam = url.searchParams.get('status');
    const status = statusParam ? StatusList.parse(statusParam.split(',').filter(Boolean)) : undefined;
    const plan = url.searchParams.get('plan') ?? undefined;
    const session = url.searchParams.get('session') ?? undefined;
    const repo = url.searchParams.get('repo') ?? undefined;
    return json({ dispatches: ctx.store.dispatches({ status, plan, session, repo }) });
  }
  const claim = /^\/api\/dispatch\/([^/]+)\/claim$/.exec(url.pathname);
  if (request.method === 'POST' && claim) {
    let body: unknown = {};
    if (request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
      try {
        body = await request.json();
      } catch {
        return refuse(400, 'the body is not JSON');
      }
    }
    const { by, session } = Claim.parse(body);
    const actor = by ?? (ctx.caller.kind === 'person' ? ctx.caller.email : ctx.caller.name);
    const result = ctx.store.claimDispatch(decodeURIComponent(claim[1]!), actor, ctx.now(), session);
    ctx.announce();
    return json(result);
  }
  const done = /^\/api\/dispatch\/([^/]+)\/done$/.exec(url.pathname);
  if (request.method === 'POST' && done) {
    const result = ctx.store.closeDispatch(decodeURIComponent(done[1]!), 'done', ctx.now());
    ctx.announce();
    return json(result);
  }
  return null;
};
