import { SqliteStore } from './sqlite';
import type { Store } from './types';

/** The store the object keeps, in its SQLite. */
export function makeStore(sql: SqlStorage): Store {
  return new SqliteStore(sql);
}
