import type { Guard } from "./guard.ts";

/** One swarm row, as the runner sends it. This and `RowResult` are the row contract. */
export type Row = {
	/** The wave the row belongs to, as the swarm names it. Rows are grouped and capped by it. */
	readonly wave: string;
	/** The name of the row's role, for the record. */
	readonly role?: string;
	/** A cap on what the wave's rows may spend together. */
	readonly waveBudgetUsd?: number;
	/** `owner/name` on GitHub. */
	readonly repository: string;
	/** The commit the row starts from. It must be on GitHub. */
	readonly base: string;
	/** The branch the row's commits are pushed to. */
	readonly branch: string;
	readonly brief: string;
	/** The role's prompt, from its markdown file. */
	readonly prompt: string;
	/** `anthropic/` and a model, such as `anthropic/claude-sonnet-5-5`. */
	readonly model: string;
	readonly effort?: "minimal" | "low" | "medium" | "high" | "xhigh";
	/** The tools the row is offered, besides `report`: any of `TOOLS`. */
	readonly tools: readonly string[];
	/**
	 * Shell commands run with `sh -c` in the workspace, in order, after the clone
	 * and before the brief, with the environment the model's commands get. One that
	 * fails ends the row `error_prepare`.
	 */
	readonly prepare?: readonly string[];
	readonly guard: Guard;
	/** Hosts besides GitHub the row's commands may reach, such as registry.npmjs.org. */
	readonly hosts?: readonly string[];
	/** Names and values added to the environment of the row's commands. Only values safe to print: never a credential. */
	readonly env?: Record<string, string>;
	readonly budgetUsd: number;
	/**
	 * How long the row may run, from its start. At the limit the lab ends its
	 * commands and refuses every tool but `report`, as at its spending cap.
	 */
	readonly minutes: number;
	/** JSON Schema of the report the row ends with. */
	readonly reportSchema: object;
	readonly instance?: "lite" | "basic" | "standard-1" | "standard-2" | "standard-3" | "standard-4";
	/**
	 * What pays for the row's model calls: `subscription`, a Claude plan through
	 * Claude Code on a machine of your own, or `gateway`, the API credit through
	 * the AI Gateway. Required, with no default, so the credit pays only for a row that names it.
	 * Cloudflare serves only `gateway`.
	 */
	readonly credentials: "gateway" | "subscription";
	/**
	 * Where the row's commands run: `container`, a sandbox holding a clone of the
	 * repository (the default), or `host`, the lab's own machine in `workspace`,
	 * with no isolation. Cloudflare serves only `container`.
	 */
	readonly sandbox?: "container" | "host";
	/** For a `host` row only, and required there: the absolute path of the worktree it works in. The lab neither clones nor pushes for it. */
	readonly workspace?: string;
	/** For a `host` row only: absolute paths of folders it may read besides its worktree. */
	readonly reads?: readonly string[];
};

export type RowResult = {
	readonly status: "running" | "done" | "failed";
	/**
	 * Why a `failed` row failed; on a `done` row, only `over_budget` (it spent past
	 * its `budgetUsd`) or `out_of_time` (it ran past its `minutes`): it reported and kept its work.
	 */
	readonly reason?: string;
	readonly report?: unknown;
	readonly costUsd: number;
	readonly denials: number;
	/** The row's last commit, when it committed anything: pushed to its branch, or for a `host` row left in its worktree. */
	readonly head?: string;
	readonly uncommitted?: boolean;
	/** While running: the last tool call's name and first argument, at most 200 characters. */
	readonly last?: string;
	/** While running: the seconds it has only waited for a turn to run a command, which its `minutes` leave out. */
	readonly waitedSeconds?: number;
};

/** Every tool a row's `tools` may name. */
export const TOOLS = ["read", "write", "edit", "bash", "search", "find", "helper", "web"] as const;

/** Why the row's `tools`, `prepare` or `minutes` are not what the lab runs, or undefined when they are. */
export function shapeProblem({ tools = [], prepare = [], minutes }: Row): string | undefined {
	if (!(typeof minutes === "number" && minutes > 0)) return "minutes must be a number above 0";
	if (!(Array.isArray(tools) && tools.every((tool) => typeof tool === "string"))) return "tools must be a list of tool names";
	const unknown = tools.find((tool) => !(TOOLS as readonly string[]).includes(tool));
	if (unknown !== undefined) return `tools may name only ${TOOLS.slice(0, -1).join(", ")} and ${TOOLS.at(-1)}, not ${unknown}`;
	if (!(Array.isArray(prepare) && prepare.every((command) => typeof command === "string" && command.trim() !== ""))) {
		return "prepare must be a list of commands";
	}
	return undefined;
}

const absolute = (path: unknown) => typeof path === "string" && path.startsWith("/");

/** `github.com`, however a row might write it: the host the git gateway serves. */
const GATEWAY_HOST = /^github\.com\.?(:\d*)?$/i;

/**
 * Why the row may not name its `hosts`, or undefined when it may. A named host is
 * reached unchanged, so naming `github.com` would go round the git gateway.
 */
export function hostsProblem({ hosts = [] }: Row): string | undefined {
	if (!(Array.isArray(hosts) && hosts.every((host) => typeof host === "string"))) return "hosts must be a list of host names";
	const taken = hosts.find((host) => GATEWAY_HOST.test(host));
	return taken === undefined ? undefined : `hosts may not name ${taken}: a row reaches github.com only through the lab's git gateway`;
}

/** Why the row's `credentials`, `sandbox`, `workspace` and `reads` do not fit together, or undefined when they do. */
export function placementProblem(row: Row): string | undefined {
	if (row.credentials !== "gateway" && row.credentials !== "subscription") {
		return row.credentials === undefined
			? 'credentials is required: "subscription", a Claude plan, or "gateway", the API credit'
			: `credentials must be "gateway" or "subscription", not ${JSON.stringify(row.credentials)}`;
	}
	if (row.sandbox !== undefined && row.sandbox !== "container" && row.sandbox !== "host") {
		return `sandbox must be "container" or "host", not ${JSON.stringify(row.sandbox)}`;
	}
	if (row.sandbox !== "host") {
		return row.workspace !== undefined || row.reads !== undefined ? "workspace and reads are for a host row only" : undefined;
	}
	if (!absolute(row.workspace)) return "a host row needs workspace, the absolute path of its worktree";
	if (row.reads !== undefined && !(Array.isArray(row.reads) && row.reads.every(absolute))) return "reads must be a list of absolute paths";
	return undefined;
}
