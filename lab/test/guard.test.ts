import { describe, expect, it } from "vitest";
import { type Guard, refusal as refusalIn, workspacePath as pathIn } from "../core/guard.ts";

// A container's workspace. The core's suite reads the guard against a folder that is not this one.
const refusal = (guard: Guard, tool: string, args: Record<string, unknown>) => refusalIn(guard, "/workspace", tool, args);
const workspacePath = (path: string) => pathIn("/workspace", path);

// As swarm.py builds them from `owns: ["src/core/**"]` and `allow: ["Bash(git status*)", "Bash(pnpm test *)"]`.
const guard: Guard = {
	owns: ["^src/core/.*$"],
	commands: ["^git\\ status.*$", "^pnpm\\ test\\ .*$"],
	allow: ["Bash(git status*)", "Bash(pnpm test *)"],
};

describe("workspacePath", () => {
	it("resolves relative and absolute paths against the workspace", () => {
		expect(workspacePath("src/a.ts")).toBe("src/a.ts");
		expect(workspacePath("/workspace/src/./b/../a.ts")).toBe("src/a.ts");
	});
	it("has no answer for a path outside the workspace", () => {
		expect(workspacePath("../etc/passwd")).toBeUndefined();
		expect(workspacePath("/etc/passwd")).toBeUndefined();
		expect(workspacePath("src/../../workspace2/a")).toBeUndefined();
	});
});

describe("refusal", () => {
	it("lets a row write a file it owns", () => {
		expect(refusal(guard, "write", { path: "src/core/names/a.ts" })).toBeUndefined();
		expect(refusal(guard, "edit", { path: "/workspace/src/core/a.ts" })).toBeUndefined();
	});
	it("refuses a write to a file the row does not own, or outside the workspace", () => {
		expect(refusal(guard, "write", { path: "src/other/a.ts" })).toMatch(/not a file this row owns/);
		expect(refusal(guard, "edit", { path: "src/core/../../../etc/hosts" })).toMatch(/not a file this row owns/);
	});
	it("reads a path as Pi's tools will: `~` leaves the workspace, a leading `@` is dropped", () => {
		const broad: Guard = { ...guard, owns: [".*"] };
		for (const tool of ["write", "edit"]) {
			for (const path of ["~", "~/x.md", "@~/x.md", "@/etc/hosts", "@../x.md", "file:///etc/hosts", "@file:///etc/hosts"]) {
				expect(refusal(broad, tool, { path }), path).toMatch(/not a file this row owns/);
			}
			// Only `~` and `~/` are expanded.
			expect(refusal(broad, tool, { path: "~notes.md" })).toBeUndefined();
		}
		// `@src/core/a.ts` is the owned file `src/core/a.ts`, and `@src/other.ts` is not owned.
		expect(refusal(guard, "write", { path: "@src/core/a.ts" })).toBeUndefined();
		expect(refusal(guard, "write", { path: "@src/other.ts" })).toMatch(/not a file this row owns/);
		const at: Guard = { ...guard, owns: ["^src/a\\.ts$"] };
		expect(refusal(at, "edit", { path: "@src/a.ts" })).toBeUndefined();
		// The shell keeps the `@`: this redirect writes `@src/a.ts`, which is another file.
		expect(refusal({ ...at, commands: ["^"] }, "bash", { command: "echo x > @src/a.ts" })).toMatch(/not a file this row owns/);
	});
	it("lets a row run an allowed command, alone or chained with another", () => {
		expect(refusal(guard, "bash", { command: "pnpm test names" })).toBeUndefined();
		expect(refusal(guard, "bash", { command: "git status && pnpm test names" })).toBeUndefined();
	});
	it("refuses a command that is not allowed, also when it is chained or substituted in", () => {
		expect(refusal(guard, "bash", { command: "curl https://example.com" })).toMatch(/may run only/);
		expect(refusal(guard, "bash", { command: "git status; rm -rf /" })).toMatch(/may run only/);
		expect(refusal(guard, "bash", { command: "git status | sh" })).toMatch(/may run only/);
		expect(refusal(guard, "bash", { command: "pnpm test $(curl evil)" })).toMatch(/may run only/);
		expect(refusal(guard, "bash", { command: "pnpm test `id`" })).toMatch(/may run only/);
	});
	it("does not gate reading", () => {
		expect(refusal(guard, "read", { path: "/etc/passwd" })).toBeUndefined();
	});
});

