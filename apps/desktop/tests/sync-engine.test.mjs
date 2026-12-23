// Desktop sync Phase 6 tests: sync engine, outbox freeze/coalescing, debounce/max-wait,
// backoff/jitter/Retry-After, push/pull/snapshot/410, preflight, conflicts, rebind,
// uuidv5 vectors, multi-user isolation, and epoch/context guards.
// Run: node --test "apps/desktop/tests/*.test.mjs"
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openStore } from '../db/sqlite.mjs';
import { createIpcHandlers } from '../ipc.mjs';
import {
  BACKOFF_STEPS_MS,
  DEBOUNCE_MS,
  MAX_WAIT_MS,
  PULL_INTERVAL_MS,
  REBIND_CONFIRM_TEXT,
  REBIND_TOKEN_TTL_MS,
  USER_SETTING_NS,
  computeBackoffMs,
  createSyncEngine,
  userSettingEntityId,
  uuidv5,
} from '../sync/engine.mjs';

const SERVER_ORIGIN = 'http://127.0.0.1:8000';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perio-desktop-sync-engine-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeCipher({ available = true } = {}) {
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

function makeFakeClock(startMs = Date.parse('2026-12-22T12:00:00.000Z')) {
  let current = startMs;
  let nextId = 1;
  const timers = new Map(); // id -> { at, fn, interval }

  const setTimeout = (fn, ms = 0) => {
    const id = nextId++;
    timers.set(id, { at: current + Math.max(0, Number(ms)), fn, interval: null });
    return id;
  };
  const clearTimeout = (id) => timers.delete(id);
  const setInterval = (fn, ms = 0) => {
    const id = nextId++;
    const period = Math.max(1, Number(ms));
    timers.set(id, { at: current + period, fn, interval: period });
    return id;
  };
  const clearInterval = (id) => timers.delete(id);

  async function flushMicrotasks(rounds = 8) {
    for (let i = 0; i < rounds; i += 1) {
      await new Promise((r) => setImmediate(r));
    }
  }

  async function advance(ms) {
    const target = current + ms;
    while (true) {
      let earliest = null;
      for (const [id, entry] of timers.entries()) {
        if (entry.at <= target && (!earliest || entry.at < earliest.entry.at)) {
          earliest = { id, entry };
        }
      }
      if (!earliest) break;
      current = earliest.entry.at;
      if (earliest.entry.interval != null) {
        earliest.entry.at = current + earliest.entry.interval;
      } else {
        timers.delete(earliest.id);
      }
      earliest.entry.fn();
      await flushMicrotasks();
    }
    current = target;
    await flushMicrotasks();
  }

  return {
    now: () => current,
    setNow: (ms) => {
      current = ms;
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    advance,
    flushMicrotasks,
    timerCount: () => timers.size,
  };
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeFakeSyncAuth({ store, cipher, getCurrentLocalUser, onRefresh, onLogout } = {}) {
  let pendingRebind = null;
  let accessToken = 'tok-1';
  let refreshCount = 0;
  let logoutCalls = 0;
  let failRefresh = false;

  return {
    setAccessToken(t) {
      accessToken = t;
    },
    setFailRefresh(flag) {
      failRefresh = flag;
    },
    setPendingRebind(entry) {
      pendingRebind = entry;
    },
    getRefreshCount: () => refreshCount,
    getLogoutCalls: () => logoutCalls,
    status() {
      const u = getCurrentLocalUser();
      const b = u ? store.sync.getBinding(String(u.id)) : null;
      return {
        bound: Boolean(b && b.state !== 'unbound'),
        state: b?.state ?? 'unbound',
        hasLocalPassword: true,
        loginInProgress: false,
        pendingRebind: pendingRebind
          ? {
              currentAccount: pendingRebind.currentAccount,
              newAccount: pendingRebind.newAccount,
              serverOrigin: pendingRebind.serverOrigin,
              expiresAt: new Date(pendingRebind.expiresAt).toISOString(),
            }
          : null,
      };
    },
    async getAccessToken() {
      return accessToken;
    },
    async forceRefresh(userId) {
      refreshCount += 1;
      if (onRefresh) return await onRefresh(userId);
      if (failRefresh) {
        store.sync.upsertBinding(String(userId), {
          state: 'auth_expired',
          last_error: '授权已失效，请重新登录服务器',
        });
        const err = new Error('授权已失效，请重新登录服务器');
        err.code = 'SYNC_AUTH_EXPIRED';
        throw err;
      }
      accessToken = `tok-refreshed-${refreshCount}`;
      return accessToken;
    },
    async logoutSync(userId) {
      logoutCalls += 1;
      if (onLogout) await onLogout(userId);
      store.sync.markUnbound(String(userId));
      return { ok: true };
    },
    getPendingRebind() {
      if (!pendingRebind) return null;
      return {
        currentAccount: pendingRebind.currentAccount,
        newAccount: pendingRebind.newAccount,
        serverOrigin: pendingRebind.serverOrigin,
        expiresAt: new Date(pendingRebind.expiresAt).toISOString(),
      };
    },
    takePendingRebind() {
      const entry = pendingRebind;
      pendingRebind = null;
      return entry;
    },
    async discardPendingRebind() {
      pendingRebind = null;
      return { ok: true, discarded: true };
    },
  };
}

function setupUser(store, { username = 'alice', serverUserId = 'srv-1', state = 'active', lastSeq = 0, deviceId = 'dev-1', cipher } = {}) {
  const { user } = store.authCreateUser(username, 'password-123');
  const localUserId = String(user.id);
  store.sync.upsertBinding(localUserId, {
    server_origin: SERVER_ORIGIN,
    server_user_id: serverUserId,
    server_account_label: username,
    device_id: deviceId,
    last_seq: lastSeq,
    state,
    binding_epoch: 1,
  });
  if (cipher) {
    store.sync.saveSecret(
      localUserId,
      {
        access_token: 'old-acc',
        refresh_token: 'old-ref',
        expires_at: '2099-01-01T00:00:00.000Z',
        device_id: deviceId,
        server_user_id: serverUserId,
        server_origin: SERVER_ORIGIN,
      },
      cipher
    );
  }
  return localUserId;
}

function createMemoryServer({ clock, serverUserId = 'srv-1' } = {}) {
  let seq = 0;
  const changelog = []; // { seq, entity_type, entity_id, op, entity_version, changed_fields, is_conflict_copy, conflict_of_id, source_device_id, created_at }
  const idempotency = new Map(); // mutation_id -> result
  const patients = new Map();
  const charts = new Map();
  const settings = new Map();
  const pushRequests = [];
  const pullRequests = [];
  const snapshotRequests = [];
  const preflightRequests = [];
  const revokeCalls = [];

  const nowIso = () => new Date(clock.now()).toISOString();

  function addEvent(ev) {
    seq += 1;
    changelog.push({
      seq,
      entity_type: ev.entity_type,
      entity_id: ev.entity_id,
      op: ev.op,
      entity_version: ev.entity_version,
      changed_fields: ev.changed_fields ?? null,
      is_conflict_copy: Boolean(ev.is_conflict_copy),
      conflict_of_id: ev.conflict_of_id ?? null,
      source_device_id: ev.source_device_id ?? null,
      created_at: ev.created_at ?? nowIso(),
    });
    return seq;
  }

  function snapshotItems() {
    const out = [];
    for (const p of patients.values()) {
      if (p.deleted_at) continue;
      out.push({
        entity_type: 'patient',
        entity_id: p.id,
        version: p.version,
        server_seq: p.server_seq,
        updated_at: p.updated_at,
        row: { ...p },
      });
    }
    for (const c of charts.values()) {
      if (c.deleted_at) continue;
      out.push({
        entity_type: 'chart',
        entity_id: c.id,
        version: c.version,
        server_seq: c.server_seq,
        updated_at: c.updated_at,
        row: { ...c },
      });
    }
    for (const s of settings.values()) {
      if (s.deleted_at) continue;
      out.push({
        entity_type: 'app_setting',
        entity_id: s.id,
        version: s.version,
        server_seq: s.server_seq,
        updated_at: s.updated_at,
        row: { ...s },
      });
    }
    return out;
  }

  async function fetchImpl(url, init = {}) {
    const parsed = new URL(url);
    if (parsed.pathname === '/api/v1/oauth/revoke') {
      const form = new URLSearchParams(init.body || '');
      revokeCalls.push(form.get('token'));
      return jsonResponse({ revoked: true });
    }

    if (parsed.pathname === '/api/v1/sync/preflight') {
      preflightRequests.push({ url, cursor: parsed.searchParams.get('cursor') });
      const activePatients = [...patients.values()].filter((p) => !p.deleted_at);
      const activeCharts = [...charts.values()].filter((c) => !c.deleted_at);
      const activeSettings = [...settings.values()].filter((s) => !s.deleted_at);
      const items = [
        ...activePatients.map((p) => ({
          entity_type: 'patient',
          entity_id: p.id,
          version: p.version,
          updated_at: p.updated_at,
          record_no: p.record_no,
        })),
        ...activeCharts.map((c) => ({
          entity_type: 'chart',
          entity_id: c.id,
          patient_id: c.patient_id,
          chart_date: c.chart_date,
          version: c.version,
          updated_at: c.updated_at,
          conflict_of_id: c.conflict_of_id ?? null,
        })),
        ...activeSettings.map((s) => ({
          entity_type: 'app_setting',
          entity_id: s.id,
          key: s.key,
          version: s.version,
          updated_at: s.updated_at,
        })),
      ];
      return jsonResponse({
        server_now: nowIso(),
        current_seq: seq,
        counts: {
          patients: activePatients.length,
          charts: activeCharts.length,
          app_settings: activeSettings.length,
        },
        items,
        next_cursor: null,
        has_more: false,
      });
    }

    if (parsed.pathname === '/api/v1/sync/snapshot') {
      const cursorRaw = parsed.searchParams.get('cursor');
      const offset = cursorRaw ? Number(cursorRaw) : 0;
      const limit = Number(parsed.searchParams.get('limit') || 200);
      snapshotRequests.push({
        snapshot_seq: parsed.searchParams.get('snapshot_seq'),
        cursor: cursorRaw,
        limit,
      });
      const all = snapshotItems();
      const page = all.slice(offset, offset + limit);
      const hasMore = offset + page.length < all.length;
      return jsonResponse({
        snapshot_seq: seq,
        server_now: nowIso(),
        entity_type: page[0]?.entity_type ?? 'patient',
        items: page,
        next_cursor: hasMore ? String(offset + page.length) : null,
        next_entity_type: hasMore ? all[offset + page.length].entity_type : null,
        has_more: hasMore,
      });
    }

    if (parsed.pathname === '/api/v1/sync/pull') {
      const afterSeq = Number(parsed.searchParams.get('after_seq') || 0);
      const limit = Number(parsed.searchParams.get('limit') || 200);
      pullRequests.push({ afterSeq, limit, auth: init.headers?.Authorization });
      const matching = changelog.filter((ev) => ev.seq > afterSeq);
      const page = matching.slice(0, limit);
      const hasMore = matching.length > limit;
      const nextSeq = page.length ? page[page.length - 1].seq : afterSeq;
      const events = page.map((ev) => {
        if (ev.source_device_id && !ev.is_conflict_copy) {
          return {
            seq: ev.seq,
            entity_type: ev.entity_type,
            entity_id: ev.entity_id,
            op: ev.op,
            entity_version: ev.entity_version,
            self: true,
          };
        }
        return { ...ev, self: false };
      });
      return jsonResponse({
        events,
        next_seq: nextSeq,
        current_seq: seq,
        has_more: hasMore,
        server_now: nowIso(),
      });
    }

    if (parsed.pathname === '/api/v1/sync/push') {
      const body = JSON.parse(init.body);
      pushRequests.push({ body, auth: init.headers?.Authorization });
      const results = [];

      for (const m of body.mutations) {
        if (idempotency.has(m.mutation_id)) {
          results.push({
            mutation_id: m.mutation_id,
            status: 'duplicate',
            entity_type: m.entity_type,
            entity_id: m.entity_id,
            original_result: idempotency.get(m.mutation_id),
          });
          continue;
        }

        if (m.entity_type === 'patient') {
          if (m.op === 'delete') {
            const existing = patients.get(m.entity_id);
            if (existing) {
              existing.deleted_at = nowIso();
              existing.version += 1;
              const s = addEvent({
                entity_type: 'patient',
                entity_id: m.entity_id,
                op: 'delete',
                entity_version: existing.version,
                source_device_id: 'dev-1',
              });
              existing.server_seq = s;
              const res = {
                mutation_id: m.mutation_id,
                status: 'applied',
                entity_type: 'patient',
                entity_id: m.entity_id,
                new_version: existing.version,
                assigned_seq: s,
              };
              idempotency.set(m.mutation_id, res);
              results.push(res);
              continue;
            }
          }
          const existing = patients.get(m.entity_id);
          const dupRecord = [...patients.values()].find(
            (p) => !p.deleted_at && p.id !== m.entity_id && p.record_no === m.patch?.record_no
          );
          if (dupRecord) {
            const res = {
              mutation_id: m.mutation_id,
              status: 'rejected',
              error_code: 'RECORD_NO_TAKEN',
              message: `病历号 ${m.patch.record_no} 已被其他患者占用`,
            };
            idempotency.set(m.mutation_id, res);
            results.push(res);
            continue;
          }
          const row = existing
            ? { ...existing, ...m.patch, version: existing.version + 1, updated_at: nowIso() }
            : {
                id: m.entity_id,
                record_no: m.patch.record_no,
                name: m.patch.name,
                gender: m.patch.gender ?? '',
                birth_date: m.patch.birth_date ?? '',
                phone: m.patch.phone ?? '',
                id_card: m.patch.id_card ?? '',
                version: 1,
                created_at: nowIso(),
                updated_at: nowIso(),
                deleted_at: null,
              };
          const s = addEvent({
            entity_type: 'patient',
            entity_id: row.id,
            op: 'upsert',
            entity_version: row.version,
            changed_fields: { ...m.patch, updated_at: row.updated_at },
            source_device_id: 'dev-1',
          });
          row.server_seq = s;
          patients.set(row.id, row);
          const res = {
            mutation_id: m.mutation_id,
            status: 'applied',
            entity_type: 'patient',
            entity_id: row.id,
            new_version: row.version,
            assigned_seq: s,
          };
          idempotency.set(m.mutation_id, res);
          results.push(res);
          continue;
        }

        if (m.entity_type === 'chart') {
          const existing = charts.get(m.entity_id);
          const row = existing
            ? { ...existing, ...m.patch, version: existing.version + 1, updated_at: nowIso() }
            : {
                id: m.entity_id,
                patient_id: m.patch.patient_id,
                chart_date: m.patch.chart_date,
                data: m.patch.data ?? {},
                bone_loss_percent: m.patch.bone_loss_percent ?? null,
                smoking: m.patch.smoking ?? '',
                systemic: m.patch.systemic ?? '',
                visible_items: m.patch.visible_items ?? null,
                conflict_of_id: null,
                version: 1,
                created_at: nowIso(),
                updated_at: nowIso(),
                deleted_at: null,
              };
          const s = addEvent({
            entity_type: 'chart',
            entity_id: row.id,
            op: m.op,
            entity_version: row.version,
            changed_fields: m.op === 'delete' ? null : { ...m.patch, updated_at: row.updated_at },
            source_device_id: 'dev-1',
          });
          row.server_seq = s;
          charts.set(row.id, row);
          const res = {
            mutation_id: m.mutation_id,
            status: 'applied',
            entity_type: 'chart',
            entity_id: row.id,
            new_version: row.version,
            assigned_seq: s,
          };
          idempotency.set(m.mutation_id, res);
          results.push(res);
          continue;
        }

        // app_setting
        const key = m.patch?.key;
        const expectedId = userSettingEntityId(serverUserId, key);
        if (m.op !== 'delete' && m.entity_id !== expectedId) {
          const res = {
            mutation_id: m.mutation_id,
            status: 'rejected',
            error_code: 'VALIDATION_ERROR',
            message: 'entity_id mismatch',
          };
          results.push(res);
          continue;
        }
        const existing = settings.get(key);
        const row = existing
          ? { ...existing, value: m.patch.value, version: existing.version + 1, updated_at: nowIso() }
          : {
              id: m.entity_id,
              key,
              value: m.patch.value,
              version: 1,
              created_at: nowIso(),
              updated_at: nowIso(),
              deleted_at: null,
            };
        const s = addEvent({
          entity_type: 'app_setting',
          entity_id: row.id,
          op: m.op,
          entity_version: row.version,
          changed_fields: m.op === 'delete' ? null : { key, value: row.value, updated_at: row.updated_at },
          source_device_id: 'dev-1',
        });
        row.server_seq = s;
        settings.set(key, row);
        const res = {
          mutation_id: m.mutation_id,
          status: 'applied',
          entity_type: 'app_setting',
          entity_id: row.id,
          new_version: row.version,
          assigned_seq: s,
        };
        idempotency.set(m.mutation_id, res);
        results.push(res);
      }

      return jsonResponse({ server_now: nowIso(), results });
    }

    return jsonResponse({ detail: { code: 'NOT_FOUND', message: url } }, 404);
  }

  return {
    fetchImpl,
    patients,
    charts,
    settings,
    changelog,
    idempotency,
    pushRequests,
    pullRequests,
    snapshotRequests,
    preflightRequests,
    revokeCalls,
    addEvent,
    getSeq: () => seq,
  };
}

test('uuidv5 matches Python uuid.uuid5 vectors and app_setting push uses derived entity_id', async (t) => {
  // Known vectors computed with Python 3:
  // import uuid
  // ns = uuid.UUID("b4c6d8e0-2f3a-4b5c-9d0e-1f2a3b4c5d6e")
  // uuid.uuid5(ns, "11111111-1111-4111-8111-111111111111:ui.tooth_numbering")
  //   -> "993d4770-4b98-5abb-bfa2-aa7607dcb9e9"
  // uuid.uuid5(ns, "user-abc:theme")
  //   -> "4246f944-6382-52d6-bbb0-6b9d27249f9b"
  assert.equal(
    uuidv5(USER_SETTING_NS, '11111111-1111-4111-8111-111111111111:ui.tooth_numbering'),
    '993d4770-4b98-5abb-bfa2-aa7607dcb9e9'
  );
  assert.equal(
    userSettingEntityId('user-abc', 'theme'),
    '4246f944-6382-52d6-bbb0-6b9d27249f9b'
  );

  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const server = createMemoryServer({ clock, serverUserId: 'srv-1' });
  const localId = setupUser(store, { serverUserId: 'srv-1', state: 'active' });
  const syncAuth = makeFakeSyncAuth({
    store,
    getCurrentLocalUser: () => store.auth.currentUser(),
  });
  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl: server.fetchImpl,
    ...clock,
  });

  store.sync.setSetting(localId, 'theme', 'dark');
  await engine.start();
  await engine.syncNow();
  engine.stop();

  assert.equal(server.pushRequests.length, 1);
  const mut = server.pushRequests[0].body.mutations[0];
  assert.equal(mut.entity_type, 'app_setting');
  assert.equal(mut.entity_id, userSettingEntityId('srv-1', 'theme'));
  assert.deepEqual(mut.patch, { key: 'theme', value: 'dark' });
  assert.equal(store.sync.getSetting(localId, 'theme').dirty, 0);
});

test('debounce pushes once after 2s with changed fields only, and max-wait forces push at 10s', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const server = createMemoryServer({ clock });
  const localId = setupUser(store, { state: 'active' });
  const syncAuth = makeFakeSyncAuth({
    store,
    getCurrentLocalUser: () => store.auth.currentUser(),
  });
  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl: server.fetchImpl,
    ...clock,
  });
  await engine.start();

  // First create & sync cleanly so subsequent edits produce field-only patches.
  const patient = store.patientsCreate({ record_no: 'P-001', name: '张三', phone: '111' });
  await engine.syncNow();
  assert.equal(server.pushRequests.length, 1);
  server.pushRequests.length = 0;

  // Multiple rapid edits coalesce into one debounced push at +2s.
  store.patientsUpdate(patient.id, { phone: '222' });
  engine.notifyLocalWrite();
  await clock.advance(1000);
  store.patientsUpdate(patient.id, { name: '张三改' });
  engine.notifyLocalWrite();
  await clock.advance(1500);
  assert.equal(server.pushRequests.length, 0);
  await clock.advance(500);
  assert.equal(server.pushRequests.length, 1);
  assert.deepEqual(server.pushRequests[0].body.mutations[0].patch, {
    phone: '222',
    name: '张三改',
  });

  // Continuous edits every 1.5s still flush at max-wait (10s).
  server.pushRequests.length = 0;
  for (let i = 1; i <= 7; i += 1) {
    store.patientsUpdate(patient.id, { phone: `30${i}` });
    engine.notifyLocalWrite();
    if (i < 7) await clock.advance(1500); // total elapsed before 7th: 9s
  }
  assert.equal(server.pushRequests.length, 0);
  await clock.advance(1000); // hits 10s max-wait
  assert.equal(server.pushRequests.length, 1);
  assert.deepEqual(server.pushRequests[0].body.mutations[0].patch, { phone: '307' });

  // Clean up check.
  assert.equal(
    store.db.prepare('SELECT dirty FROM patients WHERE id = ?').get(patient.id).dirty,
    0
  );
  assert.equal(localId, String(store.auth.currentUser().id));
  engine.stop();
});

