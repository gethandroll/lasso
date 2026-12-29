import type { Context } from "@earendil-works/chord/context";
import { defineExtension, defineTool, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { int, obj, opt, str } from "@earendil-works/pi-schema";

/** The most lines or files one call returns, whatever `limit` asks. */
export const MOST = 1000;
/** Columns of a matching line shown; the rest is cut. */
export const COLUMNS = 300;
/** What `rg` prints that is kept, in characters: well past `MOST` cut lines. */
const KEPT = 2_000_000;

type SearchArgs = { readonly pattern: string; readonly path?: string; readonly glob?: string; readonly limit?: number };
type FindArgs = { readonly glob: string; readonly path?: string; readonly limit?: number };

/** `limit`, or `fallback`, as a whole number from 1 to `MOST`. */
const limitOf = (asked: number | undefined, fallback: number) => Math.min(Math.max(1, Math.floor(asked ?? fallback)), MOST);

/**
 * Options `rg` takes on every call: no config file, which could add options of
 * its own; no colour; files in order, so a cut is the same each time. Never
 * `-L`: a link in the tree is not followed out of it.
 */
const COMMON = ["rg", "--no-config", "--color", "never", "--sort", "path"];

/**
 * The argument list `search` runs, never a shell string: the pattern after
 * `-e` and the glob after `-g` are read as values, and the path after `--` as a
 * path, so none of them can be an option. The path is the workspace by default.
 */
export function searchCommand({ pattern, path, glob }: SearchArgs): string[] {
	return [
		...COMMON, "--line-number", "--with-filename", "--no-heading",
		"--max-columns", String(COLUMNS), "--max-columns-preview",
		"-e", pattern, ...(glob === undefined ? [] : ["-g", glob]), "--", path ?? ".",
	];
}

/** The argument list `find` runs: the files under the path that match the glob. */
export function findCommand({ glob, path }: FindArgs): string[] {
	return [...COMMON, "--files", "-g", glob, "--", path ?? "."];
}

/**
 * Run `rg` through the call's execution environment, which is the row's
 * sandbox: on a `host` row the machine, held to its folders by `host-paths`. Exit 1
 * is no match; exit 2 with nothing found is an error, `rg`'s message.
 */
async function rg(api: ToolExecutionApi, command: string[], context: Context): Promise<string[]> {
	if (!api.env) throw new Error("there is no environment to search in");
	let found = "";
	let errors = "";
	const ran = await api.env.exec(command, {
		onOutput: (text, _context, { stream }) => {
			if (stream === "stdout") found = found.length < KEPT ? found + text : found;
			else errors = errors.length < KEPT ? errors + text : errors;
		},
	}, context);
	if (!ran.ok) throw ran.error;
	const lines = found.split("\n").filter((line) => line !== "");
	if (ran.value.exitCode === 2 && lines.length === 0) throw new Error(errors.trim() || "rg failed and said nothing");
	if (ran.value.exitCode !== 0 && ran.value.exitCode !== 1 && ran.value.exitCode !== 2) {
		throw new Error(`rg exited ${ran.value.exitCode}: ${errors.trim()}`);
	}
	return lines;
}

/** At most `limit` of `lines`, saying how many were shown when there were more. */
function shown(lines: readonly string[], limit: number, what: string, none: string) {
	if (lines.length === 0) return { output: [{ type: "text" as const, text: none }] };
	const cut = lines.length > limit;
	const text = cut
		? `${lines.slice(0, limit).join("\n")}\n\n(Showed the first ${limit} ${what}; there are more. Narrow the search, or raise limit, up to ${MOST}.)`
		: lines.join("\n");
	return { output: [{ type: "text" as const, text }] };
}

const search = defineTool({
	name: "search",
	description:
		`Search file contents with ripgrep. Returns matching lines as path:line:text, each cut at ${COLUMNS} columns, at most limit lines (default 100, at most ${MOST}). ` +
		"pattern is a regular expression; path is a file or folder (default: the workspace); glob limits the files searched, such as '*.ts' or '!*.test.ts'. " +
		"Files git ignores and hidden files are skipped.",
	parameters: obj({
		pattern: str({ description: "A regular expression, as ripgrep reads it." }),
		path: opt(str({ description: "A file or folder to search; the workspace by default." })),
		glob: opt(str({ description: "Only files whose path matches this glob." })),
		limit: opt(int({ minimum: 1, description: `Most lines to return; default 100, at most ${MOST}.` })),
	}),
	replay: "safe",
	execute: async (args, api, context) =>
		shown(await rg(api, searchCommand(args), context), limitOf(args.limit, 100), "matching lines", "no matches"),
});

const find = defineTool({
	name: "find",
	description:
		`List the files under a folder whose path matches a glob, such as '**/*.ts' or 'src/**/test_*'. At most limit files (default 200, at most ${MOST}). ` +
		"path is the folder (default: the workspace). Files git ignores and hidden files are skipped.",
	parameters: obj({
		glob: str({ description: "A glob the file's path must match." }),
		path: opt(str({ description: "The folder to list under; the workspace by default." })),
		limit: opt(int({ minimum: 1, description: `Most files to return; default 200, at most ${MOST}.` })),
	}),
	replay: "safe",
	execute: async (args, api, context) =>
		shown(await rg(api, findCommand(args), context), limitOf(args.limit, 200), "files", "no files match"),
});

/** `search` and `find`: ripgrep in the row's sandbox, with what they return capped. */
export const Search = defineExtension({ name: "search", tools: [search, find] });
