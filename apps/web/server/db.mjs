import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.PERIO_DATA_DIR
  ? resolve(process.env.PERIO_DATA_DIR)
  : resolve(__dirname, '../data');
const DB_PATH = resolve(DATA_DIR, 'perio.db');

mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON');

function generateRecordNo(idOrSeq) {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const seqPart = String(idOrSeq).padStart(3, '0');
  return `P${datePart}-${seqPart}`;
}

function initSchemaAndMigrate() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      record_no TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      gender TEXT NOT NULL DEFAULT '',
      birth_date TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  const chartsTable = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'charts'")
    .get();

  if (chartsTable) {
    const columns = db.prepare('PRAGMA table_info(charts)').all();
    const hasPatientId = columns.some((c) => c.name === 'patient_id');
    const hasPatientName = columns.some((c) => c.name === 'patient_name');

    if (!hasPatientId && hasPatientName) {
      db.exec('ALTER TABLE charts RENAME TO charts_legacy');
      db.exec(`
        CREATE TABLE charts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
          chart_date TEXT NOT NULL,
          data_json TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);

      const legacyRows = db
        .prepare('SELECT id, patient_name, chart_date, data_json, updated_at FROM charts_legacy ORDER BY id ASC')
        .all();

      const patientIdByName = new Map();
      const insertPatient = db.prepare(
        `INSERT INTO patients (record_no, name, gender, birth_date, created_at, updated_at)
         VALUES (?, ?, '', '', ?, ?)`
      );
      const insertChart = db.prepare(
        `INSERT INTO charts (patient_id, chart_date, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      );

      let seq = 1;
      for (const row of legacyRows) {
        const cleanName = String(row.patient_name || '未命名患者').trim() || '未命名患者';
        let patientId = patientIdByName.get(cleanName);
        if (!patientId) {
          const ts = row.updated_at || new Date().toISOString().slice(0, 19).replace('T', ' ');
          const res = insertPatient.run(generateRecordNo(seq++), cleanName, ts, ts);
          patientId = Number(res.lastInsertRowid);
          patientIdByName.set(cleanName, patientId);
        }
        const ts = row.updated_at || new Date().toISOString().slice(0, 19).replace('T', ' ');
        insertChart.run(patientId, row.chart_date || new Date().toISOString().slice(0, 10), row.data_json, ts, ts);
      }

      db.exec('DROP TABLE charts_legacy');
      return;
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS charts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      chart_date TEXT NOT NULL,
      data_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
}

initSchemaAndMigrate();

// PRA inputs are stored per exam (snapshot), never on the patient, so a
// later change cannot rewrite a historical PRA. Nullable: old exams
// simply have no values yet.
{
  const columns = db.prepare('PRAGMA table_info(charts)').all().map((c) => c.name);
  if (!columns.includes('bone_loss_percent')) {
    db.exec('ALTER TABLE charts ADD COLUMN bone_loss_percent REAL');
  }
  if (!columns.includes('smoking')) {
    db.exec("ALTER TABLE charts ADD COLUMN smoking TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.includes('systemic')) {
    db.exec("ALTER TABLE charts ADD COLUMN systemic TEXT NOT NULL DEFAULT ''");
  }
}

const SMOKING_VALUES = new Set(['', 'none', 'light', 'heavy']);
const SYSTEMIC_VALUES = new Set(['', 'none', 'present']);

function normalizePraInputs({ bone_loss_percent, smoking, systemic }, fallback) {
  let bone = fallback.bone_loss_percent;
  if (bone_loss_percent !== undefined) {
    if (bone_loss_percent === null || bone_loss_percent === '') bone = null;
    else {
      bone = Number(bone_loss_percent);
      if (!Number.isFinite(bone) || bone < 0 || bone > 100) {
        throw new Error('最大骨吸收百分比须在 0–100 之间');
      }
    }
  }
  const nextSmoking = smoking === undefined ? fallback.smoking : String(smoking);
  if (!SMOKING_VALUES.has(nextSmoking)) throw new Error('吸烟状态不合法');
  const nextSystemic = systemic === undefined ? fallback.systemic : String(systemic);
  if (!SYSTEMIC_VALUES.has(nextSystemic)) throw new Error('全身因素不合法');
  return { bone_loss_percent: bone, smoking: nextSmoking, systemic: nextSystemic };
}

const patientCountRow = db.prepare('SELECT COUNT(*) AS count FROM patients').get();
if (patientCountRow.count === 0) {
  const sampleData = {
    '18': {
      tooth_type: 'missing',
      mobility: null,
      probing_depth_buccal: [0, 0, 0],
      bleeding_buccal: [false, false, false],
      recession_buccal: [0, 0, 0],
      probing_depth_lingual: [0, 0, 0],
      bleeding_lingual: [false, false, false],
      recession_lingual: [0, 0, 0],
      furcation_buccal: [0],
      furcation_lingual: [0, 0],
      plaque: [false, false, false, false],
    },
    '17': {
      tooth_type: 'natural',
      mobility: 1,
      probing_depth_buccal: [5, 3, 5],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [5, 4, 5],
      bleeding_lingual: [true, true, true],
      recession_lingual: [1, 0, 1],
      furcation_buccal: [1],
      furcation_lingual: [1, 0],
      plaque: [true, false, true, true],
    },
    '16': {
      tooth_type: 'natural',
      mobility: 2,
      probing_depth_buccal: [7, 4, 6],
      bleeding_buccal: [true, true, true],
      recession_buccal: [2, 1, 2],
      probing_depth_lingual: [7, 5, 6],
      bleeding_lingual: [true, true, true],
      recession_lingual: [2, 1, 1],
      furcation_buccal: [2],
      furcation_lingual: [2, 1],
      plaque: [true, true, true, true],
    },
    '15': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [4, 3, 5],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [4, 3, 4],
      bleeding_lingual: [false, false, true],
      recession_lingual: [1, 0, 1],
      plaque: [true, false, true, false],
    },
    '14': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [4, 2, 4],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [4, 3, 4],
      bleeding_lingual: [true, false, false],
      recession_lingual: [0, 0, 1],
      plaque: [true, false, false, true],
    },
    '13': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [3, 2, 4],
      bleeding_buccal: [false, false, true],
      recession_buccal: [1, 1, 1],
      probing_depth_lingual: [3, 2, 3],
      bleeding_lingual: [false, false, false],
      recession_lingual: [0, 0, 0],
      plaque: [false, false, true, false],
    },
    '12': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [4, 3, 3],
      bleeding_buccal: [true, false, false],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [4, 3, 3],
      bleeding_lingual: [true, false, false],
      recession_lingual: [1, 0, 0],
      plaque: [true, false, false, true],
    },
    '11': {
      tooth_type: 'natural',
      mobility: 1,
      probing_depth_buccal: [4, 3, 4],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 1, 1],
      probing_depth_lingual: [4, 3, 4],
      bleeding_lingual: [true, true, false],
      recession_lingual: [1, 0, 1],
      plaque: [true, false, true, true],
    },
    '21': {
      tooth_type: 'natural',
      mobility: 1,
      probing_depth_buccal: [4, 3, 4],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 1, 1],
      probing_depth_lingual: [4, 3, 4],
      bleeding_lingual: [true, false, true],
      recession_lingual: [1, 0, 1],
      plaque: [true, false, true, true],
    },
    '22': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [3, 2, 4],
      bleeding_buccal: [false, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [3, 3, 4],
      bleeding_lingual: [false, false, true],
      recession_lingual: [0, 0, 1],
      plaque: [false, false, true, false],
    },
    '23': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [4, 2, 3],
      bleeding_buccal: [true, false, false],
      recession_buccal: [1, 1, 0],
      probing_depth_lingual: [3, 2, 3],
      bleeding_lingual: [false, false, false],
      recession_lingual: [0, 0, 0],
      plaque: [true, false, false, false],
    },
    '24': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [4, 3, 5],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [4, 3, 4],
      bleeding_lingual: [true, false, true],
      recession_lingual: [1, 0, 1],
      plaque: [true, false, true, true],
    },
    '25': {
      tooth_type: 'natural',
      mobility: 1,
      probing_depth_buccal: [5, 3, 5],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 1, 1],
      probing_depth_lingual: [5, 3, 5],
      bleeding_lingual: [true, false, true],
      recession_lingual: [1, 0, 1],
      plaque: [true, false, true, true],
    },
    '26': {
      tooth_type: 'natural',
      mobility: 2,
      probing_depth_buccal: [7, 4, 8],
      bleeding_buccal: [true, true, true],
      recession_buccal: [2, 1, 2],
      probing_depth_lingual: [6, 4, 7],
      bleeding_lingual: [true, true, true],
      recession_lingual: [1, 1, 2],
      furcation_buccal: [2],
      furcation_lingual: [1, 2],
      plaque: [true, true, true, true],
    },
    '27': {
      tooth_type: 'natural',
      mobility: 1,
      probing_depth_buccal: [5, 3, 5],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [5, 4, 4],
      bleeding_lingual: [true, true, false],
      recession_lingual: [1, 0, 1],
      furcation_buccal: [1],
      furcation_lingual: [1, 0],
      plaque: [true, false, true, true],
    },
    '28': {
      tooth_type: 'missing',
      mobility: null,
      probing_depth_buccal: [0, 0, 0],
      bleeding_buccal: [false, false, false],
      recession_buccal: [0, 0, 0],
      probing_depth_lingual: [0, 0, 0],
      bleeding_lingual: [false, false, false],
      recession_lingual: [0, 0, 0],
      furcation_buccal: [0],
      furcation_lingual: [0, 0],
      plaque: [false, false, false, false],
    },
    '48': {
      tooth_type: 'missing',
      mobility: null,
      probing_depth_buccal: [0, 0, 0],
      bleeding_buccal: [false, false, false],
      recession_buccal: [0, 0, 0],
      probing_depth_lingual: [0, 0, 0],
      bleeding_lingual: [false, false, false],
      recession_lingual: [0, 0, 0],
      furcation_buccal: [0],
      furcation_lingual: [0],
      plaque: [false, false, false, false],
    },
    '47': {
      tooth_type: 'natural',
      mobility: 1,
      probing_depth_buccal: [5, 3, 5],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [5, 4, 5],
      bleeding_lingual: [true, true, true],
      recession_lingual: [1, 1, 1],
      furcation_buccal: [1],
      furcation_lingual: [1],
      plaque: [true, false, true, true],
    },
    '46': {
      tooth_type: 'natural',
      mobility: 1,
      probing_depth_buccal: [6, 4, 7],
      bleeding_buccal: [true, true, true],
      recession_buccal: [2, 1, 2],
      probing_depth_lingual: [6, 5, 7],
      bleeding_lingual: [true, true, true],
      recession_lingual: [2, 1, 2],
      furcation_buccal: [2],
      furcation_lingual: [2],
      plaque: [true, true, true, true],
    },
    '45': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [4, 3, 4],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [4, 3, 5],
      bleeding_lingual: [true, false, true],
      recession_lingual: [1, 0, 1],
      plaque: [true, false, true, true],
    },
    '44': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [4, 2, 4],
      bleeding_buccal: [false, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [4, 3, 4],
      bleeding_lingual: [true, false, false],
      recession_lingual: [1, 0, 1],
      plaque: [false, false, true, true],
    },
    '43': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [3, 2, 4],
      bleeding_buccal: [false, false, true],
      recession_buccal: [1, 1, 1],
      probing_depth_lingual: [4, 3, 4],
      bleeding_lingual: [true, false, true],
      recession_lingual: [1, 1, 1],
      plaque: [false, false, true, true],
    },
    '42': {
      tooth_type: 'natural',
      mobility: 1,
      probing_depth_buccal: [5, 3, 5],
      bleeding_buccal: [true, false, true],
      recession_buccal: [2, 1, 2],
      probing_depth_lingual: [5, 4, 5],
      bleeding_lingual: [true, true, true],
      recession_lingual: [2, 2, 2],
      plaque: [true, false, true, true],
    },
    '41': {
      tooth_type: 'natural',
      mobility: 2,
      probing_depth_buccal: [6, 4, 6],
      bleeding_buccal: [true, true, true],
      recession_buccal: [2, 2, 2],
      probing_depth_lingual: [6, 4, 6],
      bleeding_lingual: [true, true, true],
      recession_lingual: [2, 2, 2],
      plaque: [true, true, true, true],
    },
    '31': {
      tooth_type: 'natural',
      mobility: 2,
      probing_depth_buccal: [6, 4, 5],
      bleeding_buccal: [true, true, true],
      recession_buccal: [2, 2, 2],
      probing_depth_lingual: [6, 4, 5],
      bleeding_lingual: [true, true, true],
      recession_lingual: [2, 2, 2],
      plaque: [true, true, true, true],
    },
    '32': {
      tooth_type: 'natural',
      mobility: 1,
      probing_depth_buccal: [5, 3, 4],
      bleeding_buccal: [true, false, true],
      recession_buccal: [2, 1, 1],
      probing_depth_lingual: [5, 3, 4],
      bleeding_lingual: [true, false, true],
      recession_lingual: [2, 1, 1],
      plaque: [true, false, true, true],
    },
    '33': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [4, 2, 3],
      bleeding_buccal: [true, false, false],
      recession_buccal: [1, 1, 1],
      probing_depth_lingual: [4, 3, 3],
      bleeding_lingual: [true, false, false],
      recession_lingual: [1, 0, 1],
      plaque: [true, false, false, true],
    },
    '34': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [4, 3, 4],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [4, 3, 4],
      bleeding_lingual: [false, false, true],
      recession_lingual: [1, 0, 1],
      plaque: [true, false, true, false],
    },
    '35': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [4, 3, 5],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [4, 3, 5],
      bleeding_lingual: [true, false, true],
      recession_lingual: [1, 0, 1],
      plaque: [true, false, true, true],
    },
    '36': {
      tooth_type: 'natural',
      mobility: 2,
      probing_depth_buccal: [7, 5, 7],
      bleeding_buccal: [true, true, true],
      recession_buccal: [2, 1, 2],
      probing_depth_lingual: [7, 5, 6],
      bleeding_lingual: [true, true, true],
      recession_lingual: [2, 1, 2],
      furcation_buccal: [2],
      furcation_lingual: [2],
      plaque: [true, true, true, true],
    },
    '37': {
      tooth_type: 'natural',
      mobility: 1,
      probing_depth_buccal: [5, 3, 5],
      bleeding_buccal: [true, false, true],
      recession_buccal: [1, 0, 1],
      probing_depth_lingual: [5, 4, 5],
      bleeding_lingual: [true, true, true],
      recession_lingual: [1, 1, 1],
      furcation_buccal: [1],
      furcation_lingual: [1],
      plaque: [true, false, true, true],
    },
    '38': {
      tooth_type: 'missing',
      mobility: null,
      probing_depth_buccal: [0, 0, 0],
      bleeding_buccal: [false, false, false],
      recession_buccal: [0, 0, 0],
      probing_depth_lingual: [0, 0, 0],
      bleeding_lingual: [false, false, false],
      recession_lingual: [0, 0, 0],
      furcation_buccal: [0],
      furcation_lingual: [0],
      plaque: [false, false, false, false],
    },
  };

  const today = new Date().toISOString().slice(0, 10);
  const prevDate = new Date(Date.now() - 90 * 86400 * 1000).toISOString().slice(0, 10);

  const patientRes = db
    .prepare(
      `INSERT INTO patients (record_no, name, gender, birth_date)
       VALUES (?, ?, ?, ?)`
    )
    .run('P20260001', '张伟', 'male', '1984-05-12');

  const demoPatientId = Number(patientRes.lastInsertRowid);

  db.prepare(
    `INSERT INTO charts (patient_id, chart_date, data_json)
     VALUES (?, ?, ?)`
  ).run(demoPatientId, prevDate, JSON.stringify(sampleData));

  db.prepare(
    `INSERT INTO charts (patient_id, chart_date, data_json)
     VALUES (?, ?, ?)`
  ).run(demoPatientId, today, JSON.stringify(sampleData));
}

