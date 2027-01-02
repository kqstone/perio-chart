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
    chartDisplayMode: 'anatomic',
    invertLingual: true,
    hideToothChart: 0,
    hideEntryItemsPanel: 1,
    defaultEntryItems: ['sup', 'pd', 'ktw', 'nope'],
    extra: 'ignored',
  });
  assert.equal(notifyCount, 1);
  assert.deepEqual(saved.value, {
    chartDisplayMode: 'anatomic',
    invertLingual: true,
    hideToothChart: false,
    hideEntryItemsPanel: true,
    defaultEntryItems: ['pd', 'ktw', 'sup'],
  });
  const loaded = handlers['perio:syncGetSetting']({}, 'display_preferences');
  assert.deepEqual(loaded.value, {
    chartDisplayMode: 'anatomic',
    invertLingual: true,
    hideToothChart: false,
    hideEntryItemsPanel: true,
    defaultEntryItems: ['pd', 'ktw', 'sup'],
  });

  // Invalid or omitted chartDisplayMode defaults safely to classic
  const fallbackSaved = handlers['perio:syncSetSetting']({}, 'display_preferences', {
    chartDisplayMode: 'invalid',
    invertLingual: false,
  });
  assert.equal(fallbackSaved.value.chartDisplayMode, 'classic');
});

