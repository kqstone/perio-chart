// Desktop sync Phase 4 tests: v7->v8 migration, binding constraints, safeStorage
// secret handling, server URL validation, field-level dirty tracking, password
// guards, local_user_settings, countsForOwner, and authDeleteUser cleanup.
// Run: node --test "apps/desktop/tests/*.test.mjs"
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { MIGRATIONS, LATEST_VERSION, currentVersion } from '../db/migrations.mjs';
import { createDesktopAuth } from '../db/auth.mjs';
import { createStore, openStore } from '../db/sqlite.mjs';
import {
  CHART_SYNC_FIELDS,
  PATIENT_SYNC_FIELDS,
  mergeDirtyFields,
  parseDirtyFields,
} from '../sync/fields.mjs';
import { DEFAULT_SERVER_URL, validateServerUrl } from '../sync/store.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perio-desktop-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const open = (dir) => openStore({ dataDir: dir, loginDelayMs: 1 });

function makeFakeCipher({ available = true, failDecrypt = false } = {}) {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => available,
    encryptString(plain) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, enc]);
    },
    decryptString(buf) {
      if (failDecrypt) throw new Error('decrypt boom');
      const raw = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const enc = raw.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
    },
  };
}

test('v7 database migrates to v9 with backup, data intact, and idempotent reopen', (t) => {
  const dir = tempDir(t);
  const dbPath = join(dir, 'perio-v2.sqlite');
  const legacy = new DatabaseSync(dbPath);
  for (const m of MIGRATIONS.filter((x) => x.version <= 7)) {
    m.up(legacy);
    legacy.exec(`PRAGMA user_version = ${m.version}`);
  }
  legacy
    .prepare(
      `INSERT INTO local_user (id, username, password_salt, password_hash, created_at, updated_at)
       VALUES (1, 'alice', NULL, NULL, '2026-01-01', '2026-01-01')`
    )
    .run();
  legacy
    .prepare(
      `INSERT INTO patients (id, owner_id, record_no, name, gender, birth_date, phone, id_card,
         version, dirty, created_at, updated_at)
       VALUES ('p-v7', '1', 'V701', '老患者', 'female', '1980-02-03', '13800138000', '',
         2, 1, '2026-01-01', '2026-01-01')`
    )
    .run();
  legacy
    .prepare(
      `INSERT INTO charts (id, owner_id, patient_id, chart_date, data_json, version, dirty,
         created_at, updated_at)
       VALUES ('c-v7', '1', 'p-v7', '2026-01-02', '{"16":{}}', 3, 1, '2026-01-02', '2026-01-02')`
    )
    .run();
  legacy.close();

  const store = open(dir);
  assert.equal(currentVersion(store.db), LATEST_VERSION);
  assert.ok(LATEST_VERSION >= 9);
  assert.ok(existsSync(join(dir, 'perio-v2.v7.bak')));

  const tableNames = new Set(
    store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name)
  );
  for (const name of [
    'sync_bindings',
    'sync_secrets',
    'sync_outbox',
    'sync_conflicts',
    'local_user_settings',
    'merged_views',
  ]) {
    assert.ok(tableNames.has(name), `missing table ${name}`);
  }

  const patientCols = new Set(
    store.db.prepare('PRAGMA table_info(patients)').all().map((c) => c.name)
  );
  for (const col of ['dirty_fields', 'local_rev', 'base_version', 'dirty', 'version', 'server_seq']) {
    assert.ok(patientCols.has(col), `missing patients.${col}`);
  }

  const chartCols = new Set(
    store.db.prepare('PRAGMA table_info(charts)').all().map((c) => c.name)
  );
  for (const col of [
    'dirty_fields',
    'local_rev',
    'base_version',
    'conflict_of_id',
    'dirty',
    'version',
    'server_seq',
  ]) {
    assert.ok(chartCols.has(col), `missing charts.${col}`);
  }

  const p = store.db.prepare("SELECT * FROM patients WHERE id = 'p-v7'").get();
  assert.equal(p.name, '老患者');
  assert.equal(p.version, 2);
  assert.equal(p.dirty, 1);
  assert.equal(p.dirty_fields, null);
  assert.equal(p.local_rev, 0);
  assert.equal(p.base_version, null);

  const c = store.db.prepare("SELECT * FROM charts WHERE id = 'c-v7'").get();
  assert.equal(c.data_json, '{"16":{}}');
  assert.equal(c.conflict_of_id, null);

  // Calling v8 up() directly again is idempotent.
  const v8 = MIGRATIONS.find((m) => m.version === 8);
  v8.up(store.db);

  // Partial unique index on sync_conflicts(owner_id, copy_entity_id)
  store.db
    .prepare(
      `INSERT INTO sync_conflicts (id, owner_id, entity_type, entity_id, copy_entity_id, created_at)
       VALUES ('cf1', '1', 'chart', 'c1', 'copy-1', '2026-01-01')`
    )
    .run();
  assert.throws(() => {
    store.db
      .prepare(
        `INSERT INTO sync_conflicts (id, owner_id, entity_type, entity_id, copy_entity_id, created_at)
         VALUES ('cf2', '1', 'chart', 'c1', 'copy-1', '2026-01-02')`
      )
      .run();
  }, /UNIQUE/);
  // NULL copy_entity_id allows multiple conflicts for the same owner.
  store.db
    .prepare(
      `INSERT INTO sync_conflicts (id, owner_id, entity_type, entity_id, copy_entity_id, created_at)
       VALUES ('cf3', '1', 'patient', 'p1', NULL, '2026-01-01')`
    )
    .run();
  store.db
    .prepare(
      `INSERT INTO sync_conflicts (id, owner_id, entity_type, entity_id, copy_entity_id, created_at)
       VALUES ('cf4', '1', 'patient', 'p1', NULL, '2026-01-02')`
    )
    .run();

  store.db.close();
  const reopened = open(dir);
  assert.equal(currentVersion(reopened.db), LATEST_VERSION);
  assert.equal(reopened.db.prepare("SELECT name FROM patients WHERE id = 'p-v7'").get().name, '老患者');
});

