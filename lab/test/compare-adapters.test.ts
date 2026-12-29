/**
 * `scripts/compare-adapters.mjs` against two stand-in labs, which push their row's
 * branch to a local origin and answer as a test says.
 */
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = join(fileURLToPath(import.meta.url), "../../scripts/compare-adapters.mjs");

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: ["ignore", "pipe", "ignore"] })
		.toString().trim();

const servers: Server[] = [];
afterEach(() => {
	for (const server of servers.splice(0)) {
		server.closeAllConnections();
		server.close();
	}
});

type Answers = { content?: string; result?: object; transcript?: unknown[] };

/** A lab that does the row by committing `notes.txt` on the row's branch and pushing it. */
async function standInLab(dir: string, name: string, answers: Answers) {
	const posted: { branch: string; base: string }[] = [];
	const server = createServer(async (request, response) => {
		const body = await text(request);
		const send = (value: unknown, code = 200) => response.writeHead(code).end(JSON.stringify(value));
		if (request.headers.authorization !== `Bearer ${name}-token`) return send("Unauthorized", 401);
		const work = join(dir, name);
		if (request.method === "POST") {
			const row = JSON.parse(body);
			posted.push(row);
			git(dir, "clone", "-q", "origin.git", name);
			git(work, "checkout", "-q", "-b", row.branch, row.base);
			writeFileSync(join(work, "notes.txt"), answers.content ?? "hello\n");
			git(work, "add", "-A");
			git(work, "commit", "-qm", `from ${name}`);
			git(work, "push", "-q", "origin", row.branch);
			return send({ status: "running" }, 202);
		}
		if (request.url!.endsWith("/transcript")) return send(answers.transcript ?? [{ entry: 1 }]);
		return send({ status: "done", report: { done: true }, costUsd: 0.01, denials: 0, head: git(work, "rev-parse", "HEAD"), ...answers.result });
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, posted };
}

async function compare(cloudflare: Answers, local: Answers) {
	const dir = mkdtempSync(join(tmpdir(), "lab-compare-"));
	git(dir, "init", "-q", "--bare", "-b", "main", "origin.git");
	git(dir, "clone", "-q", "origin.git", "clone");
	const clone = join(dir, "clone");
	git(clone, "commit", "-qm", "seed", "--allow-empty");
	git(clone, "push", "-q", "origin", "HEAD:refs/heads/main");
	const base = git(clone, "rev-parse", "HEAD");
	const file = join(dir, "row.json");
	writeFileSync(file, JSON.stringify({ base, branch: "row/compare", brief: "Write notes.txt." }));
	const labs = [await standInLab(dir, "cloudflare", cloudflare), await standInLab(dir, "local", local)] as const;
	const env = {
		PATH: process.env.PATH, HOME: dir,
		LAB_URL: labs[0].url, LAB_TOKEN: "cloudflare-token", LAB_LOCAL_URL: labs[1].url, LAB_LOCAL_TOKEN: "local-token",
	} as unknown as NodeJS.ProcessEnv;
	const ran = await new Promise<{ code: number; output: string }>((resolve) =>
		execFile(process.execPath, [SCRIPT, file], { cwd: clone, env }, (error, stdout, stderr) =>
			resolve({ code: error ? Number(error.code) : 0, output: stdout + stderr })));
	return { ...ran, base, posted: labs.map((lab) => lab.posted) };
}

describe("compare-adapters", () => {
	it("exits 0 when both are done with the same change, each on a branch of its own from one base", async () => {
		const { code, output, posted, base } = await compare({}, {});
		expect(output).toContain("both done, with the same change to notes.txt");
		expect(code).toBe(0);
		expect(posted.map(([row]) => [row!.branch, row!.base])).toEqual([["row/compare-cloudflare", base], ["row/compare-local", base]]);
	});

	it("exits 1 and shows both diffs when they differ", async () => {
		const { code, output } = await compare({}, { content: "other\n" });
		expect(code).toBe(1);
		expect(output).toMatch(/the diffs against \w+ differ/);
		expect(output).toContain("+other");
	});

	it("exits 1 naming each thing a result lacks", async () => {
		const { code, output } = await compare(
			{ result: { status: "failed", reason: "no report in the required form", report: undefined, costUsd: 0 } },
			{ result: { head: undefined, denials: undefined }, transcript: [] },
		);
		expect(code).toBe(1);
		for (const lacking of [
			"cloudflare: ended failed: no report in the required form",
			"cloudflare: no report",
			"cloudflare: no cost",
			"local: no count of refusals",
			"local: the transcript is empty",
			"local: no head",
		]) expect(output).toContain(lacking);
	});
});
