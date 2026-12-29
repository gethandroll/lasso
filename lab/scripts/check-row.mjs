// The row that shows a lab works: it runs in a real container of that lab's image,
// uses the tools rows rely on, commits, and its commit must arrive on GitHub.
// It spends nothing: its model does not exist, so the row ends before any model call.
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const WAIT_MINUTES = 10;
/** Uses tools of the image that rows rely on, then leaves the row a commit to push. */
const PREPARE = `ps -p 1 && zip -q /tmp/check.zip README.md && python3 -c "import yaml" && git commit --quiet --allow-empty --message "lab check"`;
/** How a lab says a row ended whose model does not exist: everything before the model call worked. */
const NO_MODEL = "no_model";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
/** The commit GitHub holds at a branch of this repository, or undefined. */
export const onGitHub = (branch) => git("ls-remote", "origin", `refs/heads/${branch}`).split("\t")[0] || undefined;

/** This repository on GitHub, `owner/name`, as `origin` names it: yours, when you work from a fork. */
const repository = () => git("remote", "get-url", "origin").trim().match(/github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/)?.[1];

/** A lab's API: `GET path`, or `POST` it a body. */
export const labAt = (url, token) => async (path, body) => {
	const response = await fetch(`${url.replace(/\/+$/, "")}${path}`, {
		method: body ? "POST" : "GET",
		headers: { Authorization: `Bearer ${token}` },
		body: body && JSON.stringify(body),
	});
	const text = await response.text();
	if (!response.ok) throw new Error(`${path} answered ${response.status}: ${text.slice(0, 500)}`);
	return JSON.parse(text);
};

/** Where the row ended. A read that fails is tried again: a Worker just deployed may reset its objects. */
async function ended(lab, id) {
	const deadline = Date.now() + WAIT_MINUTES * 60 * 1000;
	for (;;) {
		const result = await lab(`/rows/${id}`).catch((error) => ({ status: "running", reason: error.message }));
		if (result.status !== "running") return result;
		if (Date.now() > deadline) return { ...result, reason: result.reason ?? `still running after ${WAIT_MINUTES} minutes` };
		await sleep(5000);
	}
}

/** Run the row `id` of `wave` on `lab` from the commit `base`, say how it went, and answer whether it passed. */
export async function checkRow(lab, { id, wave, base }) {
	const branch = `swarm/${id}`;
	let result;
	try {
		await lab(`/rows/${id}`, {
			wave,
			role: "lab-check",
			repository: repository(),
			base,
			branch,
			prepare: [PREPARE],
			// Never answered: there is no such model.
			brief: "Stop.",
			prompt: "Stop.",
			model: "anthropic/no-such-model",
			tools: [],
			guard: { owns: [], commands: [], allow: [] },
			reportSchema: { type: "object" },
			// The only credentials a Worker serves. The budget is held only while the row runs.
			credentials: "gateway",
			budgetUsd: 0.01,
			minutes: WAIT_MINUTES,
		});
		result = await ended(lab, id);
	} catch (error) {
		result = { status: "failed", reason: error.message };
	}
	const arrived = onGitHub(branch);
	const pushed = arrived !== undefined && arrived !== base && arrived === result.head;
	const passed = pushed && result.status === "failed" && result.reason === NO_MODEL;
	console.log(`row ${id}: ${passed ? "passed" : result.status}, cost ${result.costUsd === undefined ? "unknown" : `$${result.costUsd.toFixed(4)}`}`);
	console.log(`its commit: ${pushed ? `${arrived} arrived on GitHub` : "did not arrive on GitHub"}`);
	console.log(`reason: ${passed ? "none" : (result.reason ?? "none")}`);
	// The check's own branch, which nothing else uses.
	if (arrived) git("push", "--quiet", "origin", "--delete", branch);
	return passed;
}
