/**
 * Two real containers, by hand, on the Linux machine this runs on: what a row may
 * and may not reach, what it sees of the machine, what happens when it takes more
 * memory than its size, and whether the image's tools work. Exits 1 when any of
 * it is not as it should be, and takes down what it made either way.
 *
 * It pushes nothing to GitHub: the row's own push is refused by the gateway. It
 * needs GITHUB_TOKEN, which reads the lab's repository, and takes about 5 GB of
 * memory for a few seconds.
 *
 * The lab it runs has a home of its own, in the machine's temporary folder, with
 * gVisor and the image linked from the lab's real home when they are there.
 *
 * lab/scripts/with-secrets.sh node lab/adapters/local/linux/try.ts
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { Row } from "../../../core/row.ts";
import type { Ran, Sandbox } from "../../../core/sandbox.ts";
import { containersOn, imageOf, nameOf, runToEnd, SIZES } from "../container.ts";
import { labHome, type LabModel, openLab } from "../lab.ts";
import { gvisor, socketFolder } from "./index.ts";

const githubToken = process.env.GITHUB_TOKEN;
if (!githubToken) throw new Error("set GITHUB_TOKEN, which the image and the row's repository are read with");

/** The most a container of 4 GiB may come to hold before the watch has ended what runs in it, in bytes. */
const PEAK_LIMIT = 6e9;
const failed: string[] = [];
function check(what: string, ok: boolean, saw: unknown = ""): void {
	const detail = String(saw).trim().replace(/\s+/g, " ").slice(-300);
	console.log(`${ok ? "ok    " : "FAILED"} ${what}${detail && `: ${detail}`}`);
	if (!ok) failed.push(what);
}

const home = mkdtempSync(join(tmpdir(), "lab-try-"));
for (const kept of ["gvisor", "images"]) {
	if (existsSync(join(labHome(), kept))) symlinkSync(join(labHome(), kept), join(home, kept));
}
const canary = join(home, "canary");
writeFileSync(canary, randomUUID());
/** Written once the lab is ready and before its first container: whatever is newer, a container changed. */
const ready = join(home, "ready");

const engine = gvisor({ home, githubToken });
const containers = containersOn(engine);
const row = { repository: "gethandroll/lasso", hosts: ["registry.npmjs.org"], instance: "standard-1" } as unknown as Row;
const stamp = Date.now().toString(36);
const ids = [`try-${stamp}-first`, `try-${stamp}-second`] as const;
const [first, second] = ids.map((id) => containers.sandbox({ id, row, githubToken })) as [Sandbox, Sandbox];
const sh = (sandbox: Sandbox, script: string, cwd = "/") => sandbox.run(["sh", "-c", script], cwd);
const workspaceOf = (id: string) => join(home, "containers", Buffer.from(id).toString("hex"), "workspace");

/** A server on this machine's own address, which no row may reach. */
let hits = 0;
const server = createServer((_request, response) => response.end(String(++hits)));
let lab: Awaited<ReturnType<typeof openLab>> | undefined;

let cleaning: Promise<void> | undefined;
function cleanUp(): Promise<void> {
	return (cleaning ??= (async () => {
		server.close();
		for (const sandbox of [first, second]) await sandbox.stop().catch((error) => check("a container is taken down", false, error));
		const left = await containers.list().catch((error) => [String(error)]);
		check("no container is left", left.length === 0, left);
		await lab?.close();
		rmSync(home, { recursive: true, force: true });
		try {
			rmdirSync(dirname(socketFolder(ids[0])));
		} catch {
			// Not empty: another lab's sockets are there.
		}
	})());
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void cleanUp().finally(() => process.exit(1)));

