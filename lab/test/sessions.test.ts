import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
// @ts-expect-error Vite reads the file as text.
import migration from "../migrations/0002_sessions.sql?raw";
import { cloudflare } from "../adapters/cloudflare/serves.ts";
import { answer } from "../core/routes.ts";
import { lineOf, parseLine, type SessionLine } from "../core/sessions.ts";

const line: SessionLine = {
	session: "s-1",
	repo: "acme/widgets",
	swarm: "swarm-next",
	row: "lab-records",
	role: "builder",
	model: "claude-sonnet-5-5",
	harness: "claude-code",
	runs_in: "worktree",
	est_hours: 1.5,
	seconds: 620,
	turns: 18,
	cost_usd: 0.42,
	denials: 0,
	status: "done",
	started: "2026-12-07T13:00:00Z",
};

/** Stands in for D1's `run` and `all` with SQLite in memory, holding the migration's table. */
function memory() {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(migration);
	const db = {
		prepare: (sql: string) => ({
			bind: (...values: (string | number | null)[]) => ({
				run: async () => ({ meta: sqlite.prepare(sql).run(...values) }),
				all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
			}),
		}),
	};
	const records = (): Record<string, unknown>[] => sqlite.prepare("SELECT * FROM sessions").all();
	return { db: db as unknown as D1Database, records };
}

/** A request as the Worker answers it. No session's request calls a row's object. */
const ask = (db: D1Database, path: string, init: RequestInit = {}) =>
	answer(
		new Request(`https://lab${path}`, { ...init, headers: { Authorization: "Bearer t" } }),
		cloudflare({ DB: db, LAB_TOKEN: "t", MONTHLY_CAP_USD: "180" }, () => {
			throw new Error("no row was asked for");
		}),
	);
const post = (db: D1Database, body: unknown) => ask(db, "/records", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const get = (db: D1Database, query: string) => ask(db, `/sessions${query}`);

describe("POST /records and GET /sessions", () => {
	it("keeps a valid line, which comes back", async () => {
		const { db, records } = memory();
		const posted = await post(db, line);
		expect(posted.status).toBe(201);
		expect(await posted.json()).toEqual({ kept: true });
		expect(records()[0].received_at).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
		expect(await (await get(db, "?swarm=swarm-next")).json()).toEqual([line]);
	});
	it("keeps one of the same line posted twice", async () => {
		const { db } = memory();
		await post(db, line);
		const again = await post(db, { ...line, status: "failed" });
		expect(again.status).toBe(200);
		expect(await again.json()).toEqual({ kept: false });
		expect(await (await get(db, "?swarm=swarm-next")).json()).toEqual([line]);
	});
	it("refuses a line with no session", async () => {
		const { db, records } = memory();
		const { session, ...without } = line;
		const posted = await post(db, without);
		expect(posted.status).toBe(400);
		expect(await posted.json()).toEqual({ status: "failed", reason: "missing field: session" });
		expect(records()).toHaveLength(0);
	});
	it("lists only the named swarm's sessions, newest started first, at most 500", async () => {
		const { db } = memory();
		for (let minute = 0; minute < 501; minute++) {
			await post(db, { ...line, session: `s-${minute}`, started: new Date(Date.UTC(2026, 11, 7, 0, minute)).toISOString() });
		}
		await post(db, { ...line, session: "elsewhere", swarm: "another" });
		const listed = await (await get(db, "?swarm=swarm-next")).json<SessionLine[]>();
		expect(listed).toHaveLength(500);
		expect([listed[0].session, listed[499].session]).toEqual(["s-500", "s-1"]);
	});
	it("accepts est_hours, turns and cost_usd as null", async () => {
		const { db } = memory();
		const unknowns = { ...line, est_hours: null, turns: null, cost_usd: null };
		expect((await post(db, unknowns)).status).toBe(201);
		expect(await (await get(db, "?swarm=swarm-next")).json()).toEqual([unknowns]);
	});
	it("keeps a line with model and denials null, which comes back with nulls", async () => {
		const { db } = memory();
		const codex = { ...line, harness: "codex", model: null, denials: null };
		expect((await post(db, codex)).status).toBe(201);
		expect(await (await get(db, "?swarm=swarm-next")).json()).toEqual([codex]);
	});
	it("refuses a body that is not JSON", async () => {
		const { db } = memory();
		expect((await post(db, "not json")).status).toBe(400);
	});
	it("refuses a list that names no swarm", async () => {
		expect((await get(memory().db, "")).status).toBe(400);
	});
});

describe("parseLine", () => {
	it.each(["session", "swarm", "row", "status"])("refuses a line with no %s, or an empty one", (name) => {
		const without: Record<string, unknown> = { ...line };
		delete without[name];
		expect(parseLine(without)).toEqual({ reason: `missing field: ${name}` });
		expect(parseLine({ ...line, [name]: "" })).toEqual({ reason: `field ${name} is empty` });
	});
	it("refuses a field of the wrong type", () => {
		expect(parseLine({ ...line, repo: 1 })).toEqual({ reason: "field repo must be text" });
		expect(parseLine({ ...line, seconds: "620" })).toEqual({ reason: "field seconds must be number" });
		expect(parseLine({ ...line, seconds: null })).toEqual({ reason: "field seconds must be number" });
		expect(parseLine({ ...line, denials: 1.5 })).toEqual({ reason: "field denials must be integer or null" });
		expect(parseLine({ ...line, turns: 1.5 })).toEqual({ reason: "field turns must be integer or null" });
		expect(parseLine({ ...line, est_hours: "2" })).toEqual({ reason: "field est_hours must be number or null" });
	});
	it("refuses a field the ledger line does not have", () => {
		expect(parseLine({ ...line, received_at: "2026-12-07T13:00:00Z" })).toEqual({ reason: "unknown field: received_at" });
	});
	it("refuses what is not an object", () => {
		for (const body of [undefined, null, [line], "line"]) expect(parseLine(body)).toEqual({ reason: "the body is not a JSON object" });
	});
});

describe("lineOf", () => {
	it("leaves out what the lab added", () => {
		expect(lineOf({ ...line, received_at: "2026-12-07T14:00:00Z" })).toEqual(line);
	});
});
