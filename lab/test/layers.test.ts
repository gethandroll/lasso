/**
 * What the adapters may not hold: the core's own sentences, which a row's
 * reasons and refusals come from, and, in the local lab, anything of Cloudflare's.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ADAPTERS = join(fileURLToPath(import.meta.url), "../../adapters");

/** The files below `folder` whose text matches `pattern`, relative to the adapters. */
const matching = (folder: string, pattern: RegExp) =>
	readdirSync(join(ADAPTERS, folder), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && !entry.parentPath.includes("node_modules"))
		.map((entry) => join(entry.parentPath, entry.name))
		.filter((file) => pattern.test(readFileSync(file, "utf8")));

describe("the adapters", () => {
	it("name none of the core's message helpers, so that every reason is the core's", () => {
		expect(matching(".", /refusal\(|overCap\(|modelFailureReason\(|envRefusal\(/)).toEqual([]);
	});

	it("on a machine of your own, name nothing of Cloudflare's adapter", () => {
		expect(matching("local", /adapters\/cloudflare/)).toEqual([]);
	});
});
