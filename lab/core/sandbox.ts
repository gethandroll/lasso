import type { Transport, TransportEvents } from "@earendil-works/pi-env";
import type { Row } from "./row.ts";

/** A command's end: its exit code and its stdout and stderr together. */
export type Ran = { readonly exitCode: number; readonly output: string };

/**
 * Where one row's commands run, as an adapter supplies it: a container on
 * Cloudflare or on a machine of your own, or that machine itself for a `host`
 * row. Made for one row by the function an adapter hands `RowRun`, and holding no
 * credential: a push gets its token outside the sandbox.
 *
 * The core boots it, then, for a `container` row, clones into `workspace`:
 * `git clone --no-checkout <origin> <workspace>` from `/`, then checks out the
 * row's branch as pushed or, failing that, a new branch at `row.base`. For a
 * `host` row it neither clones nor pushes.
 */
export interface Sandbox {
	/**
	 * The absolute path of the row's work, as the sandbox's commands see it: the
	 * clone in a container, the worktree for a `host` row. The guard reads every
	 * path against it.
	 */
	readonly workspace: string;
	/**
	 * Names and values the sandbox sets for every command it runs, under which the
	 * row's own `env` is added. A row may not set these, nor `PATH` or `HOME`.
	 */
	readonly env: Readonly<Record<string, string>>;
	/** What the row's repository is cloned from, as git in the sandbox reaches it. */
	origin(repository: string): string;
	/**
	 * Bring the sandbox up from the lab's image, ready to run commands and reach
	 * `origin` (fetch only) and the row's `hosts`. True when it is new, so the core
	 * still has to clone into it; false when it was already up. Called again before
	 * each use, so a sandbox lost mid-row comes back.
	 */
	boot(row: Row): Promise<boolean>;
	/** Run one command to its end, in `cwd` (an absolute path in the sandbox), with `env`. */
	run(command: readonly string[], cwd: string): Promise<Ran>;
	/**
	 * Start Pi's `pi-env serve --token <token>` in the sandbox, in `workspace`,
	 * with `env`, and carry its stdin and stdout over a pipe: its stdout and stderr
	 * to `events`, the returned `write` to its stdin. `close` ends it and everything
	 * it started. This is pi-env's own `Transport`.
	 */
	daemon(token: string, events: TransportEvents): Promise<Transport>;
	/**
	 * Push `commit`, a sha in the workspace, to `refs/heads/<branch>` on `origin`,
	 * adding the token outside the sandbox. The only push the sandbox lets
	 * through, and only for as long as this call runs: never while the model is
	 * running. The core names the commit it read as the row's head, so a commit
	 * made after that read is not pushed.
	 */
	push(branch: string, commit: string): Promise<Ran>;
	/**
	 * Where the row's work can still be reached by hand after `stop(true)`, as the
	 * row's reason says it. Left out where the sandbox is gone once it stops.
	 */
	readonly keeps?: string;
	/**
	 * Take the sandbox down, with everything running in it. Safe to call when it is
	 * not up. With `keep`, asked only of a sandbox that `keeps`, the row's work did
	 * not reach GitHub: everything running in it ends, and the work stays where it is.
	 */
	stop(keep?: boolean): Promise<void>;
}
