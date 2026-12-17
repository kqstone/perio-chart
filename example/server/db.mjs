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
    '16': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [3, 2, 4],
      bleeding_buccal: [false, false, true],
      recession_buccal: [0, 0, 1],
      probing_depth_lingual: [3, 3, 4],
      bleeding_lingual: [false, true, false],
      recession_lingual: [0, 0, 0],
      furcation_buccal: [1],
      furcation_lingual: [0, 0],
      plaque: [true, false, true, false],
    },
    '11': {
      tooth_type: 'natural',
      mobility: 0,
      probing_depth_buccal: [2, 2, 2],
      bleeding_buccal: [false, false, false],
      recession_buccal: [0, 0, 0],
      probing_depth_lingual: [2, 2, 2],
      bleeding_lingual: [false, false, false],
      recession_lingual: [0, 0, 0],
      plaque: [false, false, false, false],
    },
  };

  db.prepare(
    `INSERT INTO charts (patient_name, chart_date, notes, data_json)
     VALUES (?, ?, ?, ?)`
  ).run(
    '张伟 (示例患者)',
    new Date().toISOString().slice(0, 10),
    '初诊牙周检查记录',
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
