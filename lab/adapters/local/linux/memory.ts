/**
 * Memory on Linux: how many container rows fit this machine, and the watch that
 * holds each of them to its size.
 *
 * A user without a delegated cgroup can put no limit of the kernel's on a
 * container, and gVisor alone does not enforce the one in its configuration. So
 * the lab reads what each container uses and, past its size, ends what runs in it.
 */
import { totalmem } from "node:os";

const GIB = 2 ** 30;
/** Left to the lab, its Claude Codes and the rest of the machine. */
const RESERVED = 2 * GIB;
/** What one row is counted at: the size of the default lab. */
const PER_ROW = 4 * GIB;

/** The memory the lab may use: the machine's, or its cgroup's cap where that is smaller. With no cap Node says 0, or a number past any machine's. */
export function memoryBytes(machine = totalmem(), cap = process.constrainedMemory()): number {
	return cap ? Math.min(machine, cap) : machine;
}

/** The most container rows at once in `bytes` of memory. */
export function slotsFor(bytes: number): number {
	return Math.max(1, Math.floor((bytes - RESERVED) / PER_ROW));
}

export type Watched = {
	/** The bytes the container may use. */
	readonly limit: number;
	/** The bytes it uses now. */
	usage(): Promise<number>;
	/** End every process in it but its PID 1. */
	end(): Promise<void>;
	readonly log: (line: string) => void;
	readonly everyMs?: number;
};

/**
 * Look at a container's memory twice a second, and end its processes when it is
 * past its limit, as a machine of that size would when it ran out: the command
 * fails, and PID 1 and the row go on. Returns what stops the watch.
 */
export function watchMemory({ limit, usage, end, log, everyMs = 500 }: Watched): () => void {
	let stopped = false;
	let timer: ReturnType<typeof setTimeout>;
	let failures = 0;
	const gib = (bytes: number) => (bytes / GIB).toFixed(1);

	const look = async () => {
		const began = Date.now();
		try {
			const used = await usage();
			if (!stopped && used > limit) {
				log(`it uses ${gib(used)} GiB of memory and may use ${gib(limit)}: ending the processes in it`);
				await end();
			}
			failures = 0;
		} catch (error) {
			// Said once, and only the second time in a row: a container just being removed fails once.
			if (!stopped && ++failures === 2) log(`its memory is not being held to ${gib(limit)} GiB: ${(error as Error).message}`);
		}
		if (!stopped) next(Math.max(0, everyMs - (Date.now() - began)));
	};
	const next = (ms: number) => {
		timer = setTimeout(look, ms);
		// The watch alone keeps no process up.
		timer.unref();
	};
	next(everyMs);

	return () => {
		stopped = true;
		clearTimeout(timer);
	};
}
