/**
 * The lab's HTTP API, the same on every adapter: which request gets which
 * answer. An adapter takes the request in, over whatever server it has, and says
 * what it serves it with (`Served`).
 *
 * `POST /rows/<id>` starts a row, `GET /rows/<id>` reads where it is, and
 * `GET /rows/<id>/transcript` what it has done. `POST /rows/<id>/stop` ends a
 * row its runner stopped waiting for, with the `reason` its body gives.
 * `GET /rows?wave=` or `?month=` lists rows from the record, and `GET /spend` is the month against its cap.
 * `POST /records` keeps one session's ledger line, and `GET /sessions?swarm=`
 * lists a swarm's.
 */
import { monthOf } from "./caps.ts";
import type { Row } from "./row.ts";
import { listRows, monthSpend, sqlRecord } from "./rows.ts";
import { keepSession, listSessions } from "./sessions.ts";
import type { Sql } from "./sql.ts";
import { startRow } from "./start.ts";

/** What an adapter serves the API with. */
export interface Served {
	/** What every request must present. */
	readonly token: string;
	/** The record of rows and sessions. */
	readonly sql: Sql;
	/** The cap on what a month's rows may spend together, in US dollars. */
	readonly monthCapUsd: number;
	/** The names the row's sandbox sets for its commands, which its `env` may not set. */
	sandboxEnv(id: string, row: Row): Readonly<Record<string, string>>;
	/** Why this adapter cannot serve the row (`error_adapter: …`, `error_model: …`), or undefined when it can. */
	unservable(row: Row): string | undefined;
	/** What row `<id>` waits for before it may start (`Door.full`). Left out where there is no such limit. */
	full?(id: string, row: Row): string | undefined;
	/** The run of row `<id>`, wherever the adapter holds it. Reading a row nothing started says so. */
	run(id: string): {
		start(row: Row): Promise<void>;
		result(): Promise<unknown>;
		transcript(): Promise<unknown>;
		/** End the row `failed`, `error_stopped: <reason>`, unless it has ended, and answer where it is. */
		stop(reason: string): Promise<unknown>;
	};
}

/** The answer to one request of the API. */
export async function answer(request: Request, served: Served): Promise<Response> {
	if (request.headers.get("Authorization") !== `Bearer ${served.token}`) return new Response("Unauthorized", { status: 401 });
	const { pathname, searchParams } = new URL(request.url);
	const { sql, monthCapUsd } = served;
	try {
		if (request.method === "GET" && pathname === "/spend") {
			const month = monthOf(new Date());
			return Response.json({ month, capUsd: monthCapUsd, ...(await monthSpend(sql, month)) });
		}
		if (request.method === "GET" && pathname === "/rows") {
			return Response.json(await listRows(sql, searchParams.get("wave"), searchParams.get("month") ?? monthOf(new Date())));
		}
		if (request.method === "POST" && pathname === "/records") return await keepSession(sql, await request.json().catch(() => undefined));
		if (request.method === "GET" && pathname === "/sessions") return await listSessions(sql, searchParams.get("swarm"));
		const [, id, part] = pathname.match(/^\/rows\/([\w.-]{1,120})(\/transcript|\/stop)?$/) ?? [];
		if (!id || (part === "/stop" && request.method !== "POST") || (part === "/transcript" && request.method !== "GET")) {
			return new Response("Not found", { status: 404 });
		}
		if (part === "/stop") {
			const { reason } = ((await request.json().catch(() => ({}))) ?? {}) as { reason?: unknown };
			return Response.json(await served.run(id).stop(typeof reason === "string" && reason ? reason : "its runner stopped it"));
		}
		if (request.method === "POST") {
			const row = (await request.json()) as Row;
			const { code, body } = await startRow(row, {
				record: sqlRecord(sql, id),
				monthCapUsd,
				// Asked for only once the row is known to be one this adapter serves.
				get sandboxEnv() {
					return served.sandboxEnv(id, row);
				},
				unservable: served.unservable,
				full: () => served.full?.(id, row),
				begin: (row) => served.run(id).start(row),
			});
			return Response.json(body, { status: code });
		}
		return Response.json(await (part === "/transcript" ? served.run(id).transcript() : served.run(id).result()));
	} catch (error) {
		return Response.json({ status: "failed", reason: String(error) }, { status: 500 });
	}
}