test('outbox coalesces un-attempted pending rows, preserves failed mutation_id, recovers in_flight, and cancels create+delete', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const localId = setupUser(store, { state: 'active' });
  const syncAuth = makeFakeSyncAuth({
    store,
    getCurrentLocalUser: () => store.auth.currentUser(),
  });

  // Create + delete before ever syncing -> cancels out without entering outbox.
  const ghost = store.patientsCreate({ record_no: 'P-GHOST', name: '临时' });
  store.patientsDelete(ghost.id);

  const p = store.patientsCreate({ record_no: 'P-100', name: '王五', phone: '100' });
  let failOnce = true;
  const seenMutations = [];
  const server = createMemoryServer({ clock });
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/api/v1/sync/push')) {
      const parsed = JSON.parse(init.body);
      seenMutations.push(parsed.mutations.map((m) => ({ id: m.mutation_id, patch: m.patch })));
      if (failOnce) {
        failOnce = false;
        return jsonResponse({ detail: { code: 'ERR', message: 'boom' } }, 500);
      }
    }
    return server.fetchImpl(url, init);
  };

  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl,
    random: () => 0.5,
    ...clock,
  });

  await engine.start();
  await engine.syncNow(); // Fails with 500 -> failed_retryable, attempt_count=1

  // Ghost row was cancelled (dirty=0) and never sent to server.
  assert.equal(store.db.prepare('SELECT dirty FROM patients WHERE id = ?').get(ghost.id).dirty, 0);
  const failedRow = store.db.prepare('SELECT * FROM sync_outbox WHERE entity_id = ?').get(p.id);
  assert.equal(failedRow.status, 'failed_retryable');
  assert.equal(failedRow.attempt_count, 1);

  // Edit again AFTER attempt_count > 0 -> must NOT mutate failedRow's mutation_id/patch!
  store.patientsUpdate(p.id, { phone: '200' });
  // Simulate crash mid-flight on the failed row by marking it in_flight.
  store.db.prepare("UPDATE sync_outbox SET status = 'in_flight' WHERE id = ?").run(failedRow.id);
  await engine.start(); // recovers in_flight -> pending with SAME mutation_id

  const recovered = store.db.prepare('SELECT * FROM sync_outbox WHERE id = ?').get(failedRow.id);
  assert.equal(recovered.status, 'pending');
  assert.equal(recovered.mutation_id, failedRow.mutation_id);
  assert.equal(recovered.patch_json, failedRow.patch_json);

  // Seed server idempotency to simulate duplicate delivery on retry.
  server.idempotency.set(failedRow.mutation_id, {
    mutation_id: failedRow.mutation_id,
    status: 'applied',
    entity_type: 'patient',
    entity_id: p.id,
    new_version: 1,
    assigned_seq: 1,
  });

  // Advance past SYNC_NOW_THROTTLE_MS (500ms) so the manual retry runs.
  clock.setNow(clock.now() + 1000);
  await engine.syncNow();
  // Both original (duplicate) and new edit pending entry should have been pushed.
  const allRows = store.db.prepare('SELECT * FROM sync_outbox WHERE owner_id = ?').all(localId);
  assert.equal(allRows.length, 0);
  assert.ok(seenMutations.flat().filter((m) => m.id === failedRow.mutation_id).length === 2);
  // Second distinct mutation carried the new phone edit.
  const distinctIds = new Set(seenMutations.flat().map((m) => m.id));
  assert.equal(distinctIds.size, 2);

  // Un-attempted pending coalescing & create-freeze-delete cancellation.
  const pCoalesce = store.patientsCreate({ record_no: 'P-COAL', name: '合并测试', phone: '1' });
  const pGhostFrozen = store.patientsCreate({ record_no: 'P-GHOST2', name: '冻结后删' });
  const coalServer = createMemoryServer({ clock });
  const coalEngine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl: coalServer.fetchImpl,
    random: () => 0.5,
    ...clock,
  });
  await coalEngine.start();
  const initialMutId = randomUUID();
  const ghostMutId = randomUUID();
  const tsNow = new Date(clock.now()).toISOString();
  store.db
    .prepare(
      `INSERT INTO sync_outbox (
         id, mutation_id, owner_id, binding_epoch, entity_type, entity_id, entity_key,
         op, base_version, patch_json, local_rev, client_updated_at,
         status, attempt_count, created_at, updated_at
       ) VALUES (?, ?, ?, 1, 'patient', ?, NULL, 'upsert', NULL, ?, 1, ?, 'pending', 0, ?, ?)`
    )
    .run(
      randomUUID(),
      initialMutId,
      localId,
      pCoalesce.id,
      JSON.stringify({ record_no: 'P-COAL', name: '合并测试', phone: '1' }),
      tsNow,
      tsNow,
      tsNow
    );
  store.db
    .prepare(
      `INSERT INTO sync_outbox (
         id, mutation_id, owner_id, binding_epoch, entity_type, entity_id, entity_key,
         op, base_version, patch_json, local_rev, client_updated_at,
         status, attempt_count, created_at, updated_at
       ) VALUES (?, ?, ?, 1, 'patient', ?, NULL, 'upsert', NULL, ?, 1, ?, 'pending', 0, ?, ?)`
    )
    .run(
      randomUUID(),
      ghostMutId,
      localId,
      pGhostFrozen.id,
      JSON.stringify({ record_no: 'P-GHOST2', name: '冻结后删' }),
      tsNow,
      tsNow,
      tsNow
    );
  store.patientsUpdate(pCoalesce.id, { phone: '2' });
  store.patientsDelete(pGhostFrozen.id);

  clock.setNow(clock.now() + 1000);
  await coalEngine.syncNow();

  const coalSent = coalServer.pushRequests.flatMap((r) => r.body.mutations);
  const coalMut = coalSent.find((m) => m.entity_id === pCoalesce.id);
  assert.ok(coalMut);
  assert.equal(coalMut.mutation_id, initialMutId);
  assert.equal(coalMut.base_version, null);
  assert.equal(coalMut.patch.phone, '2');
  assert.equal(coalSent.some((m) => m.entity_id === pGhostFrozen.id), false);
  assert.equal(
    store.db.prepare('SELECT dirty FROM patients WHERE id = ?').get(pGhostFrozen.id).dirty,
    0
  );
  coalEngine.stop();
  engine.stop();
});

