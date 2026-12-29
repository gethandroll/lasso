/**
 * The container sandbox of a row, whatever runs containers on this machine (an
 * `Engine`): a container with no network of its own, reaching only GitHub
 * (through a git gateway) and the row's hosts through a proxy in the host process
 * (`egress.ts`). The container runs the lab image's relay (`lab/relay/`), and the
 * one socket that leads to it from the host is its way out.
 *
 * The rules of that boundary are here and in `egress.ts`, once, for every engine.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { retrying } from "../../core/retry.ts";
import type { Row } from "../../core/row.ts";
import type { Ran, Sandbox } from "../../core/sandbox.ts";
import { egress, type Egress } from "./egress.ts";
import type { Containers } from "./lab.ts";

/** The processors and memory of a container. */
export type Size = { readonly cpus: number; readonly memoryGiB: number };

/** What runs containers on this machine. Everything else about a container row is this file's. */
export interface Engine {
	/** Resolves once containers can be started here, fetching what that needs. Rejects saying what to do. */
	ready(): Promise<void>;
	/** The most container rows at once on this machine. */
	readonly slots: number;
	/** Every container of the lab's, by row id, running or not. A row's folder with no process beside it is one that is not running. */
	list(): Promise<{ readonly id: string; readonly running: boolean }[]>;
	/**
	 * Make and start the container of row `id` at `size`, with `init` as its PID 1, no network, and
	 * `RELAY` inside reached at `socket(id)` outside. What a failed call leaves, the next one clears.
	 */
	create(id: string, size: Size, init: string): Promise<void>;
	/** Start a stopped container again, over the same `/workspace`, with the same PID 1. */
	start(id: string): Promise<void>;
	/** The program and arguments that run `command` in the container, its stdin, output and exit code passed on. */
	exec(id: string, command: readonly string[], cwd: string, env: Readonly<Record<string, string>>): readonly string[];
	/** The socket on this machine that leads to the relay in the container. */
	socket(id: string): string;
	/** End everything in the container and keep its `/workspace`. */
	stop(id: string): Promise<void>;
	/** Remove the container and all it holds. Resolves as well when there is none. */
	remove(id: string): Promise<void>;
	/** What the container's PID 1 has printed, for the error of one that never reached its proxy. */
	logs(id: string): Promise<string>;
	/** Whether a call failed only because the engine did not answer, so it may be made again. */
	unanswered(ran: Ran): boolean;
	/** How a person takes the work out of a container that was kept, as the row's reason says it. */
	keeps(id: string): string;
}

export type ContainerSandboxOptions = {
	/** The row's id, as `POST /rows/<id>` names it. */
	readonly id: string;
	/**
	 * The row. Its `repository` is the only one the git gateway passes, fetch only
	 * but for the sandbox's own `push`; its `hosts` are the only others the proxy
	 * answers for, each tunnel checked for that TLS server name; its `instance`
	 * names the processors and memory the container gets.
	 */
	readonly row: Row;
	/**
	 * The GitHub token the git gateway adds to git's requests for `row.repository`,
	 * on the host. It never enters the container.
	 */
	readonly githubToken: string;
};

/** The name of row `id`'s container, on every engine. */
export const nameOf = (id: string) => `swarm-lab-${id}`;
/** The build context of the lab's image: `lab/`. */
export const LAB = resolve(fileURLToPath(import.meta.url), "../../..");
/** What names the lab's image: a hash of what it is built from, so a lab whose `Dockerfile` or relay changed has its own. */
export function imageOf(lab: string = LAB): string {
	const hash = createHash("sha256");
	for (const file of ["Dockerfile", "relay/relay.mjs"]) hash.update(readFileSync(`${lab}/${file}`));
	return hash.digest("hex").slice(0, 12);
}
const WORKSPACE = "/workspace";
/** Where the relay answers inside the container, and the socket it is reached on, in a folder of its own. */
const PORT = 3128;
const PROXY = `http://127.0.0.1:${PORT}`;
export const RELAY = "/run/swarm-lab/relay.sock";
const LOCAL = "localhost,127.0.0.1,::1";

