import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";

it("runs git with none of the developer's config, whose signing and hooks would apply in the tests' repositories", () => {
	expect(execFileSync("git", ["config", "--list", "--show-origin"], { cwd: tmpdir(), encoding: "utf8" })).toBe("");
});