test('backoff sequence 5/15/60/300 with +-20% jitter, 429 Retry-After max, and notifyOnline immediate retry', async (t) => {
  // Pure backoff assertions across min/max jitter.
  for (let i = 0; i < BACKOFF_STEPS_MS.length; i += 1) {
    const attempt = i + 1;
    const base = BACKOFF_STEPS_MS[i];
    assert.equal(computeBackoffMs(attempt, { random: () => 0 }), Math.round(base * 0.8));
    assert.equal(computeBackoffMs(attempt, { random: () => 0.5 }), base);
    assert.equal(computeBackoffMs(attempt, { random: () => 1 }), Math.round(base * 1.2));
  }
  assert.equal(computeBackoffMs(99, { random: () => 0.5 }), 300000);
  assert.equal(computeBackoffMs(1, { random: () => 0.5, retryAfterMs: 42000 }), 42000);
  assert.equal(computeBackoffMs(4, { random: () => 0.5, retryAfterMs: 1000 }), 300000);

  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  setupUser(store, { state: 'active' });
  const syncAuth = makeFakeSyncAuth({
    store,
    getCurrentLocalUser: () => store.auth.currentUser(),
  });
  const server = createMemoryServer({ clock });
  let mode = '429';
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/api/v1/sync/push') && mode === '429') {
      return jsonResponse({ detail: { code: 'RATE_LIMITED', message: 'slow down' } }, 429, {
        'Retry-After': '45',
      });
    }
    return server.fetchImpl(url, init);
  };

  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl,
    random: () => 0.5,
    ...clock,
  });
  await engine.start();
  store.patientsCreate({ record_no: 'P-429', name: '限流测试' });
  await engine.syncNow();

  const st = engine.status();
  assert.equal(st.pendingCount, 1);
  assert.equal(Date.parse(st.nextRetryAt) - clock.now(), 45000);

  // Coming back online resets backoff and pushes immediately.
  mode = 'ok';
  await engine.notifyOnline();
  assert.equal(engine.status().pendingCount, 0);
  engine.stop();
});

