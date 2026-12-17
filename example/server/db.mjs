import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = resolve(__dirname, '../data/perio.db');

mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS charts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_name TEXT NOT NULL,
    chart_date TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    data_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

const countRow = db.prepare('SELECT COUNT(*) AS count FROM charts').get();
if (countRow.count === 0) {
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

  db.prepare(
    `INSERT INTO charts (patient_name, chart_date, notes, data_json)
     VALUES (?, ?, ?, ?)`
  ).run(
    '张伟 (示例患者)',
    new Date().toISOString().slice(0, 10),
    '初诊牙周检查记录（中度牙周炎，局部重度）',
    JSON.stringify(sampleData)
  );
}

export function listCharts() {
  return db
    .prepare(
      'SELECT id, patient_name, chart_date, notes, updated_at FROM charts ORDER BY id DESC'
    )
    .all();
}

export function getChart(id) {
  const row = db
    .prepare(
      'SELECT id, patient_name, chart_date, notes, data_json, updated_at FROM charts WHERE id = ?'
    )
    .get(id);
  if (!row) return null;
  return {
    id: row.id,
    patient_name: row.patient_name,
    chart_date: row.chart_date,
    notes: row.notes,
    data: JSON.parse(row.data_json),
    updated_at: row.updated_at,
  };
}

export function createChart({ patient_name, chart_date, notes = '', data = {} }) {
  const result = db
    .prepare(
      `INSERT INTO charts (patient_name, chart_date, notes, data_json, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))`
    )
    .run(patient_name, chart_date, notes, JSON.stringify(data));
  return getChart(Number(result.lastInsertRowid));
}

export function updateChart(id, { patient_name, chart_date, notes, data }) {
  const existing = getChart(id);
  if (!existing) return null;

  db.prepare(
    `UPDATE charts
     SET patient_name = ?, chart_date = ?, notes = ?, data_json = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    patient_name ?? existing.patient_name,
    chart_date ?? existing.chart_date,
    notes ?? existing.notes,
    JSON.stringify(data ?? existing.data),
    id
  );
  return getChart(id);
}

export function deleteChart(id) {
  const result = db.prepare('DELETE FROM charts WHERE id = ?').run(id);
  return result.changes > 0;
}