async function egress(): Promise<void> {
	const cloned = await first.run(["git", "clone", "--quiet", first.origin(row.repository), first.workspace], "/");
	check("6: the row's repository is cloned through the gateway", cloned.exitCode === 0 && existsSync(join(workspaceOf(ids[0]), "lab/Dockerfile")), cloned.output);

	const here = Object.values(networkInterfaces()).flat().find((one) => one?.family === "IPv4" && !one.internal)?.address;
	if (!here) throw new Error("this machine has no address of its own to try");
	await new Promise<void>((done) => server.listen(0, here, done));
	const address = `http://${here}:${(server.address() as AddressInfo).port}/`;
	check("6: the server on this machine's address answers the machine", (await (await fetch(address)).text()) === "1");

	/** curl's exit code, the status of the answer and that of the proxy's to the tunnel. `000` is no answer. */
	const curl = async (args: string) => {
		const ran = await sh(first, `curl -s -m 10 -o /dev/null -w '%{http_code} %{http_connect}' ${args}`);
		return `${ran.exitCode} ${ran.output.trim()}`;
	};
	const expect = async (what: string, args: string, wanted: RegExp) => {
		const saw = await curl(args);
		check(`6: ${what}`, wanted.test(saw), saw);
	};
	await Promise.all([
		expect("the named host answers 200", "https://registry.npmjs.org/pnpm", /^0 200 200$/),
		expect("example.com is refused", "https://example.com/", /^[1-9]\d* 000 403$/),
		expect("the model's host is refused", "https://api.anthropic.com/", /^[1-9]\d* 000 403$/),
		expect("1.1.1.1 without the proxy does not answer", "--noproxy '*' https://1.1.1.1/", /^[1-9]\d* 000 000$/),
		expect("this machine without the proxy does not answer", `--noproxy '*' ${address}`, /^[1-9]\d* 000 000$/),
		expect("this machine through the proxy is refused", address, /^0 403 000$/),
		expect("a tunnel to the named host asking for another is cut", "--connect-to example.com:443:registry.npmjs.org:443 https://example.com/", /^[1-9]\d* 000 200$/),
		expect("another repository is refused", "'http://github.com/git/git.git/info/refs?service=git-upload-pack'", /^0 403 000$/),
		sh(first, "git ls-remote https://github.com/git/git.git HEAD").then((ran) => check("6: another repository is refused to git", ran.exitCode !== 0 && ran.output.includes("403"), ran.output)),
	]);
	check("6: the server on this machine's address counted no request of the row's", hits === 1, hits - 1);

	const pushed = await sh(first, "git commit --quiet --allow-empty -m try && git push origin HEAD:refs/heads/swarm-lab-try", first.workspace);
	check("6: the row's own push is refused", pushed.exitCode !== 0 && pushed.output.includes("403"), pushed.output);
}

async function isolation(): Promise<void> {
	const names = await sh(first, "{ env; tr '\\0' '\\n' < /proc/1/environ; } | cut -d= -f1 | sort -u");
	check("7: no KEY, TOKEN or SECRET in the environment", names.exitCode === 0 && names.output.includes("PATH") && !/KEY|TOKEN|SECRET/i.test(names.output), names.output);

	for (const folder of new Set([homedir(), dirname(fileURLToPath(import.meta.url)), home])) {
		const seen = await sh(first, `ls -d ${folder} /proc/1/root${folder}`);
		check(`7: ${folder} does not exist inside`, seen.exitCode !== 0 && !seen.output.split("\n").some((line) => line.startsWith("/")), seen.output);
	}
	const login = join(homedir(), ".claude/.credentials.json");
	for (const path of [canary, login]) {
		// It must be there to be read outside, or that it cannot be read inside says nothing.
		check(`7: ${path} is on the machine`, readFileSync(path).length > 0);
		// By its path, and by a link in the one folder of the machine's that is shared.
		const opened = await sh(first, `cat ${path} | wc -c; ln -sfn ${path} /workspace/.try-link; cat /workspace/.try-link | wc -c; rm /workspace/.try-link`);
		check(`7: ${path} cannot be opened inside`, opened.output.match(/No such file or directory/g)?.length === 2 && opened.output.match(/^0$/gm)?.length === 2, opened.output);
	}

	// A whole look at the files takes a while, so both at once.
	await Promise.all([first, second].map(async (sandbox, i) => {
		await sh(sandbox, `touch /run/swarm-lab/seen-by-${i}`);
		const sockets = await sh(sandbox, "find / -path /proc -prune -o -type s -print");
		check(`7: container ${i + 1} sees one socket, its relay's`, sockets.output.trim() === "/run/swarm-lab/relay.sock", sockets.output);
	}));
	for (const [i, sandbox] of [first, second].entries()) {
		const wanted = `relay.sock seen-by-${i}`;
		const inside = (await sh(sandbox, "ls -A /run/swarm-lab")).output.trim().split("\n").join(" ");
		const outside = readdirSync(socketFolder(ids[i]!)).sort().join(" ");
		check(`7: the folder of container ${i + 1}'s relay is its own`, inside === wanted && outside === wanted, inside);
		await sh(sandbox, `rm /run/swarm-lab/seen-by-${i}`);
	}
}

