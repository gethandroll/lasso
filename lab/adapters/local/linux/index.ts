/**
 * gVisor's `runsc` as the lab's engine: each container has a kernel of its own in
 * user space, on a Linux machine, with no root, no KVM and nothing installed.
 *
 * Everything is in the lab's home: gVisor and the image (`fetch.ts`), gVisor's
 * own state (`runsc/`), and a folder for each row (`containers/<id in hex>/`)
 * with its `workspace`, its `config.json`, what its PID 1 printed (`log`) and,
 * with no name, what it writes outside `/workspace`. That last is gone when the
 * container stops. Only the relay's socket is elsewhere, in a folder in `/tmp`
 * that is shared with its one container, since a socket's path must be short.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { type Engine, imageOf, nameOf, RELAY, type Size } from "../container.ts";
import { fetchImage, fetchRunsc } from "./fetch.ts";
import { memoryBytes, slotsFor, watchMemory } from "./memory.ts";

const PARTIAL = ".partial-";
const WORKSPACE = "/workspace";

/** What Docker gives a container's root, which the image is built and tried with. */
const CAPABILITIES = [
	"CAP_AUDIT_WRITE", "CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_FOWNER", "CAP_FSETID", "CAP_KILL", "CAP_MKNOD",
	"CAP_NET_BIND_SERVICE", "CAP_NET_RAW", "CAP_SETFCAP", "CAP_SETGID", "CAP_SETPCAP", "CAP_SETUID", "CAP_SYS_CHROOT",
];

export type GvisorOptions = {
	/** The lab's home. */
	readonly home: string;
	/** A GitHub token that reads the lab's releases, for the image. It is given to nothing gVisor runs. */
	readonly githubToken: string;
};

