// Desktop local store: Electron main process talks to SQLite directly
// (node:sqlite). Business methods mirror the FastAPI shapes so the shared
// frontend cannot tell the transports apart. No login locally; owner_id
// stays NULL until a future sync login assigns one.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { currentVersion, LATEST_VERSION, runMigrations } from './migrations.mjs';

const SMOKING_VALUES = new Set(['', 'none', 'light', 'heavy']);
const SYSTEMIC_VALUES = new Set(['', 'none', 'present']);

function nowIso() {
  return new Date().toISOString();
}

function escapeLike(q) {
  return q.replace(/[\\%_]/g, '\\$&');
}

export function openStore({ dataDir }) {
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

  const store = createStore(db);
  if (isNew) {
    store.importLegacyIfPresent(join(dataDir, 'perio.db'));
  }
  store.dbPath = dbPath;
  return store;
}

export function createStore(db) {
  function patientRow(id) {
    return db
      .prepare('SELECT * FROM patients WHERE id = ? AND deleted_at IS NULL')
      .get(id);
  }

  function chartRow(id) {
    return db.prepare('SELECT * FROM charts WHERE id = ? AND deleted_at IS NULL').get(id);
  }

  function chartSummary(row) {
    return {
      id: row.id,
      patient_id: row.patient_id,
      chart_date: row.chart_date,
      bone_loss_percent: row.bone_loss_percent == null ? null : Number(row.bone_loss_percent),
      smoking: row.smoking,
      systemic: row.systemic,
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
    db.prepare(
      'UPDATE patients SET updated_at = ?, version = version + 1, dirty = 1 WHERE id = ?'
    ).run(nowIso(), id);
  }

  function recordNoTaken(recordNo, excludeId = null) {
    const row = excludeId
      ? db
          .prepare(
            'SELECT COUNT(*) AS c FROM patients WHERE record_no = ? AND deleted_at IS NULL AND id != ?'
          )
          .get(recordNo, excludeId)
      : db
          .prepare(
            'SELECT COUNT(*) AS c FROM patients WHERE record_no = ? AND deleted_at IS NULL'
          )
          .get(recordNo);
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

  return {
    db,

    configGet() {
      return { authMode: 'none', allowRegister: false, requireApproval: false };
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
          .prepare(`SELECT COUNT(*) AS c FROM patients p WHERE p.deleted_at IS NULL ${search}`)
          .get(...params).c
      );
      const pageLimit = Math.max(1, Math.min(100, Number(limit) || 20));
      const pageOffset = Math.max(0, Number(offset) || 0);
      const rows = db
        .prepare(
          `SELECT p.*, COUNT(c.id) AS chart_count, MAX(c.chart_date) AS last_chart_date
           FROM patients p
           LEFT JOIN charts c ON c.patient_id = p.id AND c.deleted_at IS NULL
           WHERE p.deleted_at IS NULL ${search}
           GROUP BY p.id
           ORDER BY COALESCE(MAX(c.updated_at), p.updated_at) DESC, p.created_at DESC
           LIMIT ? OFFSET ?`
        )
        .all(...params, pageLimit, pageOffset);
      const items = rows.map((row) => ({
        id: row.id,
        record_no: row.record_no,
        name: row.name,
        gender: row.gender,
        birth_date: row.birth_date,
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
        `INSERT INTO patients (id, record_no, name, gender, birth_date, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(id, recordNo, name, payload.gender || '', payload.birth_date || '', ts, ts);
      return patientDetail(patientRow(id));
    },

    patientsUpdate(id, payload) {
      const row = patientRow(id);
      if (!row) throw new Error('未找到');
      const name = payload.name !== undefined ? String(payload.name).trim() : row.name;
      if (!name) throw new Error('患者姓名不能为空');
      const recordNo =
        payload.record_no !== undefined ? String(payload.record_no).trim() : row.record_no;
      if (!recordNo) throw new Error('病历号不能为空');
      if (recordNo !== row.record_no && recordNoTaken(recordNo, id)) {
        throw new Error(`病历号 "${recordNo}" 已存在`);
      }
      db.prepare(
        `UPDATE patients SET record_no = ?, name = ?, gender = ?, birth_date = ?,
           updated_at = ?, version = version + 1, dirty = 1 WHERE id = ?`
      ).run(
        recordNo,
        name,
        payload.gender !== undefined ? payload.gender : row.gender,
        payload.birth_date !== undefined ? payload.birth_date : row.birth_date,
        nowIso(),
        id
      );
      return patientDetail(patientRow(id));
    },

    patientsDelete(id) {
      const row = patientRow(id);
      if (!row) throw new Error('未找到');
      const ts = nowIso();
      db.prepare(
        'UPDATE patients SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1 WHERE id = ?'
      ).run(ts, ts, id);
      db.prepare(
        `UPDATE charts SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1
         WHERE patient_id = ? AND deleted_at IS NULL`
      ).run(ts, ts, id);
      return { deleted: true };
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
        `INSERT INTO charts (id, patient_id, chart_date, data_json, bone_loss_percent,
           smoking, systemic, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        patientId,
        payload.chart_date || new Date().toISOString().slice(0, 10),
        JSON.stringify(data),
        pra.bone_loss_percent,
        pra.smoking,
        pra.systemic,
        ts,
        ts
      );
      touchPatient(patientId);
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
      db.prepare(
        `UPDATE charts SET chart_date = ?, data_json = ?, bone_loss_percent = ?,
           smoking = ?, systemic = ?, updated_at = ?, version = version + 1, dirty = 1
         WHERE id = ?`
      ).run(
        payload.chart_date ?? row.chart_date,
        payload.data !== undefined ? JSON.stringify(payload.data) : row.data_json,
        pra.bone_loss_percent,
        pra.smoking,
        pra.systemic,
        nowIso(),
        id
      );
      touchPatient(row.patient_id);
      return chartDetail(chartRow(id));
    },

    chartsDelete(id) {
      const row = chartRow(id);
      if (!row) throw new Error('未找到');
      const ts = nowIso();
      db.prepare(
        'UPDATE charts SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1 WHERE id = ?'
      ).run(ts, ts, id);
      touchPatient(row.patient_id);
      return { deleted: true };
    },

    // One-time read-only import of the pre-refactor desktop database
    // (perio.db, integer ids). The old file is backed up first and never
    // modified; on any failure the import is rolled back and the error is
    // recorded in sync_meta for the UI/log instead of blocking startup.
    importLegacyIfPresent(legacyPath) {
      if (!existsSync(legacyPath)) return { imported: 0 };
      try {
        copyFileSync(legacyPath, `${legacyPath}.bak`);
        const legacy = new DatabaseSync(legacyPath, { readOnly: true });
        try {
          const hasPatients = legacy
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='patients'")
            .get();
          if (!hasPatients) return { imported: 0 };
          const patients = legacy.prepare('SELECT * FROM patients ORDER BY id').all();
          const charts = legacy.prepare('SELECT * FROM charts ORDER BY id').all();
          const idMap = new Map();
          db.exec('BEGIN');
          try {
            for (const p of patients) {
              const id = randomUUID();
              idMap.set(p.id, id);
              let recordNo = String(p.record_no || '').trim();
              if (!recordNo || recordNoTaken(recordNo)) {
                recordNo = `P-legacy-${p.id}`;
              }
              db.prepare(
                `INSERT INTO patients (id, record_no, name, gender, birth_date, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
              ).run(
                id,
                recordNo,
                p.name || '未命名患者',
                p.gender || '',
                p.birth_date || '',
                p.created_at || nowIso(),
                p.updated_at || nowIso()
              );
            }
            for (const c of charts) {
              const patientId = idMap.get(c.patient_id);
              if (!patientId) continue;
              db.prepare(
                `INSERT INTO charts (id, patient_id, chart_date, data_json, bone_loss_percent,
                   smoking, systemic, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
              ).run(
                randomUUID(),
                patientId,
                c.chart_date || new Date().toISOString().slice(0, 10),
                c.data_json || '{}',
                c.bone_loss_percent ?? null,
                c.smoking || '',
                c.systemic || '',
                c.created_at || nowIso(),
                c.updated_at || nowIso()
              );
            }
            db.prepare(
              "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('legacy_import', ?)"
            ).run(JSON.stringify({ at: nowIso(), patients: patients.length }));
            db.exec('COMMIT');
          } catch (err) {
            db.exec('ROLLBACK');
            throw err;
          }
          return { imported: patients.length };
        } finally {
          legacy.close();
        }
      } catch (err) {
        try {
          db.prepare(
            "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('legacy_import_error', ?)"
          ).run(String(err && err.message ? err.message : err));
        } catch {
          // Recording the failure must not block startup either.
        }
        return { imported: 0, error: String(err && err.message ? err.message : err) };
      }
    },
  };
}
