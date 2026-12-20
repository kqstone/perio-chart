// Desktop single-user login: registration, login, IPC gating, password
// change, audit actor, and zero-login data surviving the upgrade.
// Run: node --test "apps/desktop/tests/*.test.mjs"
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { openStore } from '../db/sqlite.mjs';
import { MIGRATIONS, currentVersion, LATEST_VERSION } from '../db/migrations.mjs';
import { createIpcHandlers } from '../ipc.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perio-desktop-auth-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// loginDelayMs: 1 keeps failure-backoff tests fast.
const open = (dir) => openStore({ dataDir: dir, loginDelayMs: 1 });

test('register once, login, wrong password, change password', async (t) => {
  const store = open(tempDir(t));
  assert.equal(store.configGet().authMode, 'local');
  assert.equal(store.configGet().allowRegister, true);
  assert.deepEqual(
    { hasUser: store.authStatus().hasUser, authenticated: store.authStatus().authenticated },
    { hasUser: false, authenticated: false }
  );
  assert.ok(store.authStatus().dbPath.endsWith('perio-v2.sqlite'));

  assert.throws(() => store.authRegister('  ', 'password-1'), /用户名/);
  assert.throws(() => store.authRegister('alice', 'short'), /至少 8 位/);

  const { user } = store.authRegister('alice', 'password-1');
  assert.equal(user.username, 'alice');
  assert.equal(store.authStatus().authenticated, true);
  assert.equal(store.configGet().allowRegister, false);

  // Only one account, ever: logic check and schema constraint both hold.
  assert.throws(() => store.authRegister('bob', 'password-2'), /已注册/);
  assert.throws(() =>
    store.db
      .prepare(
        `INSERT INTO local_user (id, username, password_salt, password_hash, created_at, updated_at)
         VALUES (2, 'bob', 'x', 'y', '2026-01-01', '2026-01-01')`
      )
      .run()
  );
  const row = store.db.prepare('SELECT * FROM local_user').get();
  assert.notEqual(row.password_hash, 'password-1');
  assert.ok(row.password_salt.length > 0);
  assert.match(row.password_hash, /^scrypt\$/);

  store.authLogout();
  assert.equal(store.authStatus().authenticated, false);
  await assert.rejects(() => store.authLogin('alice', 'wrong-password'), /不正确/);
  await assert.rejects(() => store.authLogin('bob', 'password-1'), /不正确/);
  assert.equal(store.authStatus().authenticated, false);

  const logged = await store.authLogin('alice', 'password-1');
  assert.equal(logged.user.username, 'alice');

  await assert.rejects(
    () => store.authChangePassword('not-the-password', 'password-9'),
    /当前密码不正确/
  );
  await assert.rejects(() => store.authChangePassword('password-1', 'short'), /至少 8 位/);
  await store.authChangePassword('password-1', 'password-9');
  store.authLogout();
  await assert.rejects(() => store.authLogin('alice', 'password-1'), /不正确/);
  await store.authLogin('alice', 'password-9');
  assert.equal(store.authStatus().user.username, 'alice');
});

test('session is memory-only: reopening requires login again', async (t) => {
  const dir = tempDir(t);
  const first = open(dir);
  first.authRegister('alice', 'password-1');
  const patient = first.patientsCreate({ name: '张三', record_no: 'A001' });

  const reopened = open(dir);
  assert.equal(reopened.authStatus().hasUser, true);
  assert.equal(reopened.authStatus().authenticated, false);
  assert.equal(reopened.configGet().allowRegister, false);
  await reopened.authLogin('alice', 'password-1');
  assert.equal(reopened.patientsGet(patient.id).name, '张三');
});

test('IPC business and print channels reject while logged out', async (t) => {
  const store = open(tempDir(t));
  let printed = false;
  const handlers = createIpcHandlers(store, {
    printPreview: () => {
      printed = true;
    },
  });
  const evt = {};

  // Open channels work before login.
  assert.equal(handlers['perio:configGet'](evt).authMode, 'local');
  assert.equal(handlers['perio:authStatus'](evt).hasUser, false);

  for (const call of [
    () => handlers['perio:patientsList'](evt, '', 20, 0),
    () => handlers['perio:patientsCreate'](evt, { name: '张三' }),
    () => handlers['perio:chartsCreate'](evt, 'x', {}),
    () => handlers['perio:auditPatient'](evt, 'x', 10),
    () => handlers['perio:authChangePassword'](evt, 'a', 'b'),
    () => handlers['perio:authLogout'](evt),
    () => handlers['print-preview'](evt),
  ]) {
    assert.throws(call, /未登录/);
  }
  assert.equal(printed, false);

  handlers['perio:authRegister'](evt, 'alice', 'password-1');
  const patient = handlers['perio:patientsCreate'](evt, { name: '张三', record_no: 'A001' });
  assert.equal(handlers['perio:patientsList'](evt, '', 20, 0).total, 1);
  handlers['print-preview'](evt);
  assert.equal(printed, true);

  handlers['perio:authLogout'](evt);
  assert.throws(() => handlers['perio:patientsGet'](evt, patient.id), /未登录/);
  await handlers['perio:authLogin'](evt, 'alice', 'password-1');
  assert.equal(handlers['perio:patientsGet'](evt, patient.id).name, '张三');
});

test('audit actor is the logged-in username', (t) => {
  const store = open(tempDir(t));
  store.authRegister('alice', 'password-1');
  const patient = store.patientsCreate({ name: '审计', record_no: 'AUD-1' });
  const items = store.auditPatient(patient.id).items;
  assert.ok(items.length > 0);
  assert.ok(items.every((e) => e.actor_name === 'alice'));
});

test('v2 zero-login database upgrades in place, data retained', async (t) => {
  const dir = tempDir(t);
  // Build a pre-login (schema v2) database with existing business data.
  const legacy = new DatabaseSync(join(dir, 'perio-v2.sqlite'));
  for (const migration of MIGRATIONS.filter((m) => m.version <= 2)) {
    migration.up(legacy);
    legacy.exec(`PRAGMA user_version = ${migration.version}`);
  }
  legacy
    .prepare(
      `INSERT INTO patients (id, record_no, name, created_at, updated_at)
       VALUES ('p-1', 'OLD1', '旧患者', '2026-01-01', '2026-01-01')`
    )
    .run();
  legacy.close();

  const store = open(dir);
  assert.equal(currentVersion(store.db), LATEST_VERSION);
  assert.ok(existsSync(join(dir, 'perio-v2.v2.bak')), 'pre-upgrade backup taken');
  assert.equal(store.authStatus().hasUser, false);

  // Registering does not touch the existing data.
  store.authRegister('alice', 'password-1');
  assert.equal(store.patientsList('', 20, 0).total, 1);
  assert.equal(store.patientsGet('p-1').name, '旧患者');
});