/** The folder shared with row `id`'s container alone, for its relay's socket. */
export const socketFolder = (id: string) =>
	`/tmp/swarm-lab-${process.getuid?.()}/${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;

/** A container's `config.json`, by the OCI runtime specification: the parts the lab sets. */
export function configOf(options: {
	readonly image: string;
	readonly workspace: string;
	readonly sockets: string;
	readonly size: Size;
	readonly cpus: readonly number[];
	readonly init: string;
}) {
	const { image, workspace, sockets, size, cpus, init } = options;
	const memory = size.memoryGiB * 2 ** 30;
	const shared = (source: string, destination: string) => ({ destination, type: "bind", source, options: ["rbind", "rw"] });
	return {
		ociVersion: "1.2.0",
		hostname: "swarm-lab",
		process: {
			user: { uid: 0, gid: 0 },
			cwd: "/",
			args: ["sh", "-c", init],
			env: ["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOME=/root"],
			capabilities: { bounding: CAPABILITIES, effective: CAPABILITIES, permitted: CAPABILITIES },
			// The first thing the kernel kills when the machine runs out of memory, before the lab.
			oomScoreAdj: 1000,
		},
		// Written over in a layer of the container's own (`--overlay2`), so the image never changes.
		root: { path: image },
		mounts: [
			{ destination: "/proc", type: "proc", source: "proc" },
			{ destination: "/dev", type: "tmpfs", source: "tmpfs" },
			{ destination: "/dev/pts", type: "devpts", source: "devpts" },
			// Half the memory, as Linux has it. Files here outlive the processes the memory watch
			// ends, so with room for more than the limit they would hold a container past it for good.
			{ destination: "/dev/shm", type: "tmpfs", source: "shm", options: ["mode=1777", `size=${memory / 2}`] },
			{ destination: "/sys", type: "sysfs", source: "sysfs", options: ["ro"] },
			shared(workspace, WORKSPACE),
			shared(sockets, dirname(RELAY)),
		],
		linux: {
			namespaces: ["pid", "ipc", "uts", "mount", "network"].map((type) => ({ type })),
			// gVisor enforces neither without a cgroup. It shows a row its memory from here; the
			// memory watch holds it to that, and `launch` to these processors.
			resources: { memory: { limit: memory }, cpu: { cpus: cpus.join(",") } },
		},
	};
}

type Config = ReturnType<typeof configOf>;

/** The numbers in a list such as `0-3,8`, as Linux writes processors. */
export function cpuList(list: string): number[] {
	return list.trim().split(",").flatMap((range) => {
		const [first, last = first] = range.split("-").map(Number);
		return Array.from({ length: last! - first! + 1 }, (_, i) => first! + i);
	});
}

/** `count` of the processors `usable`, those the fewest containers have already: `taken` holds each once for every one that has it. */
export function pickCpus(count: number, usable: readonly number[], taken: readonly number[]): number[] {
	const holders = (cpu: number) => taken.filter((one) => one === cpu).length;
	return [...usable].sort((a, b) => holders(a) - holders(b)).slice(0, count).sort((a, b) => a - b);
}

/** Remove a folder a container wrote in, whatever modes it left on its own folders. */
async function discard(folder: string): Promise<void> {
	try {
		await rm(folder, { recursive: true, force: true });
	} catch {
		// `chmod -R` follows no link it finds, so it stays in the folder.
		await promisify(execFile)("chmod", ["-R", "u+rwX", folder]).catch(() => {});
		await rm(folder, { recursive: true, force: true });
	}
}

export function gvisor({ home, githubToken }: GvisorOptions): Engine {
	const containers = join(home, "containers");
	const flags = [`--root=${join(home, "runsc")}`, "--rootless", "--network=none", "--ignore-cgroups", "--host-uds=all"];
	/** The two downloads' paths, once `ready` has them. */
	let fetched: { readonly runsc: string; readonly image: string } | undefined;
	/** The containers this process knows to be up: their processors, and what stops the watch on their memory. */
	const cpusOf = new Map<string, readonly number[]>();
	const watches = new Map<string, () => void>();

	const have = () => {
		if (!fetched) throw new Error("gVisor and the image have not been fetched: the engine is not ready");
		return fetched;
	};
	const folderOf = (id: string) => join(containers, Buffer.from(id).toString("hex"));
	const partialOf = (id: string) => join(containers, PARTIAL + Buffer.from(id).toString("hex"));
	const workspaceOf = (id: string) => join(folderOf(id), "workspace");
	const logOf = (id: string) => join(folderOf(id), "log");
	const configIn = async (id: string): Promise<Config> => JSON.parse(await readFile(join(folderOf(id), "config.json"), "utf8"));
	const logs = (id: string) => readFile(logOf(id), "utf8").catch(() => "");
	/** What a container is started with: none of the lab's own environment, which holds its secrets. */
	const bare = () => ({ PATH: process.env.PATH }) as unknown as NodeJS.ProcessEnv;

	/** What `runsc` printed on its stdout. Rejects with what it said when it fails or takes over `timeout`. */
	async function runsc(args: readonly string[], timeout = 60_000): Promise<string> {
		try {
			return (await promisify(execFile)(have().runsc, [...flags, ...args], { env: bare(), timeout })).stdout;
		} catch (error) {
			const { stderr, message } = error as Error & { stderr?: string };
			throw new Error(`runsc ${args[0]} failed: ${(stderr?.trim() || message).slice(-500)}`);
		}
	}

	function watch(id: string, { linux }: Config): void {
		const name = nameOf(id);
		watches.get(id)?.();
		watches.set(id, watchMemory({
			limit: linux.resources.memory.limit,
			usage: async () => JSON.parse(await runsc(["events", "--stats", name], 5_000)).data.memory.usage.usage,
			end: async () => void (await runsc(["exec", name, "sh", "-c", "kill -9 -1; true"], 10_000)),
			log: (line) => console.error(`swarm-lab container ${name}: ${line}`),
		}));
		cpusOf.set(id, cpuList(linux.resources.cpu.cpus));
	}

	/** Run what is in row `id`'s folder, whose container is not running. */
	async function launch(id: string): Promise<void> {
		const config = await configIn(id);
		// What gVisor keeps of a container that died goes first, or its name is taken.
		await runsc(["delete", "--force", nameOf(id)]);
		await mkdir(socketFolder(id), { recursive: true, mode: 0o700 });
		const log = await open(logOf(id), "w");
		try {
			// Pinned, which is what holds a container to its processors with no cgroup, and what it counts as its own.
			const args = ["--cpu-list", config.linux.resources.cpu.cpus, have().runsc, ...flags, `--overlay2=root:dir=${folderOf(id)}`, "run", "--detach", "--bundle", folderOf(id), nameOf(id)];
			const code = await new Promise((done, failed) => {
				// Files, since the container keeps them open after this has ended.
				spawn("taskset", args, { env: bare(), stdio: ["ignore", log.fd, log.fd] }).on("error", failed).on("close", done);
			});
			if (code !== 0) throw new Error(`could not start the container ${nameOf(id)}: ${(await logs(id)).trim().slice(-500)}`);
		} finally {
			await log.close();
		}
		watch(id, config);
	}

	async function list() {
		// `null` when there is none.
		const known: { id: string; status: string }[] = JSON.parse(await runsc(["list", "--format", "json"])) ?? [];
		const running = new Set(known.filter((one) => one.status === "running").map((one) => one.id));
		const folders = (await readdir(containers)).filter((name) => !name.startsWith(PARTIAL));
		return folders.map((name) => Buffer.from(name, "hex").toString()).map((id) => ({ id, running: running.has(nameOf(id)) }));
	}

	async function stop(id: string): Promise<void> {
		await runsc(["delete", "--force", nameOf(id)]);
		watches.get(id)?.();
		watches.delete(id);
		cpusOf.delete(id);
	}

	async function remove(id: string): Promise<void> {
		await stop(id);
		// Out of the list in one step: half a folder must not be taken for a stopped container.
		await discard(partialOf(id));
		if (existsSync(folderOf(id))) await rename(folderOf(id), partialOf(id));
		await discard(partialOf(id));
		await discard(socketFolder(id));
	}

	return {
		ready: async () => {
			const [program, image] = await Promise.all([fetchRunsc({ home }), fetchImage({ home, hash: imageOf(), githubToken })]);
			fetched = { runsc: program, image };
			await mkdir(containers, { recursive: true, mode: 0o700 });
			// gVisor makes a folder it mounts on in the image itself when the image has none. Made
			// here, once, so that no container's start changes what the others run from.
			for (const mounted of [WORKSPACE, dirname(RELAY)]) await mkdir(join(image, mounted), { recursive: true });
			await runsc(["do", "true"]).catch((error: Error) => {
				throw new Error(`gVisor cannot run a container on this machine, so the lab is not started. It runs without root, which needs unprivileged user namespaces: \`unshare --user true\` must work here. It said: ${error.message}`);
			});
			for (const name of await readdir(containers)) {
				if (name.startsWith(PARTIAL)) await discard(join(containers, name));
			}
			// Those a lab before this one left running, which nothing has watched since.
			for (const { id, running } of await list()) if (running) watch(id, await configIn(id));
		},
		slots: slotsFor(memoryBytes()),
		list,
		create: async (id, size, init) => {
			await remove(id);
			const usable = cpuList(/^Cpus_allowed_list:\s*(\S+)/m.exec(readFileSync("/proc/self/status", "utf8"))![1]!);
			const cpus = pickCpus(size.cpus, usable, [...cpusOf.values()].flat());
			// Before anything is waited for, so that rows that boot at once do not take the same ones.
			cpusOf.set(id, cpus);
			const config = configOf({ image: have().image, workspace: workspaceOf(id), sockets: socketFolder(id), size, cpus, init });
			await mkdir(join(partialOf(id), "workspace"), { recursive: true });
			await writeFile(join(partialOf(id), "config.json"), JSON.stringify(config, undefined, "\t"));
			await rename(partialOf(id), folderOf(id));
			await launch(id);
		},
		start: launch,
		exec: (id, command, cwd, env) => [
			have().runsc, ...flags, "exec", "--cwd", cwd,
			...Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
			nameOf(id), ...command,
		],
		socket: (id) => join(socketFolder(id), basename(RELAY)),
		stop,
		remove,
		logs,
		// Each call is a program of its own that asks the container itself: there is no service to be slow.
		unanswered: () => false,
		keeps: (id) => `the folder ${workspaceOf(id)} on this machine`,
	};
}
