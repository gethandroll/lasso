import { defineExtension, wrapTool } from "@earendil-works/pi-durable";
import { createBashTool } from "@earendil-works/pi-durable/tools";

/** Runs `work`, which is `command`'s, once the command has its turn. */
export type InTurn = <Done>(command: string, signal: AbortSignal | undefined, work: () => Promise<Done>) => Promise<Done>;

/** The line a command's result ends with, such as `exit 0, 1.2 s`. */
export const exitLine = (exitCode: number, ms: number) => `exit ${exitCode}, ${(ms / 1000).toFixed(1)} s`;

/** Pi's bash tool, with a pipeline failing when any command in it does and not only its last. */
const bash = createBashTool({ commandPrefix: "set -o pipefail" });

/**
 * Runs the model's commands with `pipefail`, each through `inTurn`, and tells it each
 * one's exit code and how long it took, without its wait for a turn. A command that
 * timed out or was aborted has no exit code; Pi's error says what happened.
 */
export const exitLines = (inTurn: InTurn) => defineExtension({
	name: "exit-line",
	wraps: [
		wrapTool(bash, () => ({
			...bash,
			execute: (args, api, context) => inTurn(args.command, context.abortSignal, async () => {
				const started = Date.now();
				const result = await bash.execute(args, api, context);
				// A parked call has no result yet.
				if (result.kind !== undefined) return result;
				const { exitCode } = result.structuredOutput as { exitCode: number };
				const line = { severity: "info", message: exitLine(exitCode, Date.now() - started) } as const;
				return { ...result, diagnostics: [...(result.diagnostics ?? []), line] };
			}),
		})),
	],
});
