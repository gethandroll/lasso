import { dispatchRoutes } from './api/dispatch';
import { githubRoutes } from './api/github';
import { readRoutes } from './api/read';
import { sessionRoutes } from './api/session';
import { sourceRoutes } from './api/source';
import { writeRoutes } from './api/write';
import { json, refuse, type Ctx, type Handler } from './ctx';
import { filesRoutes } from './files';
import { mcp } from './mcp/server';
import { pushRoutes, vapidPublicKey } from './push';
import { Refused } from './store/types';
import { ZodError } from 'zod';

declare const __COMMIT__: string;

/**
 * Proof of which build is live. The commit is written in at build (vite.config.ts, wrangler.jsonc `define`).
 * `vapid_public_key` is how the page learns the key it subscribes to push with.
 */
export const health: Handler = async (_request, ctx) => json({ ok: true, commit: __COMMIT__, vapid_public_key: vapidPublicKey(ctx.env) });

/** A write that carries an Origin must carry this site's: a page elsewhere cannot write through the owner's browser. */
function foreign(request: Request) {
  const origin = request.headers.get('origin');
  return request.method !== 'GET' && origin !== null && origin !== new URL(request.url).origin;
}

export async function route(request: Request, ctx: Ctx): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (foreign(request)) return refuse(403, 'foreign origin');
  try {
    if (pathname === '/api/health') return await health(request, ctx);
    if (pathname === '/mcp') return await mcp(request, ctx);
    for (const routes of [readRoutes, sourceRoutes, sessionRoutes, dispatchRoutes, githubRoutes, writeRoutes, pushRoutes, filesRoutes]) {
      const response = await routes(request, ctx);
      if (response) return response;
    }
    return refuse(404, 'not found');
  } catch (error) {
    if (error instanceof ZodError) return refuse(400, 'invalid', error.issues);
    if (error instanceof Refused) return refuse(error.missing ? 404 : 400, error.message);
    throw error;
  }
}
