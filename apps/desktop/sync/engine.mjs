// Electron-free desktop sync engine implementing docs/desktop-sync-contract.md §6.
// All timers, clock, randomness, and fetch are injectable for deterministic testing.
import { createHash, randomUUID as nodeRandomUUID } from 'node:crypto';

import {
  ALL_CHART_DIRTY_FIELDS_JSON,
  ALL_MERGED_VIEW_DIRTY_FIELDS_JSON,
  ALL_PATIENT_DIRTY_FIELDS_JSON,
  ALL_SETTING_DIRTY_FIELDS_JSON,
  CHART_SYNC_FIELDS,
  MERGED_VIEW_SYNC_FIELDS,
  PATIENT_SYNC_FIELDS,
  SETTING_SYNC_FIELDS,
  parseDirtyFields,
} from './fields.mjs';

export const USER_SETTING_NS = 'b4c6d8e0-2f3a-4b5c-9d0e-1f2a3b4c5d6e';
export const REBIND_CONFIRM_TEXT = '清空并换绑';

export const DEBOUNCE_MS = 2000;
export const MAX_WAIT_MS = 10000;
export const PULL_INTERVAL_MS = 30000;
export const BACKOFF_STEPS_MS = Object.freeze([5000, 15000, 60000, 300000]);
export const PUSH_MAX_BATCH = 50;
export const PUSH_MAX_BYTES = 512 * 1024;
export const PULL_LIMIT = 200;
export const SNAPSHOT_LIMIT = 200;
export const PREFLIGHT_LIMIT = 500;
export const SYNC_NOW_THROTTLE_MS = 500;
export const FOCUS_PULL_THROTTLE_MS = 3000;
export const REBIND_TOKEN_TTL_MS = 5 * 60 * 1000;

const ACTIVE_OUTBOX_STATUSES = ['pending', 'in_flight', 'failed_retryable', 'blocked_auth'];
const DUE_OUTBOX_STATUSES = ['pending', 'failed_retryable', 'blocked_auth'];
const DUE_STATUS_SQL = DUE_OUTBOX_STATUSES.map(() => '?').join(', ');
const ACTIVE_STATUS_SQL = ACTIVE_OUTBOX_STATUSES.map(() => '?').join(', ');

const PATIENT_FIELD_LABELS = {
  record_no: '病历号',
  name: '姓名',
  gender: '性别',
  birth_date: '出生日期',
  phone: '电话',
  id_card: '身份证号',
};

function makeError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function uuidToBytes(uuid) {
  const hex = String(uuid).replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) {
    throw makeError('INVALID_UUID', `无效的 UUID: ${uuid}`);
  }
  return Buffer.from(hex, 'hex');
}

function bytesToUuid(bytes) {
  const hex = Buffer.from(bytes).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Deterministic RFC 4122 UUIDv5 (SHA-1) matching Python's `uuid.uuid5`.
 */
export function uuidv5(namespace, name) {
  const nsBytes = uuidToBytes(namespace);
  const nameBytes = Buffer.from(String(name), 'utf8');
  const hash = createHash('sha1').update(nsBytes).update(nameBytes).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  // Version 5 (0101)
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  // RFC 4122 variant (10xx)
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytesToUuid(bytes);
}

/**
 * Matches server `USER_SETTING_NS` derivation: UUIDv5(ns, `${ownerId}:${key}`).
 */
export function userSettingEntityId(serverUserId, key) {
  return uuidv5(USER_SETTING_NS, `${String(serverUserId)}:${String(key)}`);
}

function parseRetryAfterMs(headerValue, nowMsValue) {
  if (headerValue === null || headerValue === undefined) return 0;
  const raw = String(headerValue).trim();
  if (!raw) return 0;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    return Number.isFinite(sec) && sec > 0 ? Math.round(sec * 1000) : 0;
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - nowMsValue);
  }
  return 0;
}

/**
 * Outbox exponential backoff: 5/15/60/300s capped, with +/-20% jitter.
 * When `retryAfterMs` is larger (e.g. HTTP 429 Retry-After), takes the max.
 */
export function computeBackoffMs(attemptCount, { random = Math.random, retryAfterMs = 0 } = {}) {
  const idx = Math.min(Math.max(0, Number(attemptCount || 1) - 1), BACKOFF_STEPS_MS.length - 1);
  const base = BACKOFF_STEPS_MS[idx];
  const r = Math.min(1, Math.max(0, Number(random())));
  const factor = 0.8 + r * 0.4;
  const jittered = Math.round(base * factor);
  return Math.max(jittered, Math.max(0, Number(retryAfterMs || 0)));
}

function safeJsonParse(raw, fallback) {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function normalizeJsonValue(value, fallback = {}) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    const parsed = safeJsonParse(value, fallback);
    return parsed === undefined ? fallback : parsed;
  }
  return value;
}

function normalizeVisibleItemsValue(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return JSON.stringify(value);
  if (typeof value === 'string') {
    const parsed = safeJsonParse(value, null);
    return Array.isArray(parsed) ? JSON.stringify(parsed) : null;
  }
  return null;
}

const KNOWN_ENTITY_TYPES = new Set(['patient', 'chart', 'app_setting', 'merged_view']);
const MERGE_STRATEGIES = new Set(['worst', 'latest', 'earliest']);

function parseSourceIdsValue(value) {
  const raw = Array.isArray(value) ? value : safeJsonParse(value, []);
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => String(v)))];
}

function parseResolutionsValue(value) {
  const raw = normalizeJsonValue(value, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) out[String(k)] = String(v);
  return out;
}

function extractErrorDetail(payload, status) {
  if (payload && typeof payload === 'object') {
    const detail = payload.detail;
    if (detail && typeof detail === 'object') {
      return {
        code: String(detail.code || `HTTP_${status}`),
        message: typeof detail.message === 'string' && detail.message ? detail.message : '',
      };
    }
    if (typeof detail === 'string' && detail) {
      return { code: `HTTP_${status}`, message: detail };
    }
    if (typeof payload.error === 'string' && payload.error) {
      return {
        code: payload.error,
        message: typeof payload.error_description === 'string' ? payload.error_description : '',
      };
    }
  }
  return { code: `HTTP_${status}`, message: '' };
}

function formatConflictMessage(res) {
  const type = res?.entity_type;
  const winner = res?.winner;
  const resolution = res?.resolution;

  if (type === 'chart') {
    if (resolution === 'restored_from_delete' || winner === 'edit') {
      return '检查表编辑与删除冲突：已恢复并保留最新编辑';
    }
    if (winner === 'delete') {
      return '检查表编辑与删除冲突：原表已删除，编辑内容已另存为冲突副本';
    }
    return '检查表冲突：已保留最新版本，旧版另存为冲突副本';
  }

  if (type === 'patient') {
    if (resolution === 'restored_from_delete' || winner === 'edit') {
      return '患者编辑与删除冲突：已恢复患者档案并合并最新信息';
    }
    if (winner === 'delete') {
      return '患者编辑与删除冲突：患者已删除';
    }
    const fields = Array.isArray(res?.conflict_fields) ? res.conflict_fields : [];
    if (fields.length > 0) {
      const labels = fields.map((f) => PATIENT_FIELD_LABELS[f] || f);
      return `患者信息冲突：已按最新时间合并（冲突字段：${labels.join('、')}）`;
    }
    return '患者信息冲突：已按最新时间合并';
  }

  if (type === 'app_setting') {
    return '偏好设置冲突：已保留最新值';
  }

  if (type === 'merged_view') {
    if (resolution === 'source_deleted') {
      return '合并视图冲突：来源检查已删除，该合并视图已转为冲突备份（不计入列表）';
    }
    if (resolution === 'source_conflict' || winner === 'delete') {
      return '合并视图冲突：来源检查已被其他合并视图占用，落败视图已转为冲突备份（不计入列表）';
    }
    return '合并视图冲突：已保留最新版本，旧版转为冲突备份（不计入列表）';
  }

  return '同步冲突已处理';
}

function runInTx(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve original error.
    }
    throw err;
  }
}