test('binding unique constraint, updates, and markUnbound epoch bump', (t) => {
  const store = open(tempDir(t));
  const cipher = makeFakeCipher();

  const b1 = store.sync.upsertBinding('1', {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-u-1',
    server_account_label: 'alice@example.com',
    device_id: 'dev-1',
    last_seq: 42,
    state: 'active',
  });
  assert.equal(b1.binding_epoch, 0);
  assert.equal(b1.state, 'active');

  // Same local user updating binding is allowed.
  const b1u = store.sync.upsertBinding('1', { last_seq: 50, last_error: null });
  assert.equal(b1u.last_seq, 50);
  assert.equal(b1u.server_user_id, 'srv-u-1');

  // Epoch cannot move backwards.
  store.sync.upsertBinding('1', { binding_epoch: 2 });
  assert.throws(() => store.sync.upsertBinding('1', { binding_epoch: 1 }), /不能回退/);

  // Second local user binding the same (server_origin, server_user_id) is rejected.
  assert.throws(
    () =>
      store.sync.upsertBinding('2', {
        server_origin: DEFAULT_SERVER_URL,
        server_user_id: 'srv-u-1',
        state: 'active',
      }),
    (err) => err.code === 'SYNC_ACCOUNT_ALREADY_BOUND'
  );

  // Same server_user_id on a different origin is allowed.
  const otherOrigin = store.sync.upsertBinding('2', {
    server_origin: 'https://other.example.com',
    server_user_id: 'srv-u-1',
    state: 'active',
  });
  assert.equal(otherOrigin.server_origin, 'https://other.example.com');

  // Save a secret and then markUnbound: clears server/device/last_seq/secret, increments epoch.
  store.sync.saveSecret('1', { access_token: 'tok-1', refresh_token: 'ref-1' }, cipher);
  assert.ok(store.sync.loadSecret('1', cipher));
  const unbound = store.sync.markUnbound('1');
  assert.equal(unbound.state, 'unbound');
  assert.equal(unbound.binding_epoch, 3);
  assert.equal(unbound.server_origin, null);
  assert.equal(unbound.server_user_id, null);
  assert.equal(unbound.server_account_label, null);
  assert.equal(unbound.device_id, null);
  assert.equal(unbound.last_seq, 0);
  assert.equal(store.sync.loadSecret('1', cipher), null);

  // Now local user 2 can bind the released (DEFAULT_SERVER_URL, srv-u-1).
  const rebound = store.sync.upsertBinding('2', {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-u-1',
    state: 'active',
  });
  assert.equal(rebound.server_user_id, 'srv-u-1');
  // Local user 1 can bind a new account without resetting epoch.
  const b1New = store.sync.upsertBinding('1', {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-u-2',
    state: 'preflight_pending',
  });
  assert.equal(b1New.binding_epoch, 3);
});

