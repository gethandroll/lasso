/**
 * What the Worker serves the core's routes with: its token and cap, D1, the
 * container's environment, which rows it can serve, and each row's `Lab` object.
 */
import { gatewayRefusal } from "../../core/gateway.ts";
import { unservableWithHelper } from "../../core/helper.ts";
import type { Served } from "../../core/routes.ts";
import type { Row } from "../../core/row.ts";
import type { Sql } from "../../core/sql.ts";
import { TOOL_ENV } from "./container.ts";

/** D1 as the core's SQL. */
export const d1Sql = (db: D1Database): Sql => ({
	all: async <Found>(query: string, ...values: unknown[]) => (await db.prepare(query).bind(...values).all<Found>()).results,
	run: async (query, ...values) => (await db.prepare(query).bind(...values).run()).meta.changes,
});

/** A row's `Lab` object is only called for a row the routes start or read. */
export function cloudflare(env: Pick<Env, "DB" | "LAB_TOKEN" | "MONTHLY_CAP_USD">, lab: Served["run"]): Served {
	return {
		token: env.LAB_TOKEN,
		sql: d1Sql(env.DB),
		monthCapUsd: Number(env.MONTHLY_CAP_USD),
		sandboxEnv: () => TOOL_ENV,
		unservable,
		run: lab,
	};
}

/**
 * Why a Worker cannot serve this row, or undefined when it can: the lab on
 * Cloudflare runs rows on the API credit through the gateway, in a container.
 * A row that asks for anything else is answered 400, never run another way.
 * A row whose tools name `helper` needs the helper's model served too.
 */
export function unservable(row: Row): string | undefined {
	return unservableWithHelper(row, workerRefusal);
}

function workerRefusal(row: Row): string | undefined {
	if (row.credentials === "subscription") {
		return `error_adapter: credentials "subscription" is a Claude plan through Claude Code on a machine of your own, which a Cloudflare Worker cannot serve. Send the row to a local lab; it is not run on the API credit instead`;
	}
	if (row.sandbox === "host") {
		return `error_adapter: sandbox "host" runs on a machine of your own, which a Cloudflare Worker cannot serve. Send the row to a local lab; it is not run in a container instead`;
	}
	return gatewayRefusal(row);
}
