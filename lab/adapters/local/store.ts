/**
 * The local lab's one SQLite file, `<home>/lab.sqlite`: the record of rows and of
 * sessions (`lab/migrations/`), each row's key-value store and each row's Pi
 * storage. One host holds it at a time.
 *
 * Everything goes through one connection. Two connections in one process would
 * deadlock: Pi holds a transaction across awaits, and a second connection waiting
 * for its lock would block the thread that has to commit it. A write of the
 * lab's made while Pi's transaction is open commits with it.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { NodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { Kv } from "../../core/host.ts";
import type { Sql, SqlValue } from "../../core/sql.ts";

const MIGRATIONS = join(fileURLToPath(import.meta.url), "../../../migrations");

/** The connection as Pi sees it. A row's storage closing must not close it for the others. */
class Shared extends NodeSqliteDatabase {
	override close(): Promise<void> {
		return Promise.resolve();
	}
}

/**
 * Hold `home` for this process, or throw. The lock is the operating system's, on
 * `lock.db`, so a dead process holds nothing; `lock` names the process that does.
 */
function lock(home: string): () => void {
	const held = new DatabaseSync(join(home, "lock.db"));
	const named = join(home, "lock");
	try {
		held.exec("BEGIN EXCLUSIVE");
	} catch {
		held.close();
		throw new Error(`another lab host (process ${readFileSync(named, "utf8")}) holds ${home}: one host per store`);
	}
	writeFileSync(named, String(process.pid));
	return () => {
		rmSync(named, { force: true });
		held.close();
	};
}

function migrate(db: DatabaseSync) {
	const files = readdirSync(MIGRATIONS).filter((file) => file.endsWith(".sql")).sort();
	const applied = Number(db.prepare("PRAGMA user_version").get()!.user_version);
	for (const [index, file] of files.entries()) {
		if (index < applied) continue;
		db.exec(`BEGIN; ${readFileSync(join(MIGRATIONS, file), "utf8")}\n; PRAGMA user_version = ${index + 1}; COMMIT`);
	}
	db.exec("CREATE TABLE IF NOT EXISTS kv (row_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (row_id, key))");
}

/** The connection as the core's SQL. */
const asSql = (db: DatabaseSync): Sql => ({
	all: async <Found>(query: string, ...values: SqlValue[]) => db.prepare(query).all(...values) as Found[],
	run: async (query, ...values) => Number(db.prepare(query).run(...values).changes),
});

export type Store = ReturnType<typeof openStore>;

export function openStore(home: string) {
	// It holds transcripts, so it is the user's alone.
	mkdirSync(home, { recursive: true, mode: 0o700 });
	const unlock = lock(home);
	const db = new DatabaseSync(join(home, "lab.sqlite"), { timeout: 5000 });
	db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
	migrate(db);
	const shared = new Shared(db);
	return {
		sql: asSql(db),
		/** The ids of the rows the record shows `running`. */
		running: () => db.prepare("SELECT id FROM rows WHERE status = 'running' ORDER BY started_at").all().map((row) => String(row.id)),
		/** The same rows, each with when it started. */
		runningSince: () =>
			db.prepare("SELECT id, started_at FROM rows WHERE status = 'running' ORDER BY started_at").all()
				.map((row) => ({ row: String(row.id), since: Date.parse(String(row.started_at)) })),
		kv: (id: string): Kv => ({
			get: <T>(key: string) => {
				const found = db.prepare("SELECT value FROM kv WHERE row_id = ? AND key = ?").get(id, key);
				return found && (JSON.parse(String(found.value)) as T);
			},
			put: (key, value) => void db.prepare("INSERT OR REPLACE INTO kv VALUES (?, ?, ?)").run(id, key, JSON.stringify(value)),
			delete: (key) => Number(db.prepare("DELETE FROM kv WHERE row_id = ? AND key = ?").run(id, key).changes) > 0,
		}),
		/** Row `id`'s Pi storage, in tables of its own. Hex, because SQLite's names ignore case and take no `-` or `.`. */
		piStorage: (id: string) => SqliteStorage.open(shared, { prefix: `pi_${Buffer.from(id).toString("hex")}_` }),
		close: () => {
			db.close();
			unlock();
		},
	};
}
