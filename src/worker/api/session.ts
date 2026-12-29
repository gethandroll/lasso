import { SessionQuery } from '../../shared/records';
import { json, type Routes } from '../ctx';

/** GET /api/session?repo=&branch=&session=&plan=&since=: what a session is told about itself. Anyone Access lets in may read. */
export const sessionRoutes: Routes = async (request, ctx) => {
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.pathname !== '/api/session') return null;
  const { searchParams } = url;
  const since = searchParams.get('since');
  const plan = searchParams.get('plan');
  const query = SessionQuery.parse({
    repo: searchParams.get('repo'),
    branch: searchParams.get('branch'),
    session: searchParams.get('session'),
    ...(plan ? { plan } : {}),
    ...(since === null ? {} : { since }),
  });
  return json(ctx.store.session(query, ctx.now()));
};
