// Node-level tests for the desktop SQLite store (Electron GUI not needed).
// Run: node --test "apps/desktop/tests/*.test.mjs"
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
  assert.equal(store.configGet().authMode, 'local');
  assert.equal(store.configGet().allowRegister, true); // create-user always open on desktop
  assert.equal(currentVersion(store.db), LATEST_VERSION);

  const patient = store.patientsCreate({ name: '张三', gender: 'male', record_no: 'A001', phone: '13800000000', id_card: '110101199003077758' });
  assert.match(patient.id, /^[0-9a-f-]{36}$/);
  assert.equal(patient.phone, '13800000000');
  assert.equal(store.patientsList('张', 20, 0).items[0].phone, '13800000000');
  assert.equal(patient.id_card, '110101199003077758');
  assert.equal(store.patientsBatchExport([patient.id]).patients[0].id_card, '110101199003077758');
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
  assert.equal(updated.visible_items, null);
  const itemsUpdated = store.chartsUpdate(chart2.id, { visible_items: ['pd', 'bop'] });
  assert.deepEqual(itemsUpdated.visible_items, ['pd', 'bop']);
  assert.deepEqual(store.chartsGet(chart2.id).visible_items, ['pd', 'bop']);
  assert.throws(() => store.chartsUpdate(chart2.id, { visible_items: [] }), /录入指标/);
  assert.throws(() => store.chartsUpdate(chart2.id, { visible_items: ['nope'] }), /录入指标/);
  assert.equal(store.chartsGet(chart2.id).conflict_of_id, null);
  store.db.prepare('UPDATE charts SET conflict_of_id = ? WHERE id = ?').run(chart.id, chart2.id);
  assert.equal(store.chartsGet(chart2.id).conflict_of_id, chart.id);
  assert.equal(
    store.patientsGet(patient.id).charts.find((c) => c.id === chart2.id).conflict_of_id,
    chart.id
  );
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
  store.db.close();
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

test('local audit: session coalescing, snapshots, cap tables exist', (t) => {
  const store = openStore({ dataDir: tempDir(t) });
  const tooth = (pd) => ({
    tooth_type: 'natural', mobility: null,
    probing_depth_buccal: pd, bleeding_buccal: [false, false, false],
    recession_buccal: [null, null, null],
    probing_depth_lingual: [null, null, null],
    bleeding_lingual: [false, false, false],
    recession_lingual: [null, null, null],
    furcation_buccal: null, furcation_lingual: null,
    plaque: [false, false, false, false],
  });
  const patient = store.patientsCreate({ name: '审计', record_no: 'AUD-D1' });
  const chart = store.chartsCreate(patient.id, {
    chart_date: '2026-12-20', data: { 16: tooth([5, 4, 3]) },
  });
  // Two edits in one session; net diff only 5 -> 6.
  store.chartsUpdate(chart.id, { data: { 16: tooth([5, 4, 4]) } });
  store.chartsUpdate(chart.id, { data: { 16: tooth([6, 4, 3]) } });
  const items = store.auditChart(chart.id).items;
  const updates = items.filter((e) => e.action === 'chart.update');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].actor_name, 'local');
  assert.equal(updates[0].changes.length, 1);
  assert.equal(updates[0].changes[0].label, '16牙 颊侧 近中PD');
  assert.ok(items.some((e) => e.action === 'chart.create'));
  const patientItems = store.auditPatient(patient.id).items;
  assert.ok(patientItems.some((e) => e.action === 'patient.create'));
  store.auditRecord(chart.id, 'print');
  assert.ok(store.auditChart(chart.id).items.some((e) => e.action === 'print'));
  store.chartsDelete(chart.id);
  const reasons = store.db
    .prepare('SELECT reason FROM local_chart_snapshots WHERE chart_id = ?')
    .all(chart.id)
    .map((r) => r.reason);
  assert.ok(reasons.includes('create'));
  assert.ok(reasons.includes('pre_delete'));
});

