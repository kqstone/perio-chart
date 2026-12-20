// Desktop multi-user local auth: user list, optional password (empty =
// click to log in), per-user data isolation, legacy data claiming,
// IPC gating, password set/change/clear, user deletion.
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

test('create users, empty password click-login, password login, isolation', async (t) => {
  const store = open(tempDir(t));
  assert.equal(store.configGet().authMode, 'local');
  assert.deepEqual(store.authStatus().users, []);
  assert.equal(store.authStatus().hasUser, false);
  assert.ok(store.authStatus().dbPath.endsWith('perio-v2.sqlite'));

  assert.throws(() => store.authCreateUser('  ', ''), /用户名/);
  assert.throws(() => store.authCreateUser('alice', 'short'), /至少 8 位/);

  // First user with a password; creating logs in as them.
  const { user: alice } = store.authCreateUser('alice', 'password-1');
  assert.equal(alice.has_password, true);
  assert.equal(store.authStatus().authenticated, true);
  const row = store.db.prepare('SELECT * FROM local_user WHERE username = ?').get('alice');
  assert.notEqual(row.password_hash, 'password-1');
  assert.match(row.password_hash, /^scrypt\$/);
  const alicePatient = store.patientsCreate({ name: '甲患者', record_no: 'A001' });
  store.chartsCreate(alicePatient.id, { chart_date: '2026-12-20', data: {} });

  // Second user, empty password: stored as NULL marker, click-login.
  store.authLogout();
  const { user: bob } = store.authCreateUser('bob', '');
  assert.equal(bob.has_password, false);
  const bobRow = store.db.prepare('SELECT * FROM local_user WHERE username = ?').get('bob');
  assert.equal(bobRow.password_hash, null);
  assert.equal(bobRow.password_salt, null);

  // Isolation: bob sees none of alice's data, same record_no is fine.
  assert.equal(store.patientsList('', 20, 0).total, 0);
  assert.throws(() => store.patientsGet(alicePatient.id), /未找到/);
  const bobPatient = store.patientsCreate({ name: '乙患者', record_no: 'A001' });
  assert.equal(store.patientsList('', 20, 0).total, 1);
  assert.equal(store.auditPatient(bobPatient.id).items[0].actor_name, 'bob');

  // Duplicate username rejected (case-insensitive).
  store.authLogout();
  assert.throws(() => store.authCreateUser('ALICE', ''), /已存在/);

  // User list carries hasPassword flags.
  const users = store.authStatus().users;
  assert.equal(users.length, 2);
  assert.equal(users.find((u) => u.username === 'alice').hasPassword, true);
  assert.equal(users.find((u) => u.username === 'bob').hasPassword, false);

  // Empty-password click login by id, no password needed.
  const bobId = users.find((u) => u.username === 'bob').id;
  const loggedBob = await store.authLogin(bobId, '');
  assert.equal(loggedBob.user.username, 'bob');
  assert.equal(store.patientsList('', 20, 0).total, 1);
  store.authLogout();

  // Password user: wrong password rejected, right one in, data back.
  const aliceId = users.find((u) => u.username === 'alice').id;
  await assert.rejects(() => store.authLogin(aliceId, 'wrong-password'), /不正确/);
  await assert.rejects(() => store.authLogin(aliceId, ''), /不正确/);
  assert.equal(store.authStatus().authenticated, false);
  await store.authLogin(aliceId, 'password-1');
  assert.equal(store.patientsGet(alicePatient.id).name, '甲患者');
  assert.equal(store.patientsList('', 20, 0).total, 1);
});

test('set, change and clear password', async (t) => {
  const store = open(tempDir(t));
  store.authCreateUser('carol', '');
  // Set a password on a passwordless user (no current password needed).
  await store.authChangePassword('', 'password-9');
  store.authLogout();
  const carolId = store.authStatus().users[0].id;
  await assert.rejects(() => store.authLogin(carolId, ''), /不正确/);
  await store.authLogin(carolId, 'password-9');
  // Wrong current password cannot change/clear.
  await assert.rejects(() => store.authChangePassword('nope-nope', ''), /当前密码不正确/);
  await assert.rejects(() => store.authChangePassword('password-9', 'short'), /至少 8 位/);
  // Clear back to click-login.
  await store.authChangePassword('password-9', '');
  store.authLogout();
  assert.equal(store.authStatus().users[0].hasPassword, false);
  await store.authLogin(carolId, '');
  assert.equal(store.authStatus().user.username, 'carol');
});

