-- One record per row a lab has run. This is the store of record for rows:
-- their state, cost and report. Code still moves as git branches.
CREATE TABLE rows (
	id TEXT PRIMARY KEY,
	wave TEXT NOT NULL,
	role TEXT,
	repository TEXT NOT NULL,
	branch TEXT NOT NULL,
	base TEXT NOT NULL,
	model TEXT NOT NULL,
	-- running, done or failed
	status TEXT NOT NULL,
	reason TEXT,
	budget_usd REAL NOT NULL,
	cost_usd REAL NOT NULL DEFAULT 0,
	denials INTEGER NOT NULL DEFAULT 0,
	head TEXT,
	-- the row's report, as JSON
	report TEXT,
	-- UTC, ISO 8601. The month a row counts against is the month it started in.
	started_at TEXT NOT NULL,
	ended_at TEXT
);
CREATE INDEX rows_started ON rows (started_at);
CREATE INDEX rows_wave ON rows (wave);
