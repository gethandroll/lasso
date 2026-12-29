import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

const home = mkdtempSync(join(tmpdir(), "lab-home-"));
process.on("exit", () => rmSync(home, { recursive: true, force: true }));

export default defineConfig({
	test: {
		// An empty home: the git that the tests run must not read the developer's config,
		// whose signing and hooks would apply in the tests' repositories. HOME, since a host
		// row's commands are given it and not git's own variables.
		env: { HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
		// The tests start real processes, which take many times longer to start on a machine that is running a swarm.
		testTimeout: 120_000,
		hookTimeout: 120_000,
	},
});
