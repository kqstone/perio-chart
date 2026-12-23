// Desktop local store: Electron main process talks to SQLite directly
// (node:sqlite). Business methods mirror the FastAPI shapes so the shared
// frontend cannot tell the transports apart. Local multi-user accounts
// gate the app (see auth.mjs); the IPC layer enforces the login, these
// store methods stay callable for tests/migrations. Every business row
// is scoped to the logged-in user via owner_id (the user id as text);
// with no session (tests / pre-first-user legacy data) the scope is the
// ownerless NULL bucket, which the first created user claims.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { currentVersion, LATEST_VERSION, runMigrations } from './migrations.mjs';
import { createDesktopAuth } from './auth.mjs';
import { AUDIT_CAP, MAX_CHANGES, diffChartStates, diffPatient, summarize } from './audit.mjs';
import {
  ALL_CHART_DIRTY_FIELDS_JSON,
  ALL_PATIENT_DIRTY_FIELDS_JSON,
  mergeDirtyFields,
} from '../sync/fields.mjs';
import { createSyncStore } from '../sync/store.mjs';

const SMOKING_VALUES = new Set(['', 'none', 'light', 'heavy']);
const SYSTEMIC_VALUES = new Set(['', 'none', 'present']);
const PERIO_ITEMS = ['pd', 'gm', 'bop', 'pi', 'mob', 'furc'];

function parseVisibleItems(json) {
  if (!json) return null;
  try {
    const items = JSON.parse(json);
    if (!Array.isArray(items)) return null;
    const normalized = PERIO_ITEMS.filter((item) => items.includes(item));
    return normalized.length ? normalized : null;
  } catch {
    return null;
  }
}

function normalizeVisibleItemsPayload(payload, fallbackJson) {
  if (!('visible_items' in payload)) return fallbackJson ?? null;
  if (payload.visible_items == null) return null;
  if (!Array.isArray(payload.visible_items)) throw new Error('录入项目不合法');
  const normalized = PERIO_ITEMS.filter((item) => payload.visible_items.includes(item));
  if (!normalized.length || normalized.length !== payload.visible_items.length) {
    throw new Error('录入项目不合法');
  }
  return JSON.stringify(normalized);
}

function nowIso() {
  return new Date().toISOString();
}

function escapeLike(q) {
  return q.replace(/[\\%_]/g, '\\$&');
}

function changedPatientFields(row, next) {
  const changed = [];
  if (next.record_no !== row.record_no) changed.push('record_no');
  if (next.name !== row.name) changed.push('name');
  if (next.gender !== row.gender) changed.push('gender');
  if (next.birth_date !== row.birth_date) changed.push('birth_date');
  if (next.phone !== (row.phone || '')) changed.push('phone');
  if (next.id_card !== (row.id_card || '')) changed.push('id_card');
  return changed;
}

function changedChartFields(row, next) {
  const changed = [];
  if (next.patient_id !== row.patient_id) changed.push('patient_id');
  if (next.chart_date !== row.chart_date) changed.push('chart_date');
  if (next.data_json !== row.data_json) changed.push('data');
  const oldBone = row.bone_loss_percent == null ? null : Number(row.bone_loss_percent);
  const newBone = next.bone_loss_percent == null ? null : Number(next.bone_loss_percent);
  if (oldBone !== newBone) changed.push('bone_loss_percent');
  if ((next.smoking ?? '') !== (row.smoking ?? '')) changed.push('smoking');
  if ((next.systemic ?? '') !== (row.systemic ?? '')) changed.push('systemic');
  if ((next.visible_items_json ?? null) !== (row.visible_items_json ?? null)) {
    changed.push('visible_items');
  }
  return changed;
}

function computeNextDirty(row, changed) {
  if (!changed.length) {
    return {
      dirty: Number(row.dirty ?? 0),
      dirty_fields: row.dirty_fields ?? null,
      local_rev: Number(row.local_rev ?? 0),
    };
  }
  const base = Number(row.dirty ?? 0) === 0 ? '[]' : row.dirty_fields;
  return {
    dirty: 1,
    dirty_fields: mergeDirtyFields(base, changed),
    local_rev: Number(row.local_rev ?? 0) + 1,
  };
}

export function openStore({ dataDir, legacyPaths = [], loginDelayMs } = {}) {
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(dataDir, 'perio-v2.sqlite');
  const isNew = !existsSync(dbPath);
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');

  // Back up before a schema upgrade so a failed migration is recoverable.
  const version = currentVersion(db);
  if (!isNew && version < LATEST_VERSION) {
    try {
      db.exec(`VACUUM INTO '${join(dataDir, `perio-v2.v${version}.bak`).replace(/'/g, "''")}'`);
    } catch {
      copyFileSync(dbPath, join(dataDir, `perio-v2.v${version}.bak`));
    }
  }
  runMigrations(db);

  const store = createStore(db, { dbPath, loginDelayMs });
  // Legacy import is retried on every startup until it succeeds, not only
  // when perio-v2.sqlite is first created: an empty new database may have
  // been created by a build that never saw the old directory (the
  // monorepo rename moved userData from Roaming/perio-chart-desktop to
  // Roaming/@kqstone/perio-chart-desktop), and a failed import must not
  // strand the old data forever. The retry is bounded inside
  // importLegacyIfPresent: it only runs while the new database has no
  // patients at all and no successful-import marker exists, so existing
  // data is never duplicated or merged into.
  const candidates = [join(dataDir, 'perio.db'), ...legacyPaths];
  store.legacyImportResult = { imported: 0 };
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    store.legacyImportResult = store.importLegacyIfPresent(candidate);
    break;
  }
  return store;
}

