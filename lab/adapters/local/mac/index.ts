/**
 * Apple's `container` as the lab's engine: each container is a VM of its own, on
 * a Mac.
 *
 * The lab's containers are named `swarm-lab-<row id>`; nothing here touches any
 * other container.
 */
import { createHash } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { retrying } from "../../../core/retry.ts";
import type { Ran } from "../../../core/sandbox.ts";
import { type Engine, imageOf, LAB, nameOf, RELAY, runToEnd } from "../container.ts";

const IMAGE = `swarm-lab:${imageOf()}`;
const PREFIX = nameOf("");

/**
 * Linux's default heuristic in a VM with the row's memory and no swap refuses any
 * one reservation larger than that memory, however little of it is touched:
 * oxlint before 1.98 reserves 6 GiB of address space per thread when a repository
 * has JS plugins, and aborted at `oxc_allocator/src/pool/fixed_size.rs:112` in
 * every container up to 6 GB. So the container's kernel overcommits memory, as the
 * Mac's does. A container whose kernel will not take the setting does not start.
 */
const OVERCOMMIT = "echo 1 > /proc/sys/vm/overcommit_memory";

const cli = (args: readonly string[]) => runToEnd(["container", ...args]);

/**
 * Whether `container` failed because its service did not answer, which passes:
 * "XPC timeout for request to com.apple.container.apiserver/…", or the
 * connection to the service broken off.
 */
const unanswered = (ran: Ran) => ran.exitCode !== 0 && /\bXPC\b|com\.apple\.container\.apiserver/i.test(ran.output);

/** `cli`, tried again while the container service does not answer. Only for calls that may run twice. */
const cliAgain = (args: readonly string[], before?: () => Promise<unknown>) =>
	retrying(async () => (await before?.(), cli(args)), unanswered);

/** `cliAgain`, where anything but success is an error. */
async function must(args: readonly string[], before?: () => Promise<unknown>): Promise<string> {
	const ran = await cliAgain(args, before);
	if (ran.exitCode !== 0) throw new Error(`container ${args.slice(0, 2).join(" ")} failed: ${ran.output.slice(-500)}`);
	return ran.output;
}

/** Every container on this Mac that is the lab's. */
async function list(): Promise<{ id: string; running: boolean }[]> {
	const all: { status: string; configuration: { id: string } }[] = JSON.parse(await must(["list", "--all", "--format", "json"]));
	return all
		.filter((one) => one.configuration.id.startsWith(PREFIX))
		.map((one) => ({ id: one.configuration.id.slice(PREFIX.length), running: one.status === "running" }));
}

/** A row's published socket, in the folder of them all: short, since a socket's path may not pass 103 bytes. */
const socket = (id: string) => `/tmp/swarm-lab-${process.getuid?.()}/${createHash("sha256").update(id).digest("hex").slice(0, 16)}.sock`;
/** The sockets' folder is gone after the Mac restarts. A container started without it runs with no way out, and nothing says so. */
const socketFolder = (id: string) => mkdir(dirname(socket(id)), { recursive: true, mode: 0o700 });

let building: Promise<void> | undefined;

/** Build the lab's image unless it is there. Rows that boot at once wait for one build. */
function image(): Promise<void> {
	building ??= (async () => {
		if ((await cliAgain(["image", "inspect", IMAGE])).exitCode === 0) return;
		console.log(`swarm-lab: building the image ${IMAGE} from ${LAB}/Dockerfile; this takes several minutes`);
		await must(["build", "--arch", "arm64", "--progress", "plain", "--tag", IMAGE, "--file", `${LAB}/Dockerfile`, LAB]);
		console.log(`swarm-lab: built the image ${IMAGE}`);
	})().finally(() => (building = undefined));
	return building;
}

export const apple: Engine = {
	// The image is not built here but by the first row that needs it, so that a lab whose rows are all `host` rows is up at once.
	ready: async () => {
		await list().catch((error: Error) => {
			throw new Error(`Apple's container service does not answer, so the lab is not started. Start it with \`container system start\` and start the lab again. It said: ${error.message}`);
		});
	},
	// By a Mac's memory.
	slots: 6,
	list,
	create: async (id, size, init) => {
		await socketFolder(id);
		await rm(socket(id), { force: true });
		await image();
		await must([
			"run", "--detach", "--name", nameOf(id),
			"--network", "none",
			"--publish-socket", `${socket(id)}:${RELAY}`,
			"--cpus", String(size.cpus), "--memory", `${size.memoryGiB}G`,
			// `init` in place of the image's own entrypoint, so that it is PID 1.
			"--entrypoint", "sh", IMAGE, "-c", `${OVERCOMMIT} && ${init}`,
			// A call that failed, or that the service did not answer, may have made the container.
		], () => cli(["delete", "--force", nameOf(id)]));
	},
	start: async (id) => {
		await socketFolder(id);
		await must(["start", nameOf(id)]);
	},
	exec: (id, command, cwd, env) => [
		"container", "exec", "--interactive",
		...Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
		"--cwd", cwd, nameOf(id), ...command,
	],
	socket,
	stop: async (id) => void (await must(["stop", "--time", "1", nameOf(id)])),
	remove: async (id) => {
		// Forced, since the container's own processes ignore a polite stop.
		const removed = await cliAgain(["delete", "--force", nameOf(id)]);
		if (removed.exitCode !== 0 && (await list()).some((one) => one.id === id)) {
			throw new Error(`container delete ${nameOf(id)} failed: ${removed.output.slice(-500)}`);
		}
		await rm(socket(id), { force: true });
	},
	logs: async (id) => (await cli(["logs", nameOf(id)])).output,
	unanswered,
	keeps: (id) => `the container ${nameOf(id)} on this Mac`,
};
