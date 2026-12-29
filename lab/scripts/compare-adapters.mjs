// `node scripts/compare-adapters.mjs <row.json>`: post one row to the Cloudflare
// lab (LAB_URL, LAB_TOKEN) and to the local one (LAB_LOCAL_URL, LAB_LOCAL_TOKEN), each
// with a branch of its own from the row's base, and require the same shape of
// result and the same one changed file. Run it from a clone of the row's
// repository: the branches are fetched from its `origin`. Exits 0 or 1.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const WAIT_MINUTES = 30;

function stop(message) {
	console.error(message);
	process.exit(1);
}

const [file] = process.argv.slice(2);
if (!file) stop("usage: node scripts/compare-adapters.mjs <row.json>");
const missing = ["LAB_URL", "LAB_TOKEN", "LAB_LOCAL_URL", "LAB_LOCAL_TOKEN"].filter((name) => !process.env[name]);
if (missing.length > 0) stop(`set ${missing.join(", ")}`);
const row = JSON.parse(readFileSync(file, "utf8"));
if (!row.base || !row.branch) stop(`${file} needs a base and a branch`);

const stamp = Date.now();
const labs = [
	{ name: "cloudflare", url: process.env.LAB_URL, token: process.env.LAB_TOKEN },
	{ name: "local", url: process.env.LAB_LOCAL_URL, token: process.env.LAB_LOCAL_TOKEN },
].map((lab) => ({ ...lab, id: `compare-${stamp}-${lab.name}`, branch: `${row.branch}-${lab.name}` }));

/** `GET path` from a lab, or `POST` it a body. */
async function ask({ url, token }, path, body) {
	const response = await fetch(`${url.replace(/\/+$/, "")}${path}`, {
		method: body ? "POST" : "GET",
		headers: { Authorization: `Bearer ${token}` },
		body: body && JSON.stringify(body),
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`${path} answered ${response.status}: ${text.slice(0, 500)}`);
	return JSON.parse(text);
}

/** Where the row ended. A read that fails is tried again until the wait is over. */
async function ended(lab) {
	const deadline = Date.now() + WAIT_MINUTES * 60 * 1000;
	for (;;) {
		const result = await ask(lab, `/rows/${lab.id}`).catch((error) => ({ status: "running", reason: error.message }));
		if (result.status !== "running") return result;
		if (Date.now() > deadline) return { ...result, reason: result.reason ?? `still running after ${WAIT_MINUTES} minutes` };
		await sleep(5000);
	}
}

/** One lab's run of the row: its result and transcript, or why there is none. */
async function run(lab) {
	try {
		await ask(lab, `/rows/${lab.id}`, { ...row, branch: lab.branch });
		console.log(`${lab.name}: row ${lab.id} started on ${lab.branch}`);
		const result = await ended(lab);
		return { ...lab, result, transcript: await ask(lab, `/rows/${lab.id}/transcript`) };
	} catch (error) {
		return { ...lab, error: error.message };
	}
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

const problems = [];
const diffs = [];
for (const { name, branch, result, transcript, error } of await Promise.all(labs.map(run))) {
	const problem = (what) => problems.push(`${name}: ${what}`);
	if (error) {
		problem(error);
		continue;
	}
	console.log(`${name}: ${result.status}, head ${result.head ?? "none"}, cost $${result.costUsd}, refusals ${result.denials}, ${transcript.length} transcript entries`);
	if (result.status !== "done") problem(`ended ${result.status}: ${result.reason ?? "no reason"}`);
	if (result.report === undefined) problem("no report");
	if (!(result.costUsd > 0)) problem(`no cost: ${result.costUsd}`);
	if (!Number.isInteger(result.denials)) problem("no count of refusals");
	if (!Array.isArray(transcript) || transcript.length === 0) problem("the transcript is empty");
	if (!result.head) {
		problem("no head: nothing was pushed");
		continue;
	}
	try {
		git("fetch", "-q", "origin", branch);
		const pushed = git("rev-parse", "FETCH_HEAD").trim();
		if (pushed !== result.head) problem(`${branch} on origin is at ${pushed}, not at the row's head ${result.head}`);
		const files = git("diff", "--name-only", row.base, pushed).split("\n").filter(Boolean);
		if (files.length !== 1) problem(`changed ${files.length} files, not the one expected: ${files.join(", ")}`);
		diffs.push({ name, files, diff: git("diff", "--no-color", "--no-ext-diff", "--no-textconv", "--binary", row.base, pushed) });
	} catch (error) {
		problem(`could not read ${branch}: ${error.stderr || error.message}`);
	}
}
const [first, second] = diffs;
if (second && first.diff !== second.diff) {
	problems.push(`the diffs against ${row.base} differ.\n--- ${first.name}\n${first.diff}\n--- ${second.name}\n${second.diff}`);
}

if (problems.length > 0) stop(problems.join("\n"));
console.log(`both done, with the same change to ${first.files[0]}`);