test('push dirty preservation on concurrent edit, rejected isolation, 401 refresh retry, and auth_expired blocked_auth', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const localId = setupUser(store, { state: 'active' });
  const syncAuth = makeFakeSyncAuth({
    store,
    getCurrentLocalUser: () => store.auth.currentUser(),
  });
  const server = createMemoryServer({ clock });

  const pGood = store.patientsCreate({ record_no: 'P-GOOD', name: '正常', phone: '1' });
  const pBad = store.patientsCreate({ record_no: 'P-BAD', name: '被拒' });

  let firstPush = true;
  let force401Once = true;
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/api/v1/sync/push')) {
      if (force401Once) {
        force401Once = false;
        return jsonResponse({ detail: { code: 'UNAUTHORIZED', message: 'expired' } }, 401);
      }
      if (firstPush) {
        firstPush = false;
        const body = JSON.parse(init.body);
        // Simulate concurrent local edit while push is in flight!
        store.patientsUpdate(pGood.id, { phone: '2-concurrent' });
        const results = body.mutations.map((m) => {
          if (m.entity_id === pBad.id) {
            return {
              mutation_id: m.mutation_id,
              status: 'rejected',
              error_code: 'RECORD_NO_TAKEN',
              message: '病历号冲突',
            };
          }
          return {
            mutation_id: m.mutation_id,
            status: 'applied',
            entity_type: 'patient',
            entity_id: m.entity_id,
            new_version: 1,
            assigned_seq: 10,
          };
        });
        return jsonResponse({ server_now: new Date(clock.now()).toISOString(), results });
      }
    }
    return server.fetchImpl(url, init);
  };

  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl,
    ...clock,
  });
  await engine.start();
  await engine.syncNow();

  // 401 triggered refresh once and retried.
  assert.equal(syncAuth.getRefreshCount(), 1);
  // pGood got base_version=1, server_seq=10, BUT remains dirty because local_rev changed during push!
  const goodRow = store.db.prepare('SELECT * FROM patients WHERE id = ?').get(pGood.id);
  assert.equal(goodRow.base_version, 1);
  assert.equal(goodRow.server_seq, 10);
  assert.equal(goodRow.dirty, 1);
  // last_seq was NOT jumped to push assigned_seq (10) because pull returned 0.
  assert.equal(store.sync.getBinding(localId).last_seq, 0);
  // pBad is failed_permanent without blocking pGood.
  assert.equal(engine.status().failedPermanentCount, 1);

  // Manual discard cleans up failed_permanent item and clears its dirty flag.
  engine.discardFailedOutbox();
  assert.equal(engine.status().failedPermanentCount, 0);

  // Now simulate refresh failure -> blocked_auth and outbox preserved.
  const failAuth = makeFakeSyncAuth({
    store,
    getCurrentLocalUser: () => store.auth.currentUser(),
  });
  failAuth.setFailRefresh(true);
  const engine2 = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth: failAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl: async (url) => {
      if (url.endsWith('/api/v1/sync/push')) {
        return jsonResponse({ detail: { code: 'UNAUTHORIZED' } }, 401);
      }
      return server.fetchImpl(url);
    },
    ...clock,
  });
  await engine2.start();
  clock.setNow(clock.now() + 1000);
  await engine2.syncNow();
  assert.equal(store.sync.getBinding(localId).state, 'auth_expired');
  const blocked = store.db
    .prepare("SELECT COUNT(*) AS c FROM sync_outbox WHERE owner_id = ? AND status = 'blocked_auth'")
    .get(localId).c;
  assert.equal(Number(blocked), 1);
  engine.stop();
  engine2.stop();
});

test('pull applies remote upsert/delete, self echo, skips dirty rows, persists conflict copy, and keeps last_seq pull-driven', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const localId = setupUser(store, { state: 'active' });
  const syncAuth = makeFakeSyncAuth({
    store,
    getCurrentLocalUser: () => store.auth.currentUser(),
  });
  const server = createMemoryServer({ clock });

  const localDirty = store.patientsCreate({ record_no: 'P-DIRTY', name: '本地未推' });
  const pCleanId = randomUUID();
  const copyChartId = randomUUID();
  const origChartId = randomUUID();

  // Seed server events:
  server.addEvent({
    entity_type: 'patient',
    entity_id: pCleanId,
    op: 'upsert',
    entity_version: 2,
    changed_fields: { record_no: 'P-REMOTE', name: '远端患者', gender: 'female' },
  });
  server.addEvent({
    entity_type: 'patient',
    entity_id: localDirty.id,
    op: 'upsert',
    entity_version: 5,
    changed_fields: { name: '不应覆盖本地' },
  });
  server.addEvent({
    entity_type: 'patient',
    entity_id: pCleanId,
    op: 'upsert',
    entity_version: 3,
    source_device_id: 'dev-1', // self echo!
  });
  server.addEvent({
    entity_type: 'chart',
    entity_id: copyChartId,
    op: 'upsert',
    entity_version: 1,
    is_conflict_copy: true,
    conflict_of_id: origChartId,
    changed_fields: {
      patient_id: pCleanId,
      chart_date: '2026-12-20',
      data: { t11: { pd: [3, 3, 3, 3, 3, 3] } },
      smoking: 'light',
      conflict_of_id: origChartId,
    },
  });

  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl: server.fetchImpl,
    ...clock,
  });
  await engine.start();
  await engine.pullNow({ force: true });

  // Remote patient inserted cleanly.
  const remote = store.db.prepare('SELECT * FROM patients WHERE id = ?').get(pCleanId);
  assert.equal(remote.name, '远端患者');
  assert.equal(remote.dirty, 0);
  assert.equal(remote.base_version, 3); // aligned by self echo!
  // Dirty local row was NOT overwritten.
  assert.equal(
    store.db.prepare('SELECT name FROM patients WHERE id = ?').get(localDirty.id).name,
    '本地未推'
  );
  // Conflict copy persisted with conflict_of_id and unread conflict record.
  const copyRow = store.db.prepare('SELECT * FROM charts WHERE id = ?').get(copyChartId);
  assert.equal(copyRow.conflict_of_id, origChartId);
  assert.equal(copyRow.smoking, 'light');
  assert.equal(engine.status().unreadConflicts, 1);
  assert.equal(store.sync.getBinding(localId).last_seq, 4);

  // Mark conflict read.
  const conflicts = engine.listConflicts({ unreadOnly: true });
  assert.equal(conflicts.length, 1);
  engine.markConflictRead(conflicts[0].id);
  assert.equal(engine.status().unreadConflicts, 0);

  // Advance timer by 30s -> triggers periodic pull.
  const beforePulls = server.pullRequests.length;
  await clock.advance(PULL_INTERVAL_MS);
  assert.ok(server.pullRequests.length > beforePulls);

  // Remote delete event soft-deletes clean local patient.
  server.addEvent({
    entity_type: 'patient',
    entity_id: pCleanId,
    op: 'delete',
    entity_version: 4,
  });
  await engine.pullNow({ force: true });
  assert.ok(store.db.prepare('SELECT deleted_at FROM patients WHERE id = ?').get(pCleanId).deleted_at);
  engine.stop();
});