test('patient batch export/import conflicts and delete', (t) => {
  const store = openStore({ dataDir: tempDir(t) });
  const a = store.patientsCreate({ name: '甲', record_no: 'B001' });
  const b = store.patientsCreate({ name: '乙', record_no: 'B002' });
  store.chartsCreate(a.id, {
    chart_date: '2026-12-20', data: { teeth: {} },
    bone_loss_percent: 30, smoking: 'light', systemic: 'none',
  });
  const pkg = store.patientsBatchExport([a.id, b.id]);
  assert.equal(pkg.format, 'perio-chart-patient-export');
  assert.equal(pkg.patients.length, 2);
  assert.equal(pkg.patients[0].charts[0].smoking, 'light');

  assert.equal(store.patientsBatchImport({ package: pkg }).skipped, 2);
  const renamed = store.patientsBatchImport({ package: pkg, conflict_strategy: 'rename' });
  assert.equal(renamed.renamed, 2);
  assert.equal(store.patientsList('B001-导入', 20, 0).total, 1);

  pkg.patients[0].name = '甲改';
  const overwritten = store.patientsBatchImport({
    package: { ...pkg, patients: [pkg.patients[0]] }, conflict_strategy: 'overwrite',
  });
  assert.equal(overwritten.overwritten, 1);
  assert.equal(store.patientsGet(a.id).name, '甲改');
  assert.equal(store.patientsGet(a.id).charts.length, 1);

  assert.deepEqual(store.patientsBatchDelete([a.id, b.id]), { deleted: 2, charts: 1, merged_views: 0 });
  assert.equal(store.patientsList('B00', 20, 0).total, 2);
});