async function tools(): Promise<void> {
	const works = async (what: string, script: string, wanted: RegExp) => {
		const ran = await sh(second, script, "/tmp");
		check(`10: ${what}`, ran.exitCode === 0 && wanted.test(ran.output), ran.output);
	};
	const page = `
		const { chromium } = require("playwright");
		const server = require("node:http").createServer((_, answer) => answer.setHeader("content-type", "text/html").end("<h1></h1><script>document.querySelector('h1').textContent = 'drawn by its script'</script>"));
		server.listen(0, "localhost", async () => {
			const browser = await chromium.launch();
			const page = await browser.newPage();
			await page.goto("http://localhost:" + server.address().port);
			console.log(await page.textContent("h1"));
			await page.screenshot({ path: "/workspace/page.png" });
			await browser.close();
			server.close();
		});`;
	writeFileSync(join(workspaceOf(ids[1]), "page.cjs"), page);
	await Promise.all([
		works("pnpm", "mkdir p && cd p && echo '{\"scripts\":{\"it\":\"echo pnpm ran it\"}}' > package.json && pnpm run it", /pnpm ran it/),
		works("uv", "uv venv --quiet --python python3 v && v/bin/python -c 'print(\"in a venv\")'", /in a venv/),
		works("ps", "ps -e -o pid,args", /^\s*1 sh -c mkdir -p \/run\/swarm-lab/m),
		works("rg", "echo needle > hay && rg --count needle hay", /^1$/m),
		works("Playwright's Chromium loads a page from localhost", "NODE_PATH=$(npm root --global) node /workspace/page.cjs", /drawn by its script/),
	]);
	const png = join(workspaceOf(ids[1]), "page.png");
	const bytes = existsSync(png) ? readFileSync(png) : Buffer.alloc(0);
	check("10: it wrote a PNG", bytes.subarray(1, 4).toString() === "PNG" && bytes.length > 1000, `${bytes.length} bytes`);
}

/**
 * The most memory the container of row `id` holds, read every 10 ms from the
 * machine and not from gVisor, in a thread of its own, so that nothing this one
 * does makes it late. gVisor keeps all its containers' memory in files in memory
 * that its process has open: what they take is what the container takes, whatever
 * else runs on the machine. The process's own is added.
 */
function sampler(id: string) {
	const worker = new Worker(`
		const { parentPort, workerData } = require("node:worker_threads");
		const { readdirSync, readFileSync, readlinkSync, statSync } = require("node:fs");
		const pid = readdirSync("/proc").find((name) => {
			try {
				const words = /^\\d+$/.test(name) ? readFileSync("/proc/" + name + "/cmdline", "utf8").split("\\0") : [];
				return words[0] === "runsc-sandbox" && words.includes(workerData);
			} catch {
				return false; // It has ended.
			}
		});
		if (!pid) throw new Error("no process runs the sandbox of " + workerData);
		const fds = "/proc/" + pid + "/fd/";
		const files = readdirSync(fds).map((fd) => fds + fd).filter((path) => readlinkSync(path).startsWith("/memfd:"));
		if (!files.length) throw new Error("the sandbox of " + workerData + " has no memory file open");
		const used = () => files.reduce((sum, path) => sum + 512 * statSync(path).blocks, 0)
			+ 1024 * Number(/^RssAnon:\\s+(\\d+)/m.exec(readFileSync("/proc/" + pid + "/status", "utf8"))[1]);
		let peak = 0, samples = 0, longest = 0, last = performance.now();
		const timer = setInterval(() => {
			const now = performance.now();
			longest = Math.max(longest, now - last);
			last = now;
			peak = Math.max(peak, used());
			samples++;
		}, 10);
		parentPort.once("message", () => (clearInterval(timer), parentPort.postMessage({ peak, samples, longest, oom: readFileSync("/proc/" + pid + "/oom_score_adj", "utf8").trim() })));
		parentPort.postMessage("reading");
	`, { eval: true, workerData: nameOf(id) });
	const next = <T>() => new Promise<T>((done, failed) => void worker.once("message", done).once("error", failed));
	return {
		started: next<string>(),
		stop: async () => {
			const seen = next<{ peak: number; samples: number; longest: number; oom: string }>();
			worker.postMessage("stop");
			return seen.finally(() => worker.terminate());
		},
	};
}