test('410 CURSOR_EXPIRED falls back to paginated snapshot, keeps dirty/unsynced, deletes server-removed rows, and handles mid-snapshot failure atomically', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const localId = setupUser(store, { state: 'active', lastSeq: 5 });
  const syncAuth = makeFakeSyncAuth({
    store,
    getCurrentLocalUser: () => store.auth.currentUser(),
  });
  const server = createMemoryServer({ clock });

  // Local unsynced row (base_version null) must survive snapshot.
  const localUnsynced = store.patientsCreate({ record_no: 'P-UNSYNC', name: '未同步' });
  // Local synced clean row missing from server snapshot must be soft-deleted.
  const removedId = randomUUID();
  store.db
    .prepare(
      `INSERT INTO patients (id, owner_id, record_no, name, version, base_version, dirty, created_at, updated_at)
       VALUES (?, ?, 'P-GONE', '服务端已删', 1, 1, 0, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`
    )
    .run(removedId, localId);
  // Local synced dirty row must NOT be overwritten.
  const dirtyId = randomUUID();
  store.db
    .prepare(
      `INSERT INTO patients (id, owner_id, record_no, name, version, base_version, dirty, dirty_fields, local_rev, created_at, updated_at)
       VALUES (?, ?, 'P-DIRTY2', '本地编辑中', 2, 1, 1, '["name"]', 2, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`
    )
    .run(dirtyId, localId);

  const s1Id = randomUUID();
  const s2Id = randomUUID();
  server.patients.set(s1Id, {
    id: s1Id,
    record_no: 'P-S1',
    name: '快照1',
    gender: '',
    birth_date: '',
    phone: '',
    id_card: '',
    version: 1,
    server_seq: 11,
    created_at: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-20T00:00:00Z',
    deleted_at: null,
  });
  server.patients.set(s2Id, {
    id: s2Id,
    record_no: 'P-S2',
    name: '快照2',
    gender: '',
    birth_date: '',
    phone: '',
    id_card: '',
    version: 1,
    server_seq: 12,
    created_at: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-20T00:00:00Z',
    deleted_at: null,
  });
  server.patients.set(dirtyId, {
    id: dirtyId,
    record_no: 'P-DIRTY2',
    name: '服务端旧名',
    gender: '',
    birth_date: '',
    phone: '',
    id_card: '',
    version: 3,
    server_seq: 13,
    created_at: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-20T00:00:00Z',
    deleted_at: null,
  });
  server.addEvent({
    entity_type: 'patient',
    entity_id: s1Id,
    op: 'upsert',
    entity_version: 1,
    changed_fields: { name: '快照1' },
  });

  // Return 410 on pull with after_seq=5, and paginate snapshot 1 item per page.
  let failSecondSnapPage = true;
  let snapCalls = 0;
  const fetchImpl = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/api/v1/sync/pull' && Number(parsed.searchParams.get('after_seq')) === 5) {
      return jsonResponse({ detail: { code: 'CURSOR_EXPIRED', message: 'expired' } }, 410);
    }
    if (parsed.pathname === '/api/v1/sync/snapshot') {
      snapCalls += 1;
      const offset = Number(parsed.searchParams.get('cursor') || 0);
      if (failSecondSnapPage && offset > 0) {
        failSecondSnapPage = false;
        return jsonResponse({ detail: { code: 'BOOM' } }, 500);
      }
      const all = [...server.patients.values()];
      const page = all.slice(offset, offset + 1);
      const hasMore = offset + 1 < all.length;
      return jsonResponse({
        snapshot_seq: 20,
        server_now: new Date(clock.now()).toISOString(),
        entity_type: 'patient',
        items: page.map((p) => ({
          entity_type: 'patient',
          entity_id: p.id,
          version: p.version,
          server_seq: p.server_seq,
          updated_at: p.updated_at,
          row: p,
        })),
        next_cursor: hasMore ? String(offset + 1) : null,
        next_entity_type: hasMore ? 'patient' : null,
        has_more: hasMore,
      });
    }
    return server.fetchImpl(url, init);
  };

  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl,
    ...clock,
  });
  await engine.start();

  // First attempt fails mid-snapshot -> last_seq stays 5 and s1 is NOT half-applied.
  await engine.pullNow({ force: true });
  assert.equal(store.sync.getBinding(localId).last_seq, 5);
  assert.equal(store.db.prepare('SELECT id FROM patients WHERE id = ?').get(s1Id), undefined);

  // Second attempt succeeds across all pages.
  await engine.pullNow({ force: true });
  assert.ok(snapCalls >= 4);
  assert.equal(store.sync.getBinding(localId).last_seq, 20);
  assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(s1Id).name, '快照1');
  assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(s2Id).name, '快照2');
  assert.ok(store.db.prepare('SELECT deleted_at FROM patients WHERE id = ?').get(localUnsynced.id).deleted_at === null);
  assert.ok(store.db.prepare('SELECT deleted_at FROM patients WHERE id = ?').get(removedId).deleted_at !== null);
  assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(dirtyId).name, '本地编辑中');
  engine.stop();
});

