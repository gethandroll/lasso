/**
 * What the lab's SQL (`rows.ts`, `sessions.ts`) asks of a database, which D1 on
 * Cloudflare and `node:sqlite` on a machine of your own both fit. Queries use `?`
 * placeholders and the tables of `migrations/`.
 */
export interface Sql {
	/** The rows a query gives. */
	all<Found = Record<string, unknown>>(query: string, ...values: SqlValue[]): Promise<Found[]>;
	/** Run a statement, and say how many rows it changed. */
	run(query: string, ...values: SqlValue[]): Promise<number>;
}

export type SqlValue = string | number | null;