test('delete user soft-deletes their data; last user cannot be deleted', async (t) => {
  const store = open(tempDir(t));
  store.authCreateUser('alice', 'password-1');
  const patient = store.patientsCreate({ name: '甲', record_no: 'D001' });
  await assert.rejects(() => store.authDeleteUser('password-1'), /最后一个用户/);

  store.authLogout();
  store.authCreateUser('bob', '');
  store.patientsCreate({ name: '乙', record_no: 'D002' });
  await store.authDeleteUser('');
  assert.equal(store.authStatus().authenticated, false);
  assert.deepEqual(store.authStatus().users.map((u) => u.username), ['alice']);
  const tombstone = store.db
    .prepare("SELECT deleted_at FROM patients WHERE record_no = 'D002'")
    .get();
  assert.ok(tombstone.deleted_at);

  // Alice and her data are untouched.
  const aliceId = store.authStatus().users[0].id;
  await store.authLogin(aliceId, 'password-1');
  assert.equal(store.patientsGet(patient.id).name, '甲');
});

test('session is memory-only: reopening shows user list, not logged in', async (t) => {
  const dir = tempDir(t);
  const first = open(dir);
  first.authCreateUser('alice', '');
  const patient = first.patientsCreate({ name: '张三', record_no: 'A001' });

  const reopened = open(dir);
  assert.equal(reopened.authStatus().hasUser, true);
  assert.equal(reopened.authStatus().authenticated, false);
  assert.equal(reopened.authStatus().users.length, 1);
  await reopened.authLogin(reopened.authStatus().users[0].id, '');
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

  assert.equal(handlers['perio:configGet'](evt).authMode, 'local');
  assert.deepEqual(handlers['perio:authStatus'](evt).users, []);

  for (const call of [
    () => handlers['perio:patientsList'](evt, '', 20, 0),
    () => handlers['perio:patientsCreate'](evt, { name: '张三' }),
    () => handlers['perio:chartsCreate'](evt, 'x', {}),
    () => handlers['perio:auditPatient'](evt, 'x', 10),
    () => handlers['perio:authChangePassword'](evt, 'a', 'b'),
    () => handlers['perio:authDeleteUser'](evt, ''),
    () => handlers['perio:authLogout'](evt),
    () => handlers['print-preview'](evt),
  ]) {
    assert.throws(call, /未登录/);
  }
  assert.equal(printed, false);

  handlers['perio:authCreateUser'](evt, 'alice', '');
  const patient = handlers['perio:patientsCreate'](evt, { name: '张三', record_no: 'A001' });
  assert.equal(handlers['perio:patientsList'](evt, '', 20, 0).total, 1);
  handlers['print-preview'](evt);
  assert.equal(printed, true);

  handlers['perio:authLogout'](evt);
  assert.throws(() => handlers['perio:patientsGet'](evt, patient.id), /未登录/);
  const aliceId = handlers['perio:authStatus'](evt).users[0].id;
  await handlers['perio:authLogin'](evt, aliceId, '');
  assert.equal(handlers['perio:patientsGet'](evt, patient.id).name, '张三');
});

test('v3 single-user database migrates: data assigned to that user', async (t) => {
  const dir = tempDir(t);
  const legacy = new DatabaseSync(join(dir, 'perio-v2.sqlite'));
  for (const migration of MIGRATIONS.filter((m) => m.version <= 3)) {
    migration.up(legacy);
    legacy.exec(`PRAGMA user_version = ${migration.version}`);
  }
  legacy
    .prepare(
      `INSERT INTO local_user (id, username, password_salt, password_hash, created_at, updated_at)
       VALUES (1, 'alice', 'c2FsdA==', 'scrypt$16384$8$1$AAAA', '2026-01-01', '2026-01-01')`
    )
    .run();
  legacy
    .prepare(
      `INSERT INTO patients (id, record_no, name, created_at, updated_at)
       VALUES ('p-1', 'OLD1', '旧患者', '2026-01-01', '2026-01-01')`
    )
    .run();
  legacy.close();

  const store = open(dir);
  assert.equal(currentVersion(store.db), LATEST_VERSION);
  assert.ok(existsSync(join(dir, 'perio-v2.v3.bak')), 'pre-upgrade backup taken');
  const users = store.authStatus().users;
  assert.equal(users.length, 1);
  assert.equal(users[0].username, 'alice');
  assert.equal(users[0].hasPassword, true);
  const owner = store.db.prepare("SELECT owner_id FROM patients WHERE id = 'p-1'").get();
  assert.equal(owner.owner_id, users[0].id);
});

test('zero-login data is claimed by the first created user', async (t) => {
  const dir = tempDir(t);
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
  assert.equal(store.authStatus().hasUser, false);
  store.authCreateUser('alice', '');
  assert.equal(store.patientsList('', 20, 0).total, 1);
  assert.equal(store.patientsGet('p-1').name, '旧患者');

  // A second user does not inherit it.
  store.authLogout();
  store.authCreateUser('bob', '');
  assert.equal(store.patientsList('', 20, 0).total, 0);
});