export function createSyncEngine({
  db,
  syncStore,
  syncAuth,
  getCurrentLocalUser,
  cipher,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  setTimeout: setTimeoutFn = globalThis.setTimeout,
  clearTimeout: clearTimeoutFn = globalThis.clearTimeout,
  setInterval: setIntervalFn = globalThis.setInterval,
  clearInterval: clearIntervalFn = globalThis.clearInterval,
  random = Math.random,
  randomUUID = nodeRandomUUID,
  onStatusChange,
  onDataChanged,
} = {}) {
  if (!db) throw makeError('INVALID_DB', '缺少 SQLite db');
  if (!syncStore) throw makeError('INVALID_SYNC_STORE', '缺少 syncStore');
  if (!syncAuth) throw makeError('INVALID_SYNC_AUTH', '缺少 syncAuth');

  let started = false;
  let runGen = 0;
  let syncing = false;
  let offline = false;
  let lastError = null;
  let preflightSummary = null; // in-memory summary for current owner/epoch

  let debounceTimer = null;
  let maxWaitTimer = null;
  let retryTimer = null;
  let pullIntervalTimer = null;

  let lastSyncNowAt = -Infinity;
  let lastFocusPullAt = -Infinity;
  let activeCycle = null;
  let activeCycleGen = -1;

  function maybeUnref(timer) {
    if (timer && typeof timer.unref === 'function') {
      timer.unref();
    }
    return timer;
  }

  // One-time confirmation tokens for rebind / preflight serverOnly reset.
  const confirmTokens = new Map(); // token -> { kind, localUserId, oldServerUserId, newServerUserId, bindingEpoch, expiresAt }

  function nowMs() {
    const val = now();
    return val instanceof Date ? val.getTime() : Number(val);
  }

  function nowIso() {
    return new Date(nowMs()).toISOString();
  }

  function currentUser() {
    if (typeof getCurrentLocalUser !== 'function') return null;
    return getCurrentLocalUser() || null;
  }

  function captureContext() {
    const user = currentUser();
    if (!user) return null;
    const localUserId = String(user.id);
    const binding = syncStore.getBinding(localUserId);
    if (!binding || binding.state === 'unbound' || !binding.server_origin || !binding.server_user_id) {
      return null;
    }
    return {
      gen: runGen,
      localUserId,
      bindingEpoch: Number(binding.binding_epoch ?? 0),
      serverOrigin: binding.server_origin,
      serverUserId: String(binding.server_user_id),
      deviceId: binding.device_id ? String(binding.device_id) : null,
      state: binding.state,
    };
  }

  function isContextValid(ctx) {
    if (!ctx || ctx.gen !== runGen) return false;
    const user = currentUser();
    if (!user || String(user.id) !== ctx.localUserId) return false;
    const binding = syncStore.getBinding(ctx.localUserId);
    if (!binding || binding.state === 'unbound') return false;
    return (
      Number(binding.binding_epoch ?? 0) === ctx.bindingEpoch &&
      String(binding.server_user_id ?? '') === ctx.serverUserId
    );
  }

  function clearDebounceTimers() {
    if (debounceTimer !== null) {
      clearTimeoutFn(debounceTimer);
      debounceTimer = null;
    }
    if (maxWaitTimer !== null) {
      clearTimeoutFn(maxWaitTimer);
      maxWaitTimer = null;
    }
  }

  function clearRetryTimer() {
    if (retryTimer !== null) {
      clearTimeoutFn(retryTimer);
      retryTimer = null;
    }
  }

  function clearPullTimer() {
    if (pullIntervalTimer !== null) {
      clearIntervalFn(pullIntervalTimer);
      pullIntervalTimer = null;
    }
  }

  function emitStatus() {
    if (typeof onStatusChange === 'function') {
      try {
        onStatusChange(status());
      } catch {
        // Listener errors must never break engine logic.
      }
    }
  }

  function emitDataChanged(info = {}) {
    if (typeof onDataChanged === 'function') {
      try {
        onDataChanged(info);
      } catch {
        // Listener errors must never break engine logic.
      }
    }
  }

  function setLastError(ctx, msg) {
    lastError = msg || null;
    if (ctx && isContextValid(ctx)) {
      try {
        syncStore.upsertBinding(ctx.localUserId, { last_error: lastError });
      } catch {
        // Ignore binding write errors while reporting error.
      }
    }
  }

  function recoverInFlight(localUserId) {
    db.prepare(
      `UPDATE sync_outbox SET status = 'pending', next_retry_at = NULL, updated_at = ?
       WHERE owner_id = ? AND status = 'in_flight'`
    ).run(nowIso(), localUserId);
  }

  function scheduleRetryFromDb(ctx) {
    clearRetryTimer();
    if (!started || !isContextValid(ctx)) return;
    const row = db
      .prepare(
        `SELECT MIN(next_retry_at) AS next_at FROM sync_outbox
         WHERE owner_id = ? AND status = 'failed_retryable' AND next_retry_at IS NOT NULL`
      )
      .get(ctx.localUserId);
    if (!row || !row.next_at) return;
    const delay = Math.max(0, Date.parse(row.next_at) - nowMs());
    if (!Number.isFinite(delay)) return;
    retryTimer = maybeUnref(
      setTimeoutFn(() => {
        retryTimer = null;
        if (!started) return;
        const liveCtx = captureContext();
        if (!liveCtx || liveCtx.state !== 'active') return;
        void runSerialized(() => flushPushInternal(liveCtx));
      }, delay)
    );
  }

  async function runSerialized(fn) {
    const prev = activeCycle;
    const myGen = runGen;
    if (prev && activeCycleGen === myGen) {
      await prev.catch(() => {});
    }
    if (myGen !== runGen) return undefined;
    const p = Promise.resolve().then(fn);
    activeCycle = p;
    activeCycleGen = myGen;
    try {
      return await p;
    } finally {
      if (activeCycle === p) {
        activeCycle = null;
        activeCycleGen = -1;
      }
    }
  }

  async function authedFetch(ctx, url, init = {}) {
    if (typeof fetchImpl !== 'function') {
      throw makeError('SYNC_NETWORK', '网络请求不可用', { retryable: true });
    }

    const doRequest = async (token) => {
      try {
        return await fetchImpl(url, {
          ...init,
          headers: {
            Accept: 'application/json',
            ...(init.headers || {}),
            Authorization: `Bearer ${token}`,
          },
        });
      } catch (err) {
        throw makeError('SYNC_NETWORK', err?.message || '网络连接失败', { retryable: true });
      }
    };

    let token;
    try {
      token = await syncAuth.getAccessToken(ctx.localUserId);
    } catch (err) {
      if (!isContextValid(ctx)) {
        throw makeError('SYNC_STALE_CONTEXT', '上下文已切换');
      }
      throw err;
    }

    if (!isContextValid(ctx)) {
      throw makeError('SYNC_STALE_CONTEXT', '上下文已切换');
    }

    let response = await doRequest(token);
    if (!isContextValid(ctx)) {
      throw makeError('SYNC_STALE_CONTEXT', '上下文已切换');
    }

    if (response.status === 401) {
      const refreshedToken = await syncAuth.forceRefresh(ctx.localUserId);
      if (!isContextValid(ctx)) {
        throw makeError('SYNC_STALE_CONTEXT', '上下文已切换');
      }
      response = await doRequest(refreshedToken);
      if (!isContextValid(ctx)) {
        throw makeError('SYNC_STALE_CONTEXT', '上下文已切换');
      }
      if (response.status === 401) {
        try {
          syncStore.upsertBinding(ctx.localUserId, {
            state: 'auth_expired',
            last_error: '授权已失效，请重新登录服务器',
          });
        } catch {
          // Keep throwing auth expired.
        }
        throw makeError('SYNC_AUTH_EXPIRED', '授权已失效，请重新登录服务器', { status: 401 });
      }
    }

    return response;
  }

  function hasPendingOutbox(ownerId, entityType, entityId) {
    const row = db
      .prepare(
        `SELECT 1 FROM sync_outbox
         WHERE owner_id = ? AND entity_type = ? AND entity_id = ?
           AND status IN (${ACTIVE_STATUS_SQL})
         LIMIT 1`
      )
      .get(ownerId, entityType, entityId, ...ACTIVE_OUTBOX_STATUSES);
    return Boolean(row);
  }

  function buildPatchForRow(entityType, row, { forceAll = false } = {}) {
    const isCreate = row.base_version == null;
    const parsedDirty = forceAll ? null : parseDirtyFields(row.dirty_fields);
    const useAll = forceAll || parsedDirty === null || parsedDirty.length === 0;

    if (entityType === 'patient') {
      const full = {
        record_no: row.record_no,
        name: row.name,
        gender: row.gender ?? '',
        birth_date: row.birth_date ?? '',
        phone: row.phone ?? '',
        id_card: row.id_card ?? '',
      };
      if (useAll) return full;
      const fields = new Set(parsedDirty.filter((f) => PATIENT_SYNC_FIELDS.includes(f)));
      if (isCreate) {
        fields.add('name');
        fields.add('record_no');
      }
      const patch = {};
      for (const f of fields) patch[f] = full[f];
      return patch;
    }

    if (entityType === 'chart') {
      const full = {
        patient_id: row.patient_id,
        chart_date: row.chart_date,
        data: normalizeJsonValue(row.data_json, {}),
        bone_loss_percent: row.bone_loss_percent == null ? null : Number(row.bone_loss_percent),
        smoking: row.smoking ?? '',
        smoking_cigs_per_day:
          row.smoking_cigs_per_day == null ? null : Number(row.smoking_cigs_per_day),
        systemic: row.systemic ?? '',
        hba1c: row.hba1c == null ? null : Number(row.hba1c),
        visible_items:
          row.visible_items_json == null ? null : safeJsonParse(row.visible_items_json, null),
      };
      if (useAll) return full;
      const fields = new Set(parsedDirty.filter((f) => CHART_SYNC_FIELDS.includes(f)));
      if (isCreate) {
        fields.add('patient_id');
        fields.add('chart_date');
      }
      const patch = {};
      for (const f of fields) patch[f] = full[f];
      return patch;
    }

    if (entityType === 'merged_view') {
      const full = {
        patient_id: row.patient_id,
        source_ids: parseSourceIdsValue(row.source_ids_json),
        display_date: row.display_date ?? '',
        strategy: row.strategy ?? 'worst',
        resolutions: parseResolutionsValue(row.resolutions_json),
      };
      if (useAll) return full;
      const fields = new Set(parsedDirty.filter((f) => MERGED_VIEW_SYNC_FIELDS.includes(f)));
      if (isCreate) {
        fields.add('patient_id');
        fields.add('source_ids');
        fields.add('display_date');
        fields.add('strategy');
      }
      const patch = {};
      for (const f of fields) patch[f] = full[f];
      return patch;
    }

    // app_setting
    const full = {
      key: row.key,
      value: safeJsonParse(row.value_json, null),
    };
    if (useAll) return full;
    const fields = new Set(parsedDirty.filter((f) => SETTING_SYNC_FIELDS.includes(f)));
    // Server allows matching key on update and requires value on update;
    // on create both key and value are required.
    fields.add('key');
    fields.add('value');
    const patch = {};
    for (const f of fields) patch[f] = full[f];
    return patch;
  }

  function clearRowDirtySql(entityType, ownerId, row) {
    if (entityType === 'patient') {
      db.prepare('UPDATE patients SET dirty = 0, dirty_fields = NULL WHERE id = ? AND owner_id = ?').run(
        row.id,
        ownerId
      );
    } else if (entityType === 'chart') {
      db.prepare('UPDATE charts SET dirty = 0, dirty_fields = NULL WHERE id = ? AND owner_id = ?').run(
        row.id,
        ownerId
      );
    } else if (entityType === 'merged_view') {
      db.prepare(
        'UPDATE merged_views SET dirty = 0, dirty_fields = NULL WHERE id = ? AND owner_id = ?'
      ).run(row.id, ownerId);
    } else {
      db.prepare(
        'UPDATE local_user_settings SET dirty = 0, dirty_fields = NULL WHERE owner_id = ? AND key = ?'
      ).run(ownerId, row.key);
    }
  }

  function freezeEntityRow(ctx, entityType, row) {
    const ownerId = ctx.localUserId;
    const entityId =
      entityType === 'app_setting' ? userSettingEntityId(ctx.serverUserId, row.key) : row.id;
    const entityKey = entityType === 'app_setting' ? row.key : null;
    const isDeleted = row.deleted_at != null;
    const baseVersion = row.base_version == null ? null : Number(row.base_version);
    const localRev = Number(row.local_rev ?? 0);
    const clientUpdatedAt = row.updated_at || nowIso();

    // Create + delete cancelled locally before ever syncing -> remove any
    // un-attempted pending outbox row and clear dirty directly.
    if (isDeleted && baseVersion === null) {
      db.prepare(
        `DELETE FROM sync_outbox
         WHERE owner_id = ? AND entity_type = ? AND entity_id = ?
           AND status = 'pending' AND attempt_count = 0`
      ).run(ownerId, entityType, entityId);
      clearRowDirtySql(entityType, ownerId, row);
      return;
    }

    const op = isDeleted ? 'delete' : 'upsert';
    const patch = isDeleted ? null : buildPatchForRow(entityType, row);
    const ts = nowIso();

    // Check if an un-attempted pending entry exists for coalescing.
    const pending = db
      .prepare(
        `SELECT * FROM sync_outbox
         WHERE owner_id = ? AND entity_type = ? AND entity_id = ?
           AND status = 'pending' AND attempt_count = 0
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`
      )
      .get(ownerId, entityType, entityId);

    if (pending) {
      if (Number(pending.local_rev) === localRev && pending.op === op) {
        return; // Already frozen at this exact revision.
      }
      if (op === 'delete') {
        // Pending upsert followed by delete (un-attempted) turns into delete.
        db.prepare(
          `UPDATE sync_outbox SET
             op = 'delete', patch_json = NULL, local_rev = ?,
             client_updated_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(localRev, clientUpdatedAt, ts, pending.id);
      } else if (pending.op === 'upsert') {
        // Merge patches, new values win, keep earliest base_version and mutation_id.
        const existingPatch = safeJsonParse(pending.patch_json, {}) || {};
        const merged = { ...existingPatch, ...patch };
        db.prepare(
          `UPDATE sync_outbox SET
             patch_json = ?, local_rev = ?, client_updated_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(JSON.stringify(merged), localRev, clientUpdatedAt, ts, pending.id);
      } else {
        // Pending delete followed by upsert (e.g. re-setting a deleted app_setting).
        // Patients/charts have no undelete UI; updating to upsert preserves edits if it occurs.
        db.prepare(
          `UPDATE sync_outbox SET
             op = 'upsert', patch_json = ?, local_rev = ?,
             client_updated_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(JSON.stringify(patch), localRev, clientUpdatedAt, ts, pending.id);
      }
      return;
    }

    // Avoid duplicating an identical already-frozen revision (e.g. in_flight / failed / retryable).
    const sameRev = db
      .prepare(
        `SELECT 1 FROM sync_outbox
         WHERE owner_id = ? AND entity_type = ? AND entity_id = ?
           AND local_rev = ? AND op = ?
           AND status IN (${ACTIVE_STATUS_SQL})
         LIMIT 1`
      )
      .get(ownerId, entityType, entityId, localRev, op, ...ACTIVE_OUTBOX_STATUSES);
    if (sameRev) return;

    // Never rewrite in_flight / failed / attempt_count > 0 rows: append a new pending entry.
    db.prepare(
      `INSERT INTO sync_outbox (
         id, mutation_id, owner_id, binding_epoch, entity_type, entity_id, entity_key,
         op, base_version, patch_json, local_rev, client_updated_at,
         status, attempt_count, next_retry_at, last_error_code, last_error_msg,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, NULL, NULL, NULL, ?, ?)`
    ).run(
      randomUUID(),
      randomUUID(),
      ownerId,
      ctx.bindingEpoch,
      entityType,
      entityId,
      entityKey,
      op,
      baseVersion,
      patch === null ? null : JSON.stringify(patch),
      localRev,
      clientUpdatedAt,
      ts,
      ts
    );
  }

  function freezeDirty(ctx) {
    if (!isContextValid(ctx)) return 0;
    const ownerId = ctx.localUserId;
    let scanned = 0;
    runInTx(db, () => {
      // Freeze order only; push order is enforced in selectDueOutbox.
      const patients = db
        .prepare('SELECT * FROM patients WHERE owner_id = ? AND dirty = 1')
        .all(ownerId);
      for (const row of patients) {
        freezeEntityRow(ctx, 'patient', row);
        scanned += 1;
      }

      const charts = db
        .prepare('SELECT * FROM charts WHERE owner_id = ? AND dirty = 1')
        .all(ownerId);
      for (const row of charts) {
        freezeEntityRow(ctx, 'chart', row);
        scanned += 1;
      }

      // Conflict copies (conflict_of_id NOT NULL) are non-active
      // backups and are never pushed.
      const mergedViews = db
        .prepare(
          `SELECT * FROM merged_views
           WHERE owner_id = ? AND dirty = 1 AND conflict_of_id IS NULL`
        )
        .all(ownerId);
      for (const row of mergedViews) {
        freezeEntityRow(ctx, 'merged_view', row);
        scanned += 1;
      }

      const settings = db
        .prepare('SELECT * FROM local_user_settings WHERE owner_id = ? AND dirty = 1')
        .all(ownerId);
      for (const row of settings) {
        freezeEntityRow(ctx, 'app_setting', row);
        scanned += 1;
      }
    });
    return scanned;
  }

  function selectDueOutbox(ctx) {
    const ts = nowIso();
    return db
      .prepare(
        `SELECT * FROM sync_outbox
         WHERE owner_id = ? AND binding_epoch = ?
           AND status IN (${DUE_STATUS_SQL})
           AND (next_retry_at IS NULL OR next_retry_at <= ?)
         ORDER BY
           CASE
             WHEN entity_type = 'patient' AND op = 'upsert' THEN 0
             WHEN entity_type = 'chart' AND op = 'upsert' THEN 1
             WHEN entity_type = 'merged_view' AND op = 'delete' THEN 2
             WHEN entity_type = 'merged_view' AND op = 'upsert' THEN 3
             WHEN entity_type = 'chart' AND op = 'delete' THEN 4
             WHEN entity_type = 'patient' AND op = 'delete' THEN 5
             ELSE 6
           END ASC,
           created_at ASC, rowid ASC`
      )
      .all(ctx.localUserId, ctx.bindingEpoch, ...DUE_OUTBOX_STATUSES, ts);
  }

  function buildPushBatches(rows, ctx) {
    const batches = [];
    const oversized = [];
    let currentRows = [];
    let currentMutations = [];
    const sentAt = nowIso();

    const makeBodyBytes = (mutations) =>
      Buffer.byteLength(JSON.stringify({ client_sent_at: sentAt, mutations }), 'utf8');

    for (const row of rows) {
      let entityId = row.entity_id;
      if (row.entity_type === 'app_setting' && row.entity_key) {
        const expected = userSettingEntityId(ctx.serverUserId, row.entity_key);
        if (entityId !== expected) {
          entityId = expected;
          db.prepare('UPDATE sync_outbox SET entity_id = ?, updated_at = ? WHERE id = ?').run(
            expected,
            nowIso(),
            row.id
          );
        }
      }

      const mutation = {
        mutation_id: row.mutation_id,
        entity_type: row.entity_type,
        entity_id: entityId,
        op: row.op,
        base_version: row.base_version == null ? null : Number(row.base_version),
        patch: row.op === 'delete' ? null : safeJsonParse(row.patch_json, {}),
        client_updated_at: row.client_updated_at,
      };

      // Guard against a single mutation exceeding the 512 KiB limit.
      if (makeBodyBytes([mutation]) > PUSH_MAX_BYTES) {
        oversized.push(row);
        continue;
      }

      if (
        currentRows.length > 0 &&
        (currentRows.length >= PUSH_MAX_BATCH ||
          makeBodyBytes([...currentMutations, mutation]) > PUSH_MAX_BYTES)
      ) {
        batches.push({ rows: currentRows, mutations: currentMutations, sentAt });
        currentRows = [];
        currentMutations = [];
      }

      currentRows.push(row);
      currentMutations.push(mutation);
    }

    if (currentRows.length > 0) {
      batches.push({ rows: currentRows, mutations: currentMutations, sentAt });
    }

    return { batches, oversized };
  }

  function locateLocalRow(ownerId, outboxRow) {
    if (outboxRow.entity_type === 'patient') {
      return (
        db
          .prepare('SELECT * FROM patients WHERE id = ? AND owner_id = ?')
          .get(outboxRow.entity_id, ownerId) || null
      );
    }
    if (outboxRow.entity_type === 'chart') {
      return (
        db
          .prepare('SELECT * FROM charts WHERE id = ? AND owner_id = ?')
          .get(outboxRow.entity_id, ownerId) || null
      );
    }
    if (outboxRow.entity_type === 'merged_view') {
      return (
        db
          .prepare('SELECT * FROM merged_views WHERE id = ? AND owner_id = ?')
          .get(outboxRow.entity_id, ownerId) || null
      );
    }
    const key =
      outboxRow.entity_key || safeJsonParse(outboxRow.patch_json, {})?.key || null;
    if (!key) return null;
    return (
      db
        .prepare('SELECT * FROM local_user_settings WHERE owner_id = ? AND key = ?')
        .get(ownerId, key) || null
    );
  }

  function advanceLocalRowAfterPush(ownerId, outboxRow, { newVersion, assignedSeq }) {
    const localRow = locateLocalRow(ownerId, outboxRow);
    if (!localRow) return;
    const clearDirty = Number(localRow.local_rev ?? 0) === Number(outboxRow.local_rev ?? 0);
    const nextBase = newVersion != null ? Number(newVersion) : localRow.base_version;
    const nextSeq = assignedSeq != null ? Number(assignedSeq) : localRow.server_seq;

    if (outboxRow.entity_type === 'patient') {
      db.prepare(
        `UPDATE patients SET
           base_version = ?, server_seq = ?,
           dirty = CASE WHEN ? THEN 0 ELSE dirty END,
           dirty_fields = CASE WHEN ? THEN NULL ELSE dirty_fields END
         WHERE id = ? AND owner_id = ?`
      ).run(nextBase, nextSeq, clearDirty ? 1 : 0, clearDirty ? 1 : 0, localRow.id, ownerId);
    } else if (outboxRow.entity_type === 'chart') {
      db.prepare(
        `UPDATE charts SET
           base_version = ?, server_seq = ?,
           dirty = CASE WHEN ? THEN 0 ELSE dirty END,
           dirty_fields = CASE WHEN ? THEN NULL ELSE dirty_fields END
         WHERE id = ? AND owner_id = ?`
      ).run(nextBase, nextSeq, clearDirty ? 1 : 0, clearDirty ? 1 : 0, localRow.id, ownerId);
    } else if (outboxRow.entity_type === 'merged_view') {
      db.prepare(
        `UPDATE merged_views SET
           base_version = ?, server_seq = ?,
           dirty = CASE WHEN ? THEN 0 ELSE dirty END,
           dirty_fields = CASE WHEN ? THEN NULL ELSE dirty_fields END
         WHERE id = ? AND owner_id = ?`
      ).run(nextBase, nextSeq, clearDirty ? 1 : 0, clearDirty ? 1 : 0, localRow.id, ownerId);
    } else {
      db.prepare(
        `UPDATE local_user_settings SET
           base_version = ?, server_seq = ?,
           dirty = CASE WHEN ? THEN 0 ELSE dirty END,
           dirty_fields = CASE WHEN ? THEN NULL ELSE dirty_fields END
         WHERE owner_id = ? AND key = ?`
      ).run(nextBase, nextSeq, clearDirty ? 1 : 0, clearDirty ? 1 : 0, ownerId, localRow.key);
    }
  }

  function upsertPatientFromServer(ownerId, row, { version, serverSeq, partial = false, existing = null } = {}) {
    const id = row.id || existing?.id;
    if (!id) return { ok: false, reason: 'missing_id' };
    const ts = nowIso();
    const ver = version != null ? Number(version) : Number(row.version ?? existing?.version ?? 1);
    const seq = serverSeq != null ? Number(serverSeq) : row.server_seq != null ? Number(row.server_seq) : existing?.server_seq ?? null;
    const updatedAt = row.updated_at || existing?.updated_at || ts;
    const createdAt = row.created_at || existing?.created_at || updatedAt;
    const deletedAt = 'deleted_at' in row ? row.deleted_at : existing?.deleted_at ?? null;

    if (existing) {
      const pick = (k, fallback = '') => (k in row && row[k] !== undefined ? row[k] : fallback);
      const nextRecordNo = partial ? pick('record_no', existing.record_no) : row.record_no ?? existing.record_no;
      if (deletedAt == null && nextRecordNo) {
        const clash = db
          .prepare(
            `SELECT id FROM patients
             WHERE owner_id = ? AND record_no = ? AND deleted_at IS NULL AND id != ?
             LIMIT 1`
          )
          .get(ownerId, nextRecordNo, id);
        if (clash) {
          return {
            ok: false,
            reason: 'record_no_conflict',
            conflictPatientId: clash.id,
            recordNo: nextRecordNo,
          };
        }
      }
      db.prepare(
        `UPDATE patients SET
           record_no = ?, name = ?, gender = ?, birth_date = ?, phone = ?, id_card = ?,
           version = ?, base_version = ?, server_seq = ?, dirty = 0, dirty_fields = NULL,
           updated_at = ?, deleted_at = ?
         WHERE id = ? AND owner_id = ?`
      ).run(
        nextRecordNo,
        partial ? pick('name', existing.name) : row.name ?? existing.name,
        partial ? pick('gender', existing.gender) : row.gender ?? '',
        partial ? pick('birth_date', existing.birth_date) : row.birth_date ?? '',
        partial ? pick('phone', existing.phone || '') : row.phone ?? '',
        partial ? pick('id_card', existing.id_card || '') : row.id_card ?? '',
        ver,
        ver,
        seq,
        updatedAt,
        deletedAt,
        id,
        ownerId
      );
      return { ok: true };
    }

    const recordNo = row.record_no || `P-${String(id).slice(0, 8)}`;
    if (deletedAt == null) {
      const clash = db
        .prepare(
          `SELECT id FROM patients
           WHERE owner_id = ? AND record_no = ? AND deleted_at IS NULL AND id != ?
           LIMIT 1`
        )
        .get(ownerId, recordNo, id);
      if (clash) {
        return {
          ok: false,
          reason: 'record_no_conflict',
          conflictPatientId: clash.id,
          recordNo,
        };
      }
    }
    db.prepare(
      `INSERT INTO patients (
         id, owner_id, record_no, name, gender, birth_date, phone, id_card,
         version, base_version, server_seq, dirty, dirty_fields, local_rev,
         created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, ?, ?, ?)`
    ).run(
      id,
      ownerId,
      recordNo,
      row.name ?? '',
      row.gender ?? '',
      row.birth_date ?? '',
      row.phone ?? '',
      row.id_card ?? '',
      ver,
      ver,
      seq,
      createdAt,
      updatedAt,
      deletedAt
    );
    return { ok: true };
  }

  function upsertChartFromServer(
    ownerId,
    row,
    { version, serverSeq, partial = false, existing = null, conflictOfId } = {}
  ) {
    const id = row.id || existing?.id;
    if (!id) return { ok: false, reason: 'missing_id' };
    const ts = nowIso();
    const ver = version != null ? Number(version) : Number(row.version ?? existing?.version ?? 1);
    const seq = serverSeq != null ? Number(serverSeq) : row.server_seq != null ? Number(row.server_seq) : existing?.server_seq ?? null;
    const updatedAt = row.updated_at || existing?.updated_at || ts;
    const createdAt = row.created_at || existing?.created_at || updatedAt;
    const deletedAt = 'deleted_at' in row ? row.deleted_at : existing?.deleted_at ?? null;
    const resolvedConflictOf =
      conflictOfId !== undefined
        ? conflictOfId
        : 'conflict_of_id' in row
          ? row.conflict_of_id ?? null
          : existing?.conflict_of_id ?? null;

    if (existing) {
      const dataJson =
        'data' in row && row.data !== undefined
          ? JSON.stringify(normalizeJsonValue(row.data, {}))
          : partial
            ? existing.data_json
            : '{}';
      const visibleJson =
        'visible_items' in row && row.visible_items !== undefined
          ? normalizeVisibleItemsValue(row.visible_items)
          : partial
            ? existing.visible_items_json
            : null;
      const bone =
        'bone_loss_percent' in row && row.bone_loss_percent !== undefined
          ? row.bone_loss_percent == null
            ? null
            : Number(row.bone_loss_percent)
          : partial
            ? existing.bone_loss_percent
            : null;
      db.prepare(
        `UPDATE charts SET
           patient_id = ?, chart_date = ?, data_json = ?, bone_loss_percent = ?,
           smoking = ?, smoking_cigs_per_day = ?, systemic = ?, hba1c = ?,
           visible_items_json = ?, conflict_of_id = ?,
           version = ?, base_version = ?, server_seq = ?, dirty = 0, dirty_fields = NULL,
           updated_at = ?, deleted_at = ?
         WHERE id = ? AND owner_id = ?`
      ).run(
        row.patient_id ?? existing.patient_id,
        row.chart_date ?? existing.chart_date,
        dataJson,
        bone,
        'smoking' in row && row.smoking !== undefined ? row.smoking ?? '' : partial ? existing.smoking : '',
        'smoking_cigs_per_day' in row && row.smoking_cigs_per_day !== undefined
          ? (row.smoking_cigs_per_day == null ? null : Number(row.smoking_cigs_per_day))
          : partial ? existing.smoking_cigs_per_day : null,
        'systemic' in row && row.systemic !== undefined ? row.systemic ?? '' : partial ? existing.systemic : '',
        'hba1c' in row && row.hba1c !== undefined
          ? (row.hba1c == null ? null : Number(row.hba1c))
          : partial ? existing.hba1c : null,
        visibleJson,
        resolvedConflictOf,
        ver,
        ver,
        seq,
        updatedAt,
        deletedAt,
        id,
        ownerId
      );
      return { ok: true };
    }

    if (!row.patient_id) {
      return { ok: false, reason: 'missing_patient_id' };
    }
    const parentExists = db
      .prepare('SELECT 1 FROM patients WHERE id = ? AND owner_id = ?')
      .get(row.patient_id, ownerId);
    if (!parentExists) {
      return { ok: false, reason: 'parent_patient_missing' };
    }

    db.prepare(
      `INSERT INTO charts (
         id, owner_id, patient_id, chart_date, data_json, bone_loss_percent,
         smoking, smoking_cigs_per_day, systemic, hba1c, visible_items_json, conflict_of_id,
         version, base_version, server_seq, dirty, dirty_fields, local_rev,
         created_at, updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, ?, ?, ?)`
    ).run(
      id,
      ownerId,
      row.patient_id,
      row.chart_date || ts.slice(0, 10),
      JSON.stringify(normalizeJsonValue(row.data, {})),
      row.bone_loss_percent == null ? null : Number(row.bone_loss_percent),
      row.smoking ?? '',
      row.smoking_cigs_per_day == null ? null : Number(row.smoking_cigs_per_day),
      row.systemic ?? '',
      row.hba1c == null ? null : Number(row.hba1c),
      normalizeVisibleItemsValue(row.visible_items),
      resolvedConflictOf,
      ver,
      ver,
      seq,
      createdAt,
      updatedAt,
      deletedAt
    );
    return { ok: true };
  }

  function upsertSettingFromServer(
    ownerId,
    row,
    { version, serverSeq, partial = false, existing = null } = {}
  ) {
    const key = row.key || existing?.key;
    if (!key) return false;
    const ts = nowIso();
    const ver = version != null ? Number(version) : Number(row.version ?? existing?.version ?? 1);
    const seq = serverSeq != null ? Number(serverSeq) : row.server_seq != null ? Number(row.server_seq) : existing?.server_seq ?? null;
    const updatedAt = row.updated_at || existing?.updated_at || ts;
    const createdAt = row.created_at || existing?.created_at || updatedAt;
    const deletedAt = 'deleted_at' in row ? row.deleted_at : existing?.deleted_at ?? null;
    const valueJson =
      'value' in row && row.value !== undefined
        ? JSON.stringify(row.value)
        : existing?.value_json ?? 'null';

    if (existing) {
      db.prepare(
        `UPDATE local_user_settings SET
           value_json = ?, version = ?, base_version = ?, server_seq = ?,
           dirty = 0, dirty_fields = NULL, updated_at = ?, deleted_at = ?
         WHERE owner_id = ? AND key = ?`
      ).run(valueJson, ver, ver, seq, updatedAt, deletedAt, ownerId, key);
      return true;
    }

    db.prepare(
      `INSERT INTO local_user_settings (
         owner_id, key, value_json, version, base_version, server_seq,
         dirty, dirty_fields, local_rev, deleted_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, 0, ?, ?, ?)`
    ).run(ownerId, key, valueJson, ver, ver, seq, deletedAt, createdAt, updatedAt);
    return true;
  }

  function insertConflictRecord({
    ownerId,
    entityType,
    entityId,
    copyEntityId = null,
    patientId = null,
    winner = null,
    resolution = null,
    message = '',
  }) {
    db.prepare(
      `INSERT OR IGNORE INTO sync_conflicts (
         id, owner_id, entity_type, entity_id, copy_entity_id, patient_id,
         winner, resolution, message, created_at, read_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    ).run(
      randomUUID(),
      ownerId,
      entityType,
      entityId,
      copyEntityId,
      patientId,
      winner,
      resolution,
      message,
      nowIso()
    );
  }

  // --- merged_view sync helpers -------------------------------------
  // Active merged views: deleted_at IS NULL AND conflict_of_id IS NULL.
  // Losers of any offline collision become conflict copies
  // (conflict_of_id set): non-active, excluded from lists, never occupy
  // sources, never pushed, and their queued outbox rows are cancelled
  // so a collision can never wedge the sync queue.
  function cancelOutboxForEntity(ownerId, entityType, entityId) {
    db.prepare(
      'DELETE FROM sync_outbox WHERE owner_id = ? AND entity_type = ? AND entity_id = ?'
    ).run(ownerId, entityType, entityId);
  }

  function convertMergedViewToConflict(ownerId, row, { winnerId = null, resolution, message } = {}) {
    if (!row) return false;
    const current =
      db.prepare('SELECT * FROM merged_views WHERE id = ? AND owner_id = ?').get(row.id, ownerId) ||
      null;
    if (!current || current.deleted_at != null || current.conflict_of_id != null) return false;
    const conflictOfId = winnerId || current.id;
    db.prepare(
      `UPDATE merged_views SET conflict_of_id = ?, dirty = 0, dirty_fields = NULL,
         local_rev = local_rev + 1
       WHERE id = ? AND owner_id = ?`
    ).run(conflictOfId, current.id, ownerId);
    cancelOutboxForEntity(ownerId, 'merged_view', current.id);
    insertConflictRecord({
      ownerId,
      entityType: 'merged_view',
      entityId: conflictOfId,
      copyEntityId: current.id,
      patientId: current.patient_id,
      winner: resolution === 'source_deleted' ? 'delete' : null,
      resolution: resolution || 'copy_saved',
      message:
        message ||
        formatConflictMessage({ entity_type: 'merged_view', resolution }),
    });
    return true;
  }

  function mergedViewSourcesValid(ownerId, patientId, sourceIds) {
    if (!Array.isArray(sourceIds) || sourceIds.length < 2) return false;
    const patient = db
      .prepare('SELECT id, deleted_at FROM patients WHERE id = ? AND owner_id = ?')
      .get(patientId, ownerId);
    if (!patient || patient.deleted_at != null) return false;
    for (const chartId of sourceIds) {
      const chart = db
        .prepare(
          'SELECT id FROM charts WHERE id = ? AND owner_id = ? AND patient_id = ? AND deleted_at IS NULL'
        )
        .get(chartId, ownerId, patientId);
      if (!chart) return false;
    }
    return true;
  }

  // Deterministic convergence for cross-id same-source collisions:
  // newer updated_at wins, ties break by larger id. Losers become
  // conflict copies. No DB constraint is involved, so nothing throws.
  function normalizeMergedViewCollisions(ownerId, patientId) {
    const rows = db
      .prepare(
        `SELECT * FROM merged_views
         WHERE owner_id = ? AND patient_id = ? AND deleted_at IS NULL
           AND conflict_of_id IS NULL`
      )
      .all(ownerId, patientId)
      .sort((a, b) => {
        const byUpdated = String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
        return byUpdated !== 0 ? byUpdated : String(b.id).localeCompare(String(a.id));
      });
    const kept = [];
    let changed = false;
    for (const row of rows) {
      const sources = parseSourceIdsValue(row.source_ids_json);
      const winner = kept.find((k) => k.sources.some((id) => sources.includes(id)));
      if (winner) {
        changed =
          convertMergedViewToConflict(ownerId, row, {
            winnerId: winner.row.id,
            resolution: 'source_conflict',
          }) || changed;
      } else {
        kept.push({ row, sources });
      }
    }
    return changed;
  }

  // After chart/patient deletions or a snapshot: active views whose
  // sources are gone become conflict copies (source deletion wins, no
  // zombie views), then same-source collisions converge.
  function sweepMergedViews(ownerId, patientId = null) {
    const rows = patientId
      ? db
          .prepare(
            `SELECT * FROM merged_views
             WHERE owner_id = ? AND patient_id = ? AND deleted_at IS NULL
               AND conflict_of_id IS NULL`
          )
          .all(ownerId, patientId)
      : db
          .prepare(
            `SELECT * FROM merged_views
             WHERE owner_id = ? AND deleted_at IS NULL AND conflict_of_id IS NULL`
          )
          .all(ownerId);
    let changed = false;
    const patientIds = new Set();
    for (const row of rows) {
      patientIds.add(row.patient_id);
      const sources = parseSourceIdsValue(row.source_ids_json);
      if (!mergedViewSourcesValid(ownerId, row.patient_id, sources)) {
        changed =
          convertMergedViewToConflict(ownerId, row, { resolution: 'source_deleted' }) ||
          changed;
      }
    }
    for (const pid of patientIds) {
      changed = normalizeMergedViewCollisions(ownerId, pid) || changed;
    }
    return changed;
  }

  function upsertMergedViewFromServer(
    ownerId,
    row,
    { version, serverSeq, partial = false, existing = null, conflictOfId, isConflictCopy = false } = {}
  ) {
    const id = row.id || existing?.id;
    if (!id) return { ok: false, reason: 'missing_id' };
    const ts = nowIso();
    const ver = version != null ? Number(version) : Number(row.version ?? existing?.version ?? 1);
    const seq = serverSeq != null ? Number(serverSeq) : row.server_seq != null ? Number(row.server_seq) : existing?.server_seq ?? null;
    const updatedAt = row.updated_at || existing?.updated_at || ts;
    const createdAt = row.created_at || existing?.created_at || updatedAt;
    const deletedAt = 'deleted_at' in row ? row.deleted_at : existing?.deleted_at ?? null;
    let resolvedConflictOf =
      conflictOfId !== undefined
        ? conflictOfId
        : 'conflict_of_id' in row
          ? row.conflict_of_id ?? null
          : existing?.conflict_of_id ?? null;
    if (isConflictCopy && resolvedConflictOf == null) resolvedConflictOf = id;

    const patientId = row.patient_id ?? existing?.patient_id ?? null;
    if (!patientId) return { ok: false, reason: 'missing_patient_id' };
    const sourceIds =
      'source_ids' in row && row.source_ids !== undefined
        ? parseSourceIdsValue(row.source_ids)
        : existing
          ? parseSourceIdsValue(existing.source_ids_json)
          : [];
    const displayDate =
      'display_date' in row && row.display_date !== undefined
        ? String(row.display_date ?? '')
        : existing?.display_date ?? '';
    const rawStrategy =
      'strategy' in row && row.strategy !== undefined ? String(row.strategy) : existing?.strategy;
    const strategy = MERGE_STRATEGIES.has(rawStrategy) ? rawStrategy : 'worst';
    const rawResolutions =
      'resolutions' in row && row.resolutions !== undefined
        ? parseResolutionsValue(row.resolutions)
        : existing
          ? parseResolutionsValue(existing.resolutions_json)
          : {};
    const resolutions = {};
    for (const [key, value] of Object.entries(rawResolutions)) {
      if (sourceIds.includes(value)) resolutions[key] = value;
    }
    void partial;

    if (existing) {
      db.prepare(
        `UPDATE merged_views SET
           patient_id = ?, source_ids_json = ?, display_date = ?, strategy = ?,
           resolutions_json = ?, conflict_of_id = ?,
           version = ?, base_version = ?, server_seq = ?, dirty = 0, dirty_fields = NULL,
           updated_at = ?, deleted_at = ?
         WHERE id = ? AND owner_id = ?`
      ).run(
        patientId,
        JSON.stringify(sourceIds),
        displayDate,
        strategy,
        JSON.stringify(resolutions),
        resolvedConflictOf,
        ver,
        ver,
        seq,
        updatedAt,
        deletedAt,
        id,
        ownerId
      );
    } else {
      const parentExists = db
        .prepare('SELECT 1 FROM patients WHERE id = ? AND owner_id = ?')
        .get(patientId, ownerId);
      if (!parentExists) return { ok: false, reason: 'parent_patient_missing' };
      db.prepare(
        `INSERT INTO merged_views (
           id, owner_id, patient_id, source_ids_json, display_date, strategy,
           resolutions_json, conflict_of_id,
           version, base_version, server_seq, dirty, dirty_fields, local_rev,
           created_at, updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, ?, ?, ?)`
      ).run(
        id,
        ownerId,
        patientId,
        JSON.stringify(sourceIds),
        displayDate,
        strategy,
        JSON.stringify(resolutions),
        resolvedConflictOf,
        ver,
        ver,
        seq,
        createdAt,
        updatedAt,
        deletedAt
      );
    }

    if (deletedAt == null && resolvedConflictOf == null) {
      sweepMergedViews(ownerId, patientId);
    }
    return { ok: true };
  }

  function applyConflictResolved(ownerId, outboxRow, rawResult) {
    const res = rawResult || {};
    const winner = res.winner ?? null;
    const resolution = res.resolution ?? null;
    const serverRow = res.server_row && typeof res.server_row === 'object' ? res.server_row : null;
    const newVersion = res.new_version ?? serverRow?.version ?? null;
    const assignedSeq = res.assigned_seq ?? serverRow?.server_seq ?? null;

    const localRow = locateLocalRow(ownerId, outboxRow);
    const revMatches =
      !localRow || Number(localRow.local_rev ?? 0) === Number(outboxRow.local_rev ?? 0);

    if (localRow) {
      if (revMatches && serverRow) {
        if (outboxRow.entity_type === 'patient') {
          const res = upsertPatientFromServer(ownerId, serverRow, {
            version: newVersion,
            serverSeq: assignedSeq,
            partial: false,
            existing: localRow,
          });
          if (!res.ok) {
            advanceLocalRowAfterPush(ownerId, outboxRow, { newVersion, assignedSeq });
            if (res.reason === 'record_no_conflict') {
              lastError = `病历号 ${res.recordNo} 与本地患者冲突，已跳过更新（${outboxRow.entity_id}）`;
            }
          }
        } else if (outboxRow.entity_type === 'chart') {
          upsertChartFromServer(ownerId, serverRow, {
            version: newVersion,
            serverSeq: assignedSeq,
            partial: false,
            existing: localRow,
          });
        } else if (outboxRow.entity_type === 'merged_view') {
          if (serverRow.id && serverRow.id !== outboxRow.entity_id) {
            // Cross-id collision: server_row is the winning view, the
            // local row is the loser and becomes a conflict copy.
            const winnerExisting =
              db
                .prepare('SELECT * FROM merged_views WHERE id = ? AND owner_id = ?')
                .get(serverRow.id, ownerId) || null;
            upsertMergedViewFromServer(ownerId, serverRow, {
              version: newVersion,
              serverSeq: assignedSeq,
              partial: false,
              existing: winnerExisting,
            });
            convertMergedViewToConflict(ownerId, localRow, {
              winnerId: serverRow.id,
              resolution: resolution || 'source_conflict',
            });
          } else {
            upsertMergedViewFromServer(ownerId, serverRow, {
              version: newVersion,
              serverSeq: assignedSeq,
              partial: false,
              existing: localRow,
              conflictOfId:
                res.copy_entity_id && res.copy_entity_id !== outboxRow.entity_id
                  ? undefined
                  : serverRow.conflict_of_id,
              isConflictCopy: Boolean(res.is_conflict_copy),
            });
          }
        } else {
          upsertSettingFromServer(ownerId, serverRow, {
            version: newVersion,
            serverSeq: assignedSeq,
            partial: false,
            existing: localRow,
          });
        }
      } else if (
        revMatches &&
        outboxRow.entity_type === 'merged_view' &&
        (resolution === 'source_conflict' || resolution === 'source_deleted' || winner === 'delete')
      ) {
        convertMergedViewToConflict(ownerId, localRow, {
          winnerId: res.winner_entity_id || res.copy_entity_id || null,
          resolution: resolution || 'source_conflict',
        });
      } else {
        // Newer local edit happened while uploading (or no server_row returned):
        // advance base_version/server_seq only, keeping dirty edits intact.
        advanceLocalRowAfterPush(ownerId, outboxRow, { newVersion, assignedSeq });
      }
    }

    const patientId =
      outboxRow.entity_type === 'patient'
        ? outboxRow.entity_id
        : outboxRow.entity_type === 'chart' || outboxRow.entity_type === 'merged_view'
          ? serverRow?.patient_id ?? localRow?.patient_id ?? null
          : null;

    // A clean field-level merge (disjoint fields, no overlapping conflict)
    // is the normal multi-device path, not a user-facing conflict.
    const cleanFieldMerge =
      resolution === 'field_merged' &&
      (!Array.isArray(res.conflict_fields) || res.conflict_fields.length === 0);
    if (!cleanFieldMerge) {
      insertConflictRecord({
        ownerId,
        entityType: res.entity_type || outboxRow.entity_type,
        entityId: res.entity_id || outboxRow.entity_id,
        copyEntityId: res.copy_entity_id ?? null,
        patientId,
        winner,
        resolution,
        message: formatConflictMessage({
          ...res,
          entity_type: res.entity_type || outboxRow.entity_type,
        }),
      });
    }

    db.prepare('DELETE FROM sync_outbox WHERE id = ?').run(outboxRow.id);
  }

  function markBatchRetryable(batchRows, { code, message, retryAfterMs = 0 }) {
    const nowValue = nowMs();
    runInTx(db, () => {
      for (const row of batchRows) {
        const nextAttempt = Number(row.attempt_count ?? 1);
        const delay = computeBackoffMs(nextAttempt, { random, retryAfterMs });
        const nextRetryAt = new Date(nowValue + delay).toISOString();
        db.prepare(
          `UPDATE sync_outbox SET
             status = 'failed_retryable', next_retry_at = ?,
             last_error_code = ?, last_error_msg = ?, updated_at = ?
           WHERE id = ?`
        ).run(nextRetryAt, code, message, nowIso(), row.id);
      }
    });
  }

  function markBatchBlockedAuth(batchRows, { code = 'AUTH_EXPIRED', message = '授权已失效，请重新登录服务器' } = {}) {
    runInTx(db, () => {
      for (const row of batchRows) {
        db.prepare(
          `UPDATE sync_outbox SET
             status = 'blocked_auth', next_retry_at = NULL,
             last_error_code = ?, last_error_msg = ?, updated_at = ?
           WHERE id = ?`
        ).run(code, message, nowIso(), row.id);
      }
    });
  }

  async function pushDue(ctx) {
    if (!isContextValid(ctx)) return { pushed: 0, succeeded: 0, failed: 0, needsPull: false };
    const dueRows = selectDueOutbox(ctx);
    if (!dueRows.length) return { pushed: 0, succeeded: 0, failed: 0, needsPull: false };

    const { batches, oversized } = buildPushBatches(dueRows, ctx);
    let succeeded = 0;
    let failed = 0;
    let pushed = 0;
    let anyDataChanged = false;

    for (const row of oversized) {
      db.prepare(
        `UPDATE sync_outbox SET
           status = 'failed_permanent', next_retry_at = NULL,
           last_error_code = 'PAYLOAD_TOO_LARGE',
           last_error_msg = '单条同步数据超过 512 KiB 上限',
           updated_at = ?
         WHERE id = ?`
      ).run(nowIso(), row.id);
      failed += 1;
    }

    for (const batch of batches) {
      if (!isContextValid(ctx)) {
        return { pushed, succeeded, failed, needsPull: false, stale: true };
      }

      // Mark in_flight and increment attempt_count before sending.
      const ts = nowIso();
      const updatedRows = [];
      runInTx(db, () => {
        for (const row of batch.rows) {
          const nextAttempt = Number(row.attempt_count ?? 0) + 1;
          db.prepare(
            `UPDATE sync_outbox SET status = 'in_flight', attempt_count = ?, next_retry_at = NULL, updated_at = ?
             WHERE id = ?`
          ).run(nextAttempt, ts, row.id);
          updatedRows.push({ ...row, attempt_count: nextAttempt });
        }
      });

      const body = JSON.stringify({
        client_sent_at: batch.sentAt,
        mutations: batch.mutations,
      });

      let response;
      try {
        response = await authedFetch(ctx, `${ctx.serverOrigin}/api/v1/sync/push`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        });
      } catch (err) {
        if (!isContextValid(ctx) || err?.code === 'SYNC_STALE_CONTEXT') {
          return { pushed, succeeded, failed, needsPull: false, stale: true };
        }
        if (err?.code === 'SYNC_AUTH_EXPIRED') {
          markBatchBlockedAuth(updatedRows, { code: 'SYNC_AUTH_EXPIRED', message: err.message });
          setLastError(ctx, err.message);
          return { pushed, succeeded, failed: failed + updatedRows.length, needsPull: false, authExpired: true };
        }
        if (err?.code === 'SYNC_DISABLED') {
          markBatchRetryable(updatedRows, { code: 'SYNC_DISABLED', message: err.message });
          setLastError(ctx, err.message);
          scheduleRetryFromDb(ctx);
          return { pushed, succeeded, failed: failed + updatedRows.length, needsPull: false };
        }
        offline = err?.code === 'SYNC_NETWORK';
        markBatchRetryable(updatedRows, {
          code: err?.code || 'SYNC_NETWORK',
          message: err?.message || '网络连接失败',
        });
        setLastError(ctx, err?.message || '网络连接失败');
        scheduleRetryFromDb(ctx);
        return { pushed, succeeded, failed: failed + updatedRows.length, needsPull: false };
      }

      if (!isContextValid(ctx)) {
        return { pushed, succeeded, failed, needsPull: false, stale: true };
      }

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (!response.ok) {
        const detail = extractErrorDetail(payload, response.status);
        if (response.status === 429) {
          offline = false;
          const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'), nowMs());
          const msg = detail.message || '请求过于频繁，稍后自动重试';
          markBatchRetryable(updatedRows, { code: 'RATE_LIMITED', message: msg, retryAfterMs });
          setLastError(ctx, msg);
          scheduleRetryFromDb(ctx);
          return { pushed, succeeded, failed: failed + updatedRows.length, needsPull: false };
        }
        if (response.status === 403 || (response.status === 503 && detail.code === 'SYNC_DISABLED')) {
          offline = false;
          const msg = detail.message || '桌面同步未启用';
          markBatchRetryable(updatedRows, { code: detail.code || 'SYNC_DISABLED', message: msg });
          setLastError(ctx, msg);
          scheduleRetryFromDb(ctx);
          return { pushed, succeeded, failed: failed + updatedRows.length, needsPull: false };
        }
        if (response.status >= 500) {
          offline = false;
          const msg = detail.message || `服务器异常（HTTP ${response.status}）`;
          markBatchRetryable(updatedRows, { code: detail.code, message: msg });
          setLastError(ctx, msg);
          scheduleRetryFromDb(ctx);
          return { pushed, succeeded, failed: failed + updatedRows.length, needsPull: false };
        }
        if (response.status === 413) {
          offline = false;
          const msg = detail.message || '同步批次体积超过服务端上限';
          runInTx(db, () => {
            for (const row of updatedRows) {
              db.prepare(
                `UPDATE sync_outbox SET status = 'failed_permanent', next_retry_at = NULL,
                   last_error_code = 'PAYLOAD_TOO_LARGE', last_error_msg = ?, updated_at = ?
                 WHERE id = ?`
              ).run(msg, nowIso(), row.id);
            }
          });
          setLastError(ctx, msg);
          failed += updatedRows.length;
          continue;
        }
        // Other 4xx: keep outbox and surface error.
        offline = false;
        const msg = detail.message || `同步请求失败（HTTP ${response.status}）`;
        markBatchRetryable(updatedRows, { code: detail.code, message: msg });
        setLastError(ctx, msg);
        scheduleRetryFromDb(ctx);
        return { pushed, succeeded, failed: failed + updatedRows.length, needsPull: false };
      }

      offline = false;
      const results = Array.isArray(payload?.results) ? payload.results : [];
      const rowByMutation = new Map(updatedRows.map((r) => [r.mutation_id, r]));
      const handledMutations = new Set();

      runInTx(db, () => {
        for (const rawRes of results) {
          const mutId = rawRes?.mutation_id;
          const outboxRow = rowByMutation.get(mutId);
          if (!outboxRow) continue;
          handledMutations.add(mutId);
          pushed += 1;

          // Unwrap duplicate -> original_result semantics.
          const effective =
            rawRes.status === 'duplicate' &&
            rawRes.original_result &&
            typeof rawRes.original_result === 'object'
              ? { ...rawRes.original_result, mutation_id: mutId }
              : rawRes.status === 'duplicate'
                ? { ...rawRes, status: 'applied' }
                : rawRes;

          if (effective.status === 'applied') {
            advanceLocalRowAfterPush(ctx.localUserId, outboxRow, {
              newVersion: effective.new_version,
              assignedSeq: effective.assigned_seq,
            });
            db.prepare('DELETE FROM sync_outbox WHERE id = ?').run(outboxRow.id);
            succeeded += 1;
          } else if (effective.status === 'conflict_resolved') {
            applyConflictResolved(ctx.localUserId, outboxRow, effective);
            succeeded += 1;
            anyDataChanged = true;
          } else if (effective.status === 'rejected') {
            // Offline merged-view collisions must not wedge the queue:
            // a rejected merged_view upsert whose sources are gone or
            // already occupied (or that the server rejected for a
            // merged/source reason) becomes a local conflict copy and
            // its outbox row is dropped. Likewise a chart delete that
            // the server blocked because the chart is a merged-view
            // source loses: the chart is restored locally.
            const errorCode = String(effective.error_code || '');
            let handledAsConflict = false;
            if (outboxRow.entity_type === 'merged_view' && outboxRow.op === 'upsert') {
              const localRow = locateLocalRow(ctx.localUserId, outboxRow);
              if (localRow && localRow.conflict_of_id == null && localRow.deleted_at == null) {
                const sources = parseSourceIdsValue(localRow.source_ids_json);
                const sourcesGone = !mergedViewSourcesValid(
                  ctx.localUserId,
                  localRow.patient_id,
                  sources
                );
                const occupied = db
                  .prepare(
                    `SELECT * FROM merged_views
                     WHERE owner_id = ? AND patient_id = ? AND id != ?
                       AND deleted_at IS NULL AND conflict_of_id IS NULL`
                  )
                  .all(ctx.localUserId, localRow.patient_id, localRow.id)
                  .some((other) =>
                    parseSourceIdsValue(other.source_ids_json).some((id) => sources.includes(id))
                  );
                if (sourcesGone || occupied || /MERGED|SOURCE/.test(errorCode)) {
                  convertMergedViewToConflict(ctx.localUserId, localRow, {
                    resolution: sourcesGone ? 'source_deleted' : 'source_conflict',
                  });
                  handledAsConflict = true;
                }
              }
            } else if (
              outboxRow.entity_type === 'chart' &&
              outboxRow.op === 'delete' &&
              /MERGED/.test(errorCode)
            ) {
              const localRow = locateLocalRow(ctx.localUserId, outboxRow);
              if (localRow && localRow.deleted_at != null) {
                db.prepare(
                  `UPDATE charts SET deleted_at = NULL, dirty = 0, dirty_fields = NULL,
                     local_rev = local_rev + 1
                   WHERE id = ? AND owner_id = ?`
                ).run(localRow.id, ctx.localUserId);
                insertConflictRecord({
                  ownerId: ctx.localUserId,
                  entityType: 'chart',
                  entityId: localRow.id,
                  copyEntityId: null,
                  patientId: localRow.patient_id,
                  winner: 'edit',
                  resolution: 'chart_in_merged_view',
                  message: '检查表删除冲突：该检查表是合并视图的来源，已恢复保留',
                });
                handledAsConflict = true;
              }
            }
            if (handledAsConflict) {
              db.prepare('DELETE FROM sync_outbox WHERE id = ?').run(outboxRow.id);
              succeeded += 1;
              anyDataChanged = true;
            } else {
              db.prepare(
                `UPDATE sync_outbox SET
                   status = 'failed_permanent', next_retry_at = NULL,
                   last_error_code = ?, last_error_msg = ?, updated_at = ?
                 WHERE id = ?`
              ).run(
                effective.error_code || 'REJECTED',
                effective.message || '服务端拒绝该变更',
                nowIso(),
                outboxRow.id
              );
              failed += 1;
            }
          } else {
            // retryable_error or unknown status -> backoff retry.
            const delay = computeBackoffMs(outboxRow.attempt_count, { random });
            db.prepare(
              `UPDATE sync_outbox SET
                 status = 'failed_retryable', next_retry_at = ?,
                 last_error_code = ?, last_error_msg = ?, updated_at = ?
               WHERE id = ?`
            ).run(
              new Date(nowMs() + delay).toISOString(),
              effective.error_code || 'RETRYABLE_ERROR',
              effective.message || '服务端繁忙，稍后自动重试',
              nowIso(),
              outboxRow.id
            );
            failed += 1;
          }
        }

        // Any mutation omitted from server response goes back to retryable.
        for (const row of updatedRows) {
          if (handledMutations.has(row.mutation_id)) continue;
          const delay = computeBackoffMs(row.attempt_count, { random });
          db.prepare(
            `UPDATE sync_outbox SET
               status = 'failed_retryable', next_retry_at = ?,
               last_error_code = 'MISSING_RESULT',
               last_error_msg = '服务端未返回该条结果，将自动重试',
               updated_at = ?
             WHERE id = ?`
          ).run(new Date(nowMs() + delay).toISOString(), nowIso(), row.id);
          failed += 1;
        }
      });

      if (anyDataChanged) {
        emitDataChanged({ source: 'push_conflict' });
      }
    }

    scheduleRetryFromDb(ctx);
    return {
      pushed,
      succeeded,
      failed,
      // Never advance last_seq from push assigned_seq; pull after success to converge.
      needsPull: succeeded > 0,
    };
  }

  function findLocalSettingByEntityId(ownerId, serverUserId, entityId, keyHint) {
    if (keyHint) {
      return (
        db
          .prepare('SELECT * FROM local_user_settings WHERE owner_id = ? AND key = ?')
          .get(ownerId, keyHint) || null
      );
    }
    const rows = db
      .prepare('SELECT * FROM local_user_settings WHERE owner_id = ?')
      .all(ownerId);
    for (const r of rows) {
      if (userSettingEntityId(serverUserId, r.key) === entityId) return r;
    }
    return null;
  }

  function applyPullEvent(ctx, ev) {
    const ownerId = ctx.localUserId;
    const type = ev?.entity_type;
    const entityId = ev?.entity_id;
    if (!type || !entityId) return { changed: false, skippedError: null };
    // Unknown (future) entity types are ignored, never an error: the
    // pull cursor still advances past them.
    if (!KNOWN_ENTITY_TYPES.has(type)) return { changed: false, skippedError: null };

    const seq = Number(ev.seq ?? 0);
    const ver = ev.entity_version != null ? Number(ev.entity_version) : null;
    const fields = ev.changed_fields && typeof ev.changed_fields === 'object' ? ev.changed_fields : {};
    const isConflictCopy = Boolean(ev.is_conflict_copy);
    const conflictOfId = ev.conflict_of_id ?? fields.conflict_of_id ?? null;

    // Self-echo receipt: only align version/seq when clean; never overwrite.
    if (ev.self === true) {
      if (type === 'patient') {
        const row = db
          .prepare('SELECT id, dirty FROM patients WHERE id = ? AND owner_id = ?')
          .get(entityId, ownerId);
        if (row && Number(row.dirty ?? 0) === 0 && ver != null) {
          db.prepare('UPDATE patients SET base_version = ?, server_seq = ? WHERE id = ? AND owner_id = ?').run(
            ver,
            seq,
            entityId,
            ownerId
          );
        }
      } else if (type === 'chart') {
        const row = db
          .prepare('SELECT id, dirty FROM charts WHERE id = ? AND owner_id = ?')
          .get(entityId, ownerId);
        if (row && Number(row.dirty ?? 0) === 0 && ver != null) {
          db.prepare('UPDATE charts SET base_version = ?, server_seq = ? WHERE id = ? AND owner_id = ?').run(
            ver,
            seq,
            entityId,
            ownerId
          );
        }
      } else if (type === 'merged_view') {
        const row = db
          .prepare('SELECT id, dirty FROM merged_views WHERE id = ? AND owner_id = ?')
          .get(entityId, ownerId);
        if (row && Number(row.dirty ?? 0) === 0 && ver != null) {
          db.prepare(
            'UPDATE merged_views SET base_version = ?, server_seq = ? WHERE id = ? AND owner_id = ?'
          ).run(ver, seq, entityId, ownerId);
        }
      } else if (type === 'app_setting') {
        const row = findLocalSettingByEntityId(ownerId, ctx.serverUserId, entityId, fields.key);
        if (row && Number(row.dirty ?? 0) === 0 && ver != null) {
          db.prepare(
            'UPDATE local_user_settings SET base_version = ?, server_seq = ? WHERE owner_id = ? AND key = ?'
          ).run(ver, seq, ownerId, row.key);
        }
      }
      return { changed: false, skippedError: null };
    }

    const existing =
      type === 'patient'
        ? db.prepare('SELECT * FROM patients WHERE id = ? AND owner_id = ?').get(entityId, ownerId) || null
        : type === 'chart'
          ? db.prepare('SELECT * FROM charts WHERE id = ? AND owner_id = ?').get(entityId, ownerId) || null
          : type === 'merged_view'
            ? db.prepare('SELECT * FROM merged_views WHERE id = ? AND owner_id = ?').get(entityId, ownerId) || null
            : findLocalSettingByEntityId(ownerId, ctx.serverUserId, entityId, fields.key);

    // Do not overwrite dirty local rows or entities with queued outbox mutations,
    // except conflict copies (new UUIDs that must be persisted).
    if (!isConflictCopy && existing) {
      if (Number(existing.dirty ?? 0) === 1 || hasPendingOutbox(ownerId, type, entityId)) {
        return { changed: false, skippedError: null };
      }
    }

    if (ev.op === 'delete') {
      if (!existing) return { changed: false, skippedError: null };
      const delAt = ev.created_at || nowIso();
      if (type === 'patient') {
        db.prepare(
          `UPDATE patients SET
             deleted_at = ?, updated_at = ?,
             version = COALESCE(?, version), base_version = COALESCE(?, base_version),
             server_seq = ?, dirty = 0, dirty_fields = NULL
           WHERE id = ? AND owner_id = ?`
        ).run(delAt, delAt, ver, ver, seq, entityId, ownerId);
        // Any still-active merged view of this patient (e.g. created
        // offline) becomes a conflict copy; its outbox is cancelled.
        sweepMergedViews(ownerId, entityId);
      } else if (type === 'chart') {
        db.prepare(
          `UPDATE charts SET
             deleted_at = ?, updated_at = ?,
             version = COALESCE(?, version), base_version = COALESCE(?, base_version),
             server_seq = ?, dirty = 0, dirty_fields = NULL
           WHERE id = ? AND owner_id = ?`
        ).run(delAt, delAt, ver, ver, seq, entityId, ownerId);
        // Source deletion wins over a merged view built on it.
        sweepMergedViews(ownerId, existing.patient_id);
      } else if (type === 'merged_view') {
        db.prepare(
          `UPDATE merged_views SET
             deleted_at = ?, updated_at = ?,
             version = COALESCE(?, version), base_version = COALESCE(?, base_version),
             server_seq = ?, dirty = 0, dirty_fields = NULL
           WHERE id = ? AND owner_id = ?`
        ).run(delAt, delAt, ver, ver, seq, entityId, ownerId);
      } else if (type === 'app_setting') {
        db.prepare(
          `UPDATE local_user_settings SET
             deleted_at = ?, updated_at = ?,
             version = COALESCE(?, version), base_version = COALESCE(?, base_version),
             server_seq = ?, dirty = 0, dirty_fields = NULL
           WHERE owner_id = ? AND key = ?`
        ).run(delAt, delAt, ver, ver, seq, ownerId, existing.key);
      }
      return { changed: true, skippedError: null };
    }

    // upsert
    const updatedAt = fields.updated_at || ev.created_at || nowIso();
    const rowPayload = {
      ...fields,
      id: entityId,
      updated_at: updatedAt,
      created_at: fields.created_at || ev.created_at || updatedAt,
      deleted_at: null,
    };

    if (type === 'patient') {
      const res = upsertPatientFromServer(ownerId, rowPayload, {
        version: ver,
        serverSeq: seq,
        partial: Boolean(existing),
        existing,
      });
      if (!res.ok) {
        const msg =
          res.reason === 'record_no_conflict'
            ? `拉取患者 ${entityId} 病历号 ${res.recordNo} 与本地患者冲突，已跳过`
            : `拉取患者 ${entityId} 失败，已跳过`;
        return { changed: false, skippedError: msg };
      }
      return { changed: true, skippedError: null };
    }

    if (type === 'chart') {
      const res = upsertChartFromServer(ownerId, rowPayload, {
        version: ver,
        serverSeq: seq,
        partial: Boolean(existing),
        existing,
        conflictOfId,
      });
      if (!res.ok) {
        const msg =
          res.reason === 'parent_patient_missing'
            ? `拉取检查表 ${entityId} 缺少本地患者档案，待快照修复`
            : `拉取检查表 ${entityId} 缺少 patient_id，待快照修复`;
        return { changed: false, skippedError: msg };
      }
      if (isConflictCopy) {
        insertConflictRecord({
          ownerId,
          entityType: 'chart',
          entityId: conflictOfId || entityId,
          copyEntityId: entityId,
          patientId: rowPayload.patient_id ?? existing?.patient_id ?? null,
          winner: null,
          resolution: 'copy_saved',
          message: '检查表冲突：已保留最新版本，旧版另存为冲突副本',
        });
      }
      return { changed: true, skippedError: null };
    }

    if (type === 'merged_view') {
      const res = upsertMergedViewFromServer(ownerId, rowPayload, {
        version: ver,
        serverSeq: seq,
        partial: Boolean(existing),
        existing,
        conflictOfId: conflictOfId ?? undefined,
        isConflictCopy,
      });
      if (!res.ok) {
        const msg =
          res.reason === 'parent_patient_missing'
            ? `拉取合并视图 ${entityId} 缺少本地患者档案，待快照修复`
            : `拉取合并视图 ${entityId} 缺少 patient_id，待快照修复`;
        return { changed: false, skippedError: msg };
      }
      if (isConflictCopy) {
        insertConflictRecord({
          ownerId,
          entityType: 'merged_view',
          entityId: conflictOfId || entityId,
          copyEntityId: entityId,
          patientId: rowPayload.patient_id ?? existing?.patient_id ?? null,
          winner: null,
          resolution: 'copy_saved',
          message: '合并视图冲突：已保留最新版本，旧版转为冲突备份（不计入列表）',
        });
      }
      return { changed: true, skippedError: null };
    }

    if (type === 'app_setting') {
      const ok = upsertSettingFromServer(ownerId, rowPayload, {
        version: ver,
        serverSeq: seq,
        partial: Boolean(existing),
        existing,
      });
      return { changed: ok, skippedError: ok ? null : `拉取设置 ${entityId} 缺少 key` };
    }

    return { changed: false, skippedError: null };
  }

  /**
   * Snapshot strategy: accumulate all pages in memory first, then apply in a
   * single SQLite transaction. A mid-snapshot failure never advances last_seq
   * and never leaves half-applied data.
   */
  async function applySnapshot(ctx, { mode = 'replace' } = {}) {
    if (!isContextValid(ctx)) return { applied: false, stale: true };

    const allItems = [];
    let snapshotSeq = null;
    let cursor = null;

    while (true) {
      if (!isContextValid(ctx)) return { applied: false, stale: true };
      const params = new URLSearchParams({ limit: String(SNAPSHOT_LIMIT) });
      if (snapshotSeq !== null) params.set('snapshot_seq', String(snapshotSeq));
      if (cursor) params.set('cursor', cursor);

      let response;
      try {
        response = await authedFetch(
          ctx,
          `${ctx.serverOrigin}/api/v1/sync/snapshot?${params.toString()}`,
          { method: 'GET' }
        );
      } catch (err) {
        if (err?.code === 'SYNC_STALE_CONTEXT') return { applied: false, stale: true };
        if (err?.code === 'SYNC_NETWORK') offline = true;
        setLastError(ctx, err?.message || '全量快照拉取失败');
        throw err;
      }

      if (!response.ok) {
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        const detail = extractErrorDetail(payload, response.status);
        const msg = detail.message || `全量快照拉取失败（HTTP ${response.status}）`;
        setLastError(ctx, msg);
        throw makeError(detail.code, msg, { status: response.status });
      }

      const data = await response.json();
      if (!isContextValid(ctx)) return { applied: false, stale: true };
      offline = false;

      if (snapshotSeq === null) {
        snapshotSeq = Number(data?.snapshot_seq ?? 0);
      }
      const items = Array.isArray(data?.items) ? data.items : [];
      allItems.push(...items);

      if (!data?.has_more || !data?.next_cursor) break;
      cursor = data.next_cursor;
    }

    if (!isContextValid(ctx)) return { applied: false, stale: true };

    const finalSeq = snapshotSeq ?? 0;
    const ownerId = ctx.localUserId;
    const patients = allItems.filter((it) => it?.entity_type === 'patient');
    const charts = allItems.filter((it) => it?.entity_type === 'chart');
    const mergedViews = allItems.filter((it) => it?.entity_type === 'merged_view');
    const settings = allItems.filter((it) => it?.entity_type === 'app_setting');
    // Unknown entity types in a snapshot are ignored.

    const seenPatients = new Set();
    const seenCharts = new Set();
    const seenMergedViews = new Set();
    const seenSettingKeys = new Set();
    let changed = false;
    let skippedError = null;

    runInTx(db, () => {
      // Pre-existing local row sets for merge mode (so we don't mark freshly downloaded
      // server-only rows dirty after merge).
      const preExistingPatientIds = new Set();
      const preExistingChartIds = new Set();
      const preExistingMergedViewIds = new Set();
      const preExistingSettingKeys = new Set();

      if (mode === 'merge') {
        for (const r of db.prepare('SELECT id FROM patients WHERE owner_id = ? AND deleted_at IS NULL').all(ownerId)) {
          preExistingPatientIds.add(r.id);
        }
        for (const r of db.prepare('SELECT id FROM charts WHERE owner_id = ? AND deleted_at IS NULL').all(ownerId)) {
          preExistingChartIds.add(r.id);
        }
        for (const r of db
          .prepare(
            `SELECT id FROM merged_views
             WHERE owner_id = ? AND deleted_at IS NULL AND conflict_of_id IS NULL`
          )
          .all(ownerId)) {
          preExistingMergedViewIds.add(r.id);
        }
        for (const r of db.prepare('SELECT key FROM local_user_settings WHERE owner_id = ? AND deleted_at IS NULL').all(ownerId)) {
          preExistingSettingKeys.add(r.key);
        }
      }

      // 1. Patients
      for (const item of patients) {
        const row = item.row || {};
        const id = row.id || item.entity_id;
        if (!id) continue;
        seenPatients.add(id);
        const existing =
          db.prepare('SELECT * FROM patients WHERE id = ? AND owner_id = ?').get(id, ownerId) || null;
        if (existing) {
          if (mode === 'merge') continue;
          if (Number(existing.dirty ?? 0) === 1 || hasPendingOutbox(ownerId, 'patient', id)) continue;
        }
        const res = upsertPatientFromServer(
          ownerId,
          { ...row, id, updated_at: row.updated_at || item.updated_at },
          { version: item.version, serverSeq: item.server_seq, existing }
        );
        if (res.ok) {
          changed = true;
        } else if (res.reason === 'record_no_conflict') {
          skippedError = `病历号 ${res.recordNo} 与本地患者冲突，已跳过服务端患者（${id}），请处理重复病历号`;
        }
      }

      // 2. Charts (after patients so FK always resolves; skip safely if parent was skipped)
      for (const item of charts) {
        const row = item.row || {};
        const id = row.id || item.entity_id;
        if (!id) continue;
        seenCharts.add(id);
        const existing =
          db.prepare('SELECT * FROM charts WHERE id = ? AND owner_id = ?').get(id, ownerId) || null;
        if (existing) {
          if (mode === 'merge') continue;
          if (Number(existing.dirty ?? 0) === 1 || hasPendingOutbox(ownerId, 'chart', id)) continue;
        }
        const res = upsertChartFromServer(
          ownerId,
          { ...row, id, updated_at: row.updated_at || item.updated_at },
          { version: item.version, serverSeq: item.server_seq, existing }
        );
        if (res.ok) {
          changed = true;
        } else if (!skippedError && res.reason === 'parent_patient_missing') {
          skippedError = `快照检查表 ${id} 缺少本地患者档案，已跳过`;
        }
      }

      // 3. Merged views (after charts so sources resolve; conflict
      // copies are stored non-active and never occupy sources)
      for (const item of mergedViews) {
        const row = item.row || {};
        const id = row.id || item.entity_id;
        if (!id) continue;
        seenMergedViews.add(id);
        const existing =
          db.prepare('SELECT * FROM merged_views WHERE id = ? AND owner_id = ?').get(id, ownerId) || null;
        if (existing) {
          if (mode === 'merge') continue;
          if (Number(existing.dirty ?? 0) === 1 || hasPendingOutbox(ownerId, 'merged_view', id)) continue;
        }
        const res = upsertMergedViewFromServer(
          ownerId,
          { ...row, id, updated_at: row.updated_at || item.updated_at },
          {
            version: item.version,
            serverSeq: item.server_seq,
            existing,
            conflictOfId: item.conflict_of_id ?? row.conflict_of_id ?? undefined,
            isConflictCopy: Boolean(item.is_conflict_copy),
          }
        );
        if (res.ok) {
          changed = true;
          if (item.is_conflict_copy) {
            insertConflictRecord({
              ownerId,
              entityType: 'merged_view',
              entityId: item.conflict_of_id || row.conflict_of_id || id,
              copyEntityId: id,
              patientId: row.patient_id ?? existing?.patient_id ?? null,
              winner: null,
              resolution: 'copy_saved',
              message: '合并视图冲突：已保留最新版本，旧版转为冲突备份（不计入列表）',
            });
          }
        } else if (!skippedError && res.reason === 'parent_patient_missing') {
          skippedError = `快照合并视图 ${id} 缺少本地患者档案，已跳过`;
        }
      }

      // 4. Settings
      for (const item of settings) {
        const row = item.row || {};
        const key = row.key;
        if (!key) continue;
        seenSettingKeys.add(key);
        const existing =
          db.prepare('SELECT * FROM local_user_settings WHERE owner_id = ? AND key = ?').get(ownerId, key) || null;
        const entityId = item.entity_id || userSettingEntityId(ctx.serverUserId, key);
        if (existing) {
          if (mode === 'merge') continue;
          if (Number(existing.dirty ?? 0) === 1 || hasPendingOutbox(ownerId, 'app_setting', entityId)) continue;
        }
        upsertSettingFromServer(
          ownerId,
          { ...row, key, updated_at: row.updated_at || item.updated_at },
          { version: item.version, serverSeq: item.server_seq, existing }
        );
        changed = true;
      }

      if (mode === 'replace') {
        // Soft-delete synced clean rows missing from server snapshot;
        // keep unsynced (base_version IS NULL) and dirty rows intact.
        const ts = nowIso();
        const localPatients = db
          .prepare('SELECT id, dirty FROM patients WHERE owner_id = ? AND base_version IS NOT NULL AND deleted_at IS NULL')
          .all(ownerId);
        for (const p of localPatients) {
          if (seenPatients.has(p.id)) continue;
          if (Number(p.dirty ?? 0) === 1 || hasPendingOutbox(ownerId, 'patient', p.id)) continue;
          db.prepare(
            'UPDATE patients SET deleted_at = ?, updated_at = ?, dirty = 0, dirty_fields = NULL WHERE id = ? AND owner_id = ?'
          ).run(ts, ts, p.id, ownerId);
          changed = true;
        }

        const localCharts = db
          .prepare('SELECT id, dirty FROM charts WHERE owner_id = ? AND base_version IS NOT NULL AND deleted_at IS NULL')
          .all(ownerId);
        for (const c of localCharts) {
          if (seenCharts.has(c.id)) continue;
          if (Number(c.dirty ?? 0) === 1 || hasPendingOutbox(ownerId, 'chart', c.id)) continue;
          db.prepare(
            'UPDATE charts SET deleted_at = ?, updated_at = ?, dirty = 0, dirty_fields = NULL WHERE id = ? AND owner_id = ?'
          ).run(ts, ts, c.id, ownerId);
          changed = true;
        }

        const localMergedViews = db
          .prepare('SELECT id, dirty FROM merged_views WHERE owner_id = ? AND base_version IS NOT NULL AND deleted_at IS NULL')
          .all(ownerId);
        for (const mv of localMergedViews) {
          if (seenMergedViews.has(mv.id)) continue;
          if (Number(mv.dirty ?? 0) === 1 || hasPendingOutbox(ownerId, 'merged_view', mv.id)) continue;
          db.prepare(
            'UPDATE merged_views SET deleted_at = ?, updated_at = ?, dirty = 0, dirty_fields = NULL WHERE id = ? AND owner_id = ?'
          ).run(ts, ts, mv.id, ownerId);
          changed = true;
        }

        const localSettings = db
          .prepare('SELECT key, dirty FROM local_user_settings WHERE owner_id = ? AND base_version IS NOT NULL AND deleted_at IS NULL')
          .all(ownerId);
        for (const s of localSettings) {
          if (seenSettingKeys.has(s.key)) continue;
          const sid = userSettingEntityId(ctx.serverUserId, s.key);
          if (Number(s.dirty ?? 0) === 1 || hasPendingOutbox(ownerId, 'app_setting', sid)) continue;
          db.prepare(
            'UPDATE local_user_settings SET deleted_at = ?, updated_at = ?, dirty = 0, dirty_fields = NULL WHERE owner_id = ? AND key = ?'
          ).run(ts, ts, ownerId, s.key);
          changed = true;
        }
      } else if (mode === 'merge') {
        // Mark pre-existing local rows dirty (all fields) so they get pushed to server.
        for (const id of preExistingPatientIds) {
          db.prepare(
            'UPDATE patients SET dirty = 1, dirty_fields = ?, local_rev = local_rev + 1 WHERE id = ? AND owner_id = ?'
          ).run(ALL_PATIENT_DIRTY_FIELDS_JSON, id, ownerId);
        }
        for (const id of preExistingChartIds) {
          db.prepare(
            'UPDATE charts SET dirty = 1, dirty_fields = ?, local_rev = local_rev + 1 WHERE id = ? AND owner_id = ?'
          ).run(ALL_CHART_DIRTY_FIELDS_JSON, id, ownerId);
        }
        for (const id of preExistingMergedViewIds) {
          db.prepare(
            'UPDATE merged_views SET dirty = 1, dirty_fields = ?, local_rev = local_rev + 1 WHERE id = ? AND owner_id = ?'
          ).run(ALL_MERGED_VIEW_DIRTY_FIELDS_JSON, id, ownerId);
        }
        for (const key of preExistingSettingKeys) {
          db.prepare(
            'UPDATE local_user_settings SET dirty = 1, dirty_fields = ?, local_rev = local_rev + 1 WHERE owner_id = ? AND key = ?'
          ).run(ALL_SETTING_DIRTY_FIELDS_JSON, ownerId, key);
        }
      }

      // Converge collisions / source deletions across the whole
      // snapshot (e.g. a chart missing from the snapshot that a local
      // merged view still references).
      if (sweepMergedViews(ownerId)) changed = true;

      syncStore.upsertBinding(ownerId, {
        last_seq: finalSeq,
        state: 'active',
        last_sync_at: nowIso(),
        last_error: skippedError,
      });
    });

    lastError = skippedError;
    preflightSummary = null;
    if (changed) emitDataChanged({ source: 'snapshot' });
    return { applied: true, snapshotSeq: finalSeq, count: allItems.length, skippedError };
  }

  async function pullChanges(ctx, { allowSnapshotFallback = true } = {}) {
    if (!isContextValid(ctx)) return { pulled: 0, stale: true };

    let binding = syncStore.getBinding(ctx.localUserId);
    let afterSeq = Number(binding?.last_seq ?? 0);
    let pulled = 0;
    let anyChanged = false;
    let lastSkippedError = null;

    while (true) {
      if (!isContextValid(ctx)) return { pulled, stale: true };
      const params = new URLSearchParams({
        after_seq: String(afterSeq),
        limit: String(PULL_LIMIT),
      });

      let response;
      try {
        response = await authedFetch(
          ctx,
          `${ctx.serverOrigin}/api/v1/sync/pull?${params.toString()}`,
          { method: 'GET' }
        );
      } catch (err) {
        if (!isContextValid(ctx) || err?.code === 'SYNC_STALE_CONTEXT') {
          return { pulled, stale: true };
        }
        if (err?.code === 'SYNC_NETWORK') offline = true;
        setLastError(ctx, err?.message || '拉取失败');
        return { pulled, error: err };
      }

      if (!isContextValid(ctx)) return { pulled, stale: true };

      if (response.status === 410 && allowSnapshotFallback) {
        offline = false;
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        const detail = extractErrorDetail(payload, 410);
        if (detail.code === 'CURSOR_EXPIRED' || !detail.code || detail.code === 'HTTP_410') {
          try {
            const snap = await applySnapshot(ctx, { mode: 'replace' });
            if (snap.stale) return { pulled, stale: true };
            const follow = await pullChanges(ctx, { allowSnapshotFallback: false });
            if (snap.skippedError && !follow.error && !lastError) {
              setLastError(ctx, snap.skippedError);
            }
            return follow;
          } catch (err) {
            return { pulled, error: err };
          }
        }
      }

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (!response.ok) {
        offline = false;
        const detail = extractErrorDetail(payload, response.status);
        const msg = detail.message || `拉取失败（HTTP ${response.status}）`;
        setLastError(ctx, msg);
        return { pulled, error: makeError(detail.code, msg, { status: response.status }) };
      }

      offline = false;
      const events = Array.isArray(payload?.events) ? payload.events : [];
      const nextSeq = Number(payload?.next_seq ?? afterSeq);

      // Single-batch apply order (plan v3): patient -> chart upsert ->
      // merged_view delete (frees sources) -> merged_view upsert ->
      // chart delete -> patient delete. Stable within each rank, so
      // server seq order is preserved inside a rank.
      const pullRank = (ev) => {
        if (ev?.entity_type === 'patient' && ev?.op !== 'delete') return 0;
        if (ev?.entity_type === 'chart' && ev?.op !== 'delete') return 1;
        if (ev?.entity_type === 'merged_view' && ev?.op === 'delete') return 2;
        if (ev?.entity_type === 'merged_view') return 3;
        if (ev?.entity_type === 'chart' && ev?.op === 'delete') return 4;
        if (ev?.entity_type === 'patient' && ev?.op === 'delete') return 5;
        return 6;
      };
      const orderedEvents = events
        .map((ev, index) => ({ ev, index }))
        .sort((a, b) => pullRank(a.ev) - pullRank(b.ev) || a.index - b.index)
        .map(({ ev }) => ev);

      runInTx(db, () => {
        for (const ev of orderedEvents) {
          const r = applyPullEvent(ctx, ev);
          if (r.changed) anyChanged = true;
          if (r.skippedError) lastSkippedError = r.skippedError;
          pulled += 1;
        }
        const bindingUpdate = {
          last_seq: nextSeq,
          last_sync_at: nowIso(),
        };
        if (lastSkippedError !== null || events.length > 0) {
          bindingUpdate.last_error = lastSkippedError;
        }
        syncStore.upsertBinding(ctx.localUserId, bindingUpdate);
      });

      if (lastSkippedError !== null || events.length > 0) {
        lastError = lastSkippedError;
      }
      afterSeq = nextSeq;
      if (!payload?.has_more) break;
    }

    if (anyChanged) emitDataChanged({ source: 'pull' });
    return { pulled };
  }

  async function flushPushInternal(ctx) {
    if (!isContextValid(ctx)) return;
    const binding = syncStore.getBinding(ctx.localUserId);
    if (!binding || binding.state !== 'active') return;

    syncing = true;
    emitStatus();
    try {
      freezeDirty(ctx);
      const pushRes = await pushDue(ctx);
      if (pushRes.stale || !isContextValid(ctx)) return;
      if (pushRes.needsPull) {
        await pullChanges(ctx);
      }
    } finally {
      if (ctx.gen === runGen) {
        syncing = false;
        emitStatus();
      }
    }
  }

  async function fetchPreflightData(ctx) {
    const items = [];
    let counts = { patients: 0, charts: 0, merged_views: 0, app_settings: 0 };
    let currentSeq = 0;
    let cursor = null;

    while (true) {
      if (!isContextValid(ctx)) return null;
      const params = new URLSearchParams({ limit: String(PREFLIGHT_LIMIT) });
      if (cursor) params.set('cursor', cursor);

      const response = await authedFetch(
        ctx,
        `${ctx.serverOrigin}/api/v1/sync/preflight?${params.toString()}`,
        { method: 'GET' }
      );
      if (!isContextValid(ctx)) return null;
      if (!response.ok) {
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        const detail = extractErrorDetail(payload, response.status);
        throw makeError(detail.code, detail.message || `预检失败（HTTP ${response.status}）`, {
          status: response.status,
        });
      }
      const data = await response.json();
      if (!isContextValid(ctx)) return null;
      offline = false;
      currentSeq = Number(data?.current_seq ?? currentSeq);
      if (data?.counts && typeof data.counts === 'object') {
        counts = {
          patients: Number(data.counts.patients ?? 0),
          charts: Number(data.counts.charts ?? 0),
          merged_views: Number(data.counts.merged_views ?? 0),
          app_settings: Number(data.counts.app_settings ?? 0),
        };
      }
      if (Array.isArray(data?.items)) items.push(...data.items);
      if (!data?.has_more || !data?.next_cursor) break;
      cursor = data.next_cursor;
    }

    return { currentSeq, counts, items };
  }

  function buildPreflightSummary(ctx, serverData) {
    const ownerId = ctx.localUserId;
    const localPatients = db
      .prepare('SELECT id, record_no FROM patients WHERE owner_id = ? AND deleted_at IS NULL')
      .all(ownerId);
    const localCharts = db
      .prepare('SELECT id FROM charts WHERE owner_id = ? AND deleted_at IS NULL')
      .all(ownerId);
    // Preflight inventory mirrors the server definition, which counts
    // conflict copies too (same as charts); active-only filtering is
    // for merged-view lists, not sync inventory diffing.
    const localMergedViews = db
      .prepare(
        `SELECT id FROM merged_views
         WHERE owner_id = ? AND deleted_at IS NULL`
      )
      .all(ownerId);
    const localSettings = db
      .prepare('SELECT key FROM local_user_settings WHERE owner_id = ? AND deleted_at IS NULL')
      .all(ownerId);

    const serverPatientIds = new Set();
    const serverPatientRecordNos = new Map(); // record_no -> Set<entity_id>
    const serverChartIds = new Set();
    const serverMergedViewIds = new Set();
    const serverSettingIds = new Set();

    for (const item of serverData.items) {
      if (item.entity_type === 'patient') {
        serverPatientIds.add(item.entity_id);
        if (item.record_no) {
          if (!serverPatientRecordNos.has(item.record_no)) {
            serverPatientRecordNos.set(item.record_no, new Set());
          }
          serverPatientRecordNos.get(item.record_no).add(item.entity_id);
        }
      } else if (item.entity_type === 'chart') {
        serverChartIds.add(item.entity_id);
      } else if (item.entity_type === 'merged_view') {
        serverMergedViewIds.add(item.entity_id);
      } else if (item.entity_type === 'app_setting') {
        serverSettingIds.add(item.entity_id);
      }
    }

    const diffCounts = (localIds, serverIds) => {
      let bothSameId = 0;
      let localOnly = 0;
      for (const id of localIds) {
        if (serverIds.has(id)) bothSameId += 1;
        else localOnly += 1;
      }
      const serverOnly = serverIds.size - bothSameId;
      return { localOnly, serverOnly: Math.max(0, serverOnly), bothSameId };
    };

    const patientDiff = diffCounts(
      new Set(localPatients.map((p) => p.id)),
      serverPatientIds
    );
    const chartDiff = diffCounts(new Set(localCharts.map((c) => c.id)), serverChartIds);
    const mergedViewDiff = diffCounts(
      new Set(localMergedViews.map((mv) => mv.id)),
      serverMergedViewIds
    );
    const settingDiff = diffCounts(
      new Set(localSettings.map((s) => userSettingEntityId(ctx.serverUserId, s.key))),
      serverSettingIds
    );

    const duplicateRecordNos = [];
    for (const lp of localPatients) {
      if (!lp.record_no) continue;
      const srvIds = serverPatientRecordNos.get(lp.record_no);
      if (!srvIds) continue;
      for (const sid of srvIds) {
        if (sid !== lp.id) {
          duplicateRecordNos.push(lp.record_no);
          break;
        }
      }
    }

    const localCounts = {
      patients: localPatients.length,
      charts: localCharts.length,
      merged_views: localMergedViews.length,
      app_settings: localSettings.length,
    };
    const serverCounts = {
      patients: serverData.counts.patients,
      charts: serverData.counts.charts,
      merged_views: serverData.counts.merged_views ?? serverMergedViewIds.size,
      app_settings: serverData.counts.app_settings,
    };

    return {
      currentSeq: serverData.currentSeq,
      localCounts,
      serverCounts,
      localOnly: {
        patients: patientDiff.localOnly,
        charts: chartDiff.localOnly,
        merged_views: mergedViewDiff.localOnly,
        app_settings: settingDiff.localOnly,
      },
      serverOnly: {
        patients: patientDiff.serverOnly,
        charts: chartDiff.serverOnly,
        merged_views: mergedViewDiff.serverOnly,
        app_settings: settingDiff.serverOnly,
      },
      bothSameId: {
        patients: patientDiff.bothSameId,
        charts: chartDiff.bothSameId,
        merged_views: mergedViewDiff.bothSameId,
        app_settings: settingDiff.bothSameId,
      },
      suspectedDuplicatePatients: {
        count: duplicateRecordNos.length,
        sampleRecordNos: duplicateRecordNos.slice(0, 10),
      },
    };
  }

  function markAllLocalRowsDirty(ownerId) {
    runInTx(db, () => {
      db.prepare(
        'UPDATE patients SET dirty = 1, dirty_fields = ?, local_rev = local_rev + 1 WHERE owner_id = ? AND deleted_at IS NULL'
      ).run(ALL_PATIENT_DIRTY_FIELDS_JSON, ownerId);
      db.prepare(
        'UPDATE charts SET dirty = 1, dirty_fields = ?, local_rev = local_rev + 1 WHERE owner_id = ? AND deleted_at IS NULL'
      ).run(ALL_CHART_DIRTY_FIELDS_JSON, ownerId);
      db.prepare(
        `UPDATE merged_views SET dirty = 1, dirty_fields = ?, local_rev = local_rev + 1
         WHERE owner_id = ? AND deleted_at IS NULL AND conflict_of_id IS NULL`
      ).run(ALL_MERGED_VIEW_DIRTY_FIELDS_JSON, ownerId);
      db.prepare(
        'UPDATE local_user_settings SET dirty = 1, dirty_fields = ?, local_rev = local_rev + 1 WHERE owner_id = ? AND deleted_at IS NULL'
      ).run(ALL_SETTING_DIRTY_FIELDS_JSON, ownerId);
    });
  }

  async function runPreflight(ctx) {
    if (!isContextValid(ctx)) return null;
    syncing = true;
    emitStatus();
    try {
      const serverData = await fetchPreflightData(ctx);
      if (!serverData || !isContextValid(ctx)) return null;

      const summary = buildPreflightSummary(ctx, serverData);
      const localTotal =
        summary.localCounts.patients +
        summary.localCounts.charts +
        (summary.localCounts.merged_views ?? 0) +
        summary.localCounts.app_settings;
      const serverTotal =
        summary.serverCounts.patients +
        summary.serverCounts.charts +
        (summary.serverCounts.merged_views ?? 0) +
        summary.serverCounts.app_settings;

      const currentBinding = syncStore.getBinding(ctx.localUserId);
      if (currentBinding?.state === 'preflight_pending') {
        preflightSummary = summary;
        return summary;
      }

      if (localTotal === 0 && serverTotal === 0) {
        syncStore.upsertBinding(ctx.localUserId, {
          state: 'active',
          last_seq: serverData.currentSeq,
          last_sync_at: nowIso(),
          last_error: null,
        });
        preflightSummary = null;
        lastError = null;
        return summary;
      }

      if (localTotal === 0 && serverTotal > 0) {
        const snap = await applySnapshot(ctx, { mode: 'replace' });
        if (!snap.stale && isContextValid(ctx)) {
          await pullChanges(ctx);
        }
        return summary;
      }

      if (localTotal > 0 && serverTotal === 0) {
        syncStore.upsertBinding(ctx.localUserId, {
          state: 'active',
          last_seq: serverData.currentSeq,
          last_error: null,
        });
        preflightSummary = null;
        lastError = null;
        markAllLocalRowsDirty(ctx.localUserId);
        freezeDirty(ctx);
        const pushRes = await pushDue(ctx);
        if (!pushRes.stale && isContextValid(ctx)) {
          await pullChanges(ctx);
        }
        return summary;
      }

      // Both sides have data -> pause and wait for user choice.
      preflightSummary = summary;
      syncStore.upsertBinding(ctx.localUserId, {
        state: 'preflight_pending',
        last_error: null,
      });
      return summary;
    } catch (err) {
      if (err?.code === 'SYNC_STALE_CONTEXT') return null;
      if (err?.code === 'SYNC_NETWORK') offline = true;
      setLastError(ctx, err?.message || '预检失败');
      return null;
    } finally {
      if (ctx.gen === runGen) {
        syncing = false;
        emitStatus();
      }
    }
  }

  function wipeOwnerBusinessAndSyncTables(ownerId) {
    // Delete children before parents to respect SQLite FK constraints.
    db.prepare('DELETE FROM merged_views WHERE owner_id = ?').run(ownerId);
    db.prepare('DELETE FROM charts WHERE owner_id = ?').run(ownerId);
    db.prepare('DELETE FROM patients WHERE owner_id = ?').run(ownerId);
    db.prepare('DELETE FROM local_user_settings WHERE owner_id = ?').run(ownerId);
    db.prepare('DELETE FROM local_audit_events WHERE owner_id = ?').run(ownerId);
    db.prepare('DELETE FROM local_chart_snapshots WHERE owner_id = ?').run(ownerId);
    db.prepare('DELETE FROM local_edit_audit_buffer WHERE owner_id = ?').run(ownerId);
    db.prepare('DELETE FROM sync_outbox WHERE owner_id = ?').run(ownerId);
    db.prepare('DELETE FROM sync_conflicts WHERE owner_id = ?').run(ownerId);
  }

  function issueConfirmToken({ kind, localUserId, oldServerUserId = null, newServerUserId = null, bindingEpoch }) {
    const token = randomUUID();
    const expiresAtMs = nowMs() + REBIND_TOKEN_TTL_MS;
    confirmTokens.set(token, {
      kind,
      localUserId,
      oldServerUserId,
      newServerUserId,
      bindingEpoch,
      expiresAt: expiresAtMs,
    });
    return { token, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  function consumeConfirmToken(token, { kind, localUserId, bindingEpoch, confirmText }) {
    if (confirmText !== REBIND_CONFIRM_TEXT) {
      throw makeError('CONFIRM_TEXT_MISMATCH', `请输入「${REBIND_CONFIRM_TEXT}」确认`);
    }
    if (typeof token !== 'string' || !token) {
      throw makeError('INVALID_CONFIRM_TOKEN', '缺少确认令牌');
    }
    const entry = confirmTokens.get(token);
    if (!entry) {
      throw makeError('INVALID_CONFIRM_TOKEN', '确认令牌无效或已使用');
    }
    if (nowMs() >= entry.expiresAt) {
      confirmTokens.delete(token);
      throw makeError('CONFIRM_TOKEN_EXPIRED', '确认令牌已过期，请重新发起');
    }
    if (
      entry.kind !== kind ||
      entry.localUserId !== localUserId ||
      entry.bindingEpoch !== bindingEpoch
    ) {
      throw makeError('INVALID_CONFIRM_TOKEN', '确认令牌与当前账号或绑定状态不匹配');
    }
    confirmTokens.delete(token);
    return entry;
  }

  async function start() {
    stop();
    const ctx = captureContext();
    if (!ctx) {
      started = false;
      emitStatus();
      return status();
    }

    started = true;
    offline = false;
    lastError = syncStore.getBinding(ctx.localUserId)?.last_error ?? null;
    recoverInFlight(ctx.localUserId);

    pullIntervalTimer = maybeUnref(
      setIntervalFn(() => {
        if (!started) return;
        const liveCtx = captureContext();
        if (!liveCtx || liveCtx.state !== 'active') return;
        void runSerialized(async () => {
          if (!isContextValid(liveCtx)) return;
          syncing = true;
          emitStatus();
          try {
            await pullChanges(liveCtx);
          } finally {
            if (liveCtx.gen === runGen) {
              syncing = false;
              emitStatus();
            }
          }
        });
      }, PULL_INTERVAL_MS)
    );

    scheduleRetryFromDb(ctx);
    emitStatus();

    if (ctx.state === 'initializing' || ctx.state === 'preflight_pending') {
      await runSerialized(() => runPreflight(ctx));
    }
    return status();
  }

  function stop() {
    started = false;
    runGen += 1;
    syncing = false;
    activeCycle = null;
    activeCycleGen = -1;
    clearDebounceTimers();
    clearRetryTimer();
    clearPullTimer();
    preflightSummary = null;
  }

  function notifyLocalWrite() {
    if (!started) return;
    const ctx = captureContext();
    if (!ctx || ctx.state !== 'active') return;

    if (debounceTimer !== null) {
      clearTimeoutFn(debounceTimer);
    }
    const triggerFlush = () => {
      clearDebounceTimers();
      const liveCtx = captureContext();
      if (!started || !liveCtx || liveCtx.state !== 'active') return;
      void runSerialized(() => flushPushInternal(liveCtx));
    };

    debounceTimer = maybeUnref(setTimeoutFn(triggerFlush, DEBOUNCE_MS));
    if (maxWaitTimer === null) {
      maxWaitTimer = maybeUnref(setTimeoutFn(triggerFlush, MAX_WAIT_MS));
    }
  }

  async function syncNow() {
    const t = nowMs();
    if (t - lastSyncNowAt < SYNC_NOW_THROTTLE_MS) {
      return status();
    }
    lastSyncNowAt = t;

    const ctx = captureContext();
    if (!ctx) return status();

    if (ctx.state === 'initializing' || ctx.state === 'preflight_pending') {
      await runSerialized(() => runPreflight(ctx));
      return status();
    }
    if (ctx.state !== 'active') return status();

    clearDebounceTimers();
    clearRetryTimer();
    // Reset backoff so manual sync retries immediately.
    db.prepare(
      `UPDATE sync_outbox SET next_retry_at = NULL, updated_at = ?
       WHERE owner_id = ? AND status = 'failed_retryable'`
    ).run(nowIso(), ctx.localUserId);

    await runSerialized(async () => {
      if (!isContextValid(ctx)) return;
      syncing = true;
      emitStatus();
      try {
        freezeDirty(ctx);
        await pushDue(ctx);
        if (!isContextValid(ctx)) return;
        await pullChanges(ctx);
      } finally {
        if (ctx.gen === runGen) {
          syncing = false;
          emitStatus();
        }
      }
    });
    return status();
  }

  async function pullNow({ force = false } = {}) {
    const t = nowMs();
    if (!force && t - lastFocusPullAt < FOCUS_PULL_THROTTLE_MS) {
      return status();
    }
    lastFocusPullAt = t;

    const ctx = captureContext();
    if (!ctx || ctx.state !== 'active') return status();

    await runSerialized(async () => {
      if (!isContextValid(ctx)) return;
      syncing = true;
      emitStatus();
      try {
        await pullChanges(ctx);
      } finally {
        if (ctx.gen === runGen) {
          syncing = false;
          emitStatus();
        }
      }
    });
    return status();
  }

  async function notifyOnline() {
    offline = false;
    const ctx = captureContext();
    if (!ctx || ctx.state !== 'active') return status();
    clearRetryTimer();
    db.prepare(
      `UPDATE sync_outbox SET next_retry_at = NULL, updated_at = ?
       WHERE owner_id = ? AND status = 'failed_retryable'`
    ).run(nowIso(), ctx.localUserId);
    await runSerialized(async () => {
      if (!isContextValid(ctx)) return;
      syncing = true;
      emitStatus();
      try {
        freezeDirty(ctx);
        await pushDue(ctx);
        if (!isContextValid(ctx)) return;
        await pullChanges(ctx);
      } finally {
        if (ctx.gen === runGen) {
          syncing = false;
          emitStatus();
        }
      }
    });
    return status();
  }

  function outboxSummary() {
    const user = currentUser();
    if (!user) {
      return {
        pending: 0,
        inFlight: 0,
        failedRetryable: 0,
        blockedAuth: 0,
        failedPermanent: 0,
        nextRetryAt: null,
        permanentItems: [],
      };
    }
    const ownerId = String(user.id);
    const rows = db
      .prepare(
        `SELECT status, COUNT(*) AS c FROM sync_outbox
         WHERE owner_id = ? GROUP BY status`
      )
      .all(ownerId);
    const map = {};
    for (const r of rows) map[r.status] = Number(r.c);

    const nextRow = db
      .prepare(
        `SELECT MIN(next_retry_at) AS next_at FROM sync_outbox
         WHERE owner_id = ? AND status = 'failed_retryable' AND next_retry_at IS NOT NULL`
      )
      .get(ownerId);

    const permanentItems = db
      .prepare(
        `SELECT id, entity_type, entity_id, op, last_error_code, last_error_msg, updated_at
         FROM sync_outbox
         WHERE owner_id = ? AND status = 'failed_permanent'
         ORDER BY updated_at DESC
         LIMIT 50`
      )
      .all(ownerId);

    return {
      pending: map.pending ?? 0,
      inFlight: map.in_flight ?? 0,
      failedRetryable: map.failed_retryable ?? 0,
      blockedAuth: map.blocked_auth ?? 0,
      failedPermanent: map.failed_permanent ?? 0,
      nextRetryAt: nextRow?.next_at ?? null,
      permanentItems,
    };
  }

  function status() {
    const user = currentUser();
    const ownerId = user ? String(user.id) : null;
    const binding = ownerId !== null ? syncStore.getBinding(ownerId) : null;
    const bound = Boolean(binding && binding.state !== 'unbound');
    const summary = outboxSummary();
    const unreadConflicts =
      ownerId !== null
        ? Number(
            db
              .prepare('SELECT COUNT(*) AS c FROM sync_conflicts WHERE owner_id = ? AND read_at IS NULL')
              .get(ownerId).c
          )
        : 0;
    const pendingCount =
      summary.pending + summary.inFlight + summary.failedRetryable + summary.blockedAuth;

    const authStatus = typeof syncAuth.status === 'function' ? syncAuth.status() : null;

    return {
      state: binding?.state ?? 'unbound',
      bound,
      syncing,
      offline,
      pendingCount,
      failedPermanentCount: summary.failedPermanent,
      failedPermanentItems: summary.permanentItems,
      unreadConflicts,
      lastSyncAt: binding?.last_sync_at ?? null,
      lastError: binding?.last_error ?? lastError ?? null,
      nextRetryAt: summary.nextRetryAt,
      serverOrigin: binding?.server_origin ?? null,
      serverAccountLabel: binding?.server_account_label ?? null,
      deviceId: binding?.device_id ?? null,
      lastSeq: Number(binding?.last_seq ?? 0),
      preflight: binding?.state === 'preflight_pending' ? preflightSummary : null,
      loginInProgress: Boolean(authStatus?.loginInProgress),
      hasLocalPassword: Boolean(authStatus?.hasLocalPassword),
      pendingRebind: authStatus?.pendingRebind ?? null,
    };
  }

  function listConflicts({ unreadOnly = false, limit = 100 } = {}) {
    const user = currentUser();
    if (!user) return [];
    const ownerId = String(user.id);
    const lim = Math.max(1, Math.min(500, Number(limit) || 100));
    const sql = unreadOnly
      ? 'SELECT * FROM sync_conflicts WHERE owner_id = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT ?'
      : 'SELECT * FROM sync_conflicts WHERE owner_id = ? ORDER BY created_at DESC LIMIT ?';
    return db.prepare(sql).all(ownerId, lim);
  }

  function markConflictRead(id) {
    const user = currentUser();
    if (!user) throw makeError('UNAUTHORIZED', '未登录');
    const ownerId = String(user.id);
    const ts = nowIso();
    if (!id || id === 'all') {
      const info = db
        .prepare('UPDATE sync_conflicts SET read_at = ? WHERE owner_id = ? AND read_at IS NULL')
        .run(ts, ownerId);
      emitStatus();
      return { ok: true, updated: Number(info.changes ?? 0) };
    }
    const info = db
      .prepare('UPDATE sync_conflicts SET read_at = ? WHERE id = ? AND owner_id = ?')
      .run(ts, String(id), ownerId);
    emitStatus();
    return { ok: true, updated: Number(info.changes ?? 0) };
  }

  async function retryFailedOutbox(id) {
    const user = currentUser();
    if (!user) throw makeError('UNAUTHORIZED', '未登录');
    const ownerId = String(user.id);
    const ts = nowIso();
    let updated = 0;
    if (id && id !== 'all') {
      const info = db
        .prepare(
          `UPDATE sync_outbox SET
             status = 'pending', attempt_count = 0, next_retry_at = NULL,
             last_error_code = NULL, last_error_msg = NULL, updated_at = ?
           WHERE id = ? AND owner_id = ? AND status = 'failed_permanent'`
        )
        .run(ts, String(id), ownerId);
      updated = Number(info.changes ?? 0);
    } else {
      const info = db
        .prepare(
          `UPDATE sync_outbox SET
             status = 'pending', attempt_count = 0, next_retry_at = NULL,
             last_error_code = NULL, last_error_msg = NULL, updated_at = ?
           WHERE owner_id = ? AND status = 'failed_permanent'`
        )
        .run(ts, ownerId);
      updated = Number(info.changes ?? 0);
    }
    emitStatus();
    const ctx = captureContext();
    if (updated > 0 && ctx && ctx.state === 'active') {
      await runSerialized(() => flushPushInternal(ctx));
    }
    return { ok: true, retried: updated };
  }

  function discardFailedOutbox(id) {
    const user = currentUser();
    if (!user) throw makeError('UNAUTHORIZED', '未登录');
    const ownerId = String(user.id);

    const rows =
      id && id !== 'all'
        ? db
            .prepare(
              `SELECT * FROM sync_outbox
               WHERE id = ? AND owner_id = ? AND status = 'failed_permanent'`
            )
            .all(String(id), ownerId)
        : db
            .prepare(
              `SELECT * FROM sync_outbox
               WHERE owner_id = ? AND status = 'failed_permanent'`
            )
            .all(ownerId);

    runInTx(db, () => {
      for (const row of rows) {
        db.prepare('DELETE FROM sync_outbox WHERE id = ?').run(row.id);
        if (!hasPendingOutbox(ownerId, row.entity_type, row.entity_id)) {
          const localRow = locateLocalRow(ownerId, row);
          if (localRow && Number(localRow.local_rev ?? 0) === Number(row.local_rev ?? 0)) {
            clearRowDirtySql(row.entity_type, ownerId, localRow);
          }
        }
      }
    });
    emitStatus();
    return { ok: true, discarded: rows.length };
  }

  async function getPreflight() {
    const ctx = captureContext();
    if (!ctx) return null;
    if (preflightSummary) return preflightSummary;
    if (ctx.state === 'initializing' || ctx.state === 'preflight_pending') {
      return await runSerialized(() => runPreflight(ctx));
    }
    return null;
  }

  function preparePreflightReset() {
    const ctx = captureContext();
    if (!ctx) throw makeError('SYNC_NOT_BOUND', '尚未绑定服务器账号');
    const counts = syncStore.countsForOwner(ctx.localUserId);
    const { token, expiresAt } = issueConfirmToken({
      kind: 'preflight_server_only',
      localUserId: ctx.localUserId,
      oldServerUserId: ctx.serverUserId,
      newServerUserId: ctx.serverUserId,
      bindingEpoch: ctx.bindingEpoch,
    });
    return {
      token,
      confirmText: REBIND_CONFIRM_TEXT,
      expiresAt,
      counts,
    };
  }

  async function resolvePreflight(choice, options = {}) {
    const ctx = captureContext();
    if (!ctx) throw makeError('SYNC_NOT_BOUND', '尚未绑定服务器账号');

    if (choice === 'cancel') {
      stop();
      preflightSummary = null;
      await syncAuth.logoutSync(ctx.localUserId);
      emitStatus();
      return { ok: true, state: 'unbound' };
    }

    if (choice === 'merge') {
      await runSerialized(async () => {
        if (!isContextValid(ctx)) return;
        syncing = true;
        emitStatus();
        try {
          const snap = await applySnapshot(ctx, { mode: 'merge' });
          if (snap.stale || !isContextValid(ctx)) return;
          freezeDirty(ctx);
          await pushDue(ctx);
          if (!isContextValid(ctx)) return;
          const pullRes = await pullChanges(ctx);
          if (snap.skippedError && !pullRes.error && !lastError) {
            setLastError(ctx, snap.skippedError);
          }
        } finally {
          if (ctx.gen === runGen) {
            syncing = false;
            emitStatus();
          }
        }
      });
      return { ok: true, state: syncStore.getBinding(ctx.localUserId)?.state ?? 'active' };
    }

    if (choice === 'serverOnly') {
      const token = options?.token ?? options?.confirmToken;
      consumeConfirmToken(token, {
        kind: 'preflight_server_only',
        localUserId: ctx.localUserId,
        bindingEpoch: ctx.bindingEpoch,
        confirmText: options?.confirmText,
      });

      stop();
      const nextEpoch = ctx.bindingEpoch + 1;
      runInTx(db, () => {
        wipeOwnerBusinessAndSyncTables(ctx.localUserId);
        syncStore.upsertBinding(ctx.localUserId, {
          last_seq: 0,
          state: 'initializing',
          binding_epoch: nextEpoch,
          last_sync_at: null,
          last_error: null,
        });
      });
      emitDataChanged({ source: 'preflight_reset' });
      await start();
      return { ok: true, state: syncStore.getBinding(ctx.localUserId)?.state ?? 'active' };
    }

    throw makeError('INVALID_PREFLIGHT_CHOICE', `不支持的预检选项: ${choice}`);
  }

  function prepareRebind() {
    const user = currentUser();
    if (!user) throw makeError('UNAUTHORIZED', '未登录');
    const localUserId = String(user.id);
    const binding = syncStore.getBinding(localUserId);
    const pending = syncAuth.getPendingRebind(localUserId);
    if (!pending) {
      throw makeError('NO_PENDING_REBIND', '当前没有待确认的换绑请求');
    }
    const counts = syncStore.countsForOwner(localUserId);
    const bindingEpoch = Number(binding?.binding_epoch ?? 0);
    const oldServerUserId = binding?.server_user_id ? String(binding.server_user_id) : null;
    const newServerUserId = pending.newAccount?.id ? String(pending.newAccount.id) : null;

    const { token, expiresAt } = issueConfirmToken({
      kind: 'rebind',
      localUserId,
      oldServerUserId,
      newServerUserId,
      bindingEpoch,
    });

    return {
      token,
      confirmText: REBIND_CONFIRM_TEXT,
      expiresAt,
      currentAccount: pending.currentAccount,
      newAccount: pending.newAccount,
      counts,
    };
  }

  async function confirmRebind(token, confirmText) {
    const user = currentUser();
    if (!user) throw makeError('UNAUTHORIZED', '未登录');
    const localUserId = String(user.id);
    const binding = syncStore.getBinding(localUserId);
    const bindingEpoch = Number(binding?.binding_epoch ?? 0);

    // Validate token and confirmText BEFORE touching any data.
    const oldServerUserId = binding?.server_user_id ? String(binding.server_user_id) : null;
    const entry = consumeConfirmToken(token, {
      kind: 'rebind',
      localUserId,
      bindingEpoch,
      confirmText,
    });
    if (entry.oldServerUserId !== oldServerUserId) {
      throw makeError('INVALID_CONFIRM_TOKEN', '确认令牌与原绑定账号不匹配');
    }

    if (
      !cipher ||
      typeof cipher.isEncryptionAvailable !== 'function' ||
      typeof cipher.encryptString !== 'function' ||
      typeof cipher.decryptString !== 'function' ||
      !cipher.isEncryptionAvailable()
    ) {
      throw makeError('SYNC_SECRET_UNAVAILABLE', '系统安全存储不可用，无法安全保存新账号凭据');
    }

    const pending = syncAuth.takePendingRebind(localUserId);
    if (!pending || !pending.tokenResponse?.access_token || !pending.tokenResponse?.refresh_token) {
      throw makeError('NO_PENDING_REBIND', '待确认的换绑凭据已失效，请重新登录');
    }

    // Read old secret (best-effort) before wiping so we can revoke its refresh_token outside tx.
    let oldRefreshToken = null;
    let oldOrigin = binding?.server_origin ?? null;
    try {
      const oldSecret = syncStore.loadSecret(localUserId, cipher);
      if (oldSecret?.refresh_token) oldRefreshToken = oldSecret.refresh_token;
      if (oldSecret?.server_origin) oldOrigin = oldSecret.server_origin;
    } catch {
      oldRefreshToken = null;
    }

    const tokenData = pending.tokenResponse;
    const expiresInSec = Number(tokenData.expires_in);
    const refreshExpiresInSec = Number(tokenData.refresh_expires_in);
    const newSecret = {
      access_token: tokenData.access_token,
      refresh_token: tokenData.refresh_token,
      expires_at: new Date(
        nowMs() + (Number.isFinite(expiresInSec) && expiresInSec > 0 ? expiresInSec * 1000 : 0)
      ).toISOString(),
      refresh_expires_at:
        Number.isFinite(refreshExpiresInSec) && refreshExpiresInSec > 0
          ? new Date(nowMs() + refreshExpiresInSec * 1000).toISOString()
          : null,
      scope: tokenData.scope || 'sync:read sync:write',
      device_id: pending.deviceId,
      server_user_id: String(pending.user?.id ?? entry.newServerUserId ?? ''),
      server_origin: pending.serverOrigin,
    };

    // Stop timers and invalidate all prior in-flight responses immediately.
    stop();

    const nextEpoch = bindingEpoch + 1;
    runInTx(db, () => {
      wipeOwnerBusinessAndSyncTables(localUserId);
      syncStore.deleteSecret(localUserId);
      syncStore.upsertBinding(localUserId, {
        server_origin: pending.serverOrigin,
        server_user_id: newSecret.server_user_id,
        server_account_label:
          pending.newAccount?.label || pending.user?.username || pending.user?.email || newSecret.server_user_id,
        device_id: pending.deviceId,
        last_seq: 0,
        state: 'initializing',
        binding_epoch: nextEpoch,
        last_sync_at: null,
        last_error: null,
      });
      syncStore.saveSecret(localUserId, newSecret, cipher);
    });

    emitDataChanged({ source: 'rebind' });

    // Best-effort revoke of old refresh_token outside the DB transaction.
    if (oldRefreshToken && oldOrigin && typeof fetchImpl === 'function') {
      try {
        const body = new URLSearchParams({
          token: oldRefreshToken,
          token_type_hint: 'refresh_token',
        }).toString();
        await fetchImpl(`${oldOrigin}/api/v1/oauth/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        });
      } catch {
        // Best-effort only.
      }
    }

    // Restart engine on the new epoch (local is empty -> pulls snapshot or goes straight active).
    await start();
    return {
      ok: true,
      state: syncStore.getBinding(localUserId)?.state ?? 'initializing',
      bindingEpoch: nextEpoch,
    };
  }

  return {
    start,
    stop,
    notifyLocalWrite,
    syncNow,
    pullNow,
    notifyOnline,
    status,
    outboxSummary,
    listConflicts,
    markConflictRead,
    retryFailedOutbox,
    discardFailedOutbox,
    getPreflight,
    preparePreflightReset,
    resolvePreflight,
    prepareRebind,
    confirmRebind,
  };
}
