/**
 * What a row may do, checked before each tool call runs.
 *
 * The limits arrive with the row as regex sources, built by the swarm runner
 * from the manifest row's `owns` and `allow`, so the glob rules live in one
 * place. This is a guard against a row straying. The sandbox is the sandbox.
 *
 * Paths are read against the sandbox's workspace: `/workspace` in a container,
 * a folder on the machine for a `host` row.
 */

export type Guard = {
	/** Paths, relative to the workspace, the row may write. */
	readonly owns: readonly string[];
	/** Commands the row may run, one regex per allow rule. */
	readonly commands: readonly string[];
	/** The allow rules as written, for the refusal message. */
	readonly allow: readonly string[];
};

/** `path` as an absolute path without `.` or `..`, read from the folder `from`. */
function resolve(from: string, path: string): string {
	const parts: string[] = [];
	const absolute = path.startsWith("/") ? path : `${from}/${path}`;
	for (const part of absolute.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") parts.pop();
		else parts.push(part);
	}
	return `/${parts.join("/")}`;
}

const inside = (workspace: string, folder: string) => folder === workspace || folder.startsWith(`${workspace}/`);

/** `path` relative to `workspace`, or undefined when it points outside it. */
export function workspacePath(workspace: string, path: string): string | undefined {
	const root = resolve("/", workspace);
	const resolved = resolve(root, path);
	return resolved.startsWith(`${root}/`) ? resolved.slice(root.length + 1) : undefined;
}

/** A tool's `path` argument as Pi's tools first rewrite it (pi-durable's `tools/path-utils`): odd spaces plain, one leading `@` dropped. */
export const plainPath = (path: string) => path.replace(/[  -   　]/g, " ").replace(/^@/, "");

/**
 * The file a tool's `path` argument names, as Pi's tools will read it. Undefined
 * for `~`, `~/…` and `file://…`, which pi-env then turns into a path only the
 * sandbox knows.
 */
const toolPath = (path: string) => {
	const plain = plainPath(path);
	return /^(~(\/|$)|file:\/\/)/.test(plain) ? undefined : plain;
};

/** Whether the row owns the file at `path`, read as it stands. */
function owned(guard: Guard, workspace: string, path: string): boolean {
	const inWorkspace = workspacePath(workspace, path);
	return inWorkspace !== undefined && guard.owns.some((source) => new RegExp(source).test(inWorkspace));
}

const notOwned = (path: string) =>
	`swarm: refused. ${path} is not a file this row owns. If the change is needed, put it in your report as a contract request.`;

/** Commands that may follow a `|` without an allow rule. */
const FILTERS = /^(tail|head|grep|wc)( |$)/;

/** One command of a chain, without its redirections and comments. */
type Part = {
	readonly words: readonly string[];
	/** The files it redirects output into. */
	readonly writes: readonly string[];
	/** The separators on either side of it. */
	readonly before?: string;
	readonly after?: string;
};

