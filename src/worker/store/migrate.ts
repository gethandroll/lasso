/**
 * The schema, as numbered steps. Step n is `STEPS[n - 1]`; each runs once, and the step reached is kept in `schema`.
 * Add a step at the end; never edit or remove one that has shipped.
 */
const STEPS: string[] = [
  `CREATE TABLE plan (key TEXT PRIMARY KEY, stage TEXT NOT NULL, moved TEXT NOT NULL, record TEXT NOT NULL);
   CREATE TABLE unit (key TEXT PRIMARY KEY, plan TEXT NOT NULL, state TEXT NOT NULL, record TEXT NOT NULL);
   CREATE INDEX unit_plan ON unit (plan);
   CREATE TABLE ask (key TEXT PRIMARY KEY, plan TEXT NOT NULL, status TEXT NOT NULL, asked TEXT NOT NULL, record TEXT NOT NULL);
   CREATE INDEX ask_plan ON ask (plan);
   CREATE INDEX ask_status ON ask (status);`,
  `CREATE TABLE push_subscriptions (endpoint TEXT PRIMARY KEY, record TEXT NOT NULL);`,
  `CREATE TABLE dispatch (id TEXT PRIMARY KEY, plan TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, record TEXT NOT NULL);
   CREATE INDEX dispatch_plan ON dispatch (plan);
   CREATE INDEX dispatch_status ON dispatch (status);`,
  `CREATE TABLE rule (key TEXT PRIMARY KEY, repo TEXT NOT NULL, ask TEXT NOT NULL, record TEXT NOT NULL);
   CREATE INDEX rule_repo ON rule (repo);`,
];

/** Runs every step the storage has not reached yet. */
export function migrate(sql: SqlStorage): void {
  sql.exec('CREATE TABLE IF NOT EXISTS schema (step INTEGER NOT NULL)');
  const reached = sql.exec<{ step: number | null }>('SELECT max(step) AS step FROM schema').one().step ?? 0;
  for (let step = reached + 1; step <= STEPS.length; step++) {
    sql.exec(STEPS[step - 1]!);
    sql.exec('INSERT INTO schema (step) VALUES (?)', step);
  }
}