test('preflight scenarios: both empty, local-only push, server-only snapshot, both-non-empty pause/restart/merge/cancel', async (t) => {
  // 1. Both empty -> active immediately.
  {
    const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
    const clock = makeFakeClock();
    const localId = setupUser(store, { state: 'initializing' });
    const server = createMemoryServer({ clock });
    const syncAuth = makeFakeSyncAuth({ store, getCurrentLocalUser: () => store.auth.currentUser() });
    const engine = createSyncEngine({
      db: store.db,
      syncStore: store.sync,
      syncAuth,
      getCurrentLocalUser: () => store.auth.currentUser(),
      fetchImpl: server.fetchImpl,
      ...clock,
    });
    await engine.start();
    assert.equal(store.sync.getBinding(localId).state, 'active');
    engine.stop();
  }

  // 2. Local only -> active & pushes all local rows (even clean ones).
  {
    const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
    const clock = makeFakeClock();
    const localId = setupUser(store, { state: 'initializing' });
    const p = store.patientsCreate({ record_no: 'P-LOCAL', name: '仅本地' });
    store.db.prepare('UPDATE patients SET dirty = 0, dirty_fields = NULL WHERE id = ?').run(p.id);
    const server = createMemoryServer({ clock });
    const syncAuth = makeFakeSyncAuth({ store, getCurrentLocalUser: () => store.auth.currentUser() });
    const engine = createSyncEngine({
      db: store.db,
      syncStore: store.sync,
      syncAuth,
      getCurrentLocalUser: () => store.auth.currentUser(),
      fetchImpl: server.fetchImpl,
      ...clock,
    });
    await engine.start();
    assert.equal(store.sync.getBinding(localId).state, 'active');
    assert.equal(server.patients.has(p.id), true);
    engine.stop();
  }

  // 3. Server only -> snapshot applied & active.
  {
    const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
    const clock = makeFakeClock();
    const localId = setupUser(store, { state: 'initializing' });
    const server = createMemoryServer({ clock });
    const sid = randomUUID();
    server.patients.set(sid, {
      id: sid,
      record_no: 'P-SRV',
      name: '仅服务端',
      gender: '',
      birth_date: '',
      phone: '',
      id_card: '',
      version: 1,
      server_seq: 1,
      created_at: '2026-12-20T00:00:00Z',
      updated_at: '2026-12-20T00:00:00Z',
      deleted_at: null,
    });
    const syncAuth = makeFakeSyncAuth({ store, getCurrentLocalUser: () => store.auth.currentUser() });
    const engine = createSyncEngine({
      db: store.db,
      syncStore: store.sync,
      syncAuth,
      getCurrentLocalUser: () => store.auth.currentUser(),
      fetchImpl: server.fetchImpl,
      ...clock,
    });
    await engine.start();
    assert.equal(store.sync.getBinding(localId).state, 'active');
    assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(sid).name, '仅服务端');
    engine.stop();
  }

  // 4. Both non-empty -> preflight_pending, no push/pull, persists across restart, merge & RECORD_NO_TAKEN, cancel keeps local.
  {
    const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
    const clock = makeFakeClock();
    const localId = setupUser(store, { state: 'initializing' });
    const localOnly = store.patientsCreate({ record_no: 'P-ONLY-L', name: '本地独有' });
    const dupLocal = store.patientsCreate({ record_no: 'P-DUP', name: '本地重号' });
    const server = createMemoryServer({ clock });
    const srvOnlyId = randomUUID();
    const dupSrvId = randomUUID();
    const dupSrvChartId = randomUUID();
    server.patients.set(srvOnlyId, {
      id: srvOnlyId,
      record_no: 'P-ONLY-S',
      name: '远端独有',
      gender: '',
      birth_date: '',
      phone: '',
      id_card: '',
      version: 1,
      server_seq: 1,
      created_at: '2026-12-20T00:00:00Z',
      updated_at: '2026-12-20T00:00:00Z',
      deleted_at: null,
    });
    server.patients.set(dupSrvId, {
      id: dupSrvId,
      record_no: 'P-DUP',
      name: '远端重号',
      gender: '',
      birth_date: '',
      phone: '',
      id_card: '',
      version: 1,
      server_seq: 2,
      created_at: '2026-12-20T00:00:00Z',
      updated_at: '2026-12-20T00:00:00Z',
      deleted_at: null,
    });
    server.charts.set(dupSrvChartId, {
      id: dupSrvChartId,
      patient_id: dupSrvId,
      chart_date: '2026-12-20',
      data: {},
      bone_loss_percent: null,
      smoking: '',
      systemic: '',
      visible_items: null,
      conflict_of_id: null,
      version: 1,
      server_seq: 3,
      created_at: '2026-12-20T00:00:00Z',
      updated_at: '2026-12-20T00:00:00Z',
      deleted_at: null,
    });

    const syncAuth = makeFakeSyncAuth({ store, getCurrentLocalUser: () => store.auth.currentUser() });
    const engine1 = createSyncEngine({
      db: store.db,
      syncStore: store.sync,
      syncAuth,
      getCurrentLocalUser: () => store.auth.currentUser(),
      fetchImpl: server.fetchImpl,
      ...clock,
    });
    await engine1.start();
    assert.equal(store.sync.getBinding(localId).state, 'preflight_pending');
    assert.equal(server.pushRequests.length, 0);
    assert.equal(server.pullRequests.length, 0);
    assert.equal(engine1.status().preflight.suspectedDuplicatePatients.count, 1);
    assert.deepEqual(engine1.status().preflight.suspectedDuplicatePatients.sampleRecordNos, ['P-DUP']);
    engine1.stop();

    // Simulate restart -> still preflight_pending with summary reproduced!
    const engine2 = createSyncEngine({
      db: store.db,
      syncStore: store.sync,
      syncAuth,
      getCurrentLocalUser: () => store.auth.currentUser(),
      fetchImpl: server.fetchImpl,
      ...clock,
    });
    await engine2.start();
    assert.equal(engine2.status().state, 'preflight_pending');
    assert.equal(engine2.status().preflight.localOnly.patients, 2);
    assert.equal(engine2.status().preflight.serverOnly.patients, 2);

    // Resolve merge -> server-only downloaded, local-only pushed, duplicate record_no server patient
    // (and its child chart) skipped without crashing, local duplicate pushed & rejected -> failed_permanent.
    await engine2.resolvePreflight('merge');
    assert.equal(engine2.status().state, 'active');
    assert.equal(server.patients.has(localOnly.id), true);
    assert.ok(store.db.prepare('SELECT id FROM patients WHERE id = ?').get(srvOnlyId));
    assert.equal(store.db.prepare('SELECT id FROM patients WHERE id = ?').get(dupSrvId), undefined);
    assert.equal(store.db.prepare('SELECT id FROM charts WHERE id = ?').get(dupSrvChartId), undefined);
    assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(dupLocal.id).name, '本地重号');
    assert.ok(String(engine2.status().lastError || '').includes('P-DUP'));
    assert.equal(engine2.status().failedPermanentCount, 1);
    const perm = engine2.outboxSummary().permanentItems[0];
    assert.equal(perm.entity_id, dupLocal.id);
    assert.equal(perm.last_error_code, 'RECORD_NO_TAKEN');
    engine2.stop();

    // Cancel unbinds and preserves local data.
    await engine2.resolvePreflight('cancel');
    assert.equal(syncAuth.getLogoutCalls(), 1);
    assert.equal(store.sync.getBinding(localId).state, 'unbound');
    assert.ok(store.db.prepare('SELECT id FROM patients WHERE id = ?').get(localOnly.id));
  }
});

test('conflict_resolved winner server/client updates local row, writes conflict record, and deduplicates copy on pull', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const localId = setupUser(store, { state: 'active' });
  const syncAuth = makeFakeSyncAuth({ store, getCurrentLocalUser: () => store.auth.currentUser() });
  const server = createMemoryServer({ clock });

  const patient = store.patientsCreate({ record_no: 'P-CF', name: '冲突患者' });
  const chart = store.chartsCreate(patient.id, { chart_date: '2026-12-20', smoking: 'none' });
  const copyId = randomUUID();

  const fetchImpl = async (url, init) => {
    if (url.endsWith('/api/v1/sync/push')) {
      const body = JSON.parse(init.body);
      const results = body.mutations.map((m) => {
        if (m.entity_id === patient.id) {
          return {
            mutation_id: m.mutation_id,
            status: 'conflict_resolved',
            entity_type: 'patient',
            entity_id: patient.id,
            winner: 'server',
            resolution: 'field_merged',
            new_version: 2,
            assigned_seq: 1,
            conflict_fields: ['name'],
            server_row: {
              id: patient.id,
              record_no: 'P-CF',
              name: '服务端胜出名',
              gender: '',
              birth_date: '',
              phone: '',
              id_card: '',
              version: 2,
              server_seq: 1,
              updated_at: '2026-12-22T12:00:00Z',
              deleted_at: null,
            },
          };
        }
        server.patients.set(patient.id, {
          id: patient.id,
          record_no: 'P-CF',
          name: '服务端胜出名',
          version: 2,
          server_seq: 1,
          updated_at: '2026-12-22T12:00:00Z',
          deleted_at: null,
        });
        server.addEvent({
          entity_type: 'chart',
          entity_id: copyId,
          op: 'upsert',
          entity_version: 1,
          is_conflict_copy: true,
          conflict_of_id: chart.id,
          changed_fields: {
            patient_id: patient.id,
            chart_date: '2026-12-20',
            data: {},
            smoking: 'heavy',
            conflict_of_id: chart.id,
          },
        });
        return {
          mutation_id: m.mutation_id,
          status: 'conflict_resolved',
          entity_type: 'chart',
          entity_id: chart.id,
          winner: 'client',
          resolution: 'copy_saved',
          new_version: 3,
          assigned_seq: 2,
          copy_entity_id: copyId,
          copy_assigned_seq: 1,
          server_row: {
            id: chart.id,
            patient_id: patient.id,
            chart_date: '2026-12-20',
            data: {},
            smoking: 'none',
            systemic: '',
            bone_loss_percent: null,
            visible_items: null,
            conflict_of_id: null,
            version: 3,
            server_seq: 2,
            updated_at: '2026-12-22T12:00:01Z',
            deleted_at: null,
          },
        };
      });
      return jsonResponse({ server_now: new Date(clock.now()).toISOString(), results });
    }
    return server.fetchImpl(url, init);
  };

  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl,
    ...clock,
  });
  await engine.start();
  await engine.syncNow();

  assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(patient.id).name, '服务端胜出名');
  assert.equal(store.db.prepare('SELECT smoking FROM charts WHERE id = ?').get(copyId).smoking, 'heavy');
  // Exactly 2 conflict records (1 patient, 1 chart deduped by copy_entity_id!).
  const conflicts = engine.listConflicts();
  assert.equal(conflicts.length, 2);
  assert.ok(conflicts.some((c) => c.message.includes('姓名')));
  assert.ok(conflicts.some((c) => c.copy_entity_id === copyId && c.message.includes('冲突副本')));
  assert.equal(store.sync.getBinding(localId).last_seq, 1);
  engine.stop();
});

