// `pnpm run release`: apply new migrations to the live database, deploy, run the
// check row (`check-row.mjs`) on what was deployed, and say the version and how the
// row went. What is deployed is wrangler.jsonc with your own settings in it.
//
// `pnpm run release --first`: deploy a lab that is not there yet, so with no rows to
// ask it about and no address to run a row at.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRow, labAt, onGitHub } from "./check-row.mjs";
import { releaseRefusal } from "./may-release.mjs";
import { releaseConfig, releaseSettings, settingsFile } from "./settings.mjs";

function stop(message) {
	console.error(message);
	process.exit(1);
}

const { LAB_URL, LAB_TOKEN } = process.env;
const first = process.argv.includes("--first");
// A lab with an address has rows, which a deploy would restart the Worker under.
if (first && LAB_URL) stop(`not released: --first is for a lab that is not there yet, and LAB_URL names one, ${LAB_URL}`);
const missing = first ? [] : ["LAB_URL", "LAB_TOKEN"].filter((name) => !process.env[name]);
if (missing.length > 0) stop(`not released: set ${missing.join(" and ")}`);
const { settings, missing: unset } = releaseSettings();
if (unset.length > 0) stop(`not released: ${unset.join(", ")} not set, in ${settingsFile()} or the environment. See lab/README.md, "Settings".`);

const lab = first ? undefined : labAt(LAB_URL, LAB_TOKEN);
const refused = lab && releaseRefusal(await lab("/rows"));
if (refused) stop(refused);
// The row starts from main as GitHub has it.
const base = lab && onGitHub("main");
if (lab && !base) stop("not released: origin has no main branch");

// Beside wrangler.jsonc, whose paths are read from the folder it is in. Git ignores it.
const root = fileURLToPath(new URL("..", import.meta.url));
const config = join(root, "wrangler.release.json");
process.on("exit", () => rmSync(config, { force: true }));
writeFileSync(config, JSON.stringify(releaseConfig(readFileSync(join(root, "wrangler.jsonc"), "utf8"), settings)));

// With no terminal to ask, wrangler applies the migrations. Asked and told no, it would still exit 0.
execFileSync("wrangler", ["d1", "migrations", "apply", "lab", "--remote", "--config", config], { stdio: ["ignore", "inherit", "inherit"] });

const folder = mkdtempSync(join(tmpdir(), "lab-release-"));
const events = join(folder, "wrangler.ndjson");
execFileSync("wrangler", ["deploy", "--config", config], { stdio: "inherit", env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: events } });
const deployed = readFileSync(events, "utf8").trim().split("\n").map((line) => JSON.parse(line)).find((event) => event.type === "deploy");
rmSync(folder, { recursive: true });
const version = deployed?.version_id ?? "unknown";

if (lab) {
	const id = `release-${Date.now()}`;
	console.log(`Deployed version ${version}. Running row ${id}.`);
	const passed = await checkRow(lab, { id, wave: "release", base });
	console.log(`version: ${version}`);
	process.exitCode = passed ? 0 : 1;
} else {
	console.log(`Deployed version ${version}. Set LAB_URL to the address above and run \`pnpm run check\`.`);
}