test('safeStorage cipher: round-trip, no plaintext, unavailable error, corrupt cleanup', (t) => {
  const store = open(tempDir(t));
  const cipher = makeFakeCipher();
  const payload = {
    access_token: 'super-secret-access-token-xyz',
    refresh_token: 'super-secret-refresh-token-abc',
    expires_at: '2026-12-23T00:00:00Z',
    scope: 'sync:read sync:write',
    device_id: 'dev-123',
    server_user_id: 'user-456',
    server_origin: DEFAULT_SERVER_URL,
  };

  store.sync.saveSecret('1', payload, cipher);
  const rawRow = store.db
    .prepare('SELECT ciphertext FROM sync_secrets WHERE local_user_id = ?')
    .get('1');
  const rawBuf = Buffer.from(rawRow.ciphertext);
  assert.equal(rawBuf.includes(Buffer.from('super-secret-access-token-xyz')), false);
  assert.equal(rawBuf.includes(Buffer.from('super-secret-refresh-token-abc')), false);

  assert.deepEqual(store.sync.loadSecret('1', cipher), payload);

  // Unavailable cipher refuses to save and writes no row.
  const unavailable = makeFakeCipher({ available: false });
  assert.throws(
    () => store.sync.saveSecret('2', payload, unavailable),
    (err) => err.code === 'SYNC_SECRET_UNAVAILABLE'
  );
  assert.equal(
    store.db.prepare('SELECT * FROM sync_secrets WHERE local_user_id = ?').get('2'),
    undefined
  );

  // Decrypt failure returns null and removes the corrupted row.
  const broken = makeFakeCipher({ failDecrypt: true });
  assert.equal(store.sync.loadSecret('1', broken), null);
  assert.equal(
    store.db.prepare('SELECT * FROM sync_secrets WHERE local_user_id = ?').get('1'),
    undefined
  );

  // Invalid JSON inside ciphertext also deletes the corrupted row.
  store.db
    .prepare('INSERT INTO sync_secrets (local_user_id, ciphertext, updated_at) VALUES (?, ?, ?)')
    .run('3', cipher.encryptString('{not-json'), '2026-01-01');
  assert.equal(store.sync.loadSecret('3', cipher), null);
  assert.equal(
    store.db.prepare('SELECT * FROM sync_secrets WHERE local_user_id = ?').get('3'),
    undefined
  );
});

test('validateServerUrl and server URL persistence', (t) => {
  assert.equal(DEFAULT_SERVER_URL, 'https://periochart.gingiva.top:18443');
  assert.equal(validateServerUrl(DEFAULT_SERVER_URL), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl(`${DEFAULT_SERVER_URL}/`), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl('https://sync.example.com:443/'), 'https://sync.example.com');

  for (const ok of [
    'http://127.0.0.1:8000',
    'http://127.0.0.1:8000/',
    'http://localhost:8000',
    'http://clinic.local:8080',
    'http://10.0.0.1:8000',
    'http://172.16.0.1:8000',
    'http://172.31.255.254:8000',
    'http://192.168.1.50:8000',
  ]) {
    assert.ok(validateServerUrl(ok).startsWith('http://'), `expected valid: ${ok}`);
  }

  for (const bad of [
    '',
    'not-a-url',
    'ftp://example.com',
    'http://example.com',
    'http://periochart.gingiva.top:18443',
    'http://172.15.0.1:8000',
    'http://172.32.0.1:8000',
    'http://192.169.1.1:8000',
    'http://.local:8000',
    'https://example.com/api',
    'https://example.com//',
    'https://example.com?a=1',
    'https://example.com?',
    'https://example.com#hash',
    'https://example.com#',
    'https://user:pass@example.com',
    'https://user@example.com',
  ]) {
    assert.throws(() => validateServerUrl(bad), /./, `expected rejected: ${bad}`);
  }

  const store = open(tempDir(t));
  assert.equal(store.sync.getServerUrl(), DEFAULT_SERVER_URL);
  const saved = store.sync.setServerUrl('http://192.168.1.20:8080/');
  assert.equal(saved, 'http://192.168.1.20:8080');
  assert.equal(store.sync.getServerUrl(), 'http://192.168.1.20:8080');
});