test('chartsCreate inherit_tooth_types overlays only valid tooth_type from latest chart', (t) => {
  const store = openStore({ dataDir: tempDir(t) });
  const allFdi = [
    '18', '17', '16', '15', '14', '13', '12', '11',
    '21', '22', '23', '24', '25', '26', '27', '28',
    '48', '47', '46', '45', '44', '43', '42', '41',
    '31', '32', '33', '34', '35', '36', '37', '38',
  ];
  const makeBlankTooth = () => ({
    tooth_type: 'natural',
    mobility: null,
    probing_depth_buccal: [null, null, null],
    bleeding_buccal: null,
    recession_buccal: [null, null, null],
    probing_depth_lingual: [null, null, null],
    bleeding_lingual: null,
    recession_lingual: [null, null, null],
    furcation_buccal: null,
    furcation_lingual: null,
    plaque: [null, null, null, null],
    keratinized_tissue_width: null,
    suppuration_buccal: null,
    suppuration_lingual: null,
  });
  const makeBlankChart = () => Object.fromEntries(allFdi.map((fdi) => [fdi, makeBlankTooth()]));

  const patient = store.patientsCreate({ name: '牙型继承测试', record_no: 'TT-001' });

  // No previous chart: inherit_tooth_types has no effect.
  const blankFirst = makeBlankChart();
  const firstOnly = store.chartsCreate(patient.id, {
    chart_date: '2026-01-01',
    data: blankFirst,
    inherit_tooth_types: true,
  });
  assert.ok(allFdi.every((fdi) => firstOnly.data[fdi].tooth_type === 'natural'));
  store.chartsDelete(firstOnly.id);

  // Older chart with different tooth type for 16 (should not override newer chart).
  const olderData = makeBlankChart();
  olderData['16'].tooth_type = 'bridge';
  store.chartsCreate(patient.id, {
    chart_date: '2026-02-01',
    data: olderData,
  });

  // Latest chart with missing, implant, crown + full clinical metrics + invalid tooth_type/FDI key.
  const sourceData = makeBlankChart();
  sourceData['18'] = {
    ...makeBlankTooth(),
    tooth_type: 'missing',
    probing_depth_buccal: [5, 5, 5],
  };
  sourceData['16'] = {
    ...makeBlankTooth(),
    tooth_type: 'implant',
    mobility: 2,
    probing_depth_buccal: [6, 5, 4],
    bleeding_buccal: [true, false, true],
    recession_buccal: [1, 2, 1],
    probing_depth_lingual: [4, 3, 4],
    bleeding_lingual: [false, true, false],
    recession_lingual: [0, 1, 0],
    furcation_buccal: [2],
    furcation_lingual: [1, 0],
    plaque: [true, true, false, true],
    keratinized_tissue_width: 3,
    suppuration_buccal: [true, false, false],
    suppuration_lingual: [false, true, false],
  };
  sourceData['26'] = {
    ...makeBlankTooth(),
    tooth_type: 'crown',
    probing_depth_buccal: [4, 3, 4],
    keratinized_tissue_width: 4,
  };
  sourceData['99'] = { ...makeBlankTooth(), tooth_type: 'missing' };

  const sourceChart = store.chartsCreate(patient.id, {
    chart_date: '2026-03-01',
    data: sourceData,
  });

  // Simulate corrupted/legacy invalid tooth_type already stored in SQLite.
  const corrupted = JSON.parse(
    store.db.prepare('SELECT data_json FROM charts WHERE id = ?').get(sourceChart.id).data_json
  );
  corrupted['17'].tooth_type = 'invalid_type';
  store.db
    .prepare('UPDATE charts SET data_json = ? WHERE id = ?')
    .run(JSON.stringify(corrupted), sourceChart.id);

  // Inherit tooth types only.
  const blankInput = makeBlankChart();
  const inherited = store.chartsCreate(patient.id, {
    chart_date: '2026-04-01',
    data: blankInput,
    inherit_tooth_types: true,
  });
  // Caller's blank input object must not be mutated in place.
  assert.equal(blankInput['18'].tooth_type, 'natural');
  assert.equal(blankInput['16'].tooth_type, 'natural');
  assert.equal(blankInput['26'].tooth_type, 'natural');

  assert.equal(inherited.data['18'].tooth_type, 'missing');
  assert.equal(inherited.data['16'].tooth_type, 'implant');
  assert.equal(inherited.data['26'].tooth_type, 'crown');
  assert.equal(inherited.data['17'].tooth_type, 'natural');
  assert.equal(inherited.data['11'].tooth_type, 'natural');
  assert.equal('99' in inherited.data, false);

  // All clinical metrics remain blank defaults.
  for (const fdi of ['18', '16', '26']) {
    const tData = inherited.data[fdi];
    assert.deepEqual(tData.probing_depth_buccal, [null, null, null]);
    assert.deepEqual(tData.probing_depth_lingual, [null, null, null]);
    assert.equal(tData.bleeding_buccal, null);
    assert.equal(tData.bleeding_lingual, null);
    assert.deepEqual(tData.recession_buccal, [null, null, null]);
    assert.deepEqual(tData.recession_lingual, [null, null, null]);
    assert.deepEqual(tData.plaque, [null, null, null, null]);
    assert.equal(tData.mobility, null);
    assert.equal(tData.furcation_buccal, null);
    assert.equal(tData.furcation_lingual, null);
    assert.equal(tData.keratinized_tissue_width, null);
    assert.equal(tData.suppuration_buccal, null);
    assert.equal(tData.suppuration_lingual, null);
  }

  // Without inherit_tooth_types: all teeth remain natural.
  const plainBlank = store.chartsCreate(patient.id, {
    chart_date: '2026-04-02',
    data: makeBlankChart(),
  });
  assert.ok(allFdi.every((fdi) => plainBlank.data[fdi].tooth_type === 'natural'));

  // Copy mode still copies full chart data even when inherit_tooth_types is true.
  const copied = store.chartsCreate(patient.id, {
    chart_date: '2026-04-03',
    copy_from_chart_id: sourceChart.id,
    inherit_tooth_types: true,
  });
  assert.equal(copied.data['18'].tooth_type, 'missing');
  assert.equal(copied.data['16'].tooth_type, 'implant');
  assert.deepEqual(copied.data['16'].probing_depth_buccal, [6, 5, 4]);
  assert.equal(copied.data['16'].keratinized_tissue_width, 3);
  assert.deepEqual(copied.data['16'].suppuration_buccal, [true, false, false]);
  assert.deepEqual(copied.data['26'].probing_depth_buccal, [4, 3, 4]);
});

