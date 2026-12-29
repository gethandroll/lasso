-- One record per row session, from every harness: the swarm runner's ledger
-- line as it was sent. These are not counted toward the caps; rows are.
CREATE TABLE sessions (
	session TEXT PRIMARY KEY,
	repo TEXT NOT NULL,
	swarm TEXT NOT NULL,
	"row" TEXT NOT NULL,
	role TEXT NOT NULL,
	model TEXT,
	harness TEXT NOT NULL,
	runs_in TEXT NOT NULL,
	est_hours REAL,
	seconds REAL NOT NULL,
	turns INTEGER,
	cost_usd REAL,
	denials INTEGER,
	status TEXT NOT NULL,
	started TEXT NOT NULL,
	-- UTC, ISO 8601, set by the lab
	received_at TEXT NOT NULL
);
CREATE INDEX sessions_swarm ON sessions (swarm);
