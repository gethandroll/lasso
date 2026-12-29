/**
 * The `host` sandbox: no sandbox. A row's commands run on the machine itself, in the
 * row's worktree. What holds them is the core's guard and, here, the paths Pi's
 * file tools may reach.
 */
import { execFileSync, spawn } from "node:child_process";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import { localDaemon } from "@earendil-works/pi-env";
import { plainPath } from "../../core/guard.ts";
import type { Kv } from "../../core/host.ts";
import type { Row } from "../../core/row.ts";
import type { RowRun } from "../../core/run.ts";
import type { Ran, Sandbox } from "../../core/sandbox.ts";

/** All a row's command gets of the lab's own environment, which holds a key and a token. */
const PASSED = ["PATH", "HOME", "LANG", "TMPDIR"];

function environment(row: Row): NodeJS.ProcessEnv {
	const passed = PASSED.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]));
	// The Worker's types make `ProcessEnv` ask for its secrets, which no command gets.
	return { ...Object.fromEntries(passed), ...row.env } as unknown as NodeJS.ProcessEnv;
}

/** A process a row has running, as its store keeps it: the start time tells it from a later one given its id. */
type Running = { readonly pid: number; readonly started: string };

const ps = (...args: string[]) =>
	execFileSync("ps", args, { env: { PATH: process.env.PATH, TZ: "UTC", LC_ALL: "C" } as unknown as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "ignore"] })
		.toString().trim();

/** When process `pid` started, or "" when there is none. */
function startOf(pid: number): string {
	try {
		return ps("-o", "lstart=", "-p", String(pid));
	} catch {
		return "";
	}
}

const kill = (pid: number) => {
	try {
		process.kill(pid, "SIGKILL");
	} catch {
		// Already gone.
	}
};

/** Kill `pid`, everything descended from it, and their process groups. pi-env gives each command a group of its own. */
function killTree(pid: number) {
	const table = ps("-A", "-o", "pid=,ppid=").split("\n").map((line) => line.trim().split(/\s+/).map(Number));
	const doomed = [pid];
	for (const parent of doomed) for (const [child, of] of table) if (of === parent) doomed.push(child!);
	for (const each of doomed) {
		kill(-each);
		kill(each);
	}
}

/** Keep a started process in the row's store until the returned function says it has ended. */
function remember(kv: Kv, pid: number | undefined): () => void {
	const started = pid === undefined ? "" : startOf(pid);
	if (!started) return () => {};
	const kept = () => kv.get<Running[]>("processes") ?? [];
	kv.put("processes", [...kept(), { pid, started }]);
	return () => {
		try {
			kv.put("processes", kept().filter((each) => each.pid !== pid));
		} catch {
			// The lab closed its store while the process was ending. The next one finds it gone.
		}
	};
}

/** Kill what the row's store shows still running: its sandbox's commands, or those a dead host left. */
export function killRunning(kv: Kv): void {
	for (const { pid, started } of kv.get<Running[]>("processes") ?? []) {
		const now = startOf(pid);
		if (now === started) killTree(pid);
		// The leader has ended; what is left of its group has not. A different start is another process's id.
		else if (!now) kill(-pid);
	}
	kv.delete("processes");
}

/**
 * `path` with every symlink followed, whether or not its last parts exist yet.
 * Undefined for a link that leads nowhere, which a write would follow.
 */
function real(path: string): string | undefined {
	try {
		return realpathSync(path);
	} catch {
		try {
			if (lstatSync(path, { throwIfNoEntry: false })) return undefined;
		} catch {
			return undefined;
		}
		const parent = real(dirname(path));
		return parent === undefined ? undefined : join(parent, basename(path));
	}
}

const within = (folder: string, path: string) => {
	const from = relative(folder, path);
	return from !== ".." && !from.startsWith(`..${sep}`) && !isAbsolute(from);
};

/** Whether `path` (absolute) is really in the row's worktree or in a folder it was given to read. */
export function mayRead(row: Row, path: string): boolean {
	const target = real(path);
	return target !== undefined && [row.workspace!, ...(row.reads ?? [])].some((folder) => {
		const root = real(folder);
		return root !== undefined && within(root, target);
	});
}

/**
 * Whether writing `path` (absolute) writes the file of that name in the row's
 * worktree: the guard checked the name, so no symlink may lead elsewhere.
 */
export function mayWrite(row: Row, path: string): boolean {
	const root = real(row.workspace!);
	return root !== undefined && within(row.workspace!, path) && real(path) === join(root, relative(row.workspace!, path));
}

/**
 * Holds a `host` row's file tools to its folders on the disk: what it reads and
 * searches, and the links a write would follow, which the guard cannot see. A
 * container needs none of this. The row's `bash` commands are not held by it.
 */
