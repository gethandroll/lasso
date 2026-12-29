import { accessVerifier, callerOf, type Verify } from './access';
import { verifyGithubSignature } from './api/github';
import { CALLER } from './ctx';

export { Lasso } from './object';

type EnvWithWebhook = Env & { GITHUB_WEBHOOK_SECRET?: string };

/**
 * Every request is checked against Access here (except POST /api/hooks/github, which verifies
 * GitHub's HMAC-SHA256 webhook signature and fails closed when GITHUB_WEBHOOK_SECRET is unset),
 * then handed to the one Durable Object that holds the store.
 */
export async function handle(request: Request, env: Env, verify: Verify = accessVerifier(env.ACCESS_TEAM_DOMAIN)): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (request.method === 'POST' && pathname === '/api/hooks/github') {
    const secret = (env as EnvWithWebhook).GITHUB_WEBHOOK_SECRET;
    if (!secret) return Response.json({ error: 'github webhook not configured' }, { status: 503 });
    const raw = await request.text();
    const ok = await verifyGithubSignature(raw, request.headers.get('x-hub-signature-256'), secret);
    if (!ok) return Response.json({ error: 'invalid signature' }, { status: 403 });
    const headers = new Headers(request.headers);
    headers.set(CALLER, JSON.stringify({ kind: 'agent', name: 'github' }));
    return env.LASSO.get(env.LASSO.idFromName('main')).fetch(new Request(request.url, { method: 'POST', headers, body: raw }));
  }

  const caller = await callerOf(request, env, verify);
  if (!caller) return Response.json({ error: 'forbidden' }, { status: 403 });
  const headers = new Headers(request.headers);
  headers.set(CALLER, JSON.stringify(caller));
  return env.LASSO.get(env.LASSO.idFromName('main')).fetch(new Request(request, { headers }));
}

export default { fetch: (request, env) => handle(request, env) } satisfies ExportedHandler<Env>;
