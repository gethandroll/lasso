/**
 * A container row taken up after its host died, and again after its container
 * did, for real: `node lab/adapters/local/try/take-up.ts`, on a Mac with Apple's
 * `container` or on Linux with gVisor. It touches only its own container,
 * `swarm-lab-try-take-up-<pid>`.
 *
 * The lab here is the local one with a fake model, and with the row's repository
 * made inside the container where GitHub's would be cloned. Its push goes nowhere,
 * and the host process answers for GitHub's API itself, with the commit that push
 * was given, so the row needs no token and no network. A host is killed while the
 * row's command runs, with its pi-env daemon stopped and a process detached from
 * it; a second host on the same store must have ended all of them before Pi goes
 * on, and the row's work must still be there. Then, between two of the row's
 * commands, another process stops the container, and the next command must find
 * the row's commit in it.
 *
 * The lab has a home of its own, in the machine's temporary folder. On Linux,
 * gVisor and the image are linked from the lab's real home when they are there;
 * otherwise they are downloaded, which needs a GITHUB_TOKEN that reads the lab's
 * repository. Exits 1 on `FAIL`, and takes down what it made either way.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { containersOn, type Engine } from "../container.ts";
import { labHome, serve } from "../lab.ts";
import { gvisor, socketFolder } from "../linux/index.ts";
import { apple } from "../mac/index.ts";
import { fakeModel } from "./fake-model.ts";

const OURS = "try-take-up-";
const TOKEN = "try-token";
/** Written outside `/workspace` by the command the container is stopped after. */
const OUTSIDE = "/root/outside.txt";

/** The trial's own home, with what a lab on Linux downloads linked from this machine's lab. */
function trialHome(): string {
	const made = mkdtempSync(join(tmpdir(), "lab-take-up-"));
	for (const kept of ["gvisor", "images"]) {
		if (existsSync(join(labHome(), kept))) symlinkSync(join(labHome(), kept), join(made, kept));
	}
	return made;
}

/** The trial itself has no mode. It starts the other two, each a process of its own, and gives them its home. */
const [mode, stopped] = process.argv.slice(2);
const home = mode ? labHome() : trialHome();
const engine: Engine = process.platform === "darwin" ? apple : gvisor({ home, githubToken: process.env.GITHUB_TOKEN ?? "" });
const containers = containersOn(engine);

/** Run a script in the row's container, to its output. */
const inside = (id: string, script: string) => {
	const [program, ...args] = engine.exec(id, ["sh", "-c", script], "/", {});
	return execFileSync(program!, args).toString();
};

const EACH = 'for p in /proc/[0-9]*; do echo "${p#/proc/} $(tr "\\0" " " < $p/cmdline 2>/dev/null)"; done';
/** The processes in the container that the row started: its commands and pi-env's daemon. */
const started = (id: string) =>
	inside(id, EACH).split("\n").map((line) => line.trim()).filter((line) => /^\d+ (sleep 60[01]|\S*pi-env serve)/.test(line))
		.map((line) => line.replace(/--token \S+/, "--token …"));

/** Answer for GitHub's API in this process: each branch is at the commit `pushed` holds for it. */
function answerForGitHub(pushed: ReadonlyMap<string, string>) {
	const real = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const url = String(input instanceof Request ? input.url : input);
		if (!url.startsWith("https://api.github.com/")) return real(input, init);
		const [, branch] = /^https:\/\/api\.github\.com\/repos\/local\/try\/git\/ref\/heads\/(.+)$/.exec(url) ?? [];
		const sha = pushed.get(branch ?? "");
		return sha ? Response.json({ ref: `refs/heads/${branch}`, object: { type: "commit", sha } }) : Response.json({ message: "Not Found" }, { status: 404 });
	};
}

async function host() {
	const pushed = new Map<string, string>();
	answerForGitHub(pushed);
	let stoppedOnce = false;
	const onCall = (id: string) => {
		console.log(`model call, running: ${JSON.stringify(started(id))}`);
		if (stoppedOnce || !inside(id, `cat ${OUTSIDE} 2>/dev/null || true`)) return;
		// The model is asked between two commands, and this waits, so no command runs meanwhile.
		stoppedOnce = true;
		console.log(execFileSync(process.execPath, [fileURLToPath(import.meta.url), "stop", id]).toString().trim());
	};
	await serve(fakeModel(onCall), {
		...containers,
		sandbox: (options) => {
			const real = containers.sandbox(options);
			return {
				...real,
				boot: async (row) => {
					if (await real.boot(row)) {
						const made = await real.run(["sh", "-c", "git init -q /workspace && git -C /workspace commit -q --allow-empty -m seed"], "/");
						if (made.exitCode !== 0) throw new Error(made.output);
					}
					return false;
				},
				push: async (branch, commit) => (pushed.set(branch, commit), { exitCode: 0, output: "" }),
			};
		},
		// Only this trial's containers: another lab's are not this store's to remove.
		list: async () => (await containers.list()).filter((id) => id.startsWith(OURS)),
	});
}