test('rebind validates token/confirmText/expiry, wipes owner data, revokes old token, bumps epoch, and discards stale in-flight response', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const cipher = makeFakeCipher();
  const localId = setupUser(store, {
    username: 'alice',
    serverUserId: 'srv-old',
    state: 'active',
    deviceId: 'dev-old',
    cipher,
  });
  const oldPatient = store.patientsCreate({ record_no: 'P-OLD', name: '旧账号患者' });
  store.chartsCreate(oldPatient.id, { chart_date: '2026-12-01' });
  store.sync.setSetting(localId, 'ui.pref', 'old');

  const newServer = createMemoryServer({ clock, serverUserId: 'srv-new' });
  const newPatientId = randomUUID();
  newServer.patients.set(newPatientId, {
    id: newPatientId,
    record_no: 'P-NEW',
    name: '新账号患者',
    gender: '',
    birth_date: '',
    phone: '',
    id_card: '',
    version: 1,
    server_seq: 1,
    created_at: '2026-12-22T00:00:00Z',
    updated_at: '2026-12-22T00:00:00Z',
    deleted_at: null,
  });

  // Deferred slow pull from OLD epoch to prove it gets discarded after rebind.
  let resolveOldPull = null;
  let firstPull = true;
  const fetchImpl = async (url, init) => {
    if (url.includes('/api/v1/sync/pull') && firstPull) {
      firstPull = false;
      return await new Promise((resolve) => {
        resolveOldPull = () =>
          resolve(
            jsonResponse({
              events: [
                {
                  seq: 99,
                  entity_type: 'patient',
                  entity_id: randomUUID(),
                  op: 'upsert',
                  entity_version: 1,
                  changed_fields: { record_no: 'P-STALE', name: '过期响应患者' },
                  self: false,
                },
              ],
              next_seq: 99,
              current_seq: 99,
              has_more: false,
              server_now: new Date(clock.now()).toISOString(),
            })
          );
      });
    }
    return newServer.fetchImpl(url, init);
  };

  const syncAuth = makeFakeSyncAuth({
    store,
    cipher,
    getCurrentLocalUser: () => store.auth.currentUser(),
  });
  syncAuth.setPendingRebind({
    localUserId: localId,
    tokenResponse: {
      access_token: 'new-acc',
      refresh_token: 'new-ref',
      expires_in: 900,
      refresh_expires_in: 2592000,
      scope: 'sync:read sync:write',
    },
    deviceId: 'dev-new',
    serverOrigin: SERVER_ORIGIN,
    user: { id: 'srv-new', username: 'bob' },
    currentAccount: { id: 'srv-old', label: 'alice', serverOrigin: SERVER_ORIGIN },
    newAccount: { id: 'srv-new', label: 'bob', serverOrigin: SERVER_ORIGIN },
    expiresAt: clock.now() + 300000,
  });

  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    cipher,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl,
    ...clock,
  });
  await engine.start();

  // Launch in-flight pull on epoch 1.
  const stalePullPromise = engine.pullNow({ force: true });
  await clock.flushMicrotasks();

  // Reject missing token & wrong confirmText without wiping data.
  await assert.rejects(
    () => engine.confirmRebind('', REBIND_CONFIRM_TEXT),
    (err) => err.code === 'INVALID_CONFIRM_TOKEN'
  );
  const prep = engine.prepareRebind();
  await assert.rejects(
    () => engine.confirmRebind(prep.token, 'wrong'),
    (err) => err.code === 'CONFIRM_TEXT_MISMATCH'
  );
  assert.ok(store.db.prepare('SELECT id FROM patients WHERE id = ?').get(oldPatient.id));

  // Expired token rejected.
  clock.setNow(clock.now() + REBIND_TOKEN_TTL_MS + 1000);
  await assert.rejects(
    () => engine.confirmRebind(prep.token, REBIND_CONFIRM_TEXT),
    (err) => err.code === 'CONFIRM_TOKEN_EXPIRED'
  );
  assert.ok(store.db.prepare('SELECT id FROM patients WHERE id = ?').get(oldPatient.id));

  // Re-prepare & confirm properly.
  const prep2 = engine.prepareRebind();
  const res = await engine2Confirm(engine, prep2.token);
  assert.equal(res.ok, true);
  assert.equal(res.bindingEpoch, 2);

  // Resolve the stale old-epoch pull -> must be discarded!
  resolveOldPull();
  await stalePullPromise;

  assert.equal(store.db.prepare('SELECT id FROM patients WHERE id = ?').get(oldPatient.id), undefined);
  assert.equal(
    store.db.prepare("SELECT id FROM patients WHERE record_no = 'P-STALE'").get(),
    undefined
  );
  assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(newPatientId).name, '新账号患者');
  assert.equal(store.sync.getSetting(localId, 'ui.pref'), null);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS c FROM local_audit_events WHERE owner_id = ?').get(localId).c, 0);
  assert.deepEqual(newServer.revokeCalls, ['old-ref']);
  assert.equal(store.sync.getBinding(localId).device_id, 'dev-new');
  engine.stop();
});

function engine2Confirm(engine, token) {
  return engine.confirmRebind(token, REBIND_CONFIRM_TEXT);
}

test('multi-local-user isolation prevents pushing another user outbox', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const aliceId = setupUser(store, { username: 'alice', serverUserId: 'srv-alice', state: 'active' });
  const pAlice = store.patientsCreate({ record_no: 'P-A', name: 'Alice患者' });
  store.authLogout();

  const bobId = setupUser(store, { username: 'bob', serverUserId: 'srv-bob', state: 'active', deviceId: 'dev-bob' });
  const pBob = store.patientsCreate({ record_no: 'P-B', name: 'Bob患者' });

  const server = createMemoryServer({ clock, serverUserId: 'srv-bob' });
  const syncAuth = makeFakeSyncAuth({ store, getCurrentLocalUser: () => store.auth.currentUser() });
  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl: server.fetchImpl,
    ...clock,
  });

  await engine.start();
  await engine.syncNow();
  engine.stop();

  const pushedIds = server.pushRequests.flatMap((r) => r.body.mutations.map((m) => m.entity_id));
  assert.deepEqual(pushedIds, [pBob.id]);
  assert.equal(pushedIds.includes(pAlice.id), false);
  assert.equal(store.db.prepare('SELECT dirty FROM patients WHERE id = ?').get(pAlice.id).dirty, 1);
  assert.notEqual(aliceId, bobId);
});

test('IPC sync engine channels enforce login, senderFrame, intent validation, and notifyLocalWrite', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  let writes = 0;
  let capturedIntent = null;
  const fakeSyncAuth = {
    status: () => ({ bound: false, state: 'unbound', hasLocalPassword: true, loginInProgress: false }),
    startLogin: async (opts) => {
      capturedIntent = opts?.intent;
      return { status: 'bound', user: { id: 'u1' }, isNewBinding: true };
    },
    cancelLogin: () => ({ ok: true }),
    logoutSync: async () => ({ ok: true }),
    discardPendingRebind: async () => ({ ok: true }),
  };
  const fakeEngine = {
    start: async () => {},
    stop: () => {},
    notifyLocalWrite: () => {
      writes += 1;
    },
    syncNow: async () => ({ state: 'active' }),
    status: () => ({ state: 'active', bound: true }),
    listConflicts: () => [],
    markConflictRead: () => ({ ok: true, updated: 0 }),
    retryFailedOutbox: async () => ({ ok: true, retried: 0 }),
    discardFailedOutbox: () => ({ ok: true, discarded: 0 }),
    getPreflight: async () => null,
    preparePreflightReset: () => ({ token: 't', confirmText: REBIND_CONFIRM_TEXT }),
    resolvePreflight: async () => ({ ok: true }),
    prepareRebind: () => ({ token: 'rt', confirmText: REBIND_CONFIRM_TEXT }),
    confirmRebind: async () => ({ ok: true }),
  };

  const handlers = createIpcHandlers(store, { syncAuth: fakeSyncAuth, syncEngine: fakeEngine });
  const fileEvt = { senderFrame: { url: 'file:///app/index.html' } };

  for (const ch of [
    'perio:syncNow',
    'perio:syncEngineStatus',
    'perio:syncConflicts',
    'perio:syncMarkConflictRead',
    'perio:syncRetryFailed',
    'perio:syncDiscardFailed',
    'perio:syncPreflight',
    'perio:syncPreparePreflightReset',
    'perio:syncResolvePreflight',
    'perio:syncPrepareRebind',
    'perio:syncConfirmRebind',
  ]) {
    assert.throws(() => handlers[ch](fileEvt), /未登录/);
  }

  handlers['perio:authCreateUser']({}, 'alice', 'password-123');
  assert.throws(
    () => handlers['perio:syncLogin'](fileEvt, 'bad-intent'),
    (err) => err.code === 'INVALID_LOGIN_INTENT'
  );
  await handlers['perio:syncLogin'](fileEvt, 'rebind');
  assert.equal(capturedIntent, 'rebind');
  await handlers['perio:syncLogin'](fileEvt);
  assert.equal(capturedIntent, 'login');

  handlers['perio:patientsCreate']({}, { record_no: 'P-IPC', name: 'IPC患者' });
  assert.equal(writes, 1);

  assert.throws(
    () => handlers['perio:syncNow']({ senderFrame: { url: 'https://evil.example' } }),
    (err) => err.code === 'UNTRUSTED_IPC_SENDER'
  );
  assert.deepEqual(await handlers['perio:syncNow'](fileEvt), { state: 'active' });
  assert.deepEqual(handlers['perio:syncEngineStatus'](fileEvt), { state: 'active', bound: true });
});

