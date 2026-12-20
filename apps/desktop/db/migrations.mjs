// SQLite schema migrations via PRAGMA user_version. Each migration runs in
// its own transaction; before upgrading an existing database the caller
// copies it to a .bak file (see sqlite.mjs).
//
// Table shape mirrors the cloud schema (UUID text PKs, soft delete,
// version) plus local-only sync columns (dirty / server_seq) so a future
// sync engine needs no schema change.

export const MIGRATIONS = [
  {
    version: 1,
    up(db) {
      db.exec(`
        CREATE TABLE patients (
          id TEXT PRIMARY KEY,
          owner_id TEXT,
          record_no TEXT NOT NULL,
          name TEXT NOT NULL,
          gender TEXT NOT NULL DEFAULT '',
          birth_date TEXT NOT NULL DEFAULT '',
          version INTEGER NOT NULL DEFAULT 1,
          server_seq INTEGER,
          dirty INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT
        );
        CREATE UNIQUE INDEX uq_patients_record_no
          ON patients(record_no) WHERE deleted_at IS NULL;
        CREATE TABLE charts (
          id TEXT PRIMARY KEY,
          owner_id TEXT,
          patient_id TEXT NOT NULL REFERENCES patients(id),
          chart_date TEXT NOT NULL,
          data_json TEXT NOT NULL DEFAULT '{}',
          bone_loss_percent REAL,
          smoking TEXT NOT NULL DEFAULT '',
          systemic TEXT NOT NULL DEFAULT '',
          version INTEGER NOT NULL DEFAULT 1,
          server_seq INTEGER,
          dirty INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT
        );
        CREATE INDEX ix_charts_patient ON charts(patient_id);
        CREATE TABLE sync_meta (
          key TEXT PRIMARY KEY,
          value TEXT
        );
      `);
    },
  },
  {
    version: 2,
    up(db) {
      db.exec(`
        CREATE TABLE local_audit_events (
          id TEXT PRIMARY KEY,
          occurred_at TEXT NOT NULL,
          actor_name TEXT NOT NULL DEFAULT 'local',
          patient_id TEXT,
          chart_id TEXT,
          entity_type TEXT NOT NULL,
          entity_id TEXT,
          action TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          changes_json TEXT NOT NULL DEFAULT '[]',
          metadata_json TEXT NOT NULL DEFAULT '{}',
          base_version INTEGER,
          new_version INTEGER,
          snapshot_id TEXT
        );
        CREATE INDEX ix_local_audit_patient ON local_audit_events(patient_id, occurred_at);
        CREATE INDEX ix_local_audit_chart ON local_audit_events(chart_id, occurred_at);
        CREATE TABLE local_chart_snapshots (
          id TEXT PRIMARY KEY,
          patient_id TEXT NOT NULL,
          chart_id TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          reason TEXT NOT NULL,
          state_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE INDEX ix_local_snapshots_chart ON local_chart_snapshots(chart_id, created_at);
        CREATE TABLE local_edit_audit_buffer (
          chart_id TEXT PRIMARY KEY,
          patient_id TEXT NOT NULL,
          base_version INTEGER,
          base_state_json TEXT NOT NULL DEFAULT '{}',
          latest_state_json TEXT NOT NULL DEFAULT '{}',
          latest_version INTEGER,
          source TEXT NOT NULL DEFAULT '',
          first_saved_at TEXT NOT NULL,
          last_saved_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    // Single local account for the desktop login. The CHECK(id = 1)
    // singleton makes a second account impossible at the schema level.
    // Existing business data is untouched: registering just adds this row.
    version: 3,
    up(db) {
      db.exec(`
        CREATE TABLE local_user (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          username TEXT NOT NULL,
          password_salt TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    },
  },
];

export const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export function currentVersion(db) {
  return Number(db.prepare('PRAGMA user_version').get().user_version || 0);
}

export function runMigrations(db) {
  let version = currentVersion(db);
  for (const migration of MIGRATIONS) {
    if (migration.version <= version) continue;
    db.exec('BEGIN');
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    version = migration.version;
  }
  return version;
}
