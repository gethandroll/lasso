import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { describe, expect, it } from "vitest";
import { TOOL_ENV } from "../adapters/cloudflare/container.ts";
import { unservable } from "../adapters/cloudflare/serves.ts";
import type { Row, RowResult } from "../core/row.ts";
import { startRow } from "../core/start.ts";
import { releaseRefusal } from "../scripts/may-release.mjs";
import { releaseConfig } from "../scripts/settings.mjs";

describe("whether a release may start", () => {
	it("may when no row is running", () => {
		expect(releaseRefusal([])).toBeUndefined();
		expect(releaseRefusal([{ id: "a", status: "done" }, { id: "b", status: "failed" }])).toBeUndefined();
	});
	it("may not while a row is running, and names it", () => {
		expect(releaseRefusal([{ id: "a", status: "done" }, { id: "wave-b", status: "running" }])).toMatch(/not released: running now: wave-b\./);
	});
});

/** The commit the row pushed, as the stand-ins for the lab and for GitHub have it. */
const HEAD = "d".repeat(40);
/** The end of a row whose model does not exist, once its commit is pushed (`core/run.ts`). */
const asItShould = (): RowResult => ({ status: "failed", reason: "no_model", head: HEAD, uncommitted: false, costUsd: 0, denials: 0 });

/** The settings a release needs, as a settings file has them. */
const SETTINGS = ["CLOUDFLARE_ACCOUNT_ID=account", 'CLOUDFLARE_GATEWAY_ID="my gateway"', "LAB_D1_DATABASE_ID=database", ""].join("\n");
const LAB = join(fileURLToPath(import.meta.url), "../..");

/**
 * Run the script `name`, the release unless another is named, against a lab, a `wrangler` and a `git` that are all
 * stand-ins: its PATH holds only the two fakes, so nothing real is reached.
 * `ends` is how the lab says the posted row ended, and `arrived` the commit GitHub
 * then has at its branch. The scripts run from a copy, whose private/lab.env holds `ours`. `settings` is what the settings file holds. A configuration
 * is written as `<its path>` among the calls, and what it held is `config`.
 */
async function release(
	rows: object[],
	env: Record<string, string> = {},
	{ ends = asItShould, arrived = HEAD, name = "release", args = [], settings = SETTINGS, ours }: { ends?: () => object; arrived?: string; name?: string; args?: string[]; settings?: string; ours?: string } = {},
) {
	const bin = mkdtempSync(join(tmpdir(), "release-test-"));
	const calls = join(bin, "calls");
	writeFileSync(calls, "");
	const fake = (name: string, code: string) => {
		writeFileSync(join(bin, name), `#!${process.execPath}\nconst fs = require("node:fs");\nfs.appendFileSync(${JSON.stringify(calls)}, ["${name}", ...process.argv.slice(2)].join(" ") + "\\n");\n${code}`);
		chmodSync(join(bin, name), 0o755);
	};
	writeFileSync(join(bin, "settings.env"), settings);
	const lab = join(bin, "repository/lab");
	const written = join(lab, "wrangler.release.json");
	cpSync(join(LAB, "scripts"), join(lab, "scripts"), { recursive: true });
	cpSync(join(LAB, "wrangler.jsonc"), join(lab, "wrangler.jsonc"));
	if (ours) {
		mkdirSync(join(lab, "../private"));
		writeFileSync(join(lab, "../private/lab.env"), ours);
	}
	fake("wrangler", `fs.copyFileSync(process.argv.at(-1), ${JSON.stringify(join(bin, "config"))});
if (process.argv[2] === "deploy") fs.writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, '{"type":"wrangler-session"}\\n{"type":"deploy","version_id":"v-123"}\\n');`);
	fake("git", `const [verb, , ref] = process.argv.slice(2);
if (verb === "remote") process.stdout.write("git@github.com:acme/lasso.git\\n");
if (verb === "ls-remote") {
	const held = ref === "refs/heads/main" ? "abc123" : ${JSON.stringify(arrived)};
	if (held) process.stdout.write(held + "\\t" + ref + "\\n");
}`);
	let posted: Row | undefined;
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => (body += chunk));
		request.on("end", () => {
			if (request.method === "POST") posted = JSON.parse(body);
			response.end(JSON.stringify(request.url === "/rows" ? rows : request.method === "POST" ? { status: "running" } : ends()));
		});
	});
	await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	// The whole environment: the Worker's types make `ProcessEnv` ask for its secrets, which the script must not get.
	const environment = { PATH: bin, TMPDIR: tmpdir(), LAB_LOCAL_HOME: bin, LAB_URL: url, LAB_TOKEN: "t", ...env } as unknown as NodeJS.ProcessEnv;
	const run = await new Promise<{ code: unknown; output: string }>((exited) => {
		execFile(process.execPath, [join(lab, `scripts/${name}.mjs`), ...args], { env: environment, encoding: "utf8" }, (error, stdout, stderr) =>
			exited({ code: error?.code ?? 0, output: stdout + stderr }),
		);
	});
	server.close();
	const called = readFileSync(calls, "utf8").trim().split("\n").filter(Boolean);
	const config = existsSync(join(bin, "config")) ? JSON.parse(readFileSync(join(bin, "config"), "utf8")) : undefined;
	const left = existsSync(written);
	rmSync(bin, { recursive: true });
	return { ...run, home: bin, called: called.map((call) => call.replace(written, "<config>")), posted, config, left };
}

