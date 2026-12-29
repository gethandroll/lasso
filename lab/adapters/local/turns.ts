/**
 * How the rows of every swarm share one machine. A row holds memory for as long
 * as it runs, a container's much more than a host row's, so each kind has a number
 * of slots, given in the order the rows asked; how many container rows there may
 * be is the engine's to say (`container.ts`). What loads the processors is a row's
 * heavy commands, such as a test suite, so those take turns, in order, whichever
 * row runs them.
 */

/** The most host rows, each of which holds a Claude Code of about 200 MB: so many that a short review rarely waits. */
export const HOST_SLOTS = 12;
/** Heavy commands that run at once. Each row's tests run on 2 workers (the runner sets it), so 3 leave a machine of 8 processors some room. */
export const TURNS = 3;
/** A command this old no longer keeps the next one waiting, so a suite of an hour does not hold up a spec of a minute. */
export const LONG_MS = 5 * 60_000;
/** Heavy commands that run at once with the long ones counted. */
export const MOST = 6;
/** A start its runner has not sent again for this long is no longer waiting: the runner sends one every 5 seconds. */
const FORGOTTEN_MS = 30_000;

const clock = (at: number) => new Date(at).toTimeString().slice(0, 5);
const held = (by: readonly { row: string; since: number; what?: string }[]) =>
	by.map(({ row, since, what }) => `${row}${what ? ` (${what.replace(/\s+/g, " ").slice(0, 40)})` : ""} since ${clock(since)}`).join(", ");

/** The slots of one `kind` of row, and the starts it had none for, in the order they first asked. */
export class Slots {
	readonly #kind: string;
	readonly #count: number;
	readonly #asked = new Map<string, number>();

	constructor(kind: string, count: number) {
		this.#kind = kind;
		this.#count = count;
	}

	/** Why row `id` must wait for a slot, `holders` having the ones in use, or undefined when it may take one. */
	wait(id: string, holders: readonly { row: string; since: number }[], now = Date.now()): string | undefined {
		for (const [other, last] of this.#asked) if (now - last > FORGOTTEN_MS) this.#asked.delete(other);
		this.#asked.set(id, now);
		const ahead = [...this.#asked.keys()].indexOf(id);
		if (ahead < this.#count - holders.length) {
			this.#asked.delete(id);
			return undefined;
		}
		return `${ahead} ${ahead === 1 ? "row" : "rows"} ahead; the ${this.#count} ${this.#kind} slots are held by ${held(holders)}`;
	}
}

type Turn = { readonly row: string; readonly what: string; since: number };

/** The turns heavy commands take. */
export class Turns {
	readonly #running = new Set<Turn>();
	readonly #waiting: { readonly turn: Turn; readonly begin: () => void }[] = [];
	#timer?: ReturnType<typeof setTimeout>;

	/** Resolves when row `row` may run `what`, to the call that ends its turn. Rejects when `signal` aborts first. */
	take(row: string, what: string, signal?: AbortSignal): Promise<() => void> {
		return new Promise((resolve, reject) => {
			signal?.throwIfAborted();
			const turn: Turn = { row, what, since: Date.now() };
			const left = () => {
				this.#waiting.splice(this.#waiting.indexOf(waiter), 1);
				reject(signal!.reason);
			};
			const waiter = {
				turn,
				begin: () => {
					signal?.removeEventListener("abort", left);
					turn.since = Date.now();
					this.#running.add(turn);
					resolve(() => {
						this.#running.delete(turn);
						this.#next();
					});
				},
			};
			signal?.addEventListener("abort", left, { once: true });
			this.#waiting.push(waiter);
			this.#next();
		});
	}

	/** What row `row`'s command waits for, or undefined when none of its commands waits. */
	waits(row: string): string | undefined {
		const ahead = this.#waiting.findIndex(({ turn }) => turn.row === row);
		if (ahead < 0) return undefined;
		return `waiting for a turn to run ${this.#waiting[ahead]!.turn.what.replace(/\s+/g, " ").slice(0, 60)}: ${ahead} ahead; running ${held([...this.#running])}`;
	}

	#next() {
		clearTimeout(this.#timer);
		const young = () => [...this.#running].filter(({ since }) => Date.now() - since < LONG_MS);
		while (this.#waiting.length > 0 && this.#running.size < MOST && young().length < TURNS) this.#waiting.shift()!.begin();
		// Look again when the oldest command that keeps the next one waiting is a long one.
		if (this.#waiting.length > 0 && this.#running.size < MOST) {
			this.#timer = setTimeout(() => this.#next(), Math.min(...young().map(({ since }) => since)) + LONG_MS - Date.now());
			this.#timer.unref();
		}
	}
}
