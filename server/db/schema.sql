PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS junctions (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  config            TEXT NOT NULL,
  mode              TEXT NOT NULL,
  phase             TEXT NOT NULL,
  active_axis       TEXT,
  desired_state     TEXT NOT NULL,
  actual_state      TEXT NOT NULL,
  controller_status TEXT NOT NULL,
  phase_ends_at     INTEGER,
  manual_override   TEXT,
  version           INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS vehicles (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  junction_id  TEXT NOT NULL,
  vehicle_id   TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  direction    TEXT NOT NULL,
  sequence_no  INTEGER NOT NULL,
  status       TEXT NOT NULL,          -- WAITING | CLEARED
  arrived_at   INTEGER NOT NULL,
  cleared_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_veh_waiting ON vehicles(junction_id, status);

CREATE TABLE IF NOT EXISTS events (
  event_id     TEXT PRIMARY KEY,
  junction_id  TEXT NOT NULL,
  vehicle_id   TEXT NOT NULL,
  vehicle_type TEXT NOT NULL,
  direction    TEXT NOT NULL,
  type         TEXT NOT NULL,
  sequence_no  INTEGER NOT NULL,
  event_ts     INTEGER NOT NULL,
  received_at  INTEGER NOT NULL,
  outcome      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_vehicle ON events(vehicle_id, sequence_no);

CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  junction_id TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  type        TEXT NOT NULL,
  direction   TEXT,
  mode        TEXT,
  phase       TEXT,
  message     TEXT NOT NULL,
  data        TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_lookup ON audit_log(junction_id, id DESC);

CREATE TABLE IF NOT EXISTS controller_commands (
  id            TEXT PRIMARY KEY,
  junction_id   TEXT NOT NULL,
  desired_state TEXT NOT NULL,
  status        TEXT NOT NULL,         -- PENDING | ACKED | NACKED | OFFLINE | TIMEOUT
  issued_at     INTEGER NOT NULL,
  deadline_at   INTEGER NOT NULL,
  ack_at        INTEGER,               -- delayed-ACK scheduling
  resolved_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_cmd_junction ON controller_commands(junction_id, status);