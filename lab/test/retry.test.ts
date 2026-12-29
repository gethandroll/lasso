/**
 * Calls tried again when they fail for a reason that passes: Apple's `container`
 * service not answering (with the stand-in `fake-container.mjs`), and a push
 * GitHub refused for good, which is not tried again.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apple } from "../adapters/local/mac/index.ts";
import { pushRefusal, RETRY, retrying } from "../core/retry.ts";

const FAKE = join(fileURLToPath(import.meta.url), "../fake-container.mjs");
const waits = RETRY.waitsMs;
let dir = "";

beforeEach(() => {
	RETRY.waitsMs = [0, 0];
	dir = realpathSync(mkdtempSync(join(tmpdir(), "retry-")));
	writeFileSync(join(dir, "container"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
	vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
	vi.stubEnv("STAND_IN_ROOT", dir);
	vi.stubEnv("STAND_IN_NAME", "swarm-lab-row-1");
});
afterEach(() => {
	RETRY.waitsMs = waits;
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

describe("Apple's container service", () => {
	it("is asked again when it does not answer, and the lab's containers are listed", async () => {
		vi.stubEnv("STAND_IN_XPC", "list:2");
		expect(await apple.list()).toEqual([{ id: "row-1", running: true }]);
	});
	it("is asked three times in all before its silence is an error", async () => {
		vi.stubEnv("STAND_IN_XPC", "list:3");
		await expect(apple.list()).rejects.toThrow(/container list --all failed: .*XPC timeout/);
	});
	it("has the lab not start, and say what to do, when it stays silent or is not there", async () => {
		await apple.ready();
		vi.stubEnv("STAND_IN_XPC", "list:3");
		await expect(apple.ready()).rejects.toThrow(/^Apple's container service does not answer.*`container system start`.*XPC timeout/);
		vi.stubEnv("PATH", join(dir, "nothing"));
		await expect(apple.ready()).rejects.toThrow(/`container system start`.*ENOENT/);
	});
	it("is not asked again for a failure that is not its silence", () => {
		expect(apple.unanswered({ exitCode: 1, output: 'Error: internalError: "XPC timeout for request to com.apple.container.apiserver/listContainers"' })).toBe(true);
		expect(apple.unanswered({ exitCode: 1, output: "fatal: destination path '/workspace' already exists" })).toBe(false);
		expect(apple.unanswered({ exitCode: 0, output: "XPC" })).toBe(false);
	});
});

describe("a push", () => {
	it("is tried again until it passes, three times at most", async () => {
		let tries = 0;
		expect(await retrying(async () => ++tries, (n) => n < 2)).toBe(2);
		tries = 0;
		expect(await retrying(async () => ++tries, () => true)).toBe(3);
	});
	it("refused for a token's missing scope says which, and is not tried again", () => {
		const said = "! [remote rejected] abc -> row/one (refusing to allow a Personal Access Token to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)";
		expect(pushRefusal(said)).toMatch(/Personal Access Token lacks the `workflow` scope/);
		expect(pushRefusal("! [rejected] abc -> row/one (non-fast-forward)")).toBe("GitHub refused the push");
		expect(pushRefusal("fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host")).toBeUndefined();
	});
});
