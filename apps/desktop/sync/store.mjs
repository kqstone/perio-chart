// Electron-free DAO for desktop sync bindings, encrypted secrets, server URL,
// local_user_settings, and owner-scoped sync inventory counts.
import { mergeDirtyFields, SETTING_SYNC_FIELDS, ALL_SETTING_DIRTY_FIELDS_JSON } from './fields.mjs';

export const DEFAULT_SERVER_URL = 'https://periochart.gingiva.top:18443';

export const BINDING_STATES = Object.freeze([
  'unbound',
  'preflight_pending',
  'initializing',
  'active',
  'auth_expired',
  'wiping',
]);

const BINDING_STATE_SET = new Set(BINDING_STATES);
const SYNC_SERVER_URL_KEY = 'sync_server_url';
const PENDING_OUTBOX_STATUSES = ['pending', 'in_flight', 'failed_retryable', 'blocked_auth'];

function nowIso() {
  return new Date().toISOString();
}

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function isPrivateIpv4(hostname) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isAllowedHttpHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost') return true;
  if (host.endsWith('.local') && host.length > '.local'.length && !host.startsWith('.')) {
    return true;
  }
  return isPrivateIpv4(host);
}

/**
 * Validate and normalize a sync server origin URL.
 * Accepts only `scheme://host[:port]` (with optional single trailing slash).
 * `https:` allows any host; `http:` allows only loopback, `.local`, and RFC1918
 * private IPv4 ranges.
 */
export function validateServerUrl(raw) {
  if (typeof raw !== 'string') {
    throw makeError('INVALID_SERVER_URL', '服务器地址不能为空');
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw makeError('INVALID_SERVER_URL', '服务器地址不能为空');
  }
  if (trimmed.includes('?') || trimmed.includes('#')) {
    throw makeError('INVALID_SERVER_URL', '服务器地址不能包含查询参数或锚点');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw makeError('INVALID_SERVER_URL', '服务器地址格式不正确');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw makeError('INVALID_SERVER_URL', '服务器地址仅支持 https 或 http 协议');
  }
  if (!parsed.hostname) {
    throw makeError('INVALID_SERVER_URL', '服务器地址缺少主机名');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw makeError('INVALID_SERVER_URL', '服务器地址不能包含用户名或密码');
  }
  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    throw makeError('INVALID_SERVER_URL', '服务器地址只能填写站点域名与端口，不能包含路径');
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw makeError('INVALID_SERVER_URL', '服务器地址不能包含查询参数或锚点');
  }
  // Ensure there isn't a trailing slash ambiguity beyond a single `/` (handled
  // above by pathname check). For `http:`, restrict to local / private networks.
  if (parsed.protocol === 'http:' && !isAllowedHttpHost(parsed.hostname)) {
    throw makeError(
      'INVALID_SERVER_URL',
      '公网服务器必须使用 HTTPS；HTTP 仅允许 127.0.0.1、localhost、.local 或内网私有地址'
    );
  }

  return parsed.origin;
}

function assertCipherAvailable(cipher) {
  if (
    !cipher ||
    typeof cipher.isEncryptionAvailable !== 'function' ||
    typeof cipher.encryptString !== 'function' ||
    typeof cipher.decryptString !== 'function' ||
    !cipher.isEncryptionAvailable()
  ) {
    throw makeError('SYNC_SECRET_UNAVAILABLE', '系统安全存储不可用，无法安全保存同步凭据');
  }
}

function runInSavepoint(db, name, fn) {
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
      db.exec(`RELEASE SAVEPOINT ${name}`);
    } catch {
      // Preserve the original error.
    }
    throw err;
  }
}

function tableExists(db, tableName) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

