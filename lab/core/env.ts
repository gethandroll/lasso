import { Connection, RemoteExecutionEnv } from "@earendil-works/pi-env";
import type { Sandbox } from "./sandbox.ts";

/** Why a row's `env` is refused in a sandbox that sets `own` for its commands, or undefined when it may be used. */
export function envRefusal(env: unknown, own: Readonly<Record<string, string>>): string | undefined {
	if (env === undefined) return undefined;
	if (typeof env !== "object" || env === null || Array.isArray(env) || !Object.values(env).every((value) => typeof value === "string")) {
		return "env must be a map of names to strings";
	}
	for (const name of Object.keys(env)) {
		// A name holding `=` would set the variable named before it.
		if (!/^[A-Za-z_]\w*$/.test(name)) return `env: ${JSON.stringify(name)} is not a variable's name`;
		if (name === "PATH" || name === "HOME" || Object.hasOwn(own, name)) return `env may not set ${name}`;
	}
	return undefined;
}

/**
 * Pi's execution environment for the row's sandbox. Pi's own tools go through the
 * pi-env daemon the sandbox carries over a pipe. The row's commands get the row's
 * `env` under the sandbox's own.
 */
export function sandboxEnv(sandbox: Sandbox, id: string, rowEnv?: Record<string, string>): { env: RemoteExecutionEnv; close: () => void } {
	const connection = new Connection({
		transport: (token, events) => sandbox.daemon(token, events),
		onLog: (text) => console.warn("pi-env", text),
	});
	const env = new RemoteExecutionEnv({ connection, id: `lab:${id}`, cwd: sandbox.workspace, shellEnv: { ...rowEnv, ...sandbox.env } });
	return { env, close: () => connection.close() };
}
