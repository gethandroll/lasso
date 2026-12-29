/**
 * `search` and `find` (`core/search.ts`): ripgrep through the call's execution
 * environment, here Pi's own environment in a temporary folder, with what they
 * return capped and every argument kept from being read as an option.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { describe, expect, it } from "vitest";
import { COLUMNS, findCommand, MOST, Search, searchCommand } from "../core/search.ts";

/** A folder with `files`, and the two tools run in it, each call's command kept. */
function folder(files: Record<string, string>) {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "lab-search-")));
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(join(dir, name, ".."), { recursive: true });
		writeFileSync(join(dir, name), text);
	}
	const env = new NodeExecutionEnv({ cwd: dir });
	const commands: (string | readonly string[])[] = [];
	const exec = env.exec.bind(env);
	env.exec = (command, options, context) => {
		commands.push(command);
		return exec(command, options, context);
	};
	const api = { env } as unknown as ToolExecutionApi;
	const tool = (name: string) => Search.tools!.find((tool) => tool.name === name) as ToolRegistration<any>;
	const text = async (name: string, args: Record<string, unknown>) => {
		const result = (await tool(name).execute(args, api, context)) as { output: { text: string }[] };
		return result.output.map((item) => item.text).join("");
	};
	return { dir, commands, text };
}

describe("search", () => {
	it("finds a match as path:line:text", async () => {
		const { text } = folder({ "a.txt": "one\nhello world\n", "src/b.ts": "nothing\n" });
		expect(await text("search", { pattern: "hel+o" })).toBe("./a.txt:2:hello world");
		expect(await text("search", { pattern: "nothing", path: "src" })).toBe("src/b.ts:1:nothing");
	});

	it("cuts 150 matches to 100 and says so", async () => {
		const { text } = folder({ "many.txt": Array.from({ length: 150 }, (_, i) => `match ${i}`).join("\n") });
		const lines = (await text("search", { pattern: "match" })).split("\n");
		expect(lines.filter((line) => line.startsWith("./many.txt:"))).toHaveLength(100);
		expect(lines.at(-1)).toMatch(/Showed the first 100 matching lines; there are more/);
	});

	it("gives at most 1000 lines, whatever limit asks", async () => {
		const { text } = folder({ "many.txt": Array.from({ length: 1200 }, (_, i) => `match ${i}`).join("\n") });
		const lines = (await text("search", { pattern: "match", limit: 5000 })).split("\n");
		expect(MOST).toBe(1000);
		expect(lines.filter((line) => line.startsWith("./many.txt:"))).toHaveLength(1000);
		expect(lines.at(-1)).toMatch(/Showed the first 1000 matching lines/);
	});

	it("cuts a 5000-column line", async () => {
		const { text } = folder({ "wide.txt": `needle${"x".repeat(5000)}\n` });
		const found = await text("search", { pattern: "needle" });
		expect(found.startsWith("./wide.txt:1:needle")).toBe(true);
		expect(found.length).toBeLessThan(COLUMNS + 100);
	});

	it("answers no match with \"no matches\", not an error", async () => {
		const { text } = folder({ "a.txt": "hello\n" });
		expect(await text("search", { pattern: "absent" })).toBe("no matches");
	});

	it("answers an invalid regex with rg's message, as an error", async () => {
		const { text } = folder({ "a.txt": "hello\n" });
		await expect(text("search", { pattern: "(unclosed" })).rejects.toThrow(/regex parse error/);
	});

	it("searches for a pattern and a glob that look like options as text, and runs nothing", async () => {
		const { dir, text } = folder({ "a.txt": "say --pre=touch x here\n" });
		expect(await text("search", { pattern: "--pre=touch x" })).toBe("./a.txt:1:say --pre=touch x here");
		expect(await text("search", { pattern: "say", glob: "--files" })).toBe("no matches");
		// A path that looks like an option is a path, which here does not exist.
		await expect(text("search", { pattern: "say", path: "--files" })).rejects.toThrow(/--files/);
		expect(existsSync(join(dir, "x"))).toBe(false);
	});

	it("runs rg as an argument list: -e before the pattern, -g before the glob, --max-columns 300 and -- before the path, never -L", async () => {
		const { commands, text } = folder({ "a.txt": "hello\n" });
		await text("search", { pattern: "-x", glob: "*.txt", path: "-y" }).catch(() => undefined);
		const [command] = commands as string[][];
		expect(Array.isArray(command)).toBe(true);
		expect(command).toEqual(searchCommand({ pattern: "-x", glob: "*.txt", path: "-y" }));
		expect(command[0]).toBe("rg");
		expect(command.slice(-6)).toEqual(["-e", "-x", "-g", "*.txt", "--", "-y"]);
		expect(command.join(" ")).toContain("--max-columns 300");
		expect(command).not.toContain("-L");
		expect(command).not.toContain("--follow");
		expect(searchCommand({ pattern: "p" }).slice(-4)).toEqual(["-e", "p", "--", "."]);
	});
});

describe("find", () => {
	it("lists the files a glob matches under a path", async () => {
		const { text, commands } = folder({ "src/a.ts": "", "src/b.ts": "", "src/c.md": "", "other/d.ts": "" });
		expect((await text("find", { glob: "*.ts", path: "src" })).split("\n")).toEqual(["src/a.ts", "src/b.ts"]);
		expect(commands[0]).toEqual(findCommand({ glob: "*.ts", path: "src" }));
		expect(commands[0]!.slice(-5)).toEqual(["--files", "-g", "*.ts", "--", "src"]);
		expect(commands[0]).not.toContain("-L");
		expect(await text("find", { glob: "*.rs" })).toBe("no files match");
	});

	it("cuts 250 files to 200 and says so; never more than 1000", async () => {
		const files = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`f/${String(i).padStart(3, "0")}.txt`, ""]));
		const { text } = folder(files);
		const lines = (await text("find", { glob: "*.txt" })).split("\n");
		expect(lines.filter((line) => line.startsWith("./f/"))).toHaveLength(200);
		expect(lines.at(-1)).toMatch(/Showed the first 200 files; there are more/);
		expect((await text("find", { glob: "*.txt", limit: 5000 })).split("\n").filter((line) => line.startsWith("./f/"))).toHaveLength(250);
	});

	it("gives at most 1000 files, whatever limit asks", async () => {
		const files = Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`f/${String(i).padStart(4, "0")}.txt`, ""]));
		const { text } = folder(files);
		const lines = (await text("find", { glob: "*.txt", limit: 5000 })).split("\n");
		expect(lines.filter((line) => line.startsWith("./f/"))).toHaveLength(1000);
		expect(lines.at(-1)).toMatch(/Showed the first 1000 files; there are more/);
	});
});