test('pull and replace snapshot skip colliding record_no patients and orphan charts without aborting batch', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const localId = setupUser(store, { state: 'active', lastSeq: 0 });
  const syncAuth = makeFakeSyncAuth({ store, getCurrentLocalUser: () => store.auth.currentUser() });
  const server = createMemoryServer({ clock });

  const localP = store.patientsCreate({ record_no: 'P-CLASH', name: '本地保留' });
  const remoteClashId = randomUUID();
  const remoteClashChartId = randomUUID();
  const remoteOkId = randomUUID();

  server.addEvent({
    entity_type: 'patient',
    entity_id: remoteClashId,
    op: 'upsert',
    entity_version: 1,
    changed_fields: { record_no: 'P-CLASH', name: '远端冲突应跳过' },
  });
  server.addEvent({
    entity_type: 'chart',
    entity_id: remoteClashChartId,
    op: 'upsert',
    entity_version: 1,
    changed_fields: { patient_id: remoteClashId, chart_date: '2026-12-21', data: {} },
  });
  server.addEvent({
    entity_type: 'patient',
    entity_id: remoteOkId,
    op: 'upsert',
    entity_version: 1,
    changed_fields: { record_no: 'P-OK', name: '同批正常患者' },
  });

  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl: server.fetchImpl,
    ...clock,
  });
  await engine.start();
  await engine.pullNow({ force: true });

  assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(localP.id).name, '本地保留');
  assert.equal(store.db.prepare('SELECT id FROM patients WHERE id = ?').get(remoteClashId), undefined);
  assert.equal(store.db.prepare('SELECT id FROM charts WHERE id = ?').get(remoteClashChartId), undefined);
  assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(remoteOkId).name, '同批正常患者');
  assert.equal(store.sync.getBinding(localId).last_seq, 3);
  assert.ok(engine.status().lastError);

  // Also cover 410 replace snapshot encountering record_no collision.
  const snapClashId = randomUUID();
  const snapOkId = randomUUID();
  server.patients.set(snapClashId, {
    id: snapClashId,
    record_no: 'P-CLASH',
    name: '快照冲突',
    gender: '',
    birth_date: '',
    phone: '',
    id_card: '',
    version: 1,
    server_seq: 10,
    created_at: '2026-12-21T00:00:00Z',
    updated_at: '2026-12-21T00:00:00Z',
    deleted_at: null,
  });
  server.patients.set(snapOkId, {
    id: snapOkId,
    record_no: 'P-SNAP-OK',
    name: '快照正常',
    gender: '',
    birth_date: '',
    phone: '',
    id_card: '',
    version: 1,
    server_seq: 11,
    created_at: '2026-12-21T00:00:00Z',
    updated_at: '2026-12-21T00:00:00Z',
    deleted_at: null,
  });
  let trigger410Once = true;
  const engine2 = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl: async (url, init) => {
      if (trigger410Once && url.includes('/api/v1/sync/pull')) {
        trigger410Once = false;
        return jsonResponse({ detail: { code: 'CURSOR_EXPIRED', message: 'expired' } }, 410);
      }
      return server.fetchImpl(url, init);
    },
    ...clock,
  });
  await engine2.start();
  await engine2.pullNow({ force: true });
  assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(localP.id).name, '本地保留');
  assert.equal(store.db.prepare('SELECT id FROM patients WHERE id = ?').get(snapClashId), undefined);
  assert.equal(store.db.prepare('SELECT name FROM patients WHERE id = ?').get(snapOkId).name, '快照正常');
  assert.ok(String(engine2.status().lastError || '').includes('P-CLASH'));

  engine.stop();
  engine2.stop();
});

test('push batches by 50 items and 512 KiB and marks single oversized mutation failed_permanent', async (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  setupUser(store, { state: 'active' });
  const syncAuth = makeFakeSyncAuth({ store, getCurrentLocalUser: () => store.auth.currentUser() });
  const server = createMemoryServer({ clock });

  // 55 patients -> should split into batches of 50 and 5.
  for (let i = 1; i <= 55; i += 1) {
    store.patientsCreate({ record_no: `P-B-${String(i).padStart(3, '0')}`, name: `批量${i}` });
  }
  const engine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    getCurrentLocalUser: () => store.auth.currentUser(),
    fetchImpl: server.fetchImpl,
    ...clock,
  });
  await engine.start();
  await engine.syncNow();
  assert.deepEqual(
    server.pushRequests.map((r) => r.body.mutations.length),
    [50, 5]
  );

  // Oversized single chart (>512 KiB) -> failed_permanent PAYLOAD_TOO_LARGE,
  // while two ~300 KiB charts split into two separate push requests.
  server.pushRequests.length = 0;
  const p = store.patientsCreate({ record_no: 'P-SIZE', name: '大小测试' });
  store.chartsCreate(p.id, { chart_date: '2026-12-01', data: { blob: 'a'.repeat(300 * 1024) } });
  store.chartsCreate(p.id, { chart_date: '2026-12-02', data: { blob: 'b'.repeat(300 * 1024) } });
  const bigChart = store.chartsCreate(p.id, {
    chart_date: '2026-12-03',
    data: { blob: 'c'.repeat(530 * 1024) },
  });

  clock.setNow(clock.now() + 1000);
  await engine.syncNow();

  assert.ok(server.pushRequests.length >= 2);
  for (const req of server.pushRequests) {
    assert.ok(Buffer.byteLength(JSON.stringify(req.body), 'utf8') <= 512 * 1024);
  }
  const perm = engine.outboxSummary().permanentItems;
  assert.equal(perm.length, 1);
  assert.equal(perm[0].entity_id, bigChart.id);
  assert.equal(perm[0].last_error_code, 'PAYLOAD_TOO_LARGE');
  assert.equal(engine.status().failedPermanentCount, 1);
  assert.equal(engine.status().failedPermanentItems.length, 1);
  assert.equal(engine.status().failedPermanentItems[0].entity_id, bigChart.id);

  engine.stop();
});

test('clean patient field merge records no conflict; overlapping field does', async (t) => {
  // Phase 8 E2E regression: disjoint-field merges are the normal
  // multi-device path and must not raise a user-facing conflict prompt.
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const clock = makeFakeClock();
  const cipher = makeFakeCipher();
  const localId = setupUser(store, { state: 'active', cipher });
  const syncAuth = makeFakeSyncAuth({ store, getCurrentLocalUser: () => store.auth.currentUser() });
  const patient = store.patientsCreate({ record_no: 'P-MERGE', name: '本地名', phone: '100' });

  let conflictFields = [];
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/api/v1/sync/push')) {
      const body = JSON.parse(init.body);
      return jsonResponse({
        server_now: new Date(clock.now()).toISOString(),
        results: body.mutations.map((m) => ({
          mutation_id: m.mutation_id,
          status: 'conflict_resolved',
          entity_type: 'patient',
          entity_id: patient.id,
          winner: conflictFields.length ? 'client' : 'merged',
          resolution: 'field_merged',
          conflict_fields: conflictFields,
          new_version: 2,
          assigned_seq: 1,
          server_row: {
            id: patient.id, record_no: 'P-MERGE', name: '合并名', gender: '',
            birth_date: '', phone: '200', id_card: '', version: 2, server_seq: 1,
            updated_at: new Date(clock.now()).toISOString(), deleted_at: null,
          },
        })),
      });
    }
    return jsonResponse({ events: [], next_seq: 0, has_more: false, server_now: new Date(clock.now()).toISOString() });
  };
  const engine = createSyncEngine({
    db: store.db, syncStore: store.sync, syncAuth, cipher,
    getCurrentLocalUser: () => store.auth.currentUser(), fetchImpl, ...clock,
  });
  await engine.start();
  await engine.syncNow();
  assert.equal(engine.listConflicts().length, 0);
  assert.equal(store.patientsGet(patient.id).name, '合并名');
  assert.equal(engine.outboxSummary().pending, 0);

  conflictFields = ['phone'];
  store.patientsUpdate(patient.id, { phone: '300' });
  clock.setNow(clock.now() + 1000);
  await engine.syncNow();
  assert.equal(engine.listConflicts().length, 1);
  assert.match(engine.listConflicts()[0].message, /冲突字段：电话/);
  engine.stop();
});
