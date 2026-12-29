import type { Caller } from '../shared/caller';
import type { Files } from './files-types';
import type { Store } from './store/types';

/** What every handler is given. `announce` tells every open app that the store changed: call it once after a write. */
export type Ctx = { caller: Caller; store: Store; files: Files; announce: () => void; env: Env; now: () => string };
export type Handler = (request: Request, ctx: Ctx) => Promise<Response>;
/** A group of routes: answers the request, or null when the path is not one of its own. */
export type Routes = (request: Request, ctx: Ctx) => Promise<Response | null>;

export const json = (body: unknown, status = 200) => Response.json(body, { status });
export const refuse = (status: number, error: string, detail?: unknown) => Response.json({ error, detail }, { status });

/** The header the Worker tells the object who is calling with. Only src/worker/index.ts sets it, over anything a client sent. */
export const CALLER = 'x-lasso-caller';