test('dirty_fields helpers preserve NULL semantics and deduplicate', () => {
  assert.equal(parseDirtyFields(null), null);
  assert.equal(parseDirtyFields('invalid'), null);
  assert.deepEqual(parseDirtyFields('["a","b","a"]'), ['a', 'b']);
  assert.deepEqual(parseDirtyFields('[]'), []);

  assert.equal(mergeDirtyFields(null, ['phone']), null);
  assert.equal(mergeDirtyFields('[]', ['phone']), '["phone"]');
  assert.equal(mergeDirtyFields('["name"]', ['phone', 'name']), '["name","phone"]');
});

test('field-level dirty tracking for patients, charts, cascades, batch import, and touchPatient', (t) => {
  const dir = tempDir(t);
  const store = open(dir);
  store.authCreateUser('doctor', 'password-123');

  // Create patient: dirty=1, all sync fields, local_rev=1, base_version=NULL
  const patient = store.patientsCreate({ name: '张三', record_no: 'P001', phone: '13800000001' });
  let pRow = store.db.prepare('SELECT * FROM patients WHERE id = ?').get(patient.id);
  assert.equal(pRow.dirty, 1);
  assert.deepEqual(parseDirtyFields(pRow.dirty_fields), [...PATIENT_SYNC_FIELDS]);
  assert.equal(pRow.local_rev, 1);
  assert.equal(pRow.base_version, null);

  // Simulate synced clean row.
  store.db
    .prepare("UPDATE patients SET dirty = 0, dirty_fields = '[]', base_version = 1 WHERE id = ?")
    .run(patient.id);

  // Update one field -> only that field recorded, local_rev incremented.
  store.patientsUpdate(patient.id, { phone: '13800000002' });
  pRow = store.db.prepare('SELECT * FROM patients WHERE id = ?').get(patient.id);
  assert.equal(pRow.dirty, 1);
  assert.deepEqual(parseDirtyFields(pRow.dirty_fields), ['phone']);
  assert.equal(pRow.local_rev, 2);
  assert.equal(pRow.version, 2);
  assert.equal(pRow.base_version, 1);

  // No-op update -> no new dirty field, local_rev unchanged, version still bumps.
  store.patientsUpdate(patient.id, { phone: '13800000002' });
  pRow = store.db.prepare('SELECT * FROM patients WHERE id = ?').get(patient.id);
  assert.deepEqual(parseDirtyFields(pRow.dirty_fields), ['phone']);
  assert.equal(pRow.local_rev, 2);
  assert.equal(pRow.version, 3);

  // Create chart -> chart dirty all fields; patient is NOT marked dirty and version NOT bumped.
  store.db
    .prepare(
      "UPDATE patients SET dirty = 0, dirty_fields = '[]', local_rev = 10, version = 3 WHERE id = ?"
    )
    .run(patient.id);
  const chart = store.chartsCreate(patient.id, {
    chart_date: '2026-12-20',
    data: { 16: { mobility: 1 } },
    bone_loss_percent: 25,
    smoking: 'none',
    systemic: 'none',
    visible_items: ['bop', 'pd'],
  });
  pRow = store.db.prepare('SELECT * FROM patients WHERE id = ?').get(patient.id);
  assert.equal(pRow.dirty, 0);
  assert.deepEqual(parseDirtyFields(pRow.dirty_fields), []);
  assert.equal(pRow.local_rev, 10);
  assert.equal(pRow.version, 3);

  let cRow = store.db.prepare('SELECT * FROM charts WHERE id = ?').get(chart.id);
  assert.equal(cRow.dirty, 1);
  assert.deepEqual(parseDirtyFields(cRow.dirty_fields), [...CHART_SYNC_FIELDS]);
  assert.equal(cRow.local_rev, 1);
  assert.equal(cRow.base_version, null);

  // Clean chart and update single fields individually.
  store.db
    .prepare("UPDATE charts SET dirty = 0, dirty_fields = '[]', base_version = 4 WHERE id = ?")
    .run(chart.id);

  // Reordered visible_items normalizes identically -> no dirty change.
  store.chartsUpdate(chart.id, { visible_items: ['pd', 'bop'], bone_loss_percent: '25.0' });
  cRow = store.db.prepare('SELECT * FROM charts WHERE id = ?').get(chart.id);
  assert.equal(cRow.dirty, 0);
  assert.deepEqual(parseDirtyFields(cRow.dirty_fields), []);
  assert.equal(cRow.local_rev, 1);

  // Change smoking -> only smoking dirty.
  store.chartsUpdate(chart.id, { smoking: 'heavy' });
  cRow = store.db.prepare('SELECT * FROM charts WHERE id = ?').get(chart.id);
  assert.equal(cRow.dirty, 1);
  assert.deepEqual(parseDirtyFields(cRow.dirty_fields), ['smoking']);
  assert.equal(cRow.local_rev, 2);

  // Change data -> merges data.
  store.chartsUpdate(chart.id, { data: { 16: { mobility: 2 } } });
  cRow = store.db.prepare('SELECT * FROM charts WHERE id = ?').get(chart.id);
  assert.deepEqual(parseDirtyFields(cRow.dirty_fields), ['smoking', 'data']);
  assert.equal(cRow.local_rev, 3);

  // touchPatient on chartUpdate / chartDelete still leaves patient clean.
  pRow = store.db.prepare('SELECT * FROM patients WHERE id = ?').get(patient.id);
  assert.equal(pRow.dirty, 0);
  assert.equal(pRow.version, 3);

  // Delete chart -> dirty=1, local_rev+1, patient stays clean.
  store.db
    .prepare("UPDATE charts SET dirty = 0, dirty_fields = '[]' WHERE id = ?")
    .run(chart.id);
  store.chartsDelete(chart.id);
  cRow = store.db.prepare('SELECT * FROM charts WHERE id = ?').get(chart.id);
  assert.equal(cRow.dirty, 1);
  assert.equal(cRow.local_rev, 4);
  assert.ok(cRow.deleted_at);
  assert.equal(store.db.prepare('SELECT dirty FROM patients WHERE id = ?').get(patient.id).dirty, 0);

  // Cascade delete patient -> soft deletes active chart with dirty=1, local_rev+1.
  const chart2 = store.chartsCreate(patient.id, { chart_date: '2026-12-21', data: {} });
  store.db
    .prepare("UPDATE charts SET dirty = 0, dirty_fields = '[]' WHERE id = ?")
    .run(chart2.id);
  store.db
    .prepare("UPDATE patients SET dirty = 0, dirty_fields = '[]' WHERE id = ?")
    .run(patient.id);
  store.patientsDelete(patient.id);
  pRow = store.db.prepare('SELECT * FROM patients WHERE id = ?').get(patient.id);
  const c2Row = store.db.prepare('SELECT * FROM charts WHERE id = ?').get(chart2.id);
  assert.equal(pRow.dirty, 1);
  assert.equal(pRow.local_rev, 11);
  assert.equal(c2Row.dirty, 1);
  assert.equal(c2Row.local_rev, 2);

  // Batch import overwrite: only changed patient fields marked dirty, old chart soft-deleted dirty=1, new chart all dirty.
  const p2 = store.patientsCreate({ name: '李四', record_no: 'P002', gender: 'male' });
  const cOld = store.chartsCreate(p2.id, { chart_date: '2026-12-20', data: {} });
  store.db
    .prepare("UPDATE patients SET dirty = 0, dirty_fields = '[]', local_rev = 5 WHERE id = ?")
    .run(p2.id);
  store.db
    .prepare("UPDATE charts SET dirty = 0, dirty_fields = '[]', local_rev = 3 WHERE id = ?")
    .run(cOld.id);

  store.patientsBatchImport({
    conflict_strategy: 'overwrite',
    package: {
      format: 'perio-chart-patient-export',
      schema_version: 1,
      patients: [
        {
          record_no: 'P002',
          name: '李四',
          gender: 'male',
          birth_date: '',
          phone: '13900000000',
          id_card: '',
          charts: [{ chart_date: '2026-12-22', data: { 11: {} } }],
        },
        {
          record_no: 'P003',
          name: '王五',
          gender: 'female',
          charts: [{ chart_date: '2026-12-22', data: {} }],
        },
      ],
    },
  });
  const p2Row = store.db.prepare('SELECT * FROM patients WHERE id = ?').get(p2.id);
  assert.equal(p2Row.dirty, 1);
  assert.deepEqual(parseDirtyFields(p2Row.dirty_fields), ['phone']);
  assert.equal(p2Row.local_rev, 6);
  const cOldRow = store.db.prepare('SELECT * FROM charts WHERE id = ?').get(cOld.id);
  assert.ok(cOldRow.deleted_at);
  assert.equal(cOldRow.dirty, 1);
  assert.equal(cOldRow.local_rev, 4);
  const p3Row = store.db.prepare("SELECT * FROM patients WHERE record_no = 'P003'").get();
  assert.deepEqual(parseDirtyFields(p3Row.dirty_fields), [...PATIENT_SYNC_FIELDS]);
  assert.equal(p3Row.local_rev, 1);
  assert.equal(p3Row.base_version, null);

  // Migrated v7 row (dirty=1, dirty_fields=NULL) stays NULL on partial edit.
  store.db
    .prepare(
      `INSERT INTO patients (id, owner_id, record_no, name, dirty, dirty_fields, local_rev,
         created_at, updated_at)
       VALUES ('legacy-row', ?, 'LEG1', '旧行', 1, NULL, 0, '2026-01-01', '2026-01-01')`
    )
    .run(store.currentOwnerId());
  store.patientsUpdate('legacy-row', { phone: '13700000000' });
  const legRow = store.db.prepare("SELECT * FROM patients WHERE id = 'legacy-row'").get();
  assert.equal(legRow.dirty_fields, null);
  assert.equal(legRow.local_rev, 1);
});