const ENV = {
	HTTPS_PROXY: PROXY,
	HTTP_PROXY: PROXY,
	// curl reads only the lower-case name for plain HTTP.
	https_proxy: PROXY,
	http_proxy: PROXY,
	NO_PROXY: LOCAL,
	no_proxy: LOCAL,
	// Node's own `fetch` and `http` take the proxy only when told to.
	NODE_USE_ENV_PROXY: "1",
	PLAYWRIGHT_BROWSERS_PATH: "/opt/playwright",
	CI: "1",
};

/** Cloudflare's instance types, with at least one processor and 1 GB. */
export const SIZES: Record<NonNullable<Row["instance"]>, Size> = {
	lite: { cpus: 1, memoryGiB: 1 },
	basic: { cpus: 1, memoryGiB: 1 },
	"standard-1": { cpus: 1, memoryGiB: 4 },
	"standard-2": { cpus: 1, memoryGiB: 6 },
	"standard-3": { cpus: 2, memoryGiB: 8 },
	"standard-4": { cpus: 4, memoryGiB: 12 },
};

/**
 * What the container runs: the relay's folder is made, which the image lacks, git
 * is sent to the proxy, in plain HTTP for github.com so that the gateway sees
 * each request, and the relay is run again should anything in the container kill
 * it.
 *
 * It must be PID 1, so an engine runs it in place of the image's own entrypoint:
 * `kill -9 -1` (`endProcesses`) spares PID 1 only. Under the image's `tini` it
 * ended this loop, `tini` with it, and so the container. As PID 1
 * the shell also reaps what a row's commands leave behind.
 */
export const INIT = [
	"mkdir -p /run/swarm-lab",
	`git config --system http.proxy ${PROXY}`,
	"git config --system url.http://github.com/.insteadOf https://github.com/",
	`while :; do node /usr/local/lib/swarm-lab/relay.mjs ${RELAY} ${PORT}; sleep 1; done`,
].join(" && ");

/** Run a program to its end with nothing on its stdin, its stdout and stderr together. */
export function runToEnd([program, ...args]: readonly string[]): Promise<Ran> {
	return new Promise((done, failed) => {
		const child = spawn(program!, args, { stdio: ["pipe", "pipe", "pipe"] });
		const chunks: Buffer[] = [];
		child.stdout.on("data", (chunk) => chunks.push(chunk));
		child.stderr.on("data", (chunk) => chunks.push(chunk));
		child.stdin.on("error", () => {}).end();
		child.on("error", failed);
		child.on("close", (code) => done({ exitCode: code ?? 1, output: Buffer.concat(chunks).toString() }));
	});
}

/** The lab's containers, run by `engine`: what `openLab` and `serve` are given. */
export function containersOn(engine: Engine): Containers {
	return {
		ready: () => engine.ready(),
		slots: engine.slots,
		sandbox: (options) => containerSandbox(engine, options),
		list: async () => (await engine.list()).map((one) => one.id),
		remove: (id) => engine.remove(id),
		end: (id) => endProcesses(engine, id),
	};
}

/**
 * The row's `Sandbox` in a container of `engine`'s, from the lab's image
 * (`lab/Dockerfile`), and its proxy on the host: `boot` starts both, `stop` takes
 * both down.
 */
