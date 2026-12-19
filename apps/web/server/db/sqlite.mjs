// SQLite adapter (desktop default). Wraps node:sqlite's synchronous API
// behind the same async interface as the Postgres adapter, so repository
// code in db/index.mjs is shared. SQL is written once with ? placeholders.
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = dirname(fileURLToPath(import.meta.url));

const USERS_DDL = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    approval_status TEXT NOT NULL DEFAULT 'approved',
    approved_at TEXT,
    approved_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_login_at TEXT
  )`;

const SESSIONS_DDL = `
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT ''
  )`;

const SETTINGS_DDL = `
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`;

function patientsDdl(table) {
  return `
    CREATE TABLE ${table} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL DEFAULT 0,
      record_no TEXT NOT NULL,
      name TEXT NOT NULL,
      gender TEXT NOT NULL DEFAULT '',
      birth_date TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(owner_id, record_no)
    )`;
}

function chartsDdl(table) {
  return `
    CREATE TABLE ${table} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL DEFAULT 0,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      chart_date TEXT NOT NULL,
      data_json TEXT NOT NULL,
      bone_loss_percent REAL,
      smoking TEXT NOT NULL DEFAULT '',
      systemic TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`;
}

export function createSqliteAdapter({ dataDir = '' } = {}) {
  const dir = dataDir ? resolve(dataDir) : resolve(__dirname, '../../data');
  const dbPath = resolve(dir, 'perio.db');
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');

  function columns(table) {
    return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  }
  function tableExists(table) {
    return Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    );
  }

  function migrateLegacyCharts() {
    if (!tableExists('charts')) return;
    const cols = columns('charts');
    if (cols.includes('patient_id') || !cols.includes('patient_name')) return;
    // Pre-patient-table schema: charts carried patient_name directly.
    db.exec('ALTER TABLE charts RENAME TO charts_legacy');
    db.exec(chartsDdl('charts'));
    const rows = db
      .prepare('SELECT id, patient_name, chart_date, data_json, updated_at FROM charts_legacy ORDER BY id ASC')
      .all();
    const byName = new Map();
    let seq = 1;
    for (const row of rows) {
      const name = String(row.patient_name || '未命名患者').trim() || '未命名患者';
      let patientId = byName.get(name);
      const ts = row.updated_at || new Date().toISOString().slice(0, 19).replace('T', ' ');
      if (!patientId) {
        const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        const res = db
          .prepare(
            `INSERT INTO patients (owner_id, record_no, name, gender, birth_date, created_at, updated_at)
             VALUES (0, ?, ?, '', '', ?, ?)`
          )
          .run(`P${datePart}-${String(seq++).padStart(3, '0')}`, name, ts, ts);
        patientId = Number(res.lastInsertRowid);
        byName.set(name, patientId);
      }
      db.prepare(
        `INSERT INTO charts (owner_id, patient_id, chart_date, data_json, created_at, updated_at)
         VALUES (0, ?, ?, ?, ?, ?)`
      ).run(patientId, row.chart_date || new Date().toISOString().slice(0, 10), row.data_json, ts, ts);
    }
    db.exec('DROP TABLE charts_legacy');
  }

  function migratePatientsOwner() {
    if (!tableExists('patients')) return;
    const cols = columns('patients');
    const sqlRow = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'patients'")
      .get();
    const legacyUnique = /record_no\s+TEXT\s+UNIQUE/i.test(sqlRow?.sql || '');
    if (cols.includes('owner_id') && !legacyUnique) return;
    // Rebuild: add owner_id (existing rows belong to local user 0) and
    // scope record_no uniqueness per owner for multi-user mode.
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec('BEGIN');
      db.exec(patientsDdl('patients_new'));
      const ownerExpr = cols.includes('owner_id') ? 'owner_id' : '0';
      db.exec(
        `INSERT INTO patients_new (id, owner_id, record_no, name, gender, birth_date, created_at, updated_at)
         SELECT id, ${ownerExpr}, record_no, name, gender, birth_date, created_at, updated_at FROM patients`
      );
      db.exec('DROP TABLE patients');
      db.exec('ALTER TABLE patients_new RENAME TO patients');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }

  async function init() {
    db.exec(USERS_DDL);
    db.exec(SESSIONS_DDL);
    db.exec(SETTINGS_DDL);
    if (!tableExists('patients')) db.exec(patientsDdl('patients'));
    migratePatientsOwner();
    migrateLegacyCharts();
    if (!tableExists('charts')) db.exec(chartsDdl('charts'));
    const chartCols = columns('charts');
    if (!chartCols.includes('bone_loss_percent')) {
      db.exec('ALTER TABLE charts ADD COLUMN bone_loss_percent REAL');
    }
    if (!chartCols.includes('smoking')) {
      db.exec("ALTER TABLE charts ADD COLUMN smoking TEXT NOT NULL DEFAULT ''");
    }
    if (!chartCols.includes('systemic')) {
      db.exec("ALTER TABLE charts ADD COLUMN systemic TEXT NOT NULL DEFAULT ''");
    }
    if (!chartCols.includes('owner_id')) {
      db.exec('ALTER TABLE charts ADD COLUMN owner_id INTEGER NOT NULL DEFAULT 0');
      db.exec(
        'UPDATE charts SET owner_id = COALESCE((SELECT owner_id FROM patients WHERE patients.id = charts.patient_id), 0)'
      );
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_patients_owner ON patients(owner_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_charts_owner_patient ON charts(owner_id, patient_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)');
  }

  const convert = (params) =>
    params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p === undefined ? null : p));

  return {
    driver: 'sqlite',
    nowExpr: "datetime('now')",
    likeOp: 'LIKE',
    jsonParam: '?',
    init,
    async query(sql, params = []) {
      return db.prepare(sql).all(...convert(params));
    },
    async one(sql, params = []) {
      return db.prepare(sql).get(...convert(params)) ?? null;
    },
    async run(sql, params = []) {
      const res = db.prepare(sql).run(...convert(params));
      return { changes: Number(res.changes), lastId: Number(res.lastInsertRowid) };
    },
    async close() {
      db.close();
    },
  };
}