test('importLegacyIfPresent sets dirty=1, full dirty_fields, local_rev=1, base_version=NULL', (t) => {
  const dir = tempDir(t);
  const legacyPath = join(dir, 'perio.db');
  const legacy = new DatabaseSync(legacyPath);
  legacy.exec(`
    CREATE TABLE patients (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL DEFAULT 0,
      record_no TEXT NOT NULL, name TEXT NOT NULL, gender TEXT NOT NULL DEFAULT '',
      birth_date TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE charts (id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL DEFAULT 0,
      patient_id INTEGER NOT NULL, chart_date TEXT NOT NULL, data_json TEXT NOT NULL,
      bone_loss_percent REAL, smoking TEXT NOT NULL DEFAULT '', systemic TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO patients VALUES (1, 0, 'OLD1', '导入患者', 'male', '1970-01-01', '2026-01-01', '2026-01-01');
    INSERT INTO charts VALUES (1, 0, 1, '2026-01-02', '{"teeth":{}}', 20, 'none', 'none', '2026-01-02', '2026-01-02');
  `);
  legacy.close();

  const store = open(dir);
  const p = store.db.prepare("SELECT * FROM patients WHERE record_no = 'OLD1'").get();
  const c = store.db.prepare('SELECT * FROM charts WHERE patient_id = ?').get(p.id);
  assert.equal(p.dirty, 1);
  assert.deepEqual(parseDirtyFields(p.dirty_fields), [...PATIENT_SYNC_FIELDS]);
  assert.equal(p.local_rev, 1);
  assert.equal(p.base_version, null);
  assert.equal(c.dirty, 1);
  assert.deepEqual(parseDirtyFields(c.dirty_fields), [...CHART_SYNC_FIELDS]);
  assert.equal(c.local_rev, 1);
  assert.equal(c.base_version, null);
});