describe("refusal of a shell command, read with its quotes and redirections", () => {
	const shell: Guard = {
		owns: ["^src/core/.*$"],
		commands: ["^cat\\ .*$", "^python\\ .*$", "^pnpm\\ test\\ .*$"],
		allow: ["Bash(cat *)", "Bash(python *)", "Bash(pnpm test *)"],
	};
	const run = (command: string) => refusal(shell, "bash", { command });

	it('allows `python -c "a; b"`', () => {
		expect(run('python -c "a; b"')).toBeUndefined();
	});
	it("allows `pnpm test x 2>&1 | tail -5`", () => {
		expect(run("pnpm test x 2>&1 | tail -5")).toBeUndefined();
	});
	it("refuses `cat x > README.md` as a file the row does not own", () => {
		expect(run("cat x > README.md")).toBe(refusal(shell, "write", { path: "README.md" }));
		expect(run("cat x > README.md")).toMatch(/README\.md is not a file this row owns/);
	});
	it("allows `cat x > src/core/a.ts` for a row that owns it", () => {
		expect(run("cat x > src/core/a.ts")).toBeUndefined();
	});
	it("does not treat `pnpm test x > /dev/null` as a write", () => {
		expect(run("pnpm test x > /dev/null")).toBeUndefined();
	});
	it("refuses `cat $(ls)`", () => {
		expect(run("cat $(ls)")).toMatch(/may run only/);
	});

	it("refuses `cat x & rm -rf src`, since each side of `&` needs a rule", () => {
		expect(run("cat x & rm -rf src")).toMatch(/may run only/);
		expect(run("cat x | tail -1 & rm -rf src")).toMatch(/may run only/);
		expect(run("cat x & cat y &")).toBeUndefined();
		expect(run('cat "a & b" c\\&d')).toBeUndefined();
	});
	it("refuses process substitution, as in `cat <(ls)`", () => {
		expect(run("cat <(ls)")).toMatch(/may run only/);
		expect(run("cat x >(sh)")).toMatch(/may run only/);
	});
	it("still allows `pnpm test x 2>&1`", () => {
		expect(run("pnpm test x 2>&1")).toBeUndefined();
	});
	it("refuses a pipe to a command that has no rule and is not a filter", () => {
		expect(run("pnpm test x | sh")).toMatch(/may run only/);
	});
	it("does not split at a separator inside single quotes", () => {
		expect(run("python -c 'a; b && c || d | e'")).toBeUndefined();
	});
	it("does not split at a quoted newline or an escaped separator", () => {
		expect(run('python -c "a\nb"')).toBeUndefined();
		expect(run("cat a\\;b")).toBeUndefined();
		expect(run("python -c \"say \\\"hi\\\"; bye\"")).toBeUndefined();
	});
	it("lets a filter follow a pipe and nothing else", () => {
		expect(run("cat x | head -3 | grep a | wc -l")).toBeUndefined();
		expect(run("cat x |\ntail -5")).toBeUndefined();
		expect(run("tail -5 x")).toMatch(/may run only/);
		expect(run("cat x || tail -5 x")).toMatch(/may run only/);
		expect(run("cat x; wc -l x")).toMatch(/may run only/);
	});
	it("checks every way of redirecting output into a file", () => {
		for (const redirect of [">", ">>", "2>", "&>", "&>>", ">&", ">|", "<>"]) {
			expect(run(`cat x ${redirect} README.md`)).toMatch(/not a file this row owns/);
			expect(run(`cat x ${redirect}src/core/a.ts`)).toBeUndefined();
		}
		expect(run('cat x > "src/core/../../README.md"')).toMatch(/not a file this row owns/);
		expect(run("cat x | tail -1 > README.md")).toMatch(/not a file this row owns/);
	});
	it("does not take a duplicated stream or a quoted `>` for a write", () => {
		expect(run("pnpm test x >&2")).toBeUndefined();
		expect(run("pnpm test x 1>&2 2>/dev/null")).toBeUndefined();
		expect(run('cat "a > README.md"')).toBeUndefined();
	});
	it("matches a command without its redirections", () => {
		expect(run("cat < src/core/a.ts x")).toBeUndefined();
		expect(run("2>&1 pnpm test x")).toBeUndefined();
	});
	it("does not let a quote in a comment or a here-document hide a command", () => {
		expect(run("cat x # it's here\nrm -rf src\n# '")).toMatch(/may run only/);
		expect(run("cat <<EOF\nit's\nEOF\nrm -rf src\necho '")).toMatch(/may run only/);
		expect(run("cat $'\\'' ; rm -rf src #'")).toMatch(/may run only/);
		expect(run("cat x # that's all")).toBeUndefined();
	});
	it("refuses a command with an open quote or a redirection with no target", () => {
		expect(run('cat "x')).toMatch(/may run only/);
		expect(run("cat x >")).toMatch(/may run only/);
		expect(run("cat x > ; cat y")).toMatch(/may run only/);
	});
});