function containerSandbox(engine: Engine, { id, row, githubToken }: ContainerSandboxOptions): Sandbox {
	const name = nameOf(id);
	let proxy: Egress | undefined;

	const listen = () =>
		(proxy ??= egress({
			socket: engine.socket(id),
			repository: row.repository,
			hosts: row.hosts ?? [],
			githubToken,
			log: (line) => console.warn(`swarm-lab proxy ${id}: ${line}`),
		}));
	const close = () => {
		proxy?.close();
		proxy = undefined;
	};
	// The lab's own commands (clone, status, head, push) may run twice; the model's go through the daemon.
	const run = (command: readonly string[], cwd: string) =>
		retrying(() => runToEnd(engine.exec(id, command, cwd, ENV)), (ran) => engine.unanswered(ran));

	/** Wait until a request from inside is answered by the proxy out here. */
	const reachable = async () => {
		const probe = ["curl", "--silent", "--max-time", "2", "--output", "/dev/null", "--write-out", "%{http_code}", "--proxy", PROXY, "http://is-the-proxy-up.invalid/"];
		const until = Date.now() + 30_000;
		let last: Ran;
		do {
			last = await runToEnd(engine.exec(id, probe, "/", {}));
			if (last.output.trim() === "403") return;
			await new Promise((resolve) => setTimeout(resolve, 200));
		} while (Date.now() < until);
		throw new Error(`the container ${name} did not reach its proxy: ${last.output.slice(-200)} ${(await engine.logs(id)).slice(-300)}`);
	};

	return {
		workspace: WORKSPACE,
		env: ENV,
		origin: (repository) => `https://github.com/${repository}.git`,
		boot: async () => {
			const made = (await engine.list()).find((one) => one.id === id);
			if (made) {
				// It may hold the only copy of the row's commits, so one that has stopped is
				// started again, with its files, and never replaced. One that is up may have been
				// started by a host process before this one: then its proxy is new here, and the
				// relay may only just be up again.
				if (!made.running) await engine.start(id);
				if (!made.running || !proxy) {
					listen();
					await reachable().catch((error) => {
						// So that the next call looks again.
						close();
						throw error;
					});
				}
				return false;
			}
			close();
			try {
				await engine.create(id, SIZES[row.instance ?? "standard-1"], INIT);
				listen();
				await reachable();
			} catch (error) {
				close();
				// New, and not cloned into yet: it holds nothing of the row's.
				await engine.remove(id).catch(() => {});
				throw error;
			}
			return true;
		},
		run,
		daemon: async (token, events) => {
			const [program, ...args] = engine.exec(id, ["pi-env", "serve", "--token", token], WORKSPACE, ENV);
			const child = spawn(program!, args);
			child.stdout.on("data", (chunk) => events.data(chunk));
			child.stderr.setEncoding("utf8").on("data", (text) => events.log(text));
			child.stdin.on("error", () => {});
			child.on("error", (error) => events.end(`the pi-env daemon could not be started: ${error.message}`));
			child.on("close", () => events.end("the pi-env daemon exited"));
			return {
				write: (data) => void child.stdin.write(data),
				// The daemon kills what it started when its stdin ends; killing the client here would not reach it.
				close: () => {
					child.stdin.end();
					setTimeout(() => child.kill(), 5000).unref();
				},
			};
		},
		// Nothing run in the container can be trusted, the lab's own `git` included:
		// while this runs, the gateway passes only `commit` to the row's branch
		// (`core/git.ts`). Whatever the row left running is ended first all the same,
		// and the relay is up again before the window opens. If it cannot be ended,
		// nothing is pushed.
		push: async (branch, commit) => {
			const gateway = listen();
			await endProcesses(engine, id);
			await reachable();
			const done = gateway.allowPush(branch, commit);
			try {
				return await run(["git", "push", "origin", `${commit}:refs/heads/${branch}`], WORKSPACE);
			} finally {
				done();
			}
		},
		keeps: engine.keeps(id),
		stop: async (keep) => {
			close();
			if (!keep) return engine.remove(id);
			console.error(`kept the container ${name}: its row's work did not reach GitHub`);
			// Its files stay; its memory, and whatever the row left running, do not.
			await engine.stop(id);
		},
	};
}

/**
 * End every process in row `id`'s container but its init, which then runs the
 * relay again: a command a dead host started there can outlive both the host and
 * its pi-env daemon. The container and its workspace stay, whatever happens here:
 * they may hold the only copy of the row's commits. Nothing runs in a container
 * that has stopped or is gone. Rejects when one that is up cannot be asked, tried
 * three times.
 */
async function endProcesses(engine: Engine, id: string): Promise<void> {
	const why = (ran: Ran) => `could not end the processes in the container ${nameOf(id)}: exit ${ran.exitCode}: ${ran.output.trim().slice(-500)}`;
	const ended = await retrying(async () => {
		if (!(await engine.list()).some((one) => one.id === id && one.running)) return { exitCode: 0, output: "" };
		// The kernel spares init and the shell that asks. This must only ever run
		// inside a container: on the machine itself it would end all of the user's.
		const ran = await runToEnd(engine.exec(id, ["sh", "-c", "kill -9 -1; true"], "/", {}));
		if (ran.exitCode !== 0) console.error(why(ran));
		return ran;
	}, (ran) => ran.exitCode !== 0);
	if (ended.exitCode !== 0) throw new Error(why(ended));
}