export function hostPaths(run: RowRun, kv: Kv) {
	const refuse = (block: string) => {
		kv.put("denials", (kv.get<number>("denials") ?? 0) + 1);
		return { block };
	};
	return defineExtension({
		name: "host-paths",
		hooks: [
			hook(ToolTask, {
				beforeTool: async (call) => {
					const row = run.row();
					if (row?.sandbox !== "host" || !["read", "write", "edit", "search", "find"].includes(call.name)) return undefined;
					const path = (call.arguments as Record<string, unknown>).path;
					if (call.name === "search" || call.name === "find") {
						// `rg` is given the path as it is, read from the worktree, where its commands run; none is the worktree.
						const asked = path === undefined ? row.workspace! : String(path);
						if (mayRead(row, resolve(row.workspace!, asked))) return undefined;
						return refuse(`swarm: refused. ${asked} is outside your worktree and the folders you were given to read.`);
					}
					const asked = String(path);
					const env = await run.env();
					const resolved = await env.absolutePath(plainPath(asked), context);
					if (!resolved.ok) throw resolved.error;
					const allowed = call.name === "read" ? mayRead(row, resolved.value) : mayWrite(row, resolved.value);
					if (allowed && call.name === "read") {
						// Pi's read tries other spellings of a name that does not open (’ for ', NFD, a narrow
						// space before AM/PM), which this check never saw: it gets the error of the name as written.
						const opened = await env.openBinaryReader(resolved.value, undefined, context);
						if (!opened.ok) throw opened.error;
						await opened.value.close(context);
					}
					if (allowed) return undefined;
					return refuse(call.name === "read"
						? `swarm: refused. ${asked} is outside your worktree and the folders you were given to read.`
						: `swarm: refused. ${asked} does not name a file of your worktree by its own path, with no symlink.`);
				},
			}),
		],
	});
}

/** Why `workspace` is not the top of a git worktree, or undefined when it is. */
function worktreeProblem(row: Row): string | undefined {
	const { workspace } = row;
	if (!workspace || !isAbsolute(workspace) || !statSync(workspace, { throwIfNoEntry: false })?.isDirectory()) {
		return `workspace ${workspace} is not an absolute path to a folder on this machine`;
	}
	try {
		const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: workspace, env: environment(row), stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
		if (realpathSync.native(top) === realpathSync.native(workspace)) return undefined;
	} catch {
		// Not in a git repository at all.
	}
	return `workspace ${workspace} is not a git worktree`;
}

/** The sandbox of a `host` row: the machine, in `row.workspace`. Its processes are kept in the row's store. */
export function hostSandbox(row: Row, kv: Kv): Sandbox {
	const workspace = row.workspace!;
	// A group of its own, so that it and what it starts can be killed together.
	const options = (cwd: string) => ({ cwd, env: environment(row), detached: true });
	return {
		workspace,
		env: {},
		origin: () => {
			throw new Error("a host row's worktree is the runner's: nothing is cloned into it");
		},
		boot: async () => {
			const problem = worktreeProblem(row);
			if (problem) throw new Error(problem);
			return false;
		},
		run: async (command, cwd) => {
			if (!mayRead(row, cwd)) throw new Error(`${cwd} is outside the row's worktree and the folders it may read`);
			return new Promise<Ran>((done) => {
				const child = spawn(command[0]!, command.slice(1), { ...options(cwd), stdio: ["ignore", "pipe", "pipe"] });
				const ended = remember(kv, child.pid);
				const output: Buffer[] = [];
				const take = (chunk: Buffer) => void output.push(chunk);
				child.stdout.on("data", take);
				child.stderr.on("data", take);
				child.on("error", (error) => done({ exitCode: 127, output: String(error) }));
				child.on("close", (code) => {
					ended();
					done({ exitCode: code ?? 1, output: Buffer.concat(output).toString() });
				});
			});
		},
		daemon: async (token, events) => {
			const child = spawn(localDaemon(), ["serve", "--token", token], options(workspace));
			const ended = remember(kv, child.pid);
			child.stdout.on("data", (chunk: Buffer) => events.data(chunk));
			child.stderr.on("data", (chunk: Buffer) => events.log(chunk.toString()));
			// A write to a daemon that has ended; its `close` says so.
			child.stdin.on("error", () => {});
			child.on("error", (error) => events.end(String(error)));
			child.on("close", () => {
				ended();
				events.end("the pi-env daemon exited");
			});
			return {
				write: (data) => void child.stdin.write(data),
				// On the end of its input the daemon kills what it started and exits.
				close: () => void child.stdin.end(),
			};
		},
		push: async () => {
			throw new Error("a host row's commits stay in its worktree: the lab does not push them");
		},
		stop: async () => killRunning(kv),
	};
}