export function createStore(db, { dbPath = '', loginDelayMs } = {}) {
  const sync = createSyncStore(db);
  const auth = createDesktopAuth(db, {
    getDbPath: () => dbPath,
    loginDelayMs,
    isSyncBound: (userId) => sync.isBound(userId),
  });

  // Current data scope: logged-in user's id as text, or null for the
  // ownerless bucket. `owner_id IS ?` matches both (SQLite IS is
  // equality for non-null, IS NULL for null).
  function ownerId() {
    const user = auth.currentUser();
    return user ? String(user.id) : null;
  }

  function patientRow(id) {
    return db
      .prepare('SELECT * FROM patients WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL')
      .get(id, ownerId());
  }

  function chartRow(id) {
    return db
      .prepare('SELECT * FROM charts WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL')
      .get(id, ownerId());
  }

  function chartSummary(row) {
    return {
      id: row.id,
      patient_id: row.patient_id,
      chart_date: row.chart_date,
      bone_loss_percent: row.bone_loss_percent == null ? null : Number(row.bone_loss_percent),
      smoking: row.smoking,
      systemic: row.systemic,
      visible_items: parseVisibleItems(row.visible_items_json),
      conflict_of_id: row.conflict_of_id ?? null,
      version: Number(row.version ?? 1),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  function patientDetail(row) {
    const charts = db
      .prepare(
        `SELECT * FROM charts WHERE patient_id = ? AND deleted_at IS NULL
         ORDER BY chart_date DESC, created_at DESC`
      )
      .all(row.id);
    return {
      id: row.id,
      record_no: row.record_no,
      name: row.name,
      gender: row.gender,
      birth_date: row.birth_date,
      phone: row.phone || '',
      id_card: row.id_card || '',
      version: Number(row.version ?? 1),
      created_at: row.created_at,
      updated_at: row.updated_at,
      charts: charts.map(chartSummary),
    };
  }

  function chartDetail(row) {
    const patient = patientRow(row.patient_id);
    return {
      ...chartSummary(row),
      patient_name: patient ? patient.name : '',
      patient_record_no: patient ? patient.record_no : '',
      data: JSON.parse(row.data_json || '{}'),
    };
  }

  function touchPatient(id) {
    // Only refresh updated_at for list ordering; do not bump version or
    // mark patient dirty (avoids sync noise and spurious conflicts).
    db.prepare('UPDATE patients SET updated_at = ? WHERE id = ?').run(nowIso(), id);
  }

  function recordNoTaken(recordNo, excludeId = null) {
    const row = excludeId
      ? db
          .prepare(
            'SELECT COUNT(*) AS c FROM patients WHERE record_no = ? AND owner_id IS ? AND deleted_at IS NULL AND id != ?'
          )
          .get(recordNo, ownerId(), excludeId)
      : db
          .prepare(
            'SELECT COUNT(*) AS c FROM patients WHERE record_no = ? AND owner_id IS ? AND deleted_at IS NULL'
          )
          .get(recordNo, ownerId());
    return Number(row.c) > 0;
  }

  function normalizePra(payload, fallback) {
    let bone = fallback.bone_loss_percent ?? null;
    if ('bone_loss_percent' in payload) {
      if (payload.bone_loss_percent == null || payload.bone_loss_percent === '') bone = null;
      else {
        bone = Number(payload.bone_loss_percent);
        if (!Number.isFinite(bone) || bone < 0 || bone > 100) {
          throw new Error('最大骨吸收百分比须在 0–100 之间');
        }
      }
    }
    const smoking = payload.smoking === undefined ? fallback.smoking ?? '' : String(payload.smoking);
    if (!SMOKING_VALUES.has(smoking)) throw new Error('吸烟状态不合法');
    const systemic =
      payload.systemic === undefined ? fallback.systemic ?? '' : String(payload.systemic);
    if (!SYSTEMIC_VALUES.has(systemic)) throw new Error('全身因素不合法');
    return { bone_loss_percent: bone, smoking, systemic };
  }

  // --- local audit (best-effort: failures never break business writes) ---
  function chartState(row) {
    return {
      chart_date: row.chart_date,
      data: JSON.parse(row.data_json || '{}'),
      bone_loss_percent: row.bone_loss_percent == null ? null : Number(row.bone_loss_percent),
      smoking: row.smoking || '',
      systemic: row.systemic || '',
      visible_items: parseVisibleItems(row.visible_items_json),
    };
  }

  function patientState(row) {
    return { name: row.name, record_no: row.record_no, gender: row.gender, birth_date: row.birth_date, phone: row.phone || '', id_card: row.id_card || '' };
  }

  function auditSafe(fn) {
    try {
      fn();
    } catch (err) {
      console.error('local audit write failed', err);
    }
  }

  function recordEvent({ patientId = null, chartId = null, entityType, entityId = null,
    action, summary, changes = [], metadata = {}, baseVersion = null,
    newVersion = null, snapshotId = null }) {
    const truncated = changes.length > MAX_CHANGES;
    db.prepare(
      `INSERT INTO local_audit_events (id, occurred_at, actor_name, owner_id, patient_id, chart_id,
         entity_type, entity_id, action, summary, changes_json, metadata_json,
         base_version, new_version, snapshot_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      randomUUID(), nowIso(), auth.currentUser()?.username ?? 'local', ownerId(),
      patientId, chartId, entityType, entityId, action,
      summary ?? summarize(action, changes),
      JSON.stringify(changes.slice(0, MAX_CHANGES)),
      JSON.stringify(truncated ? { ...metadata, truncated: true } : metadata),
      baseVersion, newVersion, snapshotId
    );
    // Cap per owner: keep the newest AUDIT_CAP events/snapshots each.
    db.prepare(
      `DELETE FROM local_audit_events WHERE owner_id IS ? AND id IN
         (SELECT id FROM local_audit_events WHERE owner_id IS ?
          ORDER BY occurred_at DESC, rowid DESC LIMIT -1 OFFSET ?)`
    ).run(ownerId(), ownerId(), AUDIT_CAP);
  }

  function saveSnapshot(row, reason, state = null) {
    const id = randomUUID();
    db.prepare(
      `INSERT INTO local_chart_snapshots (id, owner_id, patient_id, chart_id, version, reason, state_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, ownerId(), row.patient_id, row.id, Number(row.version ?? 1), reason,
      JSON.stringify(state ?? chartState(row)), nowIso());
    db.prepare(
      `DELETE FROM local_chart_snapshots WHERE owner_id IS ? AND id IN
         (SELECT id FROM local_chart_snapshots WHERE owner_id IS ?
          ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)`
    ).run(ownerId(), ownerId(), AUDIT_CAP);
    return id;
  }

  function bufferChartEdit(row, before, after, baseVersion, source) {
    const existing = db.prepare(
      'SELECT chart_id FROM local_edit_audit_buffer WHERE chart_id = ?'
    ).get(row.id);
    const ts = nowIso();
    if (!existing) {
      db.prepare(
        `INSERT INTO local_edit_audit_buffer (chart_id, owner_id, patient_id, base_version,
           base_state_json, latest_state_json, latest_version, source, first_saved_at, last_saved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(row.id, ownerId(), row.patient_id, baseVersion, JSON.stringify(before),
        JSON.stringify(after), Number(row.version ?? 1), source || '', ts, ts);
    } else {
      db.prepare(
        `UPDATE local_edit_audit_buffer SET latest_state_json = ?, latest_version = ?,
           source = CASE WHEN ? != '' THEN ? ELSE source END, last_saved_at = ?
         WHERE chart_id = ?`
      ).run(JSON.stringify(after), Number(row.version ?? 1), source || '', source || '', ts, row.id);
    }
  }

  function flushBuffer(chartId) {
    const buf = db.prepare(
      'SELECT * FROM local_edit_audit_buffer WHERE chart_id = ?'
    ).get(chartId);
    if (!buf) return;
    const changes = diffChartStates(
      JSON.parse(buf.base_state_json || '{}'),
      JSON.parse(buf.latest_state_json || '{}')
    );
    if (changes.length) {
      recordEvent({
        patientId: buf.patient_id, chartId, entityType: 'chart', entityId: chartId,
        action: 'chart.update', changes,
        metadata: buf.source ? { source: buf.source } : {},
        baseVersion: buf.base_version, newVersion: buf.latest_version,
      });
    }
    db.prepare('DELETE FROM local_edit_audit_buffer WHERE chart_id = ?').run(chartId);
  }

  function flushPatientBuffers(patientId) {
    const rows = db.prepare(
      'SELECT chart_id FROM local_edit_audit_buffer WHERE patient_id = ?'
    ).all(patientId);
    for (const r of rows) flushBuffer(r.chart_id);
  }

  function auditItems(where, id, limit) {
    const rows = db.prepare(
      `SELECT * FROM local_audit_events WHERE ${where} = ? AND owner_id IS ?
       ORDER BY occurred_at DESC, rowid DESC LIMIT ?`
    ).all(id, ownerId(), Math.max(1, Math.min(500, Number(limit) || 100)));
    return {
      items: rows.map((r) => ({
        id: r.id,
        occurred_at: r.occurred_at,
        actor_name: r.actor_name,
        actor_role: 'local',
        patient_id: r.patient_id,
        chart_id: r.chart_id,
        entity_type: r.entity_type,
        action: r.action,
        summary: r.summary,
        changes: JSON.parse(r.changes_json || '[]'),
        metadata: JSON.parse(r.metadata_json || '{}'),
        base_version: r.base_version,
        new_version: r.new_version,
        snapshot_id: r.snapshot_id,
      })),
    };
  }

  return {
    db,
    dbPath,
    auth,
    sync,
    currentOwnerId: ownerId,

    configGet() {
      // Desktop is always local-auth: startup picks/creates a local
      // user; creating more users stays open from the user list.
      return {
        authMode: 'local',
        allowRegister: true,
        requireApproval: false,
        desktop: true,
        hasUser: auth.hasUser(),
        dbPath,
        legacyImport: this.legacyImportResult ?? null,
      };
    },

    authStatus: () => auth.status(),

    authCreateUser(username, password) {
      const result = auth.createUser(username, password);
      if (result.isFirst) {
        // First user ever: claim the ownerless legacy data (zero-login
        // era / pre-multi-user) so nothing is stranded.
        const owner = String(result.user.id);
        for (const table of [
          'patients', 'charts', 'local_audit_events',
          'local_chart_snapshots', 'local_edit_audit_buffer',
        ]) {
          db.prepare(`UPDATE ${table} SET owner_id = ? WHERE owner_id IS NULL`).run(owner);
        }
      }
      return result;
    },

    authRegister(username, password) {
      return this.authCreateUser(username, password);
    },
    authLogin: (idOrUsername, password) => auth.login(idOrUsername, password),
    authLogout: () => auth.logout(),
    authChangePassword: (current, next) => auth.changePassword(current, next),

    /** Delete the current user and soft-delete all their data. The
     *  last remaining user cannot be deleted. Password (if set) must
     *  be re-entered. */
    async authDeleteUser(password) {
      const session = auth.requireAuth();
      if (auth.userCount() <= 1) throw new Error('不能删除最后一个用户');
      await auth.verifyCurrent(password);
      const owner = String(session.id);
      const ts = nowIso();
      db.exec('BEGIN');
      try {
        db.prepare(
          `UPDATE charts SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
             local_rev = local_rev + 1
           WHERE owner_id = ? AND deleted_at IS NULL`
        ).run(ts, ts, owner);
        db.prepare(
          `UPDATE patients SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
             local_rev = local_rev + 1
           WHERE owner_id = ? AND deleted_at IS NULL`
        ).run(ts, ts, owner);
        db.prepare('DELETE FROM local_edit_audit_buffer WHERE owner_id = ?').run(owner);
        sync.clearOwnerSyncData(owner);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return auth.removeCurrentUser();
    },

    patientsList(q = '', limit = 20, offset = 0) {
      const query = String(q || '').trim();
      const like = `%${escapeLike(query)}%`;
      const search = query
        ? "AND (p.name LIKE ? ESCAPE '\\' OR p.record_no LIKE ? ESCAPE '\\')"
        : '';
      const params = query ? [like, like] : [];
      const total = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM patients p
             WHERE p.owner_id IS ? AND p.deleted_at IS NULL ${search}`
          )
          .get(ownerId(), ...params).c
      );
      const pageLimit = Math.max(1, Math.min(100, Number(limit) || 20));
      const pageOffset = Math.max(0, Number(offset) || 0);
      const rows = db
        .prepare(
          `SELECT p.*, COUNT(c.id) AS chart_count, MAX(c.chart_date) AS last_chart_date
           FROM patients p
           LEFT JOIN charts c ON c.patient_id = p.id AND c.deleted_at IS NULL
           WHERE p.owner_id IS ? AND p.deleted_at IS NULL ${search}
           GROUP BY p.id
           ORDER BY COALESCE(MAX(c.updated_at), p.updated_at) DESC, p.created_at DESC
           LIMIT ? OFFSET ?`
        )
        .all(ownerId(), ...params, pageLimit, pageOffset);
      const items = rows.map((row) => ({
        id: row.id,
        record_no: row.record_no,
        name: row.name,
        gender: row.gender,
        birth_date: row.birth_date,
        phone: row.phone || '',
      id_card: row.id_card || '',
        version: Number(row.version ?? 1),
        created_at: row.created_at,
        updated_at: row.updated_at,
        chart_count: Number(row.chart_count),
        last_chart_date: row.last_chart_date ?? null,
      }));
      return { items, total, hasMore: pageOffset + items.length < total };
    },

    patientsGet(id) {
      const row = patientRow(id);
      if (!row) throw new Error('未找到');
      return patientDetail(row);
    },

    patientsCreate(payload) {
      const name = String(payload.name || '').trim();
      if (!name) throw new Error('患者姓名不能为空');
      let recordNo = String(payload.record_no || '').trim();
      if (!recordNo) {
        let seq =
          Number(db.prepare('SELECT COUNT(*) AS c FROM patients').get().c) + 1;
        const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        recordNo = `P${datePart}-${String(seq).padStart(3, '0')}`;
        while (recordNoTaken(recordNo)) {
          seq += 1;
          recordNo = `P${datePart}-${String(seq).padStart(3, '0')}`;
        }
      } else if (recordNoTaken(recordNo)) {
        throw new Error(`病历号 "${recordNo}" 已存在`);
      }
      const id = randomUUID();
      const ts = nowIso();
      db.prepare(
        `INSERT INTO patients (id, owner_id, record_no, name, gender, birth_date, phone, id_card,
           dirty, dirty_fields, local_rev, base_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, NULL, ?, ?)`
      ).run(
        id,
        ownerId(),
        recordNo,
        name,
        payload.gender || '',
        payload.birth_date || '',
        String(payload.phone || '').trim(),
        String(payload.id_card || '').trim().toUpperCase(),
        ALL_PATIENT_DIRTY_FIELDS_JSON,
        ts,
        ts
      );
      auditSafe(() => recordEvent({
        patientId: id, entityType: 'patient', entityId: id, action: 'patient.create',
        summary: summarize('patient.create', [], recordNo),
      }));
      return patientDetail(patientRow(id));
    },

    patientsUpdate(id, payload) {
      const row = patientRow(id);
      if (!row) throw new Error('未找到');
      const before = patientState(row);
      const name = payload.name !== undefined ? String(payload.name).trim() : row.name;
      if (!name) throw new Error('患者姓名不能为空');
      const recordNo =
        payload.record_no !== undefined ? String(payload.record_no).trim() : row.record_no;
      if (!recordNo) throw new Error('病历号不能为空');
      if (recordNo !== row.record_no && recordNoTaken(recordNo, id)) {
        throw new Error(`病历号 "${recordNo}" 已存在`);
      }
      const next = {
        record_no: recordNo,
        name,
        gender: payload.gender !== undefined ? payload.gender : row.gender,
        birth_date: payload.birth_date !== undefined ? payload.birth_date : row.birth_date,
        phone: payload.phone !== undefined ? String(payload.phone).trim() : row.phone || '',
        id_card:
          payload.id_card !== undefined
            ? String(payload.id_card).trim().toUpperCase()
            : row.id_card || '',
      };
      const syncState = computeNextDirty(row, changedPatientFields(row, next));
      db.prepare(
        `UPDATE patients SET record_no = ?, name = ?, gender = ?, birth_date = ?, phone = ?, id_card = ?,
           updated_at = ?, version = version + 1, dirty = ?, dirty_fields = ?, local_rev = ? WHERE id = ?`
      ).run(
        next.record_no,
        next.name,
        next.gender,
        next.birth_date,
        next.phone,
        next.id_card,
        nowIso(),
        syncState.dirty,
        syncState.dirty_fields,
        syncState.local_rev,
        id
      );
      auditSafe(() => {
        const changes = diffPatient(before, patientState(patientRow(id)));
        if (changes.length) {
          recordEvent({
            patientId: id, entityType: 'patient', entityId: id, action: 'patient.update',
            changes, summary: summarize('patient.update', changes, recordNo),
          });
        }
      });
      return patientDetail(patientRow(id));
    },

    patientsDelete(id) {
      const row = patientRow(id);
      if (!row) throw new Error('未找到');
      auditSafe(() => {
        flushPatientBuffers(id);
        const charts = db.prepare(
          'SELECT * FROM charts WHERE patient_id = ? AND deleted_at IS NULL'
        ).all(id);
        for (const c of charts) saveSnapshot(c, 'pre_delete');
      });
      const ts = nowIso();
      db.prepare(
        `UPDATE patients SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
           local_rev = local_rev + 1 WHERE id = ?`
      ).run(ts, ts, id);
      db.prepare(
        `UPDATE charts SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
           local_rev = local_rev + 1
         WHERE patient_id = ? AND deleted_at IS NULL`
      ).run(ts, ts, id);
      auditSafe(() => recordEvent({
        patientId: id, entityType: 'patient', entityId: id, action: 'patient.delete',
        summary: summarize('patient.delete', [], row.record_no),
      }));
      return { deleted: true };
    },


    patientsBatchExport(patientIds) {
      const ids = [...new Set(patientIds || [])];
      if (!ids.length) throw new Error('未选择患者');
      const patients = ids.map((id) => {
        const row = patientRow(id);
        if (!row) throw new Error('部分患者不存在');
        const charts = db.prepare(
          `SELECT * FROM charts WHERE patient_id = ? AND deleted_at IS NULL
           ORDER BY chart_date ASC, created_at ASC`
        ).all(id);
        auditSafe(() => recordEvent({
          patientId: id, entityType: 'patient', entityId: id, action: 'patient.export',
          summary: `患者 ${row.record_no} 批量导出（含 ${charts.length} 张检查表）`,
          metadata: { chart_count: charts.length, batch_size: ids.length },
        }));
        return {
          record_no: row.record_no, name: row.name, gender: row.gender,
          birth_date: row.birth_date, phone: row.phone || '', id_card: row.id_card || '',
          charts: charts.map((c) => ({
            chart_date: c.chart_date, data: JSON.parse(c.data_json || '{}'),
            bone_loss_percent: c.bone_loss_percent == null ? null : Number(c.bone_loss_percent),
            smoking: c.smoking || '', systemic: c.systemic || '',
            visible_items: parseVisibleItems(c.visible_items_json),
          })),
        };
      });
      return {
        format: 'perio-chart-patient-export', schema_version: 1,
        exported_at: nowIso(), patients,
      };
    },

    patientsBatchImport(payload) {
      const pkg = payload?.package;
      const strategy = payload?.conflict_strategy || 'skip';
      if (!pkg || pkg.format !== 'perio-chart-patient-export' || pkg.schema_version !== 1
          || !Array.isArray(pkg.patients) || !pkg.patients.length) {
        throw new Error('导入文件格式不正确');
      }
      if (!['skip', 'overwrite', 'rename'].includes(strategy)) throw new Error('冲突处理方式不合法');
      const result = { imported: 0, overwritten: 0, renamed: 0, skipped: 0, charts: 0, details: [] };
      db.exec('BEGIN');
      try {
        for (const item of pkg.patients) {
          const originalRecordNo = String(item.record_no || '').trim();
          const name = String(item.name || '').trim();
          if (!originalRecordNo || !name) throw new Error('导入患者缺少姓名或病历号');
          let recordNo = originalRecordNo;
          let row = db.prepare(
            'SELECT * FROM patients WHERE record_no = ? AND owner_id IS ? AND deleted_at IS NULL'
          ).get(recordNo, ownerId());
          let status = 'imported';
          if (row) {
            if (strategy === 'skip') {
              result.skipped += 1;
              result.details.push({ record_no: recordNo, status: 'skipped', message: '病历号已存在，已跳过' });
              continue;
            }
            if (strategy === 'rename') {
              const base = recordNo.slice(0, 58);
              recordNo = `${base}-导入`;
              let seq = 2;
              while (recordNoTaken(recordNo)) { recordNo = `${base}-导入${seq}`; seq += 1; }
              row = null;
              status = 'renamed';
            } else {
              status = 'overwritten';
              auditSafe(() => {
                flushPatientBuffers(row.id);
                const old = db.prepare(
                  'SELECT * FROM charts WHERE patient_id = ? AND deleted_at IS NULL'
                ).all(row.id);
                for (const c of old) saveSnapshot(c, 'pre_overwrite');
              });
              const ts = nowIso();
              db.prepare(
                `UPDATE charts SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
                   local_rev = local_rev + 1
                 WHERE patient_id = ? AND deleted_at IS NULL`
              ).run(ts, ts, row.id);
            }
          }
          const patientId = row ? row.id : randomUUID();
          const ts = nowIso();
          if (row) {
            const next = {
              record_no: row.record_no,
              name,
              gender: item.gender || '',
              birth_date: item.birth_date || '',
              phone: String(item.phone || '').trim(),
              id_card: String(item.id_card || '').trim().toUpperCase(),
            };
            const syncState = computeNextDirty(row, changedPatientFields(row, next));
            db.prepare(
              `UPDATE patients SET name = ?, gender = ?, birth_date = ?, phone = ?, id_card = ?, updated_at = ?,
                 version = version + 1, dirty = ?, dirty_fields = ?, local_rev = ? WHERE id = ?`
            ).run(
              next.name,
              next.gender,
              next.birth_date,
              next.phone,
              next.id_card,
              ts,
              syncState.dirty,
              syncState.dirty_fields,
              syncState.local_rev,
              patientId
            );
          } else {
            db.prepare(
              `INSERT INTO patients (id, owner_id, record_no, name, gender, birth_date, phone, id_card,
                 dirty, dirty_fields, local_rev, base_version, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, NULL, ?, ?)`
            ).run(
              patientId,
              ownerId(),
              recordNo,
              name,
              item.gender || '',
              item.birth_date || '',
              String(item.phone || '').trim(),
              String(item.id_card || '').trim().toUpperCase(),
              ALL_PATIENT_DIRTY_FIELDS_JSON,
              ts,
              ts
            );
          }
          const charts = Array.isArray(item.charts) ? item.charts : [];
          for (const c of charts) {
            const pra = normalizePra(c, {});
            db.prepare(
              `INSERT INTO charts (id, owner_id, patient_id, chart_date, data_json, bone_loss_percent,
                 smoking, systemic, visible_items_json, dirty, dirty_fields, local_rev, base_version,
                 created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, NULL, ?, ?)`
            ).run(randomUUID(), ownerId(), patientId, c.chart_date || ts.slice(0, 10),
              JSON.stringify(c.data || {}), pra.bone_loss_percent, pra.smoking,
              pra.systemic, normalizeVisibleItemsPayload(c, null), ALL_CHART_DIRTY_FIELDS_JSON, ts, ts);
          }
          result[status] += 1;
          result.charts += charts.length;
          result.details.push({ record_no: originalRecordNo, status, saved_record_no: recordNo, charts: charts.length });
          auditSafe(() => recordEvent({
            patientId, entityType: 'patient', entityId: patientId, action: 'patient.import',
            summary: `患者 ${recordNo} 批量导入（${status}，${charts.length} 张检查表）`,
            metadata: { status, chart_count: charts.length, conflict_strategy: strategy },
          }));
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return result;
    },

    patientsBatchDelete(patientIds) {
      const ids = [...new Set(patientIds || [])];
      if (!ids.length) throw new Error('未选择患者');
      const rows = ids.map((id) => {
        const row = patientRow(id);
        if (!row) throw new Error('部分患者不存在');
        return row;
      });
      let chartTotal = 0;
      db.exec('BEGIN');
      try {
        for (const row of rows) {
          const charts = db.prepare(
            'SELECT * FROM charts WHERE patient_id = ? AND deleted_at IS NULL'
          ).all(row.id);
          chartTotal += charts.length;
          auditSafe(() => {
            flushPatientBuffers(row.id);
            for (const c of charts) saveSnapshot(c, 'pre_delete');
          });
          const ts = nowIso();
          db.prepare(
            `UPDATE patients SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
               local_rev = local_rev + 1 WHERE id = ?`
          ).run(ts, ts, row.id);
          db.prepare(
            `UPDATE charts SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
               local_rev = local_rev + 1
             WHERE patient_id = ? AND deleted_at IS NULL`
          ).run(ts, ts, row.id);
          auditSafe(() => recordEvent({
            patientId: row.id, entityType: 'patient', entityId: row.id, action: 'patient.delete',
            summary: summarize('patient.delete', [], row.record_no),
            metadata: { chart_count: charts.length, batch_size: rows.length },
          }));
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return { deleted: rows.length, charts: chartTotal };
    },

    chartsCreate(patientId, payload) {
      const patient = patientRow(patientId);
      if (!patient) throw new Error('未找到');
      let data = payload.data || {};
      if (payload.copy_from_chart_id) {
        const source = chartRow(payload.copy_from_chart_id);
        if (source && source.patient_id === patientId) {
          data = JSON.parse(source.data_json || '{}');
        }
      }
      const latest = db
        .prepare(
          `SELECT * FROM charts WHERE patient_id = ? AND deleted_at IS NULL
           ORDER BY chart_date DESC, created_at DESC LIMIT 1`
        )
        .get(patientId);
      const pra = normalizePra(payload, latest ?? {});
      const id = randomUUID();
      const ts = nowIso();
      db.prepare(
        `INSERT INTO charts (id, owner_id, patient_id, chart_date, data_json, bone_loss_percent,
           smoking, systemic, visible_items_json, dirty, dirty_fields, local_rev, base_version,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, NULL, ?, ?)`
      ).run(
        id,
        ownerId(),
        patientId,
        payload.chart_date || new Date().toISOString().slice(0, 10),
        JSON.stringify(data),
        pra.bone_loss_percent,
        pra.smoking,
        pra.systemic,
        normalizeVisibleItemsPayload(payload, null),
        ALL_CHART_DIRTY_FIELDS_JSON,
        ts,
        ts
      );
      touchPatient(patientId);
      auditSafe(() => {
        const created = chartRow(id);
        const snapshotId = saveSnapshot(created, 'create');
        recordEvent({
          patientId, chartId: id, entityType: 'chart', entityId: id,
          action: 'chart.create',
          summary: summarize('chart.create', [], patient.record_no),
          metadata: payload.audit_source ? { source: payload.audit_source } : {},
          newVersion: Number(created.version ?? 1), snapshotId,
        });
      });
      return chartDetail(chartRow(id));
    },

    chartsGet(id) {
      const row = chartRow(id);
      if (!row) throw new Error('未找到');
      return chartDetail(row);
    },

    chartsUpdate(id, payload) {
      const row = chartRow(id);
      if (!row) throw new Error('未找到');
      if (
        payload.expected_version != null &&
        Number(payload.expected_version) !== Number(row.version ?? 1)
      ) {
        const err = new Error('检查表已被其他设备修改');
        err.code = 'VERSION_CONFLICT';
        err.version = Number(row.version ?? 1);
        throw err;
      }
      const pra = normalizePra(payload, row);
      const before = chartState(row);
      const baseVersion = Number(row.version ?? 1);
      const next = {
        patient_id: row.patient_id,
        chart_date: payload.chart_date ?? row.chart_date,
        data_json: payload.data !== undefined ? JSON.stringify(payload.data) : row.data_json,
        bone_loss_percent: pra.bone_loss_percent,
        smoking: pra.smoking,
        systemic: pra.systemic,
        visible_items_json: normalizeVisibleItemsPayload(payload, row.visible_items_json),
      };
      const syncState = computeNextDirty(row, changedChartFields(row, next));
      db.prepare(
        `UPDATE charts SET chart_date = ?, data_json = ?, bone_loss_percent = ?,
           smoking = ?, systemic = ?, visible_items_json = ?,
           updated_at = ?, version = version + 1, dirty = ?, dirty_fields = ?, local_rev = ?
         WHERE id = ?`
      ).run(
        next.chart_date,
        next.data_json,
        next.bone_loss_percent,
        next.smoking,
        next.systemic,
        next.visible_items_json,
        nowIso(),
        syncState.dirty,
        syncState.dirty_fields,
        syncState.local_rev,
        id
      );
      touchPatient(row.patient_id);
      auditSafe(() => {
        const updated = chartRow(id);
        const after = chartState(updated);
        if (payload.force_overwrite) {
          flushBuffer(id);
          const snapshotId = saveSnapshot(updated, 'pre_overwrite', before);
          const changes = diffChartStates(before, after);
          recordEvent({
            patientId: row.patient_id, chartId: id, entityType: 'chart', entityId: id,
            action: 'chart.force_overwrite', changes,
            baseVersion, newVersion: Number(updated.version ?? 1), snapshotId,
          });
        } else {
          bufferChartEdit(updated, before, after, baseVersion, payload.audit_source);
        }
      });
      return chartDetail(chartRow(id));
    },

    chartsDelete(id) {
      const row = chartRow(id);
      if (!row) throw new Error('未找到');
      let snapshotId = null;
      auditSafe(() => {
        flushBuffer(id);
        snapshotId = saveSnapshot(row, 'pre_delete');
      });
      const ts = nowIso();
      db.prepare(
        `UPDATE charts SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
           local_rev = local_rev + 1 WHERE id = ?`
      ).run(ts, ts, id);
      touchPatient(row.patient_id);
      auditSafe(() => recordEvent({
        patientId: row.patient_id, chartId: id, entityType: 'chart', entityId: id,
        action: 'chart.delete',
        summary: summarize('chart.delete', [], patientRow(row.patient_id)?.record_no || ''),
        snapshotId,
      }));
      return { deleted: true };
    },

    auditPatient(patientId, limit = 100) {
      if (!patientRow(patientId)) throw new Error('未找到');
      auditSafe(() => flushPatientBuffers(patientId));
      return auditItems('patient_id', patientId, limit);
    },

    auditChart(chartId, limit = 100) {
      if (!chartRow(chartId)) throw new Error('未找到');
      auditSafe(() => flushBuffer(chartId));
      return auditItems('chart_id', chartId, limit);
    },

    auditRecord(chartId, action) {
      const row = chartRow(chartId);
      if (!row) throw new Error('未找到');
      if (!['export.qr', 'print'].includes(action)) throw new Error('不支持的审计动作');
      auditSafe(() => {
        flushBuffer(chartId);
        recordEvent({
          patientId: row.patient_id, chartId, entityType: 'chart', entityId: chartId,
          action,
        });
      });
      return { recorded: true };
    },

    // Read-only import of the pre-refactor desktop database (perio.db,
    // integer ids), retried at startup until it succeeds. Guards: a
    // successful-import marker in sync_meta, or any existing patient row
    // (including soft-deleted), means never import again -- no duplicates,
    // no merging into data the user already entered in the new database.
    // The old file is backed up (.bak beside it) and never modified; on
    // failure the import rolls back, the reason is recorded in sync_meta
    // (legacy_import_error) and returned for the log/UI, and the next
    // startup retries. Imported rows go to the earliest local user when
    // one already exists (e.g. created in the empty new database before
    // the old directory was detected), otherwise they stay ownerless and
    // the first created user claims them.
    importLegacyIfPresent(legacyPath) {
      if (!existsSync(legacyPath)) return { imported: 0 };
      const marker = db
        .prepare("SELECT value FROM sync_meta WHERE key = 'legacy_import'")
        .get();
      if (marker) return { imported: 0, skipped: 'already-imported' };
      const existing = db.prepare('SELECT COUNT(*) AS c FROM patients').get();
      if (Number(existing.c) > 0) return { imported: 0, skipped: 'has-patients' };
      try {
        copyFileSync(legacyPath, `${legacyPath}.bak`);
        const legacy = new DatabaseSync(legacyPath, { readOnly: true });
        try {
          const hasPatients = legacy
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='patients'")
            .get();
          const patients = hasPatients
            ? legacy.prepare('SELECT * FROM patients ORDER BY id').all()
            : [];
          const hasCharts = legacy
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='charts'")
            .get();
          const charts = hasCharts
            ? legacy.prepare('SELECT * FROM charts ORDER BY id').all()
            : [];
          const firstUser = db
            .prepare('SELECT id FROM local_user ORDER BY id LIMIT 1')
            .get();
          const targetOwner = firstUser ? String(firstUser.id) : null;
          const idMap = new Map();
          const takenRecordNos = new Set();
          db.exec('BEGIN');
          try {
            for (const p of patients) {
              const id = randomUUID();
              idMap.set(p.id, id);
              let recordNo = String(p.record_no || '').trim();
              if (!recordNo || takenRecordNos.has(recordNo)) {
                recordNo = `P-legacy-${p.id}`;
              }
              takenRecordNos.add(recordNo);
              db.prepare(
                `INSERT INTO patients (id, owner_id, record_no, name, gender, birth_date,
                   dirty, dirty_fields, local_rev, base_version, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, NULL, ?, ?)`
              ).run(
                id,
                targetOwner,
                recordNo,
                p.name || '未命名患者',
                p.gender || '',
                p.birth_date || '',
                ALL_PATIENT_DIRTY_FIELDS_JSON,
                p.created_at || nowIso(),
                p.updated_at || nowIso()
              );
            }
            for (const c of charts) {
              const patientId = idMap.get(c.patient_id);
              if (!patientId) continue;
              db.prepare(
                `INSERT INTO charts (id, owner_id, patient_id, chart_date, data_json, bone_loss_percent,
                   smoking, systemic, visible_items_json, dirty, dirty_fields, local_rev, base_version,
                   created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, NULL, ?, ?)`
              ).run(
                randomUUID(),
                targetOwner,
                patientId,
                c.chart_date || new Date().toISOString().slice(0, 10),
                c.data_json || '{}',
                c.bone_loss_percent ?? null,
                c.smoking || '',
                c.systemic || '',
                c.visible_items_json ?? null,
                ALL_CHART_DIRTY_FIELDS_JSON,
                c.created_at || nowIso(),
                c.updated_at || nowIso()
              );
            }
            db.prepare(
              "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('legacy_import', ?)"
            ).run(JSON.stringify({
              at: nowIso(), patients: patients.length, source: legacyPath,
              owner: targetOwner,
            }));
            db.prepare("DELETE FROM sync_meta WHERE key = 'legacy_import_error'").run();
            db.exec('COMMIT');
          } catch (err) {
            db.exec('ROLLBACK');
            throw err;
          }
          return { imported: patients.length, source: legacyPath };
        } finally {
          legacy.close();
        }
      } catch (err) {
        const message = String(err && err.message ? err.message : err);
        try {
          db.prepare(
            "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('legacy_import_error', ?)"
          ).run(JSON.stringify({ at: nowIso(), source: legacyPath, error: message }));
        } catch {
          // Recording the failure must not block startup either.
        }
        return { imported: 0, source: legacyPath, error: message };
      }
    },
  };
}
