import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LONG_MS, MOST, Slots, TURNS, Turns } from "../adapters/local/turns.ts";
import { heavy } from "../core/guard.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** Turns, with `began` naming the commands that have theirs, in the order they got it, and `end` ending one. */
function turns() {
	const all = new Turns();
	const began: string[] = [];
	const ends = new Map<string, () => void>();
	const ask = (row: string, signal?: AbortSignal) =>
		all.take(row, `test ${row}`, signal).then((end) => (began.push(row), void ends.set(row, end)));
	return { all, began, ask, end: (row: string) => ends.get(row)!() };
}
const settled = () => vi.advanceTimersByTimeAsync(0);

describe("turns", () => {
	it("run so many commands at once, and the rest in the order they asked", async () => {
		const { all, began, ask, end } = turns();
		for (const row of ["a", "b", "c", "d", "e"]) void ask(row);
		await settled();
		expect(began).toEqual(["a", "b", "c"].slice(0, TURNS));
		expect(all.waits("a")).toBeUndefined();
		expect(all.waits("e")).toMatch(/^waiting for a turn to run test e: 1 ahead; running a \(test a\) since \d\d:\d\d, b /);
		end("b");
		await settled();
		expect(began).toEqual(["a", "b", "c", "d"]);
	});

	it("let the next command begin beside one that has run for long, up to a most", async () => {
		const { began, ask } = turns();
		for (let n = 0; n < MOST + 2; n++) void ask(`suite-${n}`);
		await vi.advanceTimersByTimeAsync(LONG_MS - 1);
		expect(began).toHaveLength(TURNS);
		await vi.advanceTimersByTimeAsync(1);
		expect(began).toHaveLength(MOST);
		await vi.advanceTimersByTimeAsync(2 * LONG_MS);
		expect(began).toHaveLength(MOST);
	});

	it("forget a command that is aborted while it waits", async () => {
		const { all, began, ask, end } = turns();
		for (const row of ["a", "b", "c"]) void ask(row);
		const abort = new AbortController();
		const gone = ask("gone", abort.signal);
		void ask("next");
		abort.abort(new Error("stopped"));
		await expect(gone).rejects.toThrow("stopped");
		expect(all.waits("gone")).toBeUndefined();
		end("a");
		await settled();
		expect(began).toEqual(["a", "b", "c", "next"]);
	});
});

describe("container slots", () => {
	const COUNT = 6;
	const holders = (count: number) => Array.from({ length: count }, (_, n) => ({ row: `held-${n}`, since: 0 }));

	it("go to the row that asked first, and pass over one whose runner has gone", () => {
		const slots = new Slots("container", COUNT);
		expect(slots.wait("first", holders(COUNT), 0)).toMatch(/^0 rows ahead; /);
		expect(slots.wait("second", holders(COUNT), 1000)).toMatch(/^1 row ahead; /);
		expect(slots.wait("second", holders(COUNT - 1), 6000)).toMatch(/^1 row ahead; /);
		expect(slots.wait("second", holders(COUNT - 1), 31_500)).toBeUndefined();
	});
});

it("tells commands that may load the machine from ones that are over in moments", () => {
	for (const command of ["git status && ls src | head", "cd lab; rg -n 'pnpm test' .", "FOO=1 cat a.txt", "sed -n 1,5p x", "git commit -m 'a -x b'", "gh pr diff 5 | awk 1", "node -v"]) expect(heavy(command), command).toBe(false);
	for (const command of ["pnpm test", "cd lab && pnpm test 2>&1 | tail", "CI=1 npx vitest run", "ls && uv run x.py", "echo $(pnpm test)", "./scripts/check.sh", "cat <<X\nhi\nX", "env CI=1 pnpm test", "find . -exec pnpm test {} +", "git rebase --exec 'pnpm test' main", "git bisect run pnpm test", "git submodule foreach 'pnpm test'", "pytest -v"]) expect(heavy(command), command).toBe(true);
});