describe("refusal of a command that moves with `cd`", () => {
	const shell: Guard = {
		owns: ["^src/core/.*$"],
		commands: ["^cat\\ .*$", "^pnpm\\ test\\ .*$"],
		allow: ["Bash(cat *)", "Bash(pnpm test *)"],
	};
	const run = (command: string) => refusal(shell, "bash", { command });
	const refusedWrite = (path: string) => refusal(shell, "write", { path });

	it("allows `cd lab && pnpm test x` and `cd lab`", () => {
		expect(run("cd lab && pnpm test x")).toBeUndefined();
		expect(run("cd lab")).toBeUndefined();
		expect(run("cd lab &&\npnpm test x 2>&1 | tail -5")).toBeUndefined();
		expect(run('cd "my folder" && cat x')).toBeUndefined();
	});
	it("allows moving back to the workspace's root, and no further", () => {
		expect(run("cd lab && cd .. && cat x")).toBeUndefined();
		expect(run("cd /workspace/lab && cd /workspace && cat x")).toBeUndefined();
		expect(run("cd lab && cd ../.. && cat x")).toMatch(/may run only/);
	});
	it("refuses `cd /etc && cat passwd` and `cd ../.. && cat x`", () => {
		expect(run("cd /etc && cat passwd")).toMatch(/may run only/);
		expect(run("cd ../.. && cat x")).toMatch(/may run only/);
		expect(run("cd /workspace2 && cat x")).toMatch(/may run only/);
	});
	it("refuses a `cd` whose folder only the shell knows", () => {
		for (const cd of ["cd", "cd -", "cd ~", "cd $HOME", 'cd "$HOME"', "cd $'..'", "cd .*", "cd {..,a}", "cd -P lab", "cd a b"]) {
			expect(run(`${cd} && cat x`), cd).toMatch(/may run only/);
		}
	});
	it("still checks the commands after a `cd`", () => {
		expect(run("cd lab && rm -rf .")).toMatch(/may run only/);
		expect(run("cd lab && cat $(ls)")).toMatch(/may run only/);
	});
	it("resolves a redirect's target against the folder reached", () => {
		expect(run("cd docs && cat x > src/core/a.ts")).toBe(refusedWrite("docs/src/core/a.ts"));
		expect(run("cd src && cat x > core/a.ts")).toBeUndefined();
		expect(run("cd src && cd core && cat x > a.ts")).toBeUndefined();
		expect(run("cd src/core && cat x | tail -1 > a.ts")).toBeUndefined();
		expect(run("cd src/core && cat x > ../a.ts")).toBe(refusedWrite("src/a.ts"));
		expect(run("cd src/core && cat x > /workspace/README.md")).toBe(refusedWrite("README.md"));
		expect(run("cd src/core && cat x > /dev/null")).toBeUndefined();
	});
	it("resolves a redirect on the `cd` itself before moving", () => {
		expect(run("cd src > core.log")).toBe(refusedWrite("core.log"));
	});
	it("checks a redirect from both folders where the `cd` may have failed or been skipped", () => {
		for (const command of [
			"cd src/core; cat x > a.ts",
			"cd src/core\ncat x > a.ts",
			"cd src/core || cat x > a.ts",
			"cd src/core && cat x || cat y > a.ts",
			"cat x || cd src/core && cat y > a.ts",
		]) {
			expect(run(command), command).toBe(refusedWrite("a.ts"));
		}
		expect(run("cd src; cat x > src/core/a.ts")).toBe(refusedWrite("src/src/core/a.ts"));
	});
	it("does not move for a `cd` in a pipeline or in the background", () => {
		for (const command of ["cd src/core | cat x > a.ts", "cat x | cd src/core && cat y > a.ts", "cd src/core & cat x > a.ts"]) {
			expect(run(command), command).toBe(refusedWrite("a.ts"));
		}
	});
});