export function listPatients(query = '', { limit = null, offset = 0 } = {}) {
  const q = String(query || '').trim();
  // Escape LIKE wildcards so user input matches literally (substring).
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const where = q ? `WHERE p.name LIKE ? ESCAPE '\\' OR p.record_no LIKE ? ESCAPE '\\'` : '';
  const whereParams = q ? [like, like] : [];

  const total = db
    .prepare(`SELECT COUNT(*) AS count FROM patients p ${where}`)
    .get(...whereParams).count;

  const pageLimit = limit == null ? -1 : Math.max(1, Math.min(100, Number(limit) || 20));
  const pageOffset = Math.max(0, Number(offset) || 0);
  const items = db
    .prepare(
      `SELECT
         p.id, p.record_no, p.name, p.gender, p.birth_date,
         p.created_at, p.updated_at,
         COUNT(c.id) AS chart_count,
         MAX(c.chart_date) AS last_chart_date
       FROM patients p
       LEFT JOIN charts c ON c.patient_id = p.id
       ${where}
       GROUP BY p.id
       ORDER BY COALESCE(MAX(c.updated_at), p.updated_at) DESC, p.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...whereParams, pageLimit, pageOffset);

  return { items, total, hasMore: pageOffset + items.length < total };
}

export function getPatient(id) {
  const patient = db
    .prepare(
      `SELECT id, record_no, name, gender, birth_date, created_at, updated_at
       FROM patients WHERE id = ?`
    )
    .get(id);
  if (!patient) return null;

  const charts = db
    .prepare(
      `SELECT id, patient_id, chart_date, bone_loss_percent, smoking, systemic, created_at, updated_at
       FROM charts
       WHERE patient_id = ?
       ORDER BY chart_date DESC, id DESC`
    )
    .all(id);

  return { ...patient, charts };
}

export function createPatient({ name, gender = '', birth_date = '', record_no = '' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) {
    throw new Error('患者姓名不能为空');
  }

  let finalRecordNo = String(record_no || '').trim();
  if (!finalRecordNo) {
    const maxRow = db.prepare('SELECT COALESCE(MAX(id), 0) AS max_id FROM patients').get();
    finalRecordNo = generateRecordNo(Number(maxRow.max_id) + 1);
  }

  const existing = db.prepare('SELECT id FROM patients WHERE record_no = ?').get(finalRecordNo);
  if (existing) {
    throw new Error(`病历号 "${finalRecordNo}" 已存在`);
  }

  const result = db
    .prepare(
      `INSERT INTO patients (record_no, name, gender, birth_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`
    )
    .run(finalRecordNo, cleanName, gender || '', birth_date || '');

  return getPatient(Number(result.lastInsertRowid));
}

export function updatePatient(id, { name, gender, birth_date, record_no }) {
  const existing = db
    .prepare('SELECT id, record_no, name, gender, birth_date FROM patients WHERE id = ?')
    .get(id);
  if (!existing) return null;

  const nextName = name !== undefined ? String(name).trim() : existing.name;
  if (!nextName) {
    throw new Error('患者姓名不能为空');
  }

  const nextRecordNo = record_no !== undefined ? String(record_no).trim() : existing.record_no;
  if (!nextRecordNo) {
    throw new Error('病历号不能为空');
  }

  if (nextRecordNo !== existing.record_no) {
    const dup = db
      .prepare('SELECT id FROM patients WHERE record_no = ? AND id != ?')
      .get(nextRecordNo, id);
    if (dup) {
      throw new Error(`病历号 "${nextRecordNo}" 已存在`);
    }
  }

  db.prepare(
    `UPDATE patients
     SET record_no = ?, name = ?, gender = ?, birth_date = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    nextRecordNo,
    nextName,
    gender !== undefined ? gender : existing.gender,
    birth_date !== undefined ? birth_date : existing.birth_date,
    id
  );

  return getPatient(id);
}

export function deletePatient(id) {
  const result = db.prepare('DELETE FROM patients WHERE id = ?').run(id);
  return result.changes > 0;
}

export function getChart(id) {
  const row = db
    .prepare(
      `SELECT c.id, c.patient_id, c.chart_date, c.data_json, c.bone_loss_percent, c.smoking, c.systemic, c.created_at, c.updated_at,
              p.name AS patient_name, p.record_no AS patient_record_no
       FROM charts c
       JOIN patients p ON p.id = c.patient_id
       WHERE c.id = ?`
    )
    .get(id);
  if (!row) return null;
  return {
    id: row.id,
    patient_id: row.patient_id,
    patient_name: row.patient_name,
    patient_record_no: row.patient_record_no,
    chart_date: row.chart_date,
    bone_loss_percent: row.bone_loss_percent,
    smoking: row.smoking,
    systemic: row.systemic,
    data: JSON.parse(row.data_json),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function createChart({ patient_id, chart_date, data = {}, copy_from_chart_id, bone_loss_percent, smoking, systemic }) {
  const patient = db.prepare('SELECT id FROM patients WHERE id = ?').get(patient_id);
  if (!patient) {
    throw new Error('患者不存在');
  }

  let finalData = data;
  if (copy_from_chart_id != null) {
    const source = db
      .prepare('SELECT data_json FROM charts WHERE id = ? AND patient_id = ?')
      .get(copy_from_chart_id, patient_id);
    if (source) {
      finalData = JSON.parse(source.data_json);
    }
  }

  const latest = db
    .prepare(
      `SELECT bone_loss_percent, smoking, systemic FROM charts
       WHERE patient_id = ? ORDER BY chart_date DESC, id DESC LIMIT 1`
    )
    .get(patient_id);
  const pra = normalizePraInputs(
    { bone_loss_percent, smoking, systemic },
    latest ?? { bone_loss_percent: null, smoking: '', systemic: '' }
  );

  const result = db
    .prepare(
      `INSERT INTO charts (patient_id, chart_date, data_json, bone_loss_percent, smoking, systemic, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
    )
    .run(
      patient_id,
      chart_date || new Date().toISOString().slice(0, 10),
      JSON.stringify(finalData || {}),
      pra.bone_loss_percent,
      pra.smoking,
      pra.systemic
    );

  db.prepare("UPDATE patients SET updated_at = datetime('now') WHERE id = ?").run(patient_id);
  return getChart(Number(result.lastInsertRowid));
}

export function updateChart(id, { chart_date, data, bone_loss_percent, smoking, systemic }) {
  const existing = db
    .prepare('SELECT id, patient_id, chart_date, data_json FROM charts WHERE id = ?')
    .get(id);
  if (!existing) return null;

  const nextDate = chart_date ?? existing.chart_date;
  const nextDataJson = data !== undefined ? JSON.stringify(data) : existing.data_json;

  const pra = normalizePraInputs({ bone_loss_percent, smoking, systemic }, existing);
  db.prepare(
    `UPDATE charts
     SET chart_date = ?, data_json = ?, bone_loss_percent = ?, smoking = ?, systemic = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextDate, nextDataJson, pra.bone_loss_percent, pra.smoking, pra.systemic, id);

  db.prepare("UPDATE patients SET updated_at = datetime('now') WHERE id = ?").run(existing.patient_id);
  return getChart(id);
}

export function deleteChart(id) {
  const existing = db.prepare('SELECT patient_id FROM charts WHERE id = ?').get(id);
  if (!existing) return false;
  const result = db.prepare('DELETE FROM charts WHERE id = ?').run(id);
  if (result.changes > 0) {
    db.prepare("UPDATE patients SET updated_at = datetime('now') WHERE id = ?").run(existing.patient_id);
  }
  return result.changes > 0;
}