describe("the release command", () => {
	it("applies migrations, deploys, runs a row on main and says the version and the result", async () => {
		const { code, output, called, posted } = await release([{ id: "a", status: "done" }]);
		const branch = posted!.branch;
		expect(called).toEqual([
			"git ls-remote origin refs/heads/main", "wrangler d1 migrations apply lab --remote --config <config>", "wrangler deploy --config <config>",
			"git remote get-url origin",
			`git ls-remote origin refs/heads/${branch}`, `git push --quiet origin --delete ${branch}`,
		]);
		expect(posted).toMatchObject({ repository: "acme/lasso", base: "abc123", guard: { owns: [] } });
		expect(output).toMatch(/row release-\d+: passed, cost \$0\.0000\nits commit: d{40} arrived on GitHub\nreason: none\nversion: v-123\n$/);
		expect(code).toBe(0);
	});
	it("posts a row the Worker takes, which commits and whose model does not exist", async () => {
		const { posted } = await release([]);
		const row = posted!;
		// The rules at a row's start, as the Worker applies them, over an empty record.
		const record = {
			read: async () => undefined, open: async () => {}, close: async () => {},
			spend: async () => ({ spentUsd: 0, committedUsd: 0, rows: 0 }),
		};
		expect(await startRow(row, { record, monthCapUsd: 180, sandboxEnv: TOOL_ENV, unservable, begin: async () => {} }))
			.toEqual({ code: 202, body: { status: "running" } });
		expect(row.prepare).toHaveLength(1);
		expect(row.prepare![0]).toMatch(/^ps .* && zip .* && python3 -c "import yaml" && git commit /);
		expect(anthropicProvider().getModels().map((model) => `anthropic/${model.id}`)).not.toContain(row.model);
	});
	it.each<[string, { ends?: () => object; arrived?: string }, string]>([
		["a tool the image lacks", { ends: () => ({ status: "failed", reason: "error_prepare: sh: 1: zip: not found", costUsd: 0, denials: 0 }), arrived: "" }, "error_prepare: sh: 1: zip: not found"],
		["a push that failed", { ends: () => ({ ...asItShould(), head: undefined }), arrived: "" }, "no_model"],
		["a commit the lab says it pushed and GitHub does not have", { arrived: "" }, "no_model"],
		["a branch GitHub has at another commit", { arrived: "e".repeat(40) }, "no_model"],
		["a row that reached a model", { ends: () => ({ ...asItShould(), status: "done", reason: undefined, costUsd: 0.0123 }) }, "none"],
	])("exits 1 on %s, and says how the row ended", async (_, stands, reason) => {
		const { code, output } = await release([], {}, stands);
		expect(output).toMatch(/row release-\d+: (failed|done), cost/);
		expect(output).toContain(`\nreason: ${reason}\n`);
		expect(code).toBe(1);
	});
	it("runs the check row alone on a lab that is up, and deploys nothing", async () => {
		const passed = await release([], {}, { name: "check" });
		expect(passed.output).toMatch(/^row check-\d+: passed, cost \$0\.0000\n/);
		expect(passed.called.filter((call) => call.startsWith("wrangler"))).toEqual([]);
		expect(passed.code).toBe(0);
		expect((await release([], {}, { name: "check", arrived: "" })).code).toBe(1);
	});
	it("stops before touching anything while a row is running", async () => {
		const { code, output, called, posted } = await release([{ id: "wave-b", status: "running" }]);
		expect(output).toContain("running now: wave-b");
		expect(called).toEqual([]);
		expect(posted).toBeUndefined();
		expect(code).toBe(1);
	});
	it("deploys wrangler.jsonc with your settings in it, and leaves no file", async () => {
		const { config, left } = await release([]);
		expect(config).toMatchObject({
			name: "lab",
			main: "adapters/cloudflare/index.ts",
			account_id: "account",
			vars: { MONTHLY_CAP_USD: "180", CLOUDFLARE_ACCOUNT_ID: "account", CLOUDFLARE_GATEWAY_ID: "my gateway" },
			d1_databases: [{ binding: "DB", database_name: "lab", database_id: "database", migrations_dir: "migrations" }],
			migrations: [{ tag: "v1", new_sqlite_classes: ["Lab"] }],
		});
		expect(left).toBe(false);
		expect((await release([], {}, { settings: `${SETTINGS}MONTHLY_CAP_USD=50\n` })).config.vars.MONTHLY_CAP_USD).toBe("50");
	});
	it("reads a setting from the environment when the file has none", async () => {
		const { config } = await release([], { LAB_D1_DATABASE_ID: "from-env", CLOUDFLARE_ACCOUNT_ID: "ignored" }, { settings: SETTINGS.replace(/LAB_D1.*\n/, "") });
		expect(config.d1_databases[0].database_id).toBe("from-env");
		expect(config.account_id).toBe("account");
	});
	it("reads the settings the repository keeps in private/lab.env, under the file's", async () => {
		const { config } = await release([], { CLOUDFLARE_ACCOUNT_ID: "from-env" }, { settings: "CLOUDFLARE_GATEWAY_ID=file\n", ours: SETTINGS });
		expect(config.vars).toMatchObject({ CLOUDFLARE_ACCOUNT_ID: "account", CLOUDFLARE_GATEWAY_ID: "file" });
		expect(config.d1_databases[0].database_id).toBe("database");
	});
	it("stops before touching anything when a setting is missing, and names it and the file", async () => {
		const { code, output, called, posted, home } = await release([], {}, { settings: "CLOUDFLARE_GATEWAY_ID=g\nLAB_D1_DATABASE_ID=\n" });
		expect(output).toBe(`not released: CLOUDFLARE_ACCOUNT_ID, LAB_D1_DATABASE_ID not set, in ${home}/settings.env or the environment. See lab/README.md, "Settings".\n`);
		expect(called).toEqual([]);
		expect(posted).toBeUndefined();
		expect(code).toBe(1);
	});
	it("deploys a first lab with no lab to ask and no row, and only when LAB_URL names none", async () => {
		const { code, output, called, posted } = await release([], { LAB_URL: "", LAB_TOKEN: "" }, { args: ["--first"] });
		expect(called).toEqual(["wrangler d1 migrations apply lab --remote --config <config>", "wrangler deploy --config <config>"]);
		expect(output).toContain("Deployed version v-123. Set LAB_URL");
		expect(posted).toBeUndefined();
		expect(code).toBe(0);
		const refused = await release([], {}, { args: ["--first"] });
		expect(refused.output).toContain("not released: --first is for a lab that is not there yet");
		expect(refused).toMatchObject({ called: [], code: 1 });
	});
	it("has nothing of anyone's account in wrangler.jsonc, whose database no deploy takes", () => {
		const config = releaseConfig(readFileSync(join(LAB, "wrangler.jsonc"), "utf8"), {});
		expect(readFileSync(join(LAB, "wrangler.jsonc"), "utf8")).toContain('"database_id": "filled-in-by-a-release"');
		expect(config.vars.MONTHLY_CAP_USD).toBe("180");
	});
	it("says which of LAB_URL and LAB_TOKEN is missing", async () => {
		expect((await release([], { LAB_URL: "" })).output).toBe("not released: set LAB_URL\n");
		expect((await release([], { LAB_TOKEN: "" })).output).toBe("not released: set LAB_TOKEN\n");
		expect((await release([], { LAB_URL: "", LAB_TOKEN: "" })).output).toBe("not released: set LAB_URL and LAB_TOKEN\n");
	});
});
