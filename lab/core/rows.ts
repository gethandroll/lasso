/**
 * The record of every row, in SQL (`migrations/`): one row's entry as the core's
 * `RowRecord`, and the reads a lab's routes serve from it.
 */
import type { Spend } from "./caps.ts";
import type { Entry, RowRecord } from "./host.ts";
import type { Row } from "./row.ts";
import type { Sql } from "./sql.ts";

/**
 * The provider that serves a `subscription` row, `pi-claude-bridge`'s, by which
 * the record names its model: `claude-bridge/<model>`, as the runner's session
 * lines do.
 */
export const PLAN_PROVIDER = "claude-bridge";

/** The model the record names for a row: a row on a Claude plan's by the plan's provider, any other's as the row asked. */
export const recordedModel = (row: Row) =>
	row.credentials === "subscription" ? `${PLAN_PROVIDER}/${row.model.slice(row.model.indexOf("/") + 1)}` : row.model;

/**
 * What rows on the API credit have spent and hold. A `subscription` row is paid
 * by a Claude plan: its cost is a list-price equivalent and counts toward no cap.
 */
const SPEND = `SELECT
	COALESCE(SUM(cost_usd), 0) AS spentUsd,
	COALESCE(SUM(CASE status WHEN 'running' THEN MAX(budget_usd, cost_usd) ELSE cost_usd END), 0) AS committedUsd,
	COUNT(*) AS rows
FROM rows WHERE credentials = 'gateway'`;

/** What the gateway rows started in `month` (`2026-12`) have spent and hold. */
export async function monthSpend(sql: Sql, month: string): Promise<Spend> {
	return (await sql.all<Spend>(`${SPEND} AND started_at LIKE ?`, `${month}-%`))[0]!;
}

async function waveSpend(sql: Sql, wave: string): Promise<Spend> {
	return (await sql.all<Spend>(`${SPEND} AND wave = ?`, wave))[0]!;
}

/** Row `id`'s entry in the record. */
export function sqlRecord(sql: Sql, id: string): RowRecord {
	return {
		read: async () => (await sql.all<Entry>("SELECT status, reason FROM rows WHERE id = ?", id))[0],
		open: async (row, startedAt) => {
			await sql.run(
				"INSERT INTO rows (id, wave, role, repository, branch, base, model, credentials, status, budget_usd, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?)",
				id, row.wave, row.role ?? null, row.repository, row.branch, row.base, recordedModel(row), row.credentials, row.budgetUsd, startedAt,
			);
		},
		close: async (result, endedAt) => {
			await sql.run(
				"UPDATE rows SET status = ?, reason = ?, cost_usd = ?, denials = ?, head = ?, report = ?, ended_at = ? WHERE id = ?",
				result.status, result.reason ?? null, result.costUsd, result.denials, result.head ?? null,
				result.report === undefined ? null : JSON.stringify(result.report), endedAt, id,
			);
		},
		spend: (of) => ("month" in of ? monthSpend(sql, of.month) : waveSpend(sql, of.wave)),
	};
}

/** The rows of a wave, or of a month (`2026-12`), newest first, without their reports. */
export async function listRows(sql: Sql, wave: string | null, month: string): Promise<unknown[]> {
	const columns = "id, wave, role, repository, branch, model, credentials, status, reason, budget_usd, cost_usd, denials, head, started_at, ended_at";
	return wave
		? sql.all(`SELECT ${columns} FROM rows WHERE wave = ? ORDER BY started_at DESC LIMIT 500`, wave)
		: sql.all(`SELECT ${columns} FROM rows WHERE started_at LIKE ? ORDER BY started_at DESC LIMIT 500`, `${month}-%`);
}
