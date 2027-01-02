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
  {
    // Multi-user desktop: local_user becomes a real user table (username
    // unique, password optional — NULL salt/hash means "no password,
    // click to log in"). Business rows gain per-user ownership via the
    // existing owner_id columns (stored as the user id as text); audit
    // tables gain owner_id too. Existing data is assigned to the single
    // pre-existing user (id 1) when there is one; with no user yet it
    // stays ownerless and the first created user claims it (auth/store).
    version: 4,
    up(db) {
      db.exec(`
        CREATE TABLE local_user_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT NOT NULL,
          password_salt TEXT,
          password_hash TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_login_at TEXT
        );
        INSERT INTO local_user_new (id, username, password_salt, password_hash, created_at, updated_at)
          SELECT id, username, password_salt, password_hash, created_at, updated_at FROM local_user;
        DROP TABLE local_user;
        ALTER TABLE local_user_new RENAME TO local_user;
        CREATE UNIQUE INDEX uq_local_user_username ON local_user(username COLLATE NOCASE);
        ALTER TABLE local_audit_events ADD COLUMN owner_id TEXT;
        ALTER TABLE local_chart_snapshots ADD COLUMN owner_id TEXT;
        ALTER TABLE local_edit_audit_buffer ADD COLUMN owner_id TEXT;
        DROP INDEX IF EXISTS uq_patients_record_no;
        CREATE UNIQUE INDEX uq_patients_owner_record_no
          ON patients(owner_id, record_no) WHERE deleted_at IS NULL;
      `);
      const existing = db.prepare('SELECT id FROM local_user ORDER BY id LIMIT 1').get();
      if (existing) {
        const owner = String(existing.id);
        for (const table of [
          'patients',
          'charts',
          'local_audit_events',
          'local_chart_snapshots',
          'local_edit_audit_buffer',
        ]) {
          db.prepare(`UPDATE ${table} SET owner_id = ? WHERE owner_id IS NULL`).run(owner);
        }
      }
    },
  },
  {
    // Per-chart visible entry items (JSON array subset of
    // pd/gm/bop/pi/mob/furc); NULL means all items.
    version: 5,
    up(db) {
      db.exec('ALTER TABLE charts ADD COLUMN visible_items_json TEXT');
    },
  },
  {
    // Patient phone (hospital queue plugin prefill); '' = unrecorded.
    version: 6,
    up(db) {
      db.exec("ALTER TABLE patients ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    // Patient ID card number; '' = unrecorded. Birth date / gender are
    // derived in the form when it is entered.
    version: 7,
    up(db) {
      db.exec("ALTER TABLE patients ADD COLUMN id_card TEXT NOT NULL DEFAULT ''");
    },
  },
  {
    // Desktop sync Phase 4: field-level dirty tracking on business tables
    // plus binding / secret / outbox / conflict / local_user_settings tables.
    // Note: local `version` remains the local optimistic-lock counter;
    // `base_version` records the last known server version for push.
    version: 8,
    up(db) {
      const addColumnIfMissing = (table, column, definition) => {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all();
        if (!cols.some((c) => c.name === column)) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        }
      };

      addColumnIfMissing('patients', 'dirty_fields', 'TEXT');
      addColumnIfMissing('patients', 'local_rev', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing('patients', 'base_version', 'INTEGER');

      addColumnIfMissing('charts', 'dirty_fields', 'TEXT');
      addColumnIfMissing('charts', 'local_rev', 'INTEGER NOT NULL DEFAULT 0');
      addColumnIfMissing('charts', 'base_version', 'INTEGER');
      addColumnIfMissing('charts', 'conflict_of_id', 'TEXT');

      db.exec(`
        CREATE TABLE IF NOT EXISTS sync_bindings (
          local_user_id TEXT PRIMARY KEY,
          server_origin TEXT,
          server_user_id TEXT,
          server_account_label TEXT,
          device_id TEXT,
          last_seq INTEGER NOT NULL DEFAULT 0,
          state TEXT NOT NULL DEFAULT 'unbound'
            CHECK (state IN ('unbound', 'preflight_pending', 'initializing', 'active', 'auth_expired', 'wiping')),
          binding_epoch INTEGER NOT NULL DEFAULT 0,
          last_sync_at TEXT,
          last_error TEXT,
          created_at TEXT,
          updated_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_bindings_server_account
          ON sync_bindings(server_origin, server_user_id)
          WHERE server_user_id IS NOT NULL;

        CREATE TABLE IF NOT EXISTS sync_secrets (
          local_user_id TEXT PRIMARY KEY,
          ciphertext BLOB NOT NULL,
          updated_at TEXT
        );

        CREATE TABLE IF NOT EXISTS sync_outbox (
          id TEXT PRIMARY KEY,
          mutation_id TEXT NOT NULL UNIQUE,
          owner_id TEXT NOT NULL,
          binding_epoch INTEGER NOT NULL,
          entity_type TEXT NOT NULL
            CHECK (entity_type IN ('patient', 'chart', 'app_setting')),
          entity_id TEXT NOT NULL,
          entity_key TEXT,
          op TEXT NOT NULL
            CHECK (op IN ('upsert', 'delete')),
          base_version INTEGER,
          patch_json TEXT,
          local_rev INTEGER NOT NULL DEFAULT 0,
          client_updated_at TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'in_flight', 'failed_retryable', 'blocked_auth', 'failed_permanent')),
          attempt_count INTEGER NOT NULL DEFAULT 0,
          next_retry_at TEXT,
          last_error_code TEXT,
          last_error_msg TEXT,
          created_at TEXT,
          updated_at TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_sync_outbox_owner_status_retry
          ON sync_outbox(owner_id, status, next_retry_at);
        CREATE INDEX IF NOT EXISTS ix_sync_outbox_owner_entity
          ON sync_outbox(owner_id, entity_type, entity_id);

        CREATE TABLE IF NOT EXISTS sync_conflicts (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          copy_entity_id TEXT,
          patient_id TEXT,
          winner TEXT,
          resolution TEXT,
          message TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          read_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_sync_conflicts_owner_copy
          ON sync_conflicts(owner_id, copy_entity_id)
          WHERE copy_entity_id IS NOT NULL;

        CREATE TABLE IF NOT EXISTS local_user_settings (
          owner_id TEXT NOT NULL,
          key TEXT NOT NULL,
          value_json TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          base_version INTEGER,
          server_seq INTEGER,
          dirty INTEGER NOT NULL DEFAULT 1,
          dirty_fields TEXT,
          local_rev INTEGER NOT NULL DEFAULT 0,
          deleted_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (owner_id, key)
        );
      `);
    },
  },
  {
    // Merged chart views persisted locally (plan v3): only the merge
    // definition is stored (ordered source_ids, display_date, strategy,
    // resolutions); derived measurements are recomputed by the web host
    // layer and `collapsed` stays local UI state. `conflict_of_id` marks
    // a non-active sync conflict copy: it never appears in lists, never
    // occupies its sources, and is never pushed. No UNIQUE constraint on
    // sources — same-source mutual exclusion is enforced in the store /
    // sync engine so offline collisions cannot wedge the sync queue.
    // sync_outbox is rebuilt to admit entity_type 'merged_view'.
    version: 9,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS merged_views (
          id TEXT PRIMARY KEY,
          owner_id TEXT,
          patient_id TEXT NOT NULL REFERENCES patients(id),
          source_ids_json TEXT NOT NULL DEFAULT '[]',
          display_date TEXT NOT NULL DEFAULT '',
          strategy TEXT NOT NULL DEFAULT 'worst'
            CHECK (strategy IN ('worst', 'latest', 'earliest')),
          resolutions_json TEXT NOT NULL DEFAULT '{}',
          conflict_of_id TEXT,
          version INTEGER NOT NULL DEFAULT 1,
          server_seq INTEGER,
          dirty INTEGER NOT NULL DEFAULT 1,
          dirty_fields TEXT,
          local_rev INTEGER NOT NULL DEFAULT 0,
          base_version INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_merged_views_owner_patient
          ON merged_views(owner_id, patient_id);

        CREATE TABLE sync_outbox_new (
          id TEXT PRIMARY KEY,
          mutation_id TEXT NOT NULL UNIQUE,
          owner_id TEXT NOT NULL,
          binding_epoch INTEGER NOT NULL,
          entity_type TEXT NOT NULL
            CHECK (entity_type IN ('patient', 'chart', 'app_setting', 'merged_view')),
          entity_id TEXT NOT NULL,
          entity_key TEXT,
          op TEXT NOT NULL
            CHECK (op IN ('upsert', 'delete')),
          base_version INTEGER,
          patch_json TEXT,
          local_rev INTEGER NOT NULL DEFAULT 0,
          client_updated_at TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'in_flight', 'failed_retryable', 'blocked_auth', 'failed_permanent')),
          attempt_count INTEGER NOT NULL DEFAULT 0,
          next_retry_at TEXT,
          last_error_code TEXT,
          last_error_msg TEXT,
          created_at TEXT,
          updated_at TEXT
        );
        INSERT INTO sync_outbox_new (
          id, mutation_id, owner_id, binding_epoch, entity_type, entity_id,
          entity_key, op, base_version, patch_json, local_rev,
          client_updated_at, status, attempt_count, next_retry_at,
          last_error_code, last_error_msg, created_at, updated_at
        )
        SELECT
          id, mutation_id, owner_id, binding_epoch, entity_type, entity_id,
          entity_key, op, base_version, patch_json, local_rev,
          client_updated_at, status, attempt_count, next_retry_at,
          last_error_code, last_error_msg, created_at, updated_at
        FROM sync_outbox;
        DROP TABLE sync_outbox;
        ALTER TABLE sync_outbox_new RENAME TO sync_outbox;
        CREATE INDEX IF NOT EXISTS ix_sync_outbox_owner_status_retry
          ON sync_outbox(owner_id, status, next_retry_at);
        CREATE INDEX IF NOT EXISTS ix_sync_outbox_owner_entity
          ON sync_outbox(owner_id, entity_type, entity_id);
      `);
    },
  },
  {
    // DSL extension packages (shared read-only archive metadata),
    // per-local-account enable/consent state, and append-only consent log.
    // Decision 5B: NO extension_tags column is added to `charts`.
    version: 10,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS dsl_extension_packages (
          extension_id TEXT PRIMARY KEY,
          version TEXT NOT NULL,
          previous_version TEXT,
          manifest_json TEXT NOT NULL,
          package_sha256 TEXT NOT NULL,
          previous_package_sha256 TEXT,
          trust_level TEXT NOT NULL CHECK (trust_level IN ('official', 'custom')),
          signing_key_id TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS user_dsl_extension_state (
          owner_id TEXT NOT NULL,
          extension_id TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 0,
          consented_at TEXT,
          consented_version TEXT,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (owner_id, extension_id)
        );
        CREATE TABLE IF NOT EXISTS dsl_extension_consents (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          extension_id TEXT NOT NULL,
          extension_version TEXT NOT NULL,
          package_sha256 TEXT NOT NULL,
          consent_version INTEGER NOT NULL DEFAULT 1,
          consent_text_sha256 TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ix_dsl_ext_consents_owner_ext
          ON dsl_extension_consents(owner_id, extension_id);
      `);
    },
  },
  {
    // Add smoking_cigs_per_day (INTEGER) and hba1c (REAL) to charts (Decision 2B).
    version: 11,
    up(db) {
      const cols = db.prepare('PRAGMA table_info(charts)').all();
      if (!cols.some((c) => c.name === 'smoking_cigs_per_day')) {
        db.exec('ALTER TABLE charts ADD COLUMN smoking_cigs_per_day INTEGER');
      }
      if (!cols.some((c) => c.name === 'hba1c')) {
        db.exec('ALTER TABLE charts ADD COLUMN hba1c REAL');
      }
    },
  },
  {
    // Encrypted per-user voice API secrets (safeStorage ciphertext only).
    version: 12,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS voice_secrets (
          local_user_id TEXT NOT NULL,
          key_name TEXT NOT NULL,
          ciphertext BLOB NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (local_user_id, key_name)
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
