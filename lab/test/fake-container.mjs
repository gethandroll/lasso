/**
 * A stand-in for Apple's `container`, holding one container named STAND_IN_NAME,
 * running unless STAND_IN_ROOT/stopped is there, or none if `gone` is. Its `/workspace` is STAND_IN_ROOT/workspace; its processes are
 * the groups of the commands this script started; its relay runs outside, on
 * port STAND_IN_PORT, which replaces 127.0.0.1:3128 wherever a command names it.
 * `kill -9 -1` ends its processes, as the kernel would in a container. Each exec
 * is written to STAND_IN_ROOT/execs with the processes running when it began,
 * and each call of any verb to STAND_IN_ROOT/calls. `delete` takes the workspace
 * with it, after which there is no container; `stop` stops it and `start` runs it
 * again; any other verb does nothing. With STAND_IN_XPC set to `<verb>:<n>`, the first n
 * calls of that verb fail as the service does when it does not answer. With
 * STAND_IN_KILL_FAILS set to n, so do the first n of `kill -9 -1`, with exit 137,
 * and with STAND_IN_KILL_STOPS set the container stops as they do.
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { STAND_IN_ROOT: root, STAND_IN_PORT: port, STAND_IN_NAME: name } = process.env;
const [verb, ...rest] = process.argv.slice(2);
const pids = join(root, "pids");
appendFileSync(join(root, "calls"), `${JSON.stringify([verb, ...rest])}\n`);

const alive = (group) => {
	try {
		process.kill(-group, 0);
		return true;
	} catch {
		return false;
	}
};
const running = () => {
	try {
		return readFileSync(pids, "utf8").split("\n").filter(Boolean).map(Number).filter(alive);
	} catch {
		return [];
	}
};
const local = (text) => text.replaceAll("127.0.0.1:3128", `127.0.0.1:${port}`);

/** Whether this call is one of the first `times` that `what` counts. */
const fails = (what, times) => {
	const counted = join(root, `${what}-count`);
	const failed = existsSync(counted) ? Number(readFileSync(counted, "utf8")) : 0;
	if (failed >= Number(times ?? 0)) return false;
	writeFileSync(counted, String(failed + 1));
	return true;
};

const [xpcVerb, xpcTimes] = (process.env.STAND_IN_XPC ?? "").split(":");
if (verb === xpcVerb && fails("xpc", xpcTimes)) {
	console.error(`Error: internalError: "XPC timeout for request to com.apple.container.apiserver/${verb}"`);
	process.exit(1);
}

if (verb === "list") {
	const status = existsSync(join(root, "stopped")) ? "stopped" : "running";
	console.log(JSON.stringify(existsSync(join(root, "gone")) ? [] : [{ status, configuration: { id: name } }]));
	process.exit(0);
}
if (verb === "delete") {
	writeFileSync(join(root, "gone"), "");
	rmSync(join(root, "workspace"), { recursive: true, force: true });
}
if (verb === "stop") writeFileSync(join(root, "stopped"), "");
if (verb === "start") rmSync(join(root, "stopped"), { force: true });
if (verb !== "exec") process.exit(0);
if (existsSync(join(root, "stopped"))) {
	console.error(`Error: invalidState: "container ${name} is not running"`);
	process.exit(1);
}

const env = {};
let cwd = "/";
let at = 0;
for (; ; at++) {
	if (rest[at] === "--env") {
		const [key, ...value] = rest[++at].split("=");
		env[key] = local(value.join("="));
	} else if (rest[at] === "--cwd") cwd = rest[++at];
	else if (rest[at] !== "--interactive") break;
}
const command = rest.slice(at + 1).map(local);
appendFileSync(join(root, "execs"), `${JSON.stringify({ command, running: running() })}\n`);

if (command.join(" ") === "sh -c kill -9 -1; true") {
	if (fails("kill", process.env.STAND_IN_KILL_FAILS)) {
		if (process.env.STAND_IN_KILL_STOPS) writeFileSync(join(root, "stopped"), "");
		console.error("Error: the stand-in could not run it");
		process.exit(137);
	}
	for (const group of running()) process.kill(-group, "SIGKILL");
	process.exit(0);
}

const child = spawn(command[0], command.slice(1), {
	cwd: cwd.replace(/^\/workspace/, join(root, "workspace")),
	env: {
		PATH: process.env.PATH,
		HOME: root,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_TERMINAL_PROMPT: "0",
		// As the image's system git config sets them.
		GIT_CONFIG_COUNT: "2",
		GIT_CONFIG_KEY_0: "http.proxy",
		GIT_CONFIG_VALUE_0: `http://127.0.0.1:${port}`,
		GIT_CONFIG_KEY_1: "url.http://github.com/.insteadOf",
		GIT_CONFIG_VALUE_1: "https://github.com/",
		...env,
	},
	stdio: "inherit",
	detached: true,
});
appendFileSync(pids, `${child.pid}\n`);
child.on("error", () => process.exit(127));
child.on("exit", (code) => process.exit(code ?? 1));