test('desktop store validates metric bounds and records pre_dsl snapshot + chart.dsl_apply audit', (t) => {
  const store = openStore({ dataDir: tempDir(t) });

  const patient = store.patientsCreate({ record_no: 'DSL-DSK-1', name: 'DSL 患者' });
  const chart = store.chartsCreate(patient.id, {
    chart_date: '2026-12-26',
    data: {
      16: {
        tooth_type: 'natural',
        mobility: 0,
        probing_depth_buccal: [0, 10, 19],
        probing_depth_lingual: [2, 2, 2],
        recession_buccal: [-19, 0, 19],
        recession_lingual: [0, 0, 0],
        furcation_buccal: [4],
        furcation_lingual: [0, 2],
        bleeding_buccal: [false, false, false],
        bleeding_lingual: [false, false, false],
        plaque: [null, false, true, false],
        keratinized_tissue_width: 3,
      },
    },
  });

  // Invalid bounds rejected on both create and update.
  const invalidCases = [
    { tooth_type: 'alien' },
    { probing_depth_buccal: [-1, 2, 3] },
    { probing_depth_buccal: [20, 2, 3] },
    { probing_depth_lingual: [2, 3] },
    { probing_depth_buccal: [true, 2, 3] },
    { recession_buccal: [-20, 0, 0] },
    { recession_buccal: [20, 0, 0] },
    { recession_lingual: [0, 0, 1.5] },
    { mobility: 4 },
    { mobility: -1 },
    { mobility: false },
    { furcation_buccal: [5] },
    { furcation_lingual: [0, 1, 2] },
    { keratinized_tissue_width: 16 },
    { bleeding_buccal: [true, false, null] },
    { plaque: [true, false, false] },
  ];
  for (const patch of invalidCases) {
    assert.throws(() => store.chartsUpdate(chart.id, { data: { 16: patch } }));
    assert.throws(() =>
      store.chartsCreate(patient.id, { chart_date: '2026-12-27', data: { 16: patch } })
    );
  }

  // Regular buffered edit followed by audit_source='dsl' flushes buffer,
  // snapshots pre_dsl, and writes chart.dsl_apply event with v2 metadata.
  store.chartsUpdate(chart.id, { data: { 16: { probing_depth_buccal: [3, 2, 2] } } });
  const digest = 'b'.repeat(64);
  store.chartsUpdate(chart.id, {
    data: { 16: { probing_depth_buccal: [5, 6, 7] } },
    audit_source: 'dsl',
    dsl_meta: {
      dsl_version: 2,
      dsl_source: 'manual',
      patch_count: 3,
      dsl_sha256: digest.toUpperCase(),
    },
  });

  // Rejects unknown/PII keys or malformed SHA-256 in dsl_meta.
  assert.throws(() =>
    store.chartsUpdate(chart.id, {
      data: { 16: { probing_depth_buccal: [4, 4, 4] } },
      audit_source: 'dsl',
      dsl_meta: { dsl_version: 2, patient_name: 'PII' },
    }),
  );
  assert.throws(() =>
    store.chartsUpdate(chart.id, {
      data: { 16: { probing_depth_buccal: [4, 4, 4] } },
      audit_source: 'dsl',
      dsl_meta: { dsl_version: 2, dsl_sha256: 'bad' },
    }),
  );

  const events = store.auditChart(chart.id).items;
  const actions = events.map((e) => e.action);
  assert.ok(actions.includes('chart.update'), `expected chart.update in ${actions}`);
  assert.ok(actions.includes('chart.dsl_apply'), `expected chart.dsl_apply in ${actions}`);
  const dslEvent = events.find((e) => e.action === 'chart.dsl_apply');
  assert.equal(dslEvent.metadata.source, 'dsl');
  assert.equal(dslEvent.metadata.dsl_version, 2);
  assert.equal(dslEvent.metadata.dsl_source, 'manual');
  assert.equal(dslEvent.metadata.patch_count, 3);
  assert.equal(dslEvent.metadata.dsl_sha256, digest);
  assert.ok(dslEvent.snapshot_id);

  const snaps = store.db
    .prepare('SELECT reason FROM local_chart_snapshots WHERE chart_id = ?')
    .all(chart.id)
    .map((r) => r.reason);
  assert.ok(snaps.includes('pre_dsl'), `expected pre_dsl in ${snaps}`);
});
