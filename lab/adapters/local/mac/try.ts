/**
 * A real container, by hand: boot, clone this repository through the gateway, ask
 * for what a row may and may not reach, hold Pi's daemon over its pipe, stop.
 * It pushes nothing to GitHub: the row's own push is refused by the gateway, and
 * the sandbox's `push` is tried only without a token, when GitHub refuses it.
 * The gateway's token is GITHUB_TOKEN, when the shell has one;
 * without one, the empty header the gateway would add is taken off again here, so
 * that GitHub answers as to anyone, which serves a public repository only.
 *
 * node lab/adapters/local/mac/try.ts
 */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { sandboxEnv } from "../../../core/env.ts";
import type { Row } from "../../../core/row.ts";
import { containersOn } from "../container.ts";
import { apple } from "./index.ts";

const id = `try-${Date.now().toString(36)}`;
const row = { repository: "gethandroll/lasso", hosts: ["registry.npmjs.org"], instance: "basic" } as unknown as Row;
const options = { id, row, githubToken: process.env.GITHUB_TOKEN ?? "" };
const containers = containersOn(apple);
const sandbox = containers.sandbox(options);
console.log(`id ${id}; GITHUB_TOKEN ${options.githubToken ? "is" : "is not"} set in this shell`);

const request = https.request;
https.request = ((asked: https.RequestOptions, ...rest: []) => {
	const headers = { ...(asked.headers as Record<string, string>) };
	if (!options.githubToken) delete headers.authorization;
	const out = request({ ...asked, headers }, ...rest);
	out.on("response", (answer) => console.log(`github.com ${asked.method} ${asked.path}: ${answer.statusCode}`));
	return out;
}) as typeof https.request;
syncBuiltinESMExports();

