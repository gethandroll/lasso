// The lab's settings: what is one person's own, such as their Cloudflare account. They are in one
// file outside the repository, `settings.env` in the lab's home, whose names win over the
// environment's. In between comes `private/lab.env`, for a repository that is its owner's own and
// keeps the settings with it; it is never published. See lab/README.md, "Settings".
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

export const settingsFile = () => join(process.env.LAB_LOCAL_HOME || join(homedir(), ".swarm-lab"), "settings.env");

const PRIVATE = fileURLToPath(new URL("../../private/lab.env", import.meta.url));
const read = (file) => (existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {});

/** What a release puts in wrangler.jsonc, by name. */
const NEEDED = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_GATEWAY_ID", "LAB_D1_DATABASE_ID"];

/** The settings a release needs, and which of them are missing. */
export function releaseSettings() {
	const all = { ...process.env, ...read(PRIVATE), ...read(settingsFile()) };
	return { settings: all, missing: NEEDED.filter((name) => !all[name]) };
}

/** The text of wrangler.jsonc with the settings in it, as the configuration a release deploys. */
export function releaseConfig(jsonc, settings) {
	// JSON with comments and trailing commas is a JavaScript expression, and this file is the lab's own.
	const config = new Function(`return (${jsonc}\n)`)();
	config.account_id = settings.CLOUDFLARE_ACCOUNT_ID;
	config.vars.CLOUDFLARE_ACCOUNT_ID = settings.CLOUDFLARE_ACCOUNT_ID;
	config.vars.CLOUDFLARE_GATEWAY_ID = settings.CLOUDFLARE_GATEWAY_ID;
	if (settings.MONTHLY_CAP_USD) config.vars.MONTHLY_CAP_USD = settings.MONTHLY_CAP_USD;
	config.d1_databases[0].database_id = settings.LAB_D1_DATABASE_ID;
	return config;
}