/** Stop row `id`'s container from a process that is not its host's. */
async function stop(id: string) {
	await engine.ready();
	await engine.stop(id);
	console.log(`stopped from outside: ${JSON.stringify((await engine.list()).find((one) => one.id === id))}`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, ready: () => boolean | Promise<boolean>) {
	for (let tries = 0; tries < 600; tries++) {
		if (await ready()) return;
		await sleep(200);
	}
	throw new Error(`gave up waiting for ${what}`);
}

async function drive() {
	const id = `${OURS}${process.pid}`;
	const hosts: ReturnType<typeof spawn>[] = [];
	let cleaning: Promise<void> | undefined;
	const cleanUp = () => (cleaning ??= (async () => {
		try {
			for (const child of hosts) child.kill("SIGKILL");
			// Before the first host starts there is no container, nor always an engine to ask.
			if (hosts.length) {
				await containers.remove(id);
				console.log("containers of this trial left:", (await containers.list()).filter((one) => one.startsWith(OURS)));
			}
		} finally {
			rmSync(home, { recursive: true, force: true });
			try {
				rmdirSync(dirname(socketFolder(id)));
			} catch {
				// Not empty: another lab's sockets are there.
			}
		}
	})());
	for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void cleanUp().finally(() => process.exit(1)));
	const start = async (name: string) => {
		const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "host"], {
			env: { PATH: process.env.PATH, HOME: process.env.HOME, LAB_LOCAL_HOME: home, LAB_LOCAL_TOKEN: TOKEN, LAB_LOCAL_PORT: "0", GITHUB_TOKEN: "unused" } as unknown as NodeJS.ProcessEnv,
		});
		hosts.push(child);
		let output = "";
		const take = (chunk: Buffer) => {
			output += chunk;
			for (const line of String(chunk).trim().split("\n")) console.log(`  [${name}] ${line.slice(0, 200)}`);
		};
		child.stdout.on("data", take);
		child.stderr.on("data", take);
		await until(`${name} to serve`, () => {
			if (child.exitCode !== null) throw new Error(`the ${name} host ended with exit ${child.exitCode}`);
			return /lab on \S+,/.test(output);
		});
		const url = output.match(/lab on (\S+),/)![1]!;
		const call = async (path: string, body?: unknown) =>
			(await fetch(`${url}${path}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${TOKEN}` }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<any>;
		return { child, call, output: () => output };
	};
	try {
		// Here, with the token, so that the hosts find everything in their home and are given none.
		await containers.ready();
		const calls = [
			["bash", { command: "echo kept > kept.txt && git add kept.txt && git commit -qm row && (setsid sleep 601 > /dev/null 2>&1 < /dev/null &) && sleep 600 && echo late > late.txt" }],
			["bash", { command: `cat kept.txt && ls && curl -s -o /dev/null -w 'proxy answers %{http_code}' http://example.com/ && cp kept.txt ${OUTSIDE}` }],
			["bash", { command: `git log --format=%s && git status --short && cat kept.txt && curl -s -o /dev/null -w 'proxy answers %{http_code}, ' http://example.com/ && if [ -e ${OUTSIDE} ]; then echo 'outside /workspace kept'; else echo 'outside /workspace gone'; fi` }],
			["report", { done: true }],
		];
		const first = await start("first");
		console.log("POST", JSON.stringify(await first.call(`/rows/${id}`, {
			wave: "try", repository: "local/try", base: "0".repeat(40), branch: "try", brief: JSON.stringify(calls), prompt: "Try.",
			credentials: "gateway", model: "anthropic/fake", tools: ["bash"], guard: { owns: [".*"], commands: ["^"], allow: ["anything"] }, budgetUsd: 1, minutes: 60,
			reportSchema: { type: "object", properties: { done: { type: "boolean" } }, required: ["done"] },
		})));
		await until("the row's commands", () => {
			const running = started(id).join("\n");
			return running.includes("sleep 600") && running.includes("sleep 601");
		});
		// Stopped, the daemon cannot see its host die and end its command itself.
		// Matched by its program's name: this shell's own command line holds the script.
		inside(id, `${EACH} | while read -r pid name rest; do case "$name" in *pi-env) kill -STOP $pid;; esac; done`);
		first.child.kill("SIGKILL");
		await sleep(2000);
		console.log("left by the dead host:", started(id));

		const second = await start("second");
		const after = started(id);
		console.log("once the second host serves:", after);
		let result: any;
		await until("the row's end", async () => (result = await second.call(`/rows/${id}`)).status !== "running");
		console.log("result:", JSON.stringify(result));
		const results = (await second.call(`/rows/${id}/transcript`))
			.flatMap((entry: any) => entry.model ?? [])
			.filter((message: any) => message.role === "toolResult")
			.map((message: any) => message.content.map((item: any) => item.text ?? "").join(""));
		console.log("tool results:", results);
		const calledWith = second.output().split("\n").filter((line) => line.startsWith("model call"));
		const passed = result.status === "done" && calledWith.length > 0 && calledWith.every((line) => !line.includes("sleep"))
			&& second.output().includes(`stopped from outside: {"id":"${id}","running":false}`) && /^row\nseed\nkept\nproxy answers 403/.test(results[2] ?? "")
			&& !after.join().includes("sleep") && /kept\nkept\.txt/.test(results[1] ?? "") && !results[1]!.includes("late.txt") && results[1]!.includes("proxy answers 403");
		console.log(passed ? "PASS" : "FAIL");
		process.exitCode = passed ? 0 : 1;
	} finally {
		await cleanUp();
	}
}

await (mode === "host" ? host() : mode === "stop" ? stop(stopped!) : drive());