test('local password guards: requirePasswordSet and block clearing while sync-bound', async (t) => {
  const store = open(tempDir(t));
  const { user } = store.authCreateUser('alice', '');
  assert.equal(store.auth.hasPassword(user.id), false);
  assert.throws(
    () => store.auth.requirePasswordSet(),
    (err) => err.code === 'LOCAL_PASSWORD_REQUIRED'
  );

  // Set password -> requirePasswordSet passes.
  await store.authChangePassword('', 'password-1');
  assert.equal(store.auth.hasPassword(user.id), true);
  assert.equal(store.auth.requirePasswordSet(), true);

  // Bind user -> clearing password blocked, changing to non-empty allowed.
  store.sync.upsertBinding(user.id, {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-alice',
    state: 'active',
  });
  await assert.rejects(
    () => store.authChangePassword('password-1', ''),
    (err) => err.code === 'PASSWORD_CLEAR_BLOCKED_SYNC_BOUND'
  );
  assert.equal(store.auth.hasPassword(user.id), true);

  const changed = await store.authChangePassword('password-1', 'password-2');
  assert.equal(changed.hasPassword, true);

  // Unbind -> clearing password works again.
  store.sync.markUnbound(user.id);
  const cleared = await store.authChangePassword('password-2', '');
  assert.equal(cleared.hasPassword, false);
  assert.equal(store.auth.hasPassword(user.id), false);

  // Unmigrated v7 DB without sync_bindings table: isSyncBound safely returns false.
  const raw = new DatabaseSync(':memory:');
  for (const m of MIGRATIONS.filter((x) => x.version <= 7)) {
    m.up(raw);
    raw.exec(`PRAGMA user_version = ${m.version}`);
  }
  const legacyStore = createStore(raw, { loginDelayMs: 1 });
  legacyStore.authCreateUser('olduser', 'password-1');
  assert.equal(legacyStore.sync.isBound(legacyStore.currentOwnerId()), false);
  const legacyCleared = await legacyStore.authChangePassword('password-1', '');
  assert.equal(legacyCleared.hasPassword, false);

  // Direct createDesktopAuth also works with default isSyncBound.
  const standaloneAuth = createDesktopAuth(raw, { loginDelayMs: 1 });
  assert.equal(standaloneAuth.hasPassword('999'), false);
});

