// Node-level tests for the desktop SQLite store (Electron GUI not needed).
// Run: node --test apps/desktop/tests/
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { openStore } from '../db/sqlite.mjs';
import { currentVersion, LATEST_VERSION } from '../db/migrations.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perio-desktop-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('crud, search, soft delete, pra inheritance', (t) => {
  const store = openStore({ dataDir: tempDir(t) });
  assert.equal(store.configGet().authMode, 'none');
  assert.equal(currentVersion(store.db), LATEST_VERSION);

  const patient = store.patientsCreate({ name: '张三', gender: 'male', record_no: 'A001' });
  assert.match(patient.id, /^[0-9a-f-]{36}$/);
  assert.throws(() => store.patientsCreate({ name: '李四', record_no: 'A001' }), /已存在/);
  assert.equal(store.patientsList('张', 20, 0).total, 1);
  assert.equal(store.patientsList('A00', 20, 0).total, 1);

  const chart = store.chartsCreate(patient.id, {
    chart_date: '2026-12-19',
    data: { teeth: {} },
    bone_loss_percent: 30,
    smoking: 'light',
    systemic: 'none',
  });
  const chart2 = store.chartsCreate(patient.id, {
    chart_date: '2026-12-20',
    copy_from_chart_id: chart.id,
  });
  assert.equal(chart2.smoking, 'light');
  assert.equal(chart2.bone_loss_percent, 30);

  const updated = store.chartsUpdate(chart2.id, { bone_loss_percent: null });
  assert.equal(updated.bone_loss_percent, null);
  assert.equal(store.patientsGet(patient.id).charts.length, 2);

  store.chartsDelete(chart2.id);
  assert.throws(() => store.chartsGet(chart2.id), /未找到/);
  const tombstone = store.db.prepare('SELECT deleted_at, version FROM charts WHERE id = ?').get(chart2.id);
  assert.ok(tombstone.deleted_at);
  assert.ok(tombstone.version > 1);

  store.patientsDelete(patient.id);
  assert.equal(store.patientsList('', 20, 0).total, 0);
});

test('legacy perio.db import with backup, old file untouched', (t) => {
  const dir = tempDir(t);
  const legacy = new DatabaseSync(join(dir, 'perio.db'));
  legacy.exec(`
    CREATE TABLE patients (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL DEFAULT 0,
      record_no TEXT NOT NULL, name TEXT NOT NULL, gender TEXT NOT NULL DEFAULT '',
      birth_date TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE charts (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL DEFAULT 0,
      patient_id INTEGER NOT NULL, chart_date TEXT NOT NULL, data_json TEXT NOT NULL,
      bone_loss_percent REAL, smoking TEXT NOT NULL DEFAULT '', systemic TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO patients VALUES (1, 0, 'OLD1', '旧患者', 'female', '1970-01-01', '2026-01-01', '2026-01-01');
    INSERT INTO charts VALUES (1, 0, 1, '2026-01-02', '{"teeth":{}}', 25, 'none', 'none', '2026-01-02', '2026-01-02');
  `);
  legacy.close();

  const store = openStore({ dataDir: dir });
  const list = store.patientsList('', 20, 0);
  assert.equal(list.total, 1);
  assert.equal(list.items[0].name, '旧患者');
  assert.equal(list.items[0].chart_count, 1);
  assert.ok(existsSync(join(dir, 'perio.db.bak')));
  assert.ok(existsSync(join(dir, 'perio.db')));

  // Reopening does not re-import.
  const again = openStore({ dataDir: dir });
  assert.equal(again.patientsList('', 20, 0).total, 1);
});

test('migration backup on upgrade', (t) => {
  const dir = tempDir(t);
  // Pre-existing empty database file at schema version 0: opening it must
  // take a .bak copy before running migrations.
  const empty = new DatabaseSync(join(dir, 'perio-v2.sqlite'));
  empty.close();
  const store = openStore({ dataDir: dir });
  assert.equal(currentVersion(store.db), LATEST_VERSION);
  assert.ok(existsSync(join(dir, 'perio-v2.v0.bak')));
  store.patientsCreate({ name: '王五' });
  assert.equal(store.patientsList('', 20, 0).total, 1);
});
