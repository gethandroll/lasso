import { DurableObject } from 'cloudflare:workers';
import type { Caller } from '../shared/caller';
import { CALLER, type Ctx } from './ctx';
import { makeFiles } from './files';
import { accept, acceptDispatch, announce } from './live';
import { notifyDated, notifyOpened } from './push';
import { route } from './router';
import { makeStore } from './store/index';

/** The one object that holds the store. Its class name and migration v1 are forever: never rename or delete them. */
export class Lasso extends DurableObject<Env> {
  private readonly store = makeStore(this.ctx.storage.sql);
  private readonly files = makeFiles(this.env.FILES);

  private readonly now = () => new Date().toISOString();

  /** What every write ends with: open pages and channels are told, and the alarm is set to when the store next has something due, or unset. */
  private readonly changed = () => {
    announce(this.ctx);
    void this.arm(0);
  };

  /** Sets the alarm to the store's next due time, no sooner than `wait` milliseconds from now, or unsets it. */
  private async arm(wait: number): Promise<void> {
    const next = this.store.nextAlarm(this.now());
    if (next === undefined) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(Date.parse(next), Date.now() + wait));
  }

  private context(caller: Caller): Ctx {
    return { caller, store: this.store, files: this.files, announce: this.changed, env: this.env, now: this.now };
  }

  /** Opens due snoozed asks, tells of the dated tasks whose day is near, marks quiet sessions done, asks after silent plans, closes handled or stale dispatches, and sweeps 30-day stale ideas. */
  override async alarm(): Promise<void> {
    const now = this.now();
    const woken = this.store.wake(now);
    const dated = this.store.remind(now);
    const settled = this.store.settle(now);
    const swept = this.store.sweep(now);
    const ctx = this.context({ kind: 'agent', name: 'alarm' });
    await notifyOpened(ctx, woken);
    await notifyDated(ctx, dated);
    if (woken.length > 0 || settled || swept.length > 0) announce(this.ctx);
    // A minute at least, so a time the store could not act on cannot spin the alarm.
    await this.arm(60_000);
  }

  override async fetch(request: Request): Promise<Response> {
    const caller = JSON.parse(request.headers.get(CALLER)!) as Caller;
    const ctx = this.context(caller);
    const { pathname } = new URL(request.url);
    if (pathname === '/api/live') return accept(request, ctx, this.ctx);
    if (pathname === '/api/dispatch/live') return acceptDispatch(request, ctx, this.ctx);
    return route(request, ctx);
  }
}