function parseSettingRow(row) {
  if (!row) return null;
  let value = null;
  try {
    value = JSON.parse(row.value_json);
  } catch {
    value = null;
  }
  return {
    owner_id: row.owner_id,
    key: row.key,
    value,
    value_json: row.value_json,
    version: Number(row.version ?? 1),
    base_version: row.base_version == null ? null : Number(row.base_version),
    server_seq: row.server_seq == null ? null : Number(row.server_seq),
    dirty: Number(row.dirty ?? 0),
    dirty_fields: row.dirty_fields ?? null,
    local_rev: Number(row.local_rev ?? 0),
    deleted_at: row.deleted_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function createSyncStore(db) {
  function getBinding(localUserId) {
    if (localUserId === null || localUserId === undefined) return null;
    const id = String(localUserId);
    if (!tableExists(db, 'sync_bindings')) return null;
    return db.prepare('SELECT * FROM sync_bindings WHERE local_user_id = ?').get(id) || null;
  }

  function isBound(localUserId) {
    if (localUserId === null || localUserId === undefined) return false;
    try {
      const row = getBinding(localUserId);
      return Boolean(row && row.state !== 'unbound');
    } catch {
      return false;
    }
  }

  function upsertBinding(localUserId, fields = {}) {
    const id = String(localUserId);
    const ts = nowIso();
    const existing = getBinding(id);

    const nextState = fields.state !== undefined ? fields.state : existing?.state ?? 'unbound';
    if (!BINDING_STATE_SET.has(nextState)) {
      throw makeError('INVALID_BINDING_STATE', `不支持的绑定状态: ${nextState}`);
    }

    const existingEpoch = existing ? Number(existing.binding_epoch ?? 0) : 0;
    let nextEpoch = existingEpoch;
    if (fields.binding_epoch !== undefined) {
      const requested = Number(fields.binding_epoch);
      if (!Number.isInteger(requested) || requested < existingEpoch) {
        throw makeError('INVALID_BINDING_EPOCH', 'binding_epoch 不能回退');
      }
      nextEpoch = requested;
    }

    const pick = (key, fallback) => (key in fields ? fields[key] : fallback);
    const next = {
      server_origin: pick('server_origin', existing?.server_origin ?? null),
      server_user_id: pick('server_user_id', existing?.server_user_id ?? null),
      server_account_label: pick('server_account_label', existing?.server_account_label ?? null),
      device_id: pick('device_id', existing?.device_id ?? null),
      last_seq: Number(pick('last_seq', existing?.last_seq ?? 0)),
      state: nextState,
      binding_epoch: nextEpoch,
      last_sync_at: pick('last_sync_at', existing?.last_sync_at ?? null),
      last_error: pick('last_error', existing?.last_error ?? null),
      created_at: existing?.created_at ?? pick('created_at', ts),
      updated_at: ts,
    };

    try {
      if (!existing) {
        db.prepare(
          `INSERT INTO sync_bindings (
             local_user_id, server_origin, server_user_id, server_account_label,
             device_id, last_seq, state, binding_epoch, last_sync_at, last_error,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          next.server_origin,
          next.server_user_id,
          next.server_account_label,
          next.device_id,
          next.last_seq,
          next.state,
          next.binding_epoch,
          next.last_sync_at,
          next.last_error,
          next.created_at,
          next.updated_at
        );
      } else {
        db.prepare(
          `UPDATE sync_bindings SET
             server_origin = ?, server_user_id = ?, server_account_label = ?,
             device_id = ?, last_seq = ?, state = ?, binding_epoch = ?,
             last_sync_at = ?, last_error = ?, updated_at = ?
           WHERE local_user_id = ?`
        ).run(
          next.server_origin,
          next.server_user_id,
          next.server_account_label,
          next.device_id,
          next.last_seq,
          next.state,
          next.binding_epoch,
          next.last_sync_at,
          next.last_error,
          next.updated_at,
          id
        );
      }
    } catch (err) {
      const msg = String(err?.message || '');
      if (msg.includes('UNIQUE constraint failed') && msg.includes('sync_bindings')) {
        throw makeError('SYNC_ACCOUNT_ALREADY_BOUND', '该服务器账号已绑定到本机其他本地用户');
      }
      throw err;
    }

    return getBinding(id);
  }

  function deleteSecret(localUserId) {
    if (localUserId === null || localUserId === undefined) return;
    db.prepare('DELETE FROM sync_secrets WHERE local_user_id = ?').run(String(localUserId));
  }

  function markUnbound(localUserId) {
    const id = String(localUserId);
    const ts = nowIso();
    return runInSavepoint(db, 'sp_sync_mark_unbound', () => {
      const existing = getBinding(id);
      if (!existing) {
        db.prepare(
          `INSERT INTO sync_bindings (
             local_user_id, server_origin, server_user_id, server_account_label,
             device_id, last_seq, state, binding_epoch, last_sync_at, last_error,
             created_at, updated_at
           ) VALUES (?, NULL, NULL, NULL, NULL, 0, 'unbound', 1, NULL, NULL, ?, ?)`
        ).run(id, ts, ts);
      } else {
        db.prepare(
          `UPDATE sync_bindings SET
             server_origin = NULL, server_user_id = NULL, server_account_label = NULL,
             device_id = NULL, last_seq = 0, state = 'unbound',
             binding_epoch = binding_epoch + 1, last_sync_at = NULL, last_error = NULL,
             updated_at = ?
           WHERE local_user_id = ?`
        ).run(ts, id);
      }
      deleteSecret(id);
      return getBinding(id);
    });
  }

  function saveSecret(localUserId, secretObject, cipher) {
    assertCipherAvailable(cipher);
    const id = String(localUserId);
    const plaintext = JSON.stringify(secretObject);
    if (plaintext === undefined) {
      throw makeError('INVALID_SECRET', '同步凭据无法序列化');
    }
    const encrypted = cipher.encryptString(plaintext);
    const ciphertext = Buffer.isBuffer(encrypted) ? encrypted : Buffer.from(encrypted);
    const ts = nowIso();
    db.prepare(
      `INSERT INTO sync_secrets (local_user_id, ciphertext, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(local_user_id) DO UPDATE SET
         ciphertext = excluded.ciphertext,
         updated_at = excluded.updated_at`
    ).run(id, ciphertext, ts);
  }

  function loadSecret(localUserId, cipher) {
    const id = String(localUserId);
    const row = db
      .prepare('SELECT ciphertext FROM sync_secrets WHERE local_user_id = ?')
      .get(id);
    if (!row) return null;
    // Do not wipe stored credentials when OS encryption is temporarily unavailable.
    assertCipherAvailable(cipher);
    try {
      const buf = Buffer.isBuffer(row.ciphertext) ? row.ciphertext : Buffer.from(row.ciphertext);
      const plaintext = cipher.decryptString(buf);
      return JSON.parse(plaintext);
    } catch {
      deleteSecret(id);
      return null;
    }
  }

  function getServerUrl() {
    const row = db
      .prepare('SELECT value FROM sync_meta WHERE key = ?')
      .get(SYNC_SERVER_URL_KEY);
    return row && row.value ? row.value : DEFAULT_SERVER_URL;
  }

  function setServerUrl(url) {
    const normalized = validateServerUrl(url);
    db.prepare('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)').run(
      SYNC_SERVER_URL_KEY,
      normalized
    );
    return normalized;
  }

  function getSetting(ownerId, key, { includeDeleted = false } = {}) {
    const owner = String(ownerId);
    const k = String(key ?? '').trim();
    if (!k) return null;
    const sql = includeDeleted
      ? 'SELECT * FROM local_user_settings WHERE owner_id = ? AND key = ?'
      : 'SELECT * FROM local_user_settings WHERE owner_id = ? AND key = ? AND deleted_at IS NULL';
    return parseSettingRow(db.prepare(sql).get(owner, k));
  }

  function listSettings(ownerId, { includeDeleted = false } = {}) {
    const owner = String(ownerId);
    const sql = includeDeleted
      ? 'SELECT * FROM local_user_settings WHERE owner_id = ? ORDER BY key ASC'
      : 'SELECT * FROM local_user_settings WHERE owner_id = ? AND deleted_at IS NULL ORDER BY key ASC';
    return db.prepare(sql).all(owner).map(parseSettingRow);
  }

  function setSetting(ownerId, key, value) {
    const owner = String(ownerId);
    const k = String(key ?? '').trim();
    if (!k) throw makeError('INVALID_SETTING_KEY', '设置键不能为空');
    const valueJson = JSON.stringify(value);
    if (valueJson === undefined) {
      throw makeError('INVALID_SETTING_VALUE', '设置值无法序列化为 JSON');
    }
    const ts = nowIso();
    const existing = db
      .prepare('SELECT * FROM local_user_settings WHERE owner_id = ? AND key = ?')
      .get(owner, k);

    if (!existing) {
      db.prepare(
        `INSERT INTO local_user_settings (
           owner_id, key, value_json, version, base_version, server_seq,
           dirty, dirty_fields, local_rev, deleted_at, created_at, updated_at
         ) VALUES (?, ?, ?, 1, NULL, NULL, 1, ?, 1, NULL, ?, ?)`
      ).run(owner, k, valueJson, ALL_SETTING_DIRTY_FIELDS_JSON, ts, ts);
    } else {
      const base = Number(existing.dirty ?? 0) === 0 ? '[]' : existing.dirty_fields;
      const dirtyFields = mergeDirtyFields(base, SETTING_SYNC_FIELDS);
      db.prepare(
        `UPDATE local_user_settings SET
           value_json = ?, version = version + 1, dirty = 1, dirty_fields = ?,
           local_rev = local_rev + 1, deleted_at = NULL, updated_at = ?
         WHERE owner_id = ? AND key = ?`
      ).run(valueJson, dirtyFields, ts, owner, k);
    }
    return getSetting(owner, k, { includeDeleted: true });
  }

  function deleteSetting(ownerId, key) {
    const owner = String(ownerId);
    const k = String(key ?? '').trim();
    if (!k) return { deleted: false };
    const existing = db
      .prepare('SELECT * FROM local_user_settings WHERE owner_id = ? AND key = ? AND deleted_at IS NULL')
      .get(owner, k);
    if (!existing) return { deleted: false };
    const ts = nowIso();
    db.prepare(
      `UPDATE local_user_settings SET
         deleted_at = ?, updated_at = ?, version = version + 1,
         dirty = 1, local_rev = local_rev + 1
       WHERE owner_id = ? AND key = ?`
    ).run(ts, ts, owner, k);
    return { deleted: true };
  }

  function countsForOwner(ownerId) {
    const owner = ownerId === null || ownerId === undefined ? null : String(ownerId);
    const count = (sql, ...args) => Number(db.prepare(sql).get(...args).c);

    const patients = count(
      'SELECT COUNT(*) AS c FROM patients WHERE owner_id IS ? AND deleted_at IS NULL',
      owner
    );
    const charts = count(
      'SELECT COUNT(*) AS c FROM charts WHERE owner_id IS ? AND deleted_at IS NULL',
      owner
    );
    const dirtyPatients = count(
      'SELECT COUNT(*) AS c FROM patients WHERE owner_id IS ? AND dirty = 1',
      owner
    );
    const dirtyCharts = count(
      'SELECT COUNT(*) AS c FROM charts WHERE owner_id IS ? AND dirty = 1',
      owner
    );
    // Conflict copies are non-active: not counted, never pushed.
    const mergedViews = tableExists(db, 'merged_views')
      ? count(
          `SELECT COUNT(*) AS c FROM merged_views
           WHERE owner_id IS ? AND deleted_at IS NULL AND conflict_of_id IS NULL`,
          owner
        )
      : 0;
    const dirtyMergedViews = tableExists(db, 'merged_views')
      ? count(
          `SELECT COUNT(*) AS c FROM merged_views
           WHERE owner_id IS ? AND dirty = 1 AND conflict_of_id IS NULL`,
          owner
        )
      : 0;

    let settings = 0;
    let dirtySettings = 0;
    let pendingOutbox = 0;
    let unreadConflicts = 0;

    if (owner !== null) {
      settings = count(
        'SELECT COUNT(*) AS c FROM local_user_settings WHERE owner_id = ? AND deleted_at IS NULL',
        owner
      );
      dirtySettings = count(
        'SELECT COUNT(*) AS c FROM local_user_settings WHERE owner_id = ? AND dirty = 1',
        owner
      );
      const placeholders = PENDING_OUTBOX_STATUSES.map(() => '?').join(', ');
      pendingOutbox = count(
        `SELECT COUNT(*) AS c FROM sync_outbox WHERE owner_id = ? AND status IN (${placeholders})`,
        owner,
        ...PENDING_OUTBOX_STATUSES
      );
      unreadConflicts = count(
        'SELECT COUNT(*) AS c FROM sync_conflicts WHERE owner_id = ? AND read_at IS NULL',
        owner
      );
    }

    return {
      patients,
      charts,
      mergedViews,
      settings,
      dirtyPatients,
      dirtyCharts,
      dirtyMergedViews,
      dirtySettings,
      dirtyTotal: dirtyPatients + dirtyCharts + dirtyMergedViews + dirtySettings,
      pendingOutbox,
      unreadConflicts,
    };
  }

  function clearOwnerSyncData(ownerId) {
    const owner = String(ownerId);
    for (const table of [
      'sync_bindings',
      'sync_secrets',
      'sync_outbox',
      'sync_conflicts',
      'local_user_settings',
    ]) {
      const col = table === 'sync_bindings' || table === 'sync_secrets' ? 'local_user_id' : 'owner_id';
      db.prepare(`DELETE FROM ${table} WHERE ${col} = ?`).run(owner);
    }
  }

  return {
    DEFAULT_SERVER_URL,
    getBinding,
    isBound,
    upsertBinding,
    markUnbound,
    saveSecret,
    loadSecret,
    deleteSecret,
    getServerUrl,
    setServerUrl,
    getSetting,
    listSettings,
    setSetting,
    deleteSetting,
    countsForOwner,
    clearOwnerSyncData,
  };
}