function makeLegacyDb(path, name = '旧目录患者') {
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    CREATE TABLE patients (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL DEFAULT 0,
      record_no TEXT NOT NULL, name TEXT NOT NULL, gender TEXT NOT NULL DEFAULT '',
      birth_date TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE charts (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL DEFAULT 0,
      patient_id INTEGER NOT NULL, chart_date TEXT NOT NULL, data_json TEXT NOT NULL,
      bone_loss_percent REAL, smoking TEXT NOT NULL DEFAULT '', systemic TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO patients VALUES (1, 0, 'OLD9', '${name}', 'male', '1960-01-01', '2026-01-01', '2026-01-01');
    INSERT INTO charts VALUES (1, 0, 1, '2026-01-02', '{"teeth":{}}', NULL, '', '', '2026-01-02', '2026-01-02');
  `);
  legacy.close();
}

test('legacy import from old appData directory into pre-created empty db', async (t) => {
  const { mkdirSync } = await import('node:fs');
  const root = tempDir(t);
  const dataDir = join(root, '@kqstone', 'perio-chart-desktop');
  const oldDir = join(root, 'perio-chart-desktop');
  mkdirSync(oldDir, { recursive: true });
  makeLegacyDb(join(oldDir, 'perio.db'));

  // First run of the renamed build: empty new db + first user created,
  // old directory not yet detected (simulates build.22 behaviour).
  const first = openStore({ dataDir, loginDelayMs: 1 });
  first.authCreateUser('doctor', '');
  assert.equal(first.patientsList('', 20, 0).total, 0);
  first.db.close();

  // Next startup with old-directory detection: retry imports and assigns
  // the data to the existing first user, old file kept with .bak.
  const second = openStore({
    dataDir, loginDelayMs: 1, legacyPaths: [join(oldDir, 'perio.db')],
  });
  assert.equal(second.legacyImportResult.imported, 1);
  assert.ok(existsSync(join(oldDir, 'perio.db')));
  assert.ok(existsSync(join(oldDir, 'perio.db.bak')));
  await second.authLogin('doctor', '');
  const list = second.patientsList('', 20, 0);
  assert.equal(list.total, 1);
  assert.equal(list.items[0].name, '旧目录患者');
  assert.equal(list.items[0].chart_count, 1);
  second.db.close();

  // Successful marker prevents re-import on later startups.
  const third = openStore({
    dataDir, loginDelayMs: 1, legacyPaths: [join(oldDir, 'perio.db')],
  });
  assert.equal(third.legacyImportResult.skipped, 'already-imported');
  await third.authLogin('doctor', '');
  assert.equal(third.patientsList('', 20, 0).total, 1);
});

test('legacy import failure is recorded and retried next startup', async (t) => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const root = tempDir(t);
  const dataDir = join(root, 'new');
  const oldDir = join(root, 'perio-chart-desktop');
  mkdirSync(oldDir, { recursive: true });
  const legacyPath = join(oldDir, 'perio.db');
  writeFileSync(legacyPath, 'not a sqlite database');

  const first = openStore({ dataDir, legacyPaths: [legacyPath] });
  assert.equal(first.legacyImportResult.imported, 0);
  assert.ok(first.legacyImportResult.error);
  const errRow = first.db
    .prepare("SELECT value FROM sync_meta WHERE key = 'legacy_import_error'")
    .get();
  assert.ok(errRow);
  first.db.close();

  // Old file repaired/replaced: next startup retries and succeeds,
  // clearing the error marker.
  rmSync(legacyPath);
  makeLegacyDb(legacyPath, '重试患者');
  const second = openStore({ dataDir, legacyPaths: [legacyPath] });
  assert.equal(second.legacyImportResult.imported, 1);
  assert.equal(second.patientsList('', 20, 0).total, 1);
  assert.equal(
    second.db.prepare("SELECT value FROM sync_meta WHERE key = 'legacy_import_error'").get(),
    undefined
  );
});

test('legacy import never merges into a database that already has patients', (t) => {
  const dir = tempDir(t);
  const store = openStore({ dataDir: dir });
  store.patientsCreate({ name: '新患者', record_no: 'NEW1' });
  makeLegacyDb(join(dir, 'perio.db'));
  const again = openStore({ dataDir: dir });
  assert.equal(again.legacyImportResult.skipped, 'has-patients');
  assert.equal(again.patientsList('', 20, 0).total, 1);
});

test('ipc syncGetSetting and syncSetSetting enforce display_preferences whitelist and notifyLocalWrite', async (t) => {
  const { createIpcHandlers } = await import('../ipc.mjs');
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  store.authCreateUser('doctor', 'Pass1234!');
  let notifyCount = 0;
  const handlers = createIpcHandlers(store, {
    syncEngine: {
      notifyLocalWrite() {
        notifyCount += 1;
      },
    },
  });

  assert.throws(() => handlers['perio:syncGetSetting']({}, 'other_key'), /不支持/);
  assert.throws(() => handlers['perio:syncSetSetting']({}, 'other_key', {}), /不支持/);
  assert.throws(
    () => handlers['perio:syncSetSetting']({}, 'display_preferences', 'bad'),
    /格式不正确/
  );
  assert.equal(handlers['perio:syncGetSetting']({}, 'display_preferences'), null);

  const saved = handlers['perio:syncSetSetting']({}, 'display_preferences', {
    invertLingual: true,
    hideToothChart: 0,
    hideEntryItemsPanel: 1,
    defaultEntryItems: ['sup', 'pd', 'ktw', 'nope'],
    extra: 'ignored',
  });
  assert.equal(notifyCount, 1);
  assert.deepEqual(saved.value, {
    invertLingual: true,
    hideToothChart: false,
    hideEntryItemsPanel: true,
    defaultEntryItems: ['pd', 'ktw', 'sup'],
  });
  const loaded = handlers['perio:syncGetSetting']({}, 'display_preferences');
  assert.deepEqual(loaded.value, {
    invertLingual: true,
    hideToothChart: false,
    hideEntryItemsPanel: true,
    defaultEntryItems: ['pd', 'ktw', 'sup'],
  });
});