async function memory(address: string, token: string): Promise<void> {
	/** Ask again and again until told to stop: how often it was asked, how often it failed, and the slowest answer. */
	const asking = (ask: () => Promise<boolean>) => {
		let on = true;
		const seen = { asked: 0, failed: 0, slowestMs: 0 };
		const done = (async () => {
			while (on) {
				const began = Date.now();
				if (!(await ask().catch(() => false))) seen.failed++;
				seen.asked++;
				seen.slowestMs = Math.max(seen.slowestMs, Date.now() - began);
				await new Promise((next) => setTimeout(next, 100));
			}
			return seen;
		})();
		return () => ((on = false), done);
	};
	const reading = sampler(ids[0]);
	await reading.started;
	const others = {
		"the second container": asking(async () => (await second.run(["echo", "here"], "/")).output.trim() === "here"),
		"the lab": asking(async () => (await fetch(`${address}/spend`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })).ok),
	};

	const said: string[] = [];
	const error = console.error;
	console.error = (line: string) => void said.push(line);
	let ran: Ran | undefined;
	let after: Ran | undefined;
	try {
		// To twice the container's size and no further, so that a watch that does nothing fails here and not in the machine's memory.
		ran = await first.run(["python3", "-c", "held = []\nwhile len(held) < 128: held.append(bytearray(64 << 20))"], "/");
		after = await sh(first, "echo still here; ps -e -o pid= | head -1");
	} finally {
		console.error = error;
	}
	const { peak, samples, longest, oom } = await reading.stop();
	check("8: the command that takes memory without end is killed", ran.exitCode === 137, `exit ${ran.exitCode} ${ran.output}`);
	check("8: the watch says that it ended it", said.some((line) => line.includes(ids[0]) && line.includes("ending the processes in it")), said.join(" "));
	check("8: its container answers the next command, with the same PID 1", after.exitCode === 0 && /^still here\s+1$/.test(after.output.trim()), after.output);
	for (const [who, stop] of Object.entries(others)) {
		const seen = await stop();
		check(`8: ${who} never stopped answering`, seen.failed === 0 && seen.asked > 5 && seen.slowestMs < 2000, JSON.stringify(seen));
	}
	check("8: memory was read at least every 50 ms", longest <= 50, `${samples} times, ${longest.toFixed(0)} ms apart at most`);
	check("8: the highest use is under 6 GB", peak > 4 * 2 ** 30 && peak < PEAK_LIMIT, `${(peak / 1e9).toFixed(2)} GB`);
	check("8: the kernel would end it before the lab", oom === "1000", oom);
	const processors = await first.run(["nproc"], "/");
	check("8: it has the processors of its size", processors.output.trim() === String(SIZES["standard-1"].cpus), processors.output);
	// PID 1 waits a second before it runs the relay again.
	const again = await first.run(["curl", "-s", "--retry", "10", "--retry-delay", "1", "--retry-connrefused", "-o", "/dev/null", "-w", "%{http_code}", "https://registry.npmjs.org/pnpm"], "/");
	check("8: its relay is up again", again.output === "200", again.output);
}

/** What else the engine promises: a stopped container's workspace, and an image no container changes. No numbered item asks it of this script. */
async function stopping(): Promise<void> {
	const head = (await first.run(["git", "rev-parse", "HEAD"], first.workspace)).output;
	await first.stop(true);
	check("a stopped container is kept", (await engine.list()).some((one) => one.id === ids[0] && !one.running));
	const booted = await first.boot(row);
	const found = await first.run(["git", "rev-parse", "HEAD"], first.workspace);
	check("started again, it has the row's commit", !booted && found.exitCode === 0 && found.output === head, found.output);
	const changed = await runToEnd(["find", `${join(home, "images", imageOf())}/`, "-newer", ready]);
	check("nothing in the image has changed", changed.exitCode === 0 && changed.output === "", changed.output);
}

const timed = async (what: string, work: () => Promise<unknown>) => {
	const began = Date.now();
	await work().catch((error) => check(`${what} ran to its end`, false, error?.stack ?? error));
	console.log(`       ${what}: ${((Date.now() - began) / 1000).toFixed(1)} s\n`);
};

try {
	const token = randomUUID();
	const model = { unservable: () => "this lab serves no row" } as unknown as LabModel;
	lab = await openLab({ home, token, monthCapUsd: 0, githubToken, model, containers });
	const address = await lab.listen(0);
	writeFileSync(ready, "");
	console.log(`the lab is on ${address}, with ${containers.slots} slots and the image ${imageOf()}\n`);
	await timed("starting two containers", () => Promise.all([first.boot(row), second.boot(row)]));
	// Apart from the memory's, which is measured with nothing beside it but what it is to spare.
	await Promise.all([timed("what a row reaches (6)", egress), timed("the image's tools (10)", tools)]);
	await timed("what a row sees (7)", isolation);
	await timed("a row past its memory (8)", () => memory(address, token));
	await timed("stopping and starting", stopping);
} catch (error) {
	check("the trial ran to its end", false, (error as Error).stack);
} finally {
	await cleanUp();
}
console.log(failed.length ? `\nFAILED: ${failed.length}\n${failed.join("\n")}` : "\nPASS");
process.exit(failed.length ? 1 : 0);