test('local_user_settings CRUD/dirty and countsForOwner', (t) => {
  const store = open(tempDir(t));
  const { user } = store.authCreateUser('alice', 'password-1');
  const owner = user.id;

  const created = store.sync.setSetting(owner, 'ui.tooth_numbering', 'fdi');
  assert.equal(created.value, 'fdi');
  assert.equal(created.version, 1);
  assert.equal(created.dirty, 1);
  assert.equal(created.local_rev, 1);
  assert.deepEqual(parseDirtyFields(created.dirty_fields), ['key', 'value']);

  // Reset to clean, then update -> dirty_fields contains both key & value, version & local_rev bump.
  store.db
    .prepare(
      "UPDATE local_user_settings SET dirty = 0, dirty_fields = '[]' WHERE owner_id = ? AND key = ?"
    )
    .run(owner, 'ui.tooth_numbering');
  const updated = store.sync.setSetting(owner, 'ui.tooth_numbering', 'universal');
  assert.equal(updated.value, 'universal');
  assert.equal(updated.version, 2);
  assert.equal(updated.dirty, 1);
  assert.equal(updated.local_rev, 2);
  assert.deepEqual(parseDirtyFields(updated.dirty_fields), ['key', 'value']);

  // Add business rows + outbox + conflicts for countsForOwner.
  const p = store.patientsCreate({ name: '甲', record_no: 'C001' });
  store.chartsCreate(p.id, { chart_date: '2026-12-20', data: {} });
  store.db
    .prepare(
      `INSERT INTO sync_outbox (id, mutation_id, owner_id, binding_epoch, entity_type, entity_id,
         op, client_updated_at, status)
       VALUES ('o1', 'm1', ?, 0, 'patient', ?, 'upsert', '2026-12-20', 'pending'),
              ('o2', 'm2', ?, 0, 'patient', ?, 'upsert', '2026-12-20', 'failed_retryable'),
              ('o3', 'm3', ?, 0, 'patient', ?, 'upsert', '2026-12-20', 'failed_permanent')`
    )
    .run(owner, p.id, owner, p.id, owner, p.id);
  store.db
    .prepare(
      `INSERT INTO sync_conflicts (id, owner_id, entity_type, entity_id, message, created_at, read_at)
       VALUES ('cf1', ?, 'chart', 'c1', '冲突1', '2026-12-20', NULL),
              ('cf2', ?, 'chart', 'c2', '冲突2', '2026-12-20', '2026-12-21')`
    )
    .run(owner, owner);

  const counts = store.sync.countsForOwner(owner);
  assert.deepEqual(counts, {
    patients: 1,
    charts: 1,
    mergedViews: 0,
    settings: 1,
    dirtyPatients: 1,
    dirtyCharts: 1,
    dirtyMergedViews: 0,
    dirtySettings: 1,
    dirtyTotal: 3,
    pendingOutbox: 2,
    unreadConflicts: 1,
  });

  // Soft-delete setting.
  assert.deepEqual(store.sync.deleteSetting(owner, 'ui.tooth_numbering'), { deleted: true });
  assert.equal(store.sync.getSetting(owner, 'ui.tooth_numbering'), null);
  const deleted = store.sync.getSetting(owner, 'ui.tooth_numbering', { includeDeleted: true });
  assert.ok(deleted.deleted_at);
  assert.equal(deleted.dirty, 1);
  assert.equal(deleted.local_rev, 3);
  assert.equal(store.sync.countsForOwner(owner).settings, 0);
  assert.equal(store.sync.countsForOwner(owner).dirtySettings, 1);
});

