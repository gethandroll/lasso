/**
 * The Linux engine, without gVisor: how it counts and holds memory, what it asks
 * gVisor for, and, over a stand-in for `runsc`, what it keeps of a row and what
 * it removes. `adapters/local/linux/try.ts` is the check of the real one.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { imageOf, INIT, RELAY, runToEnd, SIZES } from "../../adapters/local/container.ts";
import { configOf, cpuList, gvisor, pickCpus, socketFolder } from "../../adapters/local/linux/index.ts";
import { memoryBytes, slotsFor, watchMemory } from "../../adapters/local/linux/memory.ts";

const GIB = 2 ** 30;

describe("how many container rows fit", () => {
	it.each([[14.1, 3], [64, 15], [4, 1], [1, 1]])("in %d GiB: %d", (gib, slots) => {
		expect(slotsFor(gib * GIB)).toBe(slots);
	});

	it("is counted from the cgroup's cap where that is under the machine's memory", () => {
		expect(memoryBytes(16 * GIB, 14 * GIB)).toBe(14 * GIB);
		expect(memoryBytes(16 * GIB, 64 * GIB)).toBe(16 * GIB);
		// No cap: Node says 0, or for a cgroup's `max` a number past any machine's.
		expect(memoryBytes(16 * GIB, 0)).toBe(16 * GIB);
		expect(memoryBytes(16 * GIB, 2 ** 64)).toBe(16 * GIB);
		expect(memoryBytes()).toBeGreaterThan(0);
	});
});

describe("the memory watch", () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	/** A watch on a container that may use 4 GiB and uses what `uses` says. */
	function watching(uses: () => number) {
		const seen = { looks: 0, ended: 0, lines: [] as string[] };
		const stop = watchMemory({
			limit: 4 * GIB,
			usage: async () => (seen.looks++, uses()),
			end: async () => void seen.ended++,
			log: (line) => void seen.lines.push(line),
		});
		return { seen, stop };
	}

	it("looks twice a second and leaves a container within its size alone", async () => {
		const { seen, stop } = watching(() => 4 * GIB);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(seen).toEqual({ looks: 10, ended: 0, lines: [] });
		stop();
	});

	it("ends the processes of one past its size, says so, and goes on watching", async () => {
		let use = 4.5 * GIB;
		const { seen, stop } = watching(() => use);
		await vi.advanceTimersByTimeAsync(500);
		expect(seen.ended).toBe(1);
		expect(seen.lines).toEqual(["it uses 4.5 GiB of memory and may use 4.0: ending the processes in it"]);
		use = GIB;
		await vi.advanceTimersByTimeAsync(2_000);
		expect(seen.ended).toBe(1);
		use = 5 * GIB;
		await vi.advanceTimersByTimeAsync(500);
		expect(seen.ended).toBe(2);
		stop();
	});

	it("says once that it cannot read the use, not for one failure, and reads again", async () => {
		let use = NaN;
		const { seen, stop } = watching(() => {
			if (Number.isNaN(use)) throw new Error("no answer");
			return use;
		});
		await vi.advanceTimersByTimeAsync(500);
		expect(seen.lines).toEqual([]);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(seen.lines).toEqual(["its memory is not being held to 4.0 GiB: no answer"]);
		use = 5 * GIB;
		await vi.advanceTimersByTimeAsync(500);
		expect(seen.ended).toBe(1);
		stop();
	});

	it("does nothing once stopped, even with a look under way", async () => {
		let answer = (_: number) => {};
		const ended = vi.fn(async () => {});
		const log = vi.fn();
		const stop = watchMemory({ limit: 1, usage: () => new Promise((done) => (answer = done)), end: ended, log });
		await vi.advanceTimersByTimeAsync(500);
		stop();
		answer(2);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(ended).not.toHaveBeenCalled();
		expect(log).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("a container's processors", () => {
	it("are read as Linux lists them", () => {
		expect(cpuList("0-3,8\n")).toEqual([0, 1, 2, 3, 8]);
		expect(cpuList("5")).toEqual([5]);
	});

	it("are those the fewest containers have", () => {
		expect(pickCpus(2, [0, 1, 2, 3], [])).toEqual([0, 1]);
		expect(pickCpus(2, [0, 1, 2, 3], [0, 1])).toEqual([2, 3]);
		expect(pickCpus(1, [0, 1, 2], [0, 1, 2, 0, 2])).toEqual([1]);
		// No more than there are.
		expect(pickCpus(4, [2, 5], [2])).toEqual([2, 5]);
	});
});

it("a container's configuration: no network, the image, two shared folders, and first to be killed", () => {
	const config = configOf({ image: "/lab-home/images/1", workspace: "/lab-home/c/workspace", sockets: "/tmp/s", size: SIZES["standard-1"], cpus: [2, 5], init: INIT });
	expect(config.process.args).toEqual(["sh", "-c", INIT]);
	expect(config.process.oomScoreAdj).toBe(1000);
	expect(config.root.path).toBe("/lab-home/images/1");
	// All that is the machine's: anything else here is a way to its files.
	expect(config.mounts.filter((one) => one.source.startsWith("/")).map((one) => [one.source, one.destination])).toEqual([
		["/lab-home/c/workspace", "/workspace"],
		["/tmp/s", "/run/swarm-lab"],
	]);
	expect(config.linux.namespaces).toContainEqual({ type: "network" });
	expect(config.linux.resources).toEqual({ memory: { limit: 4 * GIB }, cpu: { cpus: "2,5" } });
	// What is written there outlives the processes the watch ends.
	expect(config.mounts.find((one) => one.destination === "/dev/shm")!.options).toContain(`size=${2 * GIB}`);
	expect(config.process.env.map((one) => one.split("=")[0])).toEqual(["PATH", "HOME"]);
});

it("each row's socket is in a folder of its own, its path short enough for one", () => {
	const long = "r".repeat(120);
	expect(socketFolder("a")).toMatch(/^\/tmp\/swarm-lab-\d+\/[0-9a-f]{16}$/);
	expect(socketFolder("a")).not.toBe(socketFolder("b"));
	expect(join(socketFolder(long), basename(RELAY)).length).toBeLessThanOrEqual(103);
});

/**
 * `runsc`, holding its containers as files in its `--root`, each with its status.
 * It writes its arguments to `calls` in the lab's home, and its environment to
 * `env`. `run` fails when `refuses` is there. `events` answers with what `uses` holds.
 */
const STAND_IN = `#!/bin/sh
home=$(cd "$(dirname "$0")/../.." && pwd)
echo "$*" >> "$home/calls"
env >> "$home/env"
root="$home/runsc"; mkdir -p "$root"
while case "$1" in --*) true ;; *) false ;; esac; do shift; done
verb=$1; shift
for last; do :; done
case "$verb" in
	list)
		all=
		for one in "$root"/*; do [ -e "$one" ] && all="$all,{\\"id\\":\\"$(basename "$one")\\",\\"status\\":\\"$(cat "$one")\\"}"; done
		[ -n "$all" ] && echo "[\${all#,}]" || echo null ;;
	run)
		echo "said by PID 1"
		[ -e "$home/refuses" ] && exit 1
		printf running > "$root/$last" ;;
	delete) rm -f "$root/$last" ;;
	events) echo "{\\"data\\":{\\"memory\\":{\\"usage\\":{\\"usage\\":$(cat "$home/uses")}}}}" ;;
esac
exit 0
`;

// It reads the processors it may use from Linux's `/proc`.
describe.runIf(process.platform === "linux")("the engine over a stand-in for runsc", () => {
	let home: string;
	const sockets = new Set<string>();
	const folderOf = (id: string) => join(home, "containers", Buffer.from(id).toString("hex"));
	const configIn = (id: string) => JSON.parse(readFileSync(join(folderOf(id), "config.json"), "utf8"));
	const calls = () => readFileSync(join(home, "calls"), "utf8").trim().split("\n");
	/** Row ids of this run's own, since their sockets' folders are in the machine's `/tmp`. */
	const row = (name: string) => {
		const id = `${basename(home)}-${name}`;
		sockets.add(socketFolder(id));
		return id;
	};
	const engineIn = async () => {
		const engine = gvisor({ home, githubToken: "ghp_stand_in_token" });
		await engine.ready();
		return engine;
	};

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "lab-engine-"));
		// Where the two downloads are kept, so that `ready` fetches nothing.
		mkdirSync(join(home, "gvisor/20261223.0"), { recursive: true });
		mkdirSync(join(home, "images", imageOf()), { recursive: true });
		writeFileSync(join(home, "gvisor/20261223.0/runsc"), STAND_IN);
		chmodSync(join(home, "gvisor/20261223.0/runsc"), 0o755);
		writeFileSync(join(home, "uses"), "1000");
	});
	afterEach(async () => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		for (const folder of sockets) rmSync(folder, { recursive: true, force: true });
		sockets.clear();
		rmSync(home, { recursive: true, force: true });
	});

	it("makes a container, keeps its workspace when it stops, starts it over the same one, and removes it whole", async () => {
		const id = row("A.b_1");
		const engine = await engineIn();
		expect(await engine.list()).toEqual([]);
		// Made before any container starts, or gVisor would make them in the image then.
		for (const mounted of ["workspace", "run/swarm-lab"]) expect(existsSync(join(home, "images", imageOf(), mounted))).toBe(true);

		await engine.create(id, SIZES["standard-1"], INIT);
		expect(await engine.list()).toEqual([{ id, running: true }]);
		expect(configIn(id).root.path).toBe(join(home, "images", imageOf()));
		expect(statSync(socketFolder(id)).mode & 0o777).toBe(0o700);
		expect(dirname(engine.socket(id))).toBe(socketFolder(id));
		expect(await engine.logs(id)).toContain("said by PID 1");
		const run = calls().find((call) => call.includes(" run "))!;
		for (const flag of [`--root=${home}/runsc`, "--rootless", "--network=none", "--ignore-cgroups", "--host-uds=all", `--overlay2=root:dir=${folderOf(id)}`]) {
			expect(run.split(" ")).toContain(flag);
		}
		const config = configIn(id);

		writeFileSync(join(folderOf(id), "workspace/commit"), "the row's");
		await engine.stop(id);
		expect(await engine.list()).toEqual([{ id, running: false }]);
		expect(engine.keeps(id)).toContain(join(folderOf(id), "workspace"));
		// The machine was started again since: `/tmp` is empty.
		rmSync(socketFolder(id), { recursive: true });
		await engine.start(id);
		expect(await engine.list()).toEqual([{ id, running: true }]);
		expect(configIn(id)).toEqual(config);
		expect(readFileSync(join(folderOf(id), "workspace/commit"), "utf8")).toBe("the row's");
		expect(existsSync(socketFolder(id))).toBe(true);

		// As Go leaves its module cache: folders their owner cannot write in.
		mkdirSync(join(folderOf(id), "workspace/shut"));
		writeFileSync(join(folderOf(id), "workspace/shut/file"), "");
		chmodSync(join(folderOf(id), "workspace/shut"), 0o000);
		await engine.remove(id);
		expect(await engine.list()).toEqual([]);
		expect(readdirSync(join(home, "containers"))).toEqual([]);
		expect(existsSync(socketFolder(id))).toBe(false);
		await engine.remove(id);
	});

	it("gives nothing it runs the lab's secrets", async () => {
		vi.stubEnv("GITHUB_TOKEN", "ghp_stand_in_token");
		vi.stubEnv("CLOUDFLARE_API_KEY", "a-key");
		const id = row("a");
		const engine = await engineIn();
		await engine.create(id, SIZES.lite, INIT);
		await engine.remove(id);
		expect(readFileSync(join(home, "env"), "utf8")).not.toMatch(/TOKEN|KEY|ghp_/);
	});

	it("runs a command with its folder and its environment", async () => {
		const engine = await engineIn();
		const command = engine.exec("a", ["sh", "-c", "a  b"], "/workspace", { ONE: "1 2" });
		expect(command.slice(0, 2)).toEqual([join(home, "gvisor/20261223.0/runsc"), `--root=${home}/runsc`]);
		expect(command.slice(command.indexOf("exec"))).toEqual(["exec", "--cwd", "/workspace", "--env", "ONE=1 2", "swarm-lab-a", "sh", "-c", "a  b"]);
		expect((await runToEnd(command)).exitCode).toBe(0);
	});

	it("gives containers made at once processors of their own, while there are some", async () => {
		const engine = await engineIn();
		const ids = [row("a"), row("b")];
		await Promise.all(ids.map((id) => engine.create(id, SIZES.lite, INIT)));
		const [a, b] = ids.map((id) => configIn(id).linux.resources.cpu.cpus);
		const usable = cpuList(/^Cpus_allowed_list:\s*(\S+)/m.exec(readFileSync("/proc/self/status", "utf8"))![1]!);
		expect(a === b).toBe(usable.length === 1);
		for (const id of ids) await engine.remove(id);
	});

	it("says what gVisor said of a container that does not start, and the next call clears what it left", async () => {
		const id = row("a");
		const engine = await engineIn();
		writeFileSync(join(home, "refuses"), "");
		await expect(engine.create(id, SIZES.lite, INIT)).rejects.toThrow(/could not start the container swarm-lab-.*said by PID 1/);
		rmSync(join(home, "refuses"));
		writeFileSync(join(folderOf(id), "workspace/left"), "");
		await engine.create(id, SIZES.lite, INIT);
		expect(readdirSync(join(folderOf(id), "workspace"))).toEqual([]);
		await engine.remove(id);
	});

	it("ends what runs in a container past its size, also in one that a lab before it left running", async () => {
		const id = row("a");
		const before = await engineIn();
		await before.create(id, SIZES.lite, INIT);
		const lines: string[] = [];
		vi.spyOn(console, "error").mockImplementation((line: string) => void lines.push(line));
		const kills = () => calls().filter((call) => call.endsWith(`exec swarm-lab-${id} sh -c kill -9 -1; true`)).length;

		// The first engine's watch stops with the container it stopped, and `start` begins one.
		await before.stop(id);
		writeFileSync(join(home, "uses"), String(2 * GIB));
		await new Promise((done) => setTimeout(done, 700));
		expect(kills()).toBe(0);
		await before.start(id);
		await vi.waitFor(() => expect(kills()).toBeGreaterThan(0), 5_000);
		expect(lines[0]).toBe(`swarm-lab container swarm-lab-${id}: it uses 2.0 GiB of memory and may use 1.0: ending the processes in it`);
		await before.stop(id);

		// Up, as a lab that was killed leaves it.
		writeFileSync(join(home, "runsc", `swarm-lab-${id}`), "running");
		rmSync(join(home, "calls"));
		const after = await engineIn();
		await vi.waitFor(() => expect(kills()).toBeGreaterThan(0), 5_000);
		await after.remove(id);
	});

	it("clears what a lab stopped halfway left, and keeps the folder of a row whose container is down", async () => {
		const id = row("a");
		mkdirSync(join(home, "containers/.partial-6162/workspace"), { recursive: true });
		mkdirSync(join(folderOf(id), "workspace"), { recursive: true });
		const engine = await engineIn();
		expect(readdirSync(join(home, "containers"))).toEqual([basename(folderOf(id))]);
		expect(await engine.list()).toEqual([{ id, running: false }]);
	});

	it("is not ready, and says what the machine lacks, when gVisor runs nothing here", async () => {
		writeFileSync(join(home, "gvisor/20261223.0/runsc"), "#!/bin/sh\necho 'clone: operation not permitted' >&2\nexit 128\n");
		await expect(engineIn()).rejects.toThrow(/unprivileged user namespaces.*clone: operation not permitted/);
	});
});