const unquoted = (word: string) => word.replace(/\$(?=['"])|['"\\]/g, "");

/**
 * The parts of a shell command. Undefined when it cannot tell where a part ends:
 * an open quote, a here-document, or a redirection with no target.
 */
function scan(command: string): Part[] | undefined {
	// Quoted or escaped text, a separator, a redirection, blanks, or any other character.
	const lexeme =
		/(\$'(?:\\[^]|[^'\\])*'|'[^']*'|"(?:\\[^]|[^"\\])*"|\\[^])|(&&|\|\||&(?!>)|[;|\n])|(&>>?|>>|>[&|]?|<<<|<<|<&|<>|<)|([ \t]+)|[^]/g;
	const parts: Part[] = [];
	let writes: string[] = [];
	let words: string[] = [];
	let word = "";
	let redirect: string | undefined;
	let redirected = false;
	let before: string | undefined;

	const endWord = () => {
		if (word === "") return;
		if (redirect === undefined) {
			words.push(word);
		} else if (redirect.includes(">") && !(redirect === ">&" && /^(\d+-?|-)$/.test(word))) {
			const path = unquoted(word);
			if (path !== "/dev/null") writes.push(path);
		}
		word = "";
		redirect = undefined;
	};
	const endPart = (separator?: string) => {
		endWord();
		const empty = words.length === 0 && !redirected;
		if (!empty) parts.push({ words, writes, before, after: separator });
		// A pipeline or a chain carries on over the newlines after its `|`, `&&` or `||`.
		if (!empty || separator !== "\n") before = separator;
		words = [];
		writes = [];
		redirected = false;
	};

	for (let match = lexeme.exec(command); match; match = lexeme.exec(command)) {
		const [token, , separator, operator, blank] = match;
		if (token === "\\\n") continue;
		if (separator) {
			endPart(separator);
			if (redirect !== undefined) return undefined;
		} else if (operator) {
			if (operator === "<<") return undefined;
			// The digits of `2>` name a stream and are not an argument.
			if (redirect === undefined && /^\d+$/.test(word)) word = "";
			endWord();
			if (redirect !== undefined) return undefined;
			redirect = operator;
			redirected = true;
		} else if (blank) {
			endWord();
		} else if (token === "#" && word === "") {
			const end = command.indexOf("\n", lexeme.lastIndex);
			lexeme.lastIndex = end < 0 ? command.length : end;
		} else if (token === "'" || token === '"') {
			return undefined;
		} else {
			word += token;
		}
	}
	endPart();
	return redirect === undefined ? parts : undefined;
}

/** Commands that read, list or move files, or ask GitHub, which take no turn. */
const LIGHT = new Set(
	"awk basename cat cd chmod cp cut date diff dirname du echo export false file find gh git grep head jq ls ln mkdir mv nl printf ps pwd readlink realpath rg rm sed seq sleep sort stat tail tee test touch tr tree true uniq wc which [".split(" "),
);

/**
 * Whether `command` may load the machine, as a test run does: it runs something
 * not known to be light, or cannot be read. A commit is light, though the
 * repository's hooks run in it.
 */
export function heavy(command: string): boolean {
	const parts = scan(command);
	return !parts || /`|[$<>]\(/.test(command) || parts.some(({ words }) => {
		const [program, ...args] = words.slice(words.findIndex((word) => !/^\w+=/.test(word))).map(unquoted);
		if (program === undefined || /^\w+=/.test(program)) return false;
		if (args.length === 1 && (args[0] === "--version" || (program === "node" && args[0] === "-v"))) return false;
		// `find -exec`, `git rebase --exec`, `git bisect run` and `git submodule foreach` run a command of their own.
		const runs = (program === "find" && args.some((arg) => /^-(exec|ok)/.test(arg)))
			|| (program === "git" && args.some((arg) => /^(--exec|-x|bisect$|foreach$)/.test(arg)));
		return runs || !LIGHT.has(program);
	});
}

/** Where a `cd <path>` part goes. Undefined for another command, or a path only the shell can work out. */
function cdPath({ words }: Part): string | undefined {
	const [name, word] = words;
	if (words.length !== 2 || name !== "cd" || word.includes("$")) return undefined;
	const path = unquoted(word);
	return /^[-~]|[*?[{]/.test(path) ? undefined : path;
}

/**
 * Follow a command's `cd`s through its parts, from the workspace. Returns the
 * files it redirects output into, or undefined when a part may not run. A `cd`
 * that fails leaves the shell where it was, so past a `;`, `||`, `&` or new line
 * a redirection is checked from both folders.
 */
function walk(workspace: string, parts: readonly Part[], allowed: (part: Part) => boolean): string[] | undefined {
	const written: string[] = [];
	// Where the next part may run, and where it would if a `cd` before it had failed.
	let here = new Set([workspace]);
	let failed = new Set<string>();
	for (const part of parts) {
		const { before, after, writes } = part;
		if (before !== undefined && before !== "&&" && before !== "|") {
			here = new Set([...here, ...failed]);
			failed = new Set();
		}
		for (const folder of here) {
			for (const path of writes) {
				const target = resolve(folder, path);
				// Named from the workspace, as the row knows its files.
				written.push(folder === workspace ? path : (workspacePath(workspace, target) ?? target));
			}
		}
		const path = cdPath(part);
		const targets = path === undefined ? [] : [...here].map((folder) => resolve(folder, path));
		const moves = targets.length > 0 && targets.every((target) => inside(workspace, target));
		if (!moves && !allowed(part)) return undefined;
		// A `cd` in a pipeline or in the background moves only its own subshell.
		if (path === undefined || before === "|" || after === "|" || after === "&") continue;
		failed = new Set([...failed, ...here]);
		// After `||` the `cd` may be skipped.
		here = new Set(before === "||" ? [...here, ...targets] : targets);
	}
	return written;
}

/** Why a tool call is refused, or undefined when it may run. Paths are read against `workspace`. */
export function refusal(guard: Guard, workspace: string, tool: string, args: Record<string, unknown>): string | undefined {
	if (tool === "write" || tool === "edit") {
		const path = toolPath(String(args.path));
		if (path === undefined || !owned(guard, workspace, path)) return notOwned(String(args.path));
	}
	if (tool === "bash") {
		const command = String(args.command);
		const parts = scan(command);
		// Each part of a chained command must be allowed on its own. The `s` flag
		// lets a rule cover a quoted argument that runs over several lines.
		const allowed = ({ words, before }: Part) => {
			const text = words.join(" ");
			return (before === "|" && FILTERS.test(text)) || guard.commands.some((source) => new RegExp(source, "s").test(text));
		};
		// A substitution could hide a command inside an allowed one.
		const writes = /`|[$<>]\(/.test(command) || !parts ? undefined : walk(resolve("/", workspace), parts, allowed);
		if (!writes) {
			return `swarm: refused. This row may run only: ${guard.allow.join(", ")}, and cd within its workspace. Run one plain command at a time, with no $( ), <( ), >( ) or backticks.`;
		}
		// Redirecting into a file is writing it. The shell rewrites no `@`, as Pi's tools do.
		const stray = writes.find((path) => !owned(guard, workspace, path));
		if (stray !== undefined) return notOwned(stray);
	}
	return undefined;
}