const timed = async <T>(label: string, work: () => Promise<T>) => {
	const start = Date.now();
	const value = await work();
	console.log(`\n## ${label} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
	return value;
};
const show = async (label: string, script: string, cwd = "/") => {
	const ran = await timed(label, () => sandbox.run(["sh", "-c", script], cwd));
	console.log(`exit ${ran.exitCode}\n${ran.output.trimEnd()}`);
	return ran;
};

// A server on the Mac's own address, which the row must not reach.
const mac = Object.values(networkInterfaces()).flat().find((one) => one?.family === "IPv4" && !one.internal)?.address;
let hits = 0;
const server = createServer((_request, response) => response.end(String(++hits)));
await new Promise<void>((done) => server.listen(0, mac, done));
const here = `${mac}:${(server.address() as AddressInfo).port}`;

try {
	console.log(await timed("boot", () => sandbox.boot(row)));
	console.log(await timed("boot again", () => sandbox.boot(row)));
	console.log("listContainers:", await containers.list());
	console.log(execFileSync("container", ["list", "--all"]).toString().trimEnd());
	await show("size, interfaces, first process", "nproc; grep MemTotal /proc/meminfo; ls /sys/class/net; tr '\\0' ' ' < /proc/1/cmdline");
	// A `basic` row has 1 GB: a reservation six times that is refused unless the kernel overcommits (as oxlint's JS plugins need).
	const reserved = await show("overcommit, and a 6 GiB reservation", "cat /proc/sys/vm/overcommit_memory; python3 -c 'import mmap; mmap.mmap(-1, 6 << 30); print(\"reserved\")'");
	if (!reserved.output.includes("reserved")) throw new Error("the container refused a 6 GiB reservation: oxlint with JS plugins would abort in it");
	await show("environment, and git's settings", "env | sort; git config --system --list");
	const cloned = await timed("git clone, as the core does it", () => sandbox.run(["git", "clone", "--no-checkout", sandbox.origin(row.repository), sandbox.workspace], "/"));
	console.log(`exit ${cloned.exitCode}\n${cloned.output.trimEnd()}`);
	if (cloned.exitCode === 0) {
		await show("checkout", "git checkout -q -B try origin/HEAD && git log --oneline -1", sandbox.workspace);
		await show("the row's own push", "git commit -q --allow-empty -m try && git push origin HEAD:refs/heads/swarm-lab-try", sandbox.workspace);
	} else {
		await show("no clone, so an empty workspace of its own", `git init -q ${sandbox.workspace} && cd ${sandbox.workspace} && git remote add origin ${sandbox.origin(row.repository)} && git commit -q --allow-empty -m try && git push origin HEAD:refs/heads/swarm-lab-try`);
	}
	await show("another repository", "git ls-remote https://github.com/git/git.git HEAD");
	await show("github.com itself, not by git", "curl -sS -m 10 -I https://github.com/ 2>&1");
	await show("example.com", "curl -sS -m 10 -I https://example.com");
	await show("the model's host", "curl -sS -m 10 -I https://api.anthropic.com");
	await show("a named host", "curl -sS -m 20 -o /dev/null -w '%{http_code}\\n' https://registry.npmjs.org/pnpm");
	await show("a named host with npm", "npm view pnpm version", "/tmp");
	await show("a named host with Node's fetch", "node -e \"fetch('https://registry.npmjs.org/pnpm').then((r) => console.log(r.status))\"");
	await show("a tunnel to the named host asking for another", "curl -sS -m 10 --connect-to example.com:443:registry.npmjs.org:443 https://example.com");
	await show("the Mac by its address, without the proxy", `curl -sS -m 5 --noproxy '*' http://${here}/`);
	await show("the Mac by its address, through the proxy", `curl -sS -m 5 http://${here}/`);
	await show("an address outside, without the proxy", "curl -sS -m 5 --noproxy '*' https://1.1.1.1");
	console.log(`\nrequests the Mac's server got: ${hits}`);

	const { env, close } = sandboxEnv(sandbox, id, { ROW_VALUE: "from-the-row" });
	const through = await timed("a command through pi-env, which also leaves one in the background", () =>
		env.exec('echo "$ROW_VALUE $HTTPS_PROXY $(pwd)" > /tmp/through; sleep 6666 > /dev/null 2>&1 &', undefined, BACKGROUND_CONTEXT));
	console.log(JSON.stringify(through));
	await show("what it wrote", "cat /tmp/through");
	void env.exec("sleep 7777", undefined, BACKGROUND_CONTEXT);
	await new Promise((done) => setTimeout(done, 1000));
	const running = "for p in /proc/[0-9]*; do tr '\\0' '\\n' < $p/cmdline 2>/dev/null | paste -sd' ' - | grep -E '^(pi-env serve|sleep (6666|7777))'; done; true";
	await show("running with the daemon open", running);
	close();
	await new Promise((done) => setTimeout(done, 3000));
	await show("running 3 s after closing it", running);

	await show("kill the relay", "for p in /proc/[0-9]*; do case \"$(tr '\\0' ' ' < $p/cmdline 2>/dev/null)\" in 'node /usr/local/lib/swarm-lab/relay.mjs'*) kill -9 ${p#/proc/} && echo killed ${p#/proc/} ;; esac; done");
	await show("the named host after that", "sleep 3; curl -sS -m 20 -o /dev/null -w '%{http_code}\\n' https://registry.npmjs.org/pnpm");

	// Only with no token, so that GitHub can accept nothing: the gateway opens for `push` and shuts after it.
	if (!options.githubToken) {
		await show("a loop the row leaves before push()", "nohup sh -c 'while :; do sleep 8888; done' > /dev/null 2>&1 &");
		const head = (await sandbox.run(["git", "rev-parse", "HEAD"], sandbox.workspace)).output.trim();
		const pushed = await timed("push() (GitHub has no token to accept it by)", () => sandbox.push("swarm-lab-try", head));
		console.log(`exit ${pushed.exitCode}\n${pushed.output.trimEnd()}`);
		await show("the loop after push(), which ended it before the window opened", "for p in /proc/[0-9]*; do tr '\\0' ' ' < $p/cmdline 2>/dev/null | grep -E 'sleep 8888|while'; done; echo done looking");
		await show("the row's own push, after it", "git push origin HEAD:refs/heads/swarm-lab-try", sandbox.workspace);
	}

	// A host process that comes after this one finds the container up, and can take it down.
	const later = containers.sandbox(options);
	console.log("\nboot by a second sandbox for the row:", await later.boot(row));
	await timed("stop", () => later.stop());
	await timed("stop again, by each", async () => (await sandbox.stop(), await later.stop()));
} finally {
	await sandbox.stop();
	server.close();
	console.log("listContainers:", await containers.list());
	console.log(execFileSync("container", ["list", "--all"]).toString().trimEnd());
}