test('authDeleteUser clears sync tables for deleted owner without affecting others', async (t) => {
  const store = open(tempDir(t));
  const cipher = makeFakeCipher();

  const { user: alice } = store.authCreateUser('alice', 'password-1');
  const aOwner = alice.id;
  store.sync.upsertBinding(aOwner, {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-alice',
    state: 'active',
  });
  store.sync.saveSecret(aOwner, { access_token: 'tok-a' }, cipher);
  store.sync.setSetting(aOwner, 'theme', 'dark');
  store.db
    .prepare(
      `INSERT INTO sync_outbox (id, mutation_id, owner_id, binding_epoch, entity_type, entity_id,
         op, client_updated_at)
       VALUES ('oa1', 'ma1', ?, 0, 'patient', 'pa1', 'upsert', '2026-12-20')`
    )
    .run(aOwner);
  store.db
    .prepare(
      `INSERT INTO sync_conflicts (id, owner_id, entity_type, entity_id, created_at)
       VALUES ('cfa1', ?, 'chart', 'ca1', '2026-12-20')`
    )
    .run(aOwner);

  store.authLogout();
  const { user: bob } = store.authCreateUser('bob', 'password-2');
  const bOwner = bob.id;
  store.sync.upsertBinding(bOwner, {
    server_origin: DEFAULT_SERVER_URL,
    server_user_id: 'srv-bob',
    state: 'active',
  });
  store.sync.saveSecret(bOwner, { access_token: 'tok-b' }, cipher);
  store.sync.setSetting(bOwner, 'theme', 'light');
  store.db
    .prepare(
      `INSERT INTO sync_outbox (id, mutation_id, owner_id, binding_epoch, entity_type, entity_id,
         op, client_updated_at)
       VALUES ('ob1', 'mb1', ?, 0, 'patient', 'pb1', 'upsert', '2026-12-20')`
    )
    .run(bOwner);
  store.db
    .prepare(
      `INSERT INTO sync_conflicts (id, owner_id, entity_type, entity_id, created_at)
       VALUES ('cfb1', ?, 'chart', 'cb1', '2026-12-20')`
    )
    .run(bOwner);
  const bobPatient = store.patientsCreate({ name: '乙', record_no: 'B001' });
  store.db
    .prepare("UPDATE patients SET dirty = 0, local_rev = 2 WHERE id = ?")
    .run(bobPatient.id);

  // Delete Bob.
  await store.authDeleteUser('password-2');

  assert.equal(store.sync.getBinding(bOwner), null);
  assert.equal(store.sync.loadSecret(bOwner, cipher), null);
  assert.equal(
    store.db.prepare('SELECT COUNT(*) AS c FROM sync_outbox WHERE owner_id = ?').get(bOwner).c,
    0
  );
  assert.equal(
    store.db.prepare('SELECT COUNT(*) AS c FROM sync_conflicts WHERE owner_id = ?').get(bOwner).c,
    0
  );
  assert.equal(
    store.db.prepare('SELECT COUNT(*) AS c FROM local_user_settings WHERE owner_id = ?').get(bOwner)
      .c,
    0
  );
  const tomb = store.db.prepare('SELECT deleted_at, dirty, local_rev FROM patients WHERE id = ?').get(bobPatient.id);
  assert.ok(tomb.deleted_at);
  assert.equal(tomb.dirty, 1);
  assert.equal(tomb.local_rev, 3);

  // Alice's sync state is untouched.
  assert.equal(store.sync.getBinding(aOwner).server_user_id, 'srv-alice');
  assert.deepEqual(store.sync.loadSecret(aOwner, cipher), { access_token: 'tok-a' });
  assert.equal(store.sync.getSetting(aOwner, 'theme').value, 'dark');
  assert.equal(
    store.db.prepare('SELECT COUNT(*) AS c FROM sync_outbox WHERE owner_id = ?').get(aOwner).c,
    1
  );
  assert.equal(
    store.db.prepare('SELECT COUNT(*) AS c FROM sync_conflicts WHERE owner_id = ?').get(aOwner).c,
    1
  );
});
