/**
 * The record of every row session, from every harness, in SQL: the swarm
 * runner's ledger line, kept once per session. The caps do not read it.
 */
import type { Sql } from "./sql.ts";

type Kind = "text" | "number" | "integer";
type Field = { readonly kind: Kind; readonly nullable?: true };

/** The ledger line's fields, which are also the table's columns. */
const FIELDS = {
	session: { kind: "text" },
	repo: { kind: "text" },
	swarm: { kind: "text" },
	row: { kind: "text" },
	role: { kind: "text" },
	model: { kind: "text", nullable: true },
	harness: { kind: "text" },
	runs_in: { kind: "text" },
	est_hours: { kind: "number", nullable: true },
	seconds: { kind: "number" },
	turns: { kind: "integer", nullable: true },
	cost_usd: { kind: "number", nullable: true },
	denials: { kind: "integer", nullable: true },
	status: { kind: "text" },
	started: { kind: "text" },
} as const satisfies Record<string, Field>;

type Name = keyof typeof FIELDS;
type Value<F extends Field> =
	| (F["kind"] extends "text" ? string : number)
	| (F extends { nullable: true } ? null : never);
export type SessionLine = { readonly [N in Name]: Value<(typeof FIELDS)[N]> };

const NAMES = Object.keys(FIELDS) as Name[];
/** The fields that say which session this is and how it went, which may not be empty. */
const NAMED: readonly Name[] = ["session", "swarm", "row", "status"];
const COLUMNS = NAMES.map((name) => `"${name}"`).join(", ");

const IS: Record<Kind, (value: unknown) => boolean> = {
	text: (value) => typeof value === "string",
	number: (value) => Number.isFinite(value),
	integer: (value) => Number.isInteger(value),
};

/** The ledger line `body` is, or why it is not one. */
export function parseLine(body: unknown): { line: SessionLine } | { reason: string } {
	if (typeof body !== "object" || body === null || Array.isArray(body)) return { reason: "the body is not a JSON object" };
	const unknown = Object.keys(body).find((key) => !Object.hasOwn(FIELDS, key));
	if (unknown !== undefined) return { reason: `unknown field: ${unknown}` };
	for (const name of NAMES) {
		if (!Object.hasOwn(body, name)) return { reason: `missing field: ${name}` };
		const { kind, nullable }: Field = FIELDS[name];
		const value = (body as Record<string, unknown>)[name];
		if (value === null && nullable) continue;
		if (!IS[kind](value)) return { reason: `field ${name} must be ${kind}${nullable ? " or null" : ""}` };
		if (value === "" && NAMED.includes(name)) return { reason: `field ${name} is empty` };
	}
	return { line: body as SessionLine };
}

/** A kept record as the ledger line it came from. */
export const lineOf = (record: Record<string, unknown>) =>
	Object.fromEntries(NAMES.map((name) => [name, record[name]])) as SessionLine;

const refused = (reason: string) => Response.json({ status: "failed", reason }, { status: 400 });

/** `POST /records`: keep the line, unless its session is already kept. */
export async function keepSession(sql: Sql, body: unknown): Promise<Response> {
	const parsed = parseLine(body);
	if ("reason" in parsed) return refused(parsed.reason);
	const changed = await sql.run(
		`INSERT INTO sessions (${COLUMNS}, received_at) VALUES (${NAMES.map(() => "?").join(", ")}, ?) ON CONFLICT (session) DO NOTHING`,
		...NAMES.map((name) => parsed.line[name]), new Date().toISOString(),
	);
	const kept = changed > 0;
	return Response.json({ kept }, { status: kept ? 201 : 200 });
}

/** `GET /sessions?swarm=`: the sessions of the swarm named, newest first. */
export async function listSessions(sql: Sql, swarm: string | null): Promise<Response> {
	if (!swarm) return refused("name a swarm: /sessions?swarm=<name>");
	const found = await sql.all(`SELECT ${COLUMNS} FROM sessions WHERE swarm = ? ORDER BY started DESC LIMIT 500`, swarm);
	return Response.json(found.map(lineOf));
}
