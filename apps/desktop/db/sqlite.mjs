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
import { AUDIT_CAP, MAX_CHANGES, buildChartDslPatch, diffChartStates, diffPatient, summarize } from './audit.mjs';
import {
  ALL_CHART_DIRTY_FIELDS_JSON,
  ALL_MERGED_VIEW_DIRTY_FIELDS_JSON,
  ALL_PATIENT_DIRTY_FIELDS_JSON,
  mergeDirtyFields,
} from '../sync/fields.mjs';
import { createSyncStore } from '../sync/store.mjs';

const SMOKING_VALUES = new Set(['', 'none', 'light', 'heavy']);
const SYSTEMIC_VALUES = new Set(['', 'none', 'present']);
const PERIO_ITEMS = ['pd', 'gm', 'bop', 'pi', 'mob', 'furc', 'ktw', 'sup'];
const TOOTH_TYPES = new Set(['natural', 'implant', 'crown', 'bridge', 'removable', 'missing']);
const PD_MIN = 0;
const PD_MAX = 19;
const GM_MIN = -19;
const GM_MAX = 19;
const MOB_MIN = 0;
const MOB_MAX = 3;
const FURC_MIN = 0;
const FURC_MAX = 4;
const KTW_MIN = 0;
const KTW_MAX = 15;

const DSL_SOURCES = new Set(['manual', 'llm', 'voice']);
const DSL_AUDIT_SOURCES = new Set(['dsl', 'llm_dsl', 'voice_dsl']);
const DSL_META_KEYS = new Set([
  'dsl_version',
  'dsl_source',
  'patch_count',
  'dsl_sha256',
  'extensions_used',
  'synthetic_data',
]);
const DSL_EXT_IMPACTS = new Set(['none', 'derived', 'synthetic']);
const DSL_EXT_ID_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const PACKAGE_AUDIT_META_KEYS = new Set([
  'export_format',
  'import_format',
  'package_sha256',
  'compressed',
  'pii_encrypted',
]);
const EXPORT_FORMATS = new Set(['perio-pkg-v1', 'perio-dsl-v2']);

function smokingTierFromCigs(cigs) {
  if (cigs <= 0) return 'none';
  if (cigs < 20) return 'light';
  return 'heavy';
}

function normalizePackageAuditMeta(rawMeta, mode) {
  if (rawMeta === undefined || rawMeta === null) return {};
  if (typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
    throw new Error('audit_meta 须为对象');
  }
  for (const key of Object.keys(rawMeta)) {
    if (!PACKAGE_AUDIT_META_KEYS.has(key)) {
      throw new Error(`audit_meta 含未知/禁止字段: ${key}`);
    }
  }
  const out = {};
  if (mode === 'export' && rawMeta.export_format !== undefined && rawMeta.export_format !== null) {
    if (typeof rawMeta.export_format !== 'string' || !EXPORT_FORMATS.has(rawMeta.export_format)) {
      throw new Error(`audit_meta.export_format 不合法: ${String(rawMeta.export_format)}`);
    }
    out.export_format = rawMeta.export_format;
  }
  if (mode === 'import' && rawMeta.import_format !== undefined && rawMeta.import_format !== null) {
    if (typeof rawMeta.import_format !== 'string' || rawMeta.import_format.length > 64) {
      throw new Error('audit_meta.import_format 不合法');
    }
    out.import_format = rawMeta.import_format;
  }
  if (rawMeta.package_sha256 !== undefined && rawMeta.package_sha256 !== null) {
    if (typeof rawMeta.package_sha256 !== 'string' || !SHA256_HEX_RE.test(rawMeta.package_sha256)) {
      throw new Error('audit_meta.package_sha256 须为 64 位十六进制 SHA-256');
    }
    out.package_sha256 = rawMeta.package_sha256.toLowerCase();
  }
  if (rawMeta.compressed !== undefined && rawMeta.compressed !== null) {
    if (typeof rawMeta.compressed !== 'boolean') {
      throw new Error('audit_meta.compressed 须为布尔值');
    }
    out.compressed = rawMeta.compressed;
  }
  if (rawMeta.pii_encrypted !== undefined && rawMeta.pii_encrypted !== null) {
    if (typeof rawMeta.pii_encrypted !== 'boolean') {
      throw new Error('audit_meta.pii_encrypted 须为布尔值');
    }
    out.pii_encrypted = rawMeta.pii_encrypted;
  }
  return out;
}

function normalizeDslAuditMeta(rawMeta, auditSource) {
  const inferredSource =
    auditSource === 'llm_dsl' ? 'llm' : auditSource === 'voice_dsl' ? 'voice' : 'manual';
  const meta = {
    source: auditSource,
    dsl_version: 2,
    dsl_source: inferredSource,
  };
  if (rawMeta === undefined || rawMeta === null) return meta;
  if (typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
    throw new Error('dsl_meta 须为对象');
  }
  for (const key of Object.keys(rawMeta)) {
    if (!DSL_META_KEYS.has(key)) {
      throw new Error(`dsl_meta 含未知/禁止字段: ${key}`);
    }
  }
  if (rawMeta.dsl_version !== undefined) {
    if (!isStrictInt(rawMeta.dsl_version) || rawMeta.dsl_version < 1 || rawMeta.dsl_version > 99) {
      throw new Error('dsl_meta.dsl_version 须为 1-99 整数');
    }
    meta.dsl_version = rawMeta.dsl_version;
  }
  if (rawMeta.dsl_source !== undefined) {
    if (typeof rawMeta.dsl_source !== 'string' || !DSL_SOURCES.has(rawMeta.dsl_source)) {
      throw new Error(`dsl_meta.dsl_source 不合法: ${rawMeta.dsl_source}`);
    }
    meta.dsl_source = rawMeta.dsl_source;
  }
  if (rawMeta.patch_count !== undefined && rawMeta.patch_count !== null) {
    if (!isStrictInt(rawMeta.patch_count) || rawMeta.patch_count < 0 || rawMeta.patch_count > 100000) {
      throw new Error('dsl_meta.patch_count 须为 0-100000 整数');
    }
    meta.patch_count = rawMeta.patch_count;
  }
  if (rawMeta.dsl_sha256 !== undefined && rawMeta.dsl_sha256 !== null) {
    if (typeof rawMeta.dsl_sha256 !== 'string' || !SHA256_HEX_RE.test(rawMeta.dsl_sha256)) {
      throw new Error('dsl_meta.dsl_sha256 须为 64 位十六进制 SHA-256');
    }
    meta.dsl_sha256 = rawMeta.dsl_sha256.toLowerCase();
  }
  if (rawMeta.extensions_used !== undefined && rawMeta.extensions_used !== null) {
    if (!Array.isArray(rawMeta.extensions_used) || rawMeta.extensions_used.length > 20) {
      throw new Error('dsl_meta.extensions_used 须为不超过 20 项的数组');
    }
    meta.extensions_used = rawMeta.extensions_used.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error('dsl_meta.extensions_used 项须为对象');
      }
      if (typeof item.id !== 'string' || !DSL_EXT_ID_RE.test(item.id)) {
        throw new Error(`dsl_meta.extensions_used.id 不合法: ${String(item.id)}`);
      }
      if (typeof item.version !== 'string' || !item.version.trim() || item.version.length > 32) {
        throw new Error('dsl_meta.extensions_used.version 不合法');
      }
      const impact = item.impact ?? 'none';
      if (typeof impact !== 'string' || !DSL_EXT_IMPACTS.has(impact)) {
        throw new Error(`dsl_meta.extensions_used.impact 不合法: ${String(impact)}`);
      }
      const patchCount = item.patch_count ?? 0;
      if (!isStrictInt(patchCount) || patchCount < 0 || patchCount > 100000) {
        throw new Error('dsl_meta.extensions_used.patch_count 须为 0-100000 整数');
      }
      const out = { id: item.id, version: item.version.trim(), impact, patch_count: patchCount };
      if (item.package_sha256 !== undefined && item.package_sha256 !== null) {
        if (typeof item.package_sha256 !== 'string' || !SHA256_HEX_RE.test(item.package_sha256)) {
          throw new Error('dsl_meta.extensions_used.package_sha256 须为 64 位十六进制 SHA-256');
        }
        out.package_sha256 = item.package_sha256.toLowerCase();
      }
      return out;
    });
  }
  if (rawMeta.synthetic_data !== undefined && rawMeta.synthetic_data !== null) {
    if (typeof rawMeta.synthetic_data !== 'boolean') {
      throw new Error('dsl_meta.synthetic_data 须为布尔值');
    }
    meta.synthetic_data = rawMeta.synthetic_data;
  }
  return meta;
}

function isStrictInt(val) {
  return typeof val === 'number' && Number.isInteger(val);
}

/** Validate ToothData metric fields on write payloads, mirroring apps/api/app/schemas.py. */
export function validateChartDataMetrics(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('检查表 data 须为对象');
  }
  for (const [fdi, tooth] of Object.entries(data)) {
    if (!tooth || typeof tooth !== 'object' || Array.isArray(tooth)) continue;
    if ('tooth_type' in tooth && tooth.tooth_type != null) {
      if (typeof tooth.tooth_type !== 'string' || !TOOTH_TYPES.has(tooth.tooth_type)) {
        throw new Error(`牙位 ${fdi} 的 tooth_type 不合法: ${tooth.tooth_type}`);
      }
    }
    for (const field of ['probing_depth_buccal', 'probing_depth_lingual']) {
      if (field in tooth && tooth[field] != null) {
        const arr = tooth[field];
        if (
          !Array.isArray(arr) ||
          arr.length !== 3 ||
          !arr.every((item) => item === null || (isStrictInt(item) && item >= PD_MIN && item <= PD_MAX))
        ) {
          throw new Error(`牙位 ${fdi} 的 ${field} 须为长度为 3 的 ${PD_MIN}-${PD_MAX} 整数或 null 数组`);
        }
      }
    }
    for (const field of ['recession_buccal', 'recession_lingual']) {
      if (field in tooth && tooth[field] != null) {
        const arr = tooth[field];
        if (
          !Array.isArray(arr) ||
          arr.length !== 3 ||
          !arr.every((item) => item === null || (isStrictInt(item) && item >= GM_MIN && item <= GM_MAX))
        ) {
          throw new Error(`牙位 ${fdi} 的 ${field} 须为长度为 3 的 ${GM_MIN}-${GM_MAX} 整数或 null 数组`);
        }
      }
    }
    if ('mobility' in tooth && tooth.mobility != null) {
      const mob = tooth.mobility;
      if (!isStrictInt(mob) || mob < MOB_MIN || mob > MOB_MAX) {
        throw new Error(`牙位 ${fdi} 的 mobility 须为 ${MOB_MIN}-${MOB_MAX} 整数或 null`);
      }
    }
    for (const field of ['furcation_buccal', 'furcation_lingual']) {
      if (field in tooth && tooth[field] != null) {
        const arr = tooth[field];
        if (
          !Array.isArray(arr) ||
          arr.length < 1 ||
          arr.length > 2 ||
          !arr.every((item) => item === null || (isStrictInt(item) && item >= FURC_MIN && item <= FURC_MAX))
        ) {
          throw new Error(`牙位 ${fdi} 的 ${field} 须为长度 1-2 的 ${FURC_MIN}-${FURC_MAX} 整数或 null 数组`);
        }
      }
    }
    if ('keratinized_tissue_width' in tooth && tooth.keratinized_tissue_width != null) {
      const ktw = tooth.keratinized_tissue_width;
      if (!isStrictInt(ktw) || ktw < KTW_MIN || ktw > KTW_MAX) {
        throw new Error(`牙位 ${fdi} 的 keratinized_tissue_width 须为 ${KTW_MIN}-${KTW_MAX} 整数或 null`);
      }
    }
    for (const field of [
      'bleeding_buccal',
      'bleeding_lingual',
      'suppuration_buccal',
      'suppuration_lingual',
    ]) {
      if (field in tooth && tooth[field] != null) {
        const val = tooth[field];
        if (!Array.isArray(val) || val.length !== 3 || !val.every((item) => typeof item === 'boolean')) {
          throw new Error(`牙位 ${fdi} 的 ${field} 须为长度为 3 的布尔数组或 null`);
        }
      }
    }
    if ('plaque' in tooth && tooth.plaque != null) {
      const plq = tooth.plaque;
      if (
        !Array.isArray(plq) ||
        plq.length !== 4 ||
        !plq.every((item) => item === null || typeof item === 'boolean')
      ) {
        throw new Error(`牙位 ${fdi} 的 plaque 须为长度为 4 的布尔或 null 数组`);
      }
    }
  }
  return data;
}
const VALID_FDI_TEETH = [
  '18', '17', '16', '15', '14', '13', '12', '11',
  '21', '22', '23', '24', '25', '26', '27', '28',
  '48', '47', '46', '45', '44', '43', '42', '41',
  '31', '32', '33', '34', '35', '36', '37', '38',
];
export const MERGE_STRATEGIES = Object.freeze(['worst', 'latest', 'earliest']);

function defaultBlankTooth(toothType = 'natural') {
  return {
    tooth_type: toothType,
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
  };
}

function applyInheritedToothTypes(baseData, sourceData) {
  const result = baseData && typeof baseData === 'object' && !Array.isArray(baseData)
    ? structuredClone(baseData)
    : {};
  const src = sourceData && typeof sourceData === 'object' && !Array.isArray(sourceData)
    ? sourceData
    : {};
  for (const fdi of VALID_FDI_TEETH) {
    const srcTooth = src[fdi];
    const rawType = srcTooth && typeof srcTooth === 'object' && !Array.isArray(srcTooth)
      ? srcTooth.tooth_type
      : undefined;
    const isValid = typeof rawType === 'string' && TOOTH_TYPES.has(rawType);
    if (result[fdi] && typeof result[fdi] === 'object' && !Array.isArray(result[fdi])) {
      result[fdi].tooth_type = isValid ? rawType : 'natural';
    } else if (isValid) {
      result[fdi] = defaultBlankTooth(rawType);
    }
  }
  return result;
}

function makeStoreError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function parseJsonArray(json) {
  if (Array.isArray(json)) return json;
  if (typeof json !== 'string' || !json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(json) {
  if (json && typeof json === 'object' && !Array.isArray(json)) return json;
  if (typeof json !== 'string' || !json) return {};
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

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
  if (!Array.isArray(payload.visible_items)) throw new Error('录入指标不合法');
  const normalized = PERIO_ITEMS.filter((item) => payload.visible_items.includes(item));
  if (!normalized.length || normalized.length !== payload.visible_items.length) {
    throw new Error('录入指标不合法');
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
  const oldCigs = row.smoking_cigs_per_day == null ? null : Number(row.smoking_cigs_per_day);
  const newCigs = next.smoking_cigs_per_day == null ? null : Number(next.smoking_cigs_per_day);
  if (oldCigs !== newCigs) changed.push('smoking_cigs_per_day');
  if ((next.systemic ?? '') !== (row.systemic ?? '')) changed.push('systemic');
  const oldHba1c = row.hba1c == null ? null : Number(row.hba1c);
  const newHba1c = next.hba1c == null ? null : Number(next.hba1c);
  if (oldHba1c !== newHba1c) changed.push('hba1c');
  if ((next.visible_items_json ?? null) !== (row.visible_items_json ?? null)) {
    changed.push('visible_items');
  }
  return changed;
}

function changedMergedViewFields(row, next) {
  const changed = [];
  if (next.patient_id !== row.patient_id) changed.push('patient_id');
  if (next.source_ids_json !== row.source_ids_json) changed.push('source_ids');
  if (next.display_date !== row.display_date) changed.push('display_date');
  if (next.strategy !== row.strategy) changed.push('strategy');
  if (next.resolutions_json !== row.resolutions_json) changed.push('resolutions');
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

  const store = createStore(db, { dbPath, dataDir, loginDelayMs });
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

export function createStore(db, { dbPath = '', dataDir = '', loginDelayMs } = {}) {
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

  // --- merged views -------------------------------------------------
  // Active = not soft-deleted and not a sync conflict copy
  // (conflict_of_id IS NULL). Only active views are listed, occupy
  // their sources, block source deletion, and are exported.
  function mergedViewRow(id, { includeConflictCopy = false } = {}) {
    const row = db
      .prepare(
        'SELECT * FROM merged_views WHERE id = ? AND owner_id IS ? AND deleted_at IS NULL'
      )
      .get(id, ownerId());
    if (!row) return undefined;
    if (!includeConflictCopy && row.conflict_of_id != null) return undefined;
    return row;
  }

  function activeMergedViewRows(patientId) {
    return db
      .prepare(
        `SELECT * FROM merged_views
         WHERE patient_id = ? AND owner_id IS ? AND deleted_at IS NULL
           AND conflict_of_id IS NULL
         ORDER BY display_date DESC, created_at DESC, id DESC`
      )
      .all(patientId, ownerId());
  }

  function mergedViewSummary(row) {
    return {
      id: row.id,
      patient_id: row.patient_id,
      source_ids: parseJsonArray(row.source_ids_json).map(String),
      display_date: row.display_date,
      strategy: row.strategy,
      resolutions: parseJsonObject(row.resolutions_json),
      conflict_of_id: row.conflict_of_id ?? null,
      version: Number(row.version ?? 1),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  function mergedViewsForPatient(patientId) {
    return activeMergedViewRows(patientId).map(mergedViewSummary);
  }

  // Validate + normalize a create/update payload against local state.
  // Canonical payload keys are snake_case (REST-aligned); camelCase
  // aliases from the web MergedView shape are accepted on input.
  function normalizeMergedViewPayload(patientId, payload, existing = null) {
    const body = payload && typeof payload === 'object' ? payload : {};
    const has = (...keys) => keys.some((k) => k in body && body[k] !== undefined);
    const pick = (...keys) => {
      for (const k of keys) if (k in body && body[k] !== undefined) return body[k];
      return undefined;
    };

    let sourceIds;
    if (has('source_ids', 'sourceIds')) {
      const raw = pick('source_ids', 'sourceIds');
      if (!Array.isArray(raw)) {
        throw makeStoreError('INVALID_MERGED_VIEW', '合并视图来源检查不合法');
      }
      sourceIds = [...new Set(raw.map((v) => String(v)))];
    } else if (existing) {
      sourceIds = parseJsonArray(existing.source_ids_json).map(String);
    } else {
      sourceIds = [];
    }
    if (sourceIds.length < 2) {
      throw makeStoreError('INVALID_MERGED_VIEW', '合并视图至少需要 2 张来源检查表');
    }

    const sourceRows = sourceIds.map((chartId) => {
      const chart = chartRow(chartId);
      if (!chart || chart.patient_id !== patientId) {
        throw makeStoreError(
          'INVALID_MERGED_VIEW_SOURCE',
          `合并视图来源检查不存在或不属于该患者：${chartId}`,
          { source_id: chartId }
        );
      }
      return chart;
    });

    // Same-source mutual exclusion (editing excludes itself).
    const conflicting = [];
    const occupied = new Set();
    for (const other of activeMergedViewRows(patientId)) {
      if (existing && other.id === existing.id) continue;
      const otherSources = parseJsonArray(other.source_ids_json).map(String);
      const overlap = otherSources.filter((id) => sourceIds.includes(id));
      if (overlap.length) {
        conflicting.push(other.id);
        for (const id of overlap) occupied.add(id);
      }
    }
    if (conflicting.length) {
      throw makeStoreError(
        'MERGED_VIEW_SOURCE_CONFLICT',
        `来源检查已被其他合并视图占用（合并视图：${conflicting.join('、')}），请先解除合并`,
        { status: 409, merged_view_ids: conflicting, source_ids: [...occupied] }
      );
    }

    const strategy = has('strategy')
      ? String(body.strategy)
      : existing
        ? existing.strategy
        : 'worst';
    if (!MERGE_STRATEGIES.includes(strategy)) {
      throw makeStoreError('INVALID_MERGED_VIEW', '合并策略不合法');
    }

    let displayDate;
    if (has('display_date', 'displayDate')) {
      displayDate = String(pick('display_date', 'displayDate') ?? '');
    } else if (existing) {
      displayDate = existing.display_date;
    } else {
      displayDate = '';
    }
    if (!displayDate) {
      displayDate = sourceRows.map((c) => c.chart_date).sort()[0] || '';
    }
    if (!isValidDateString(displayDate)) {
      throw makeStoreError('INVALID_MERGED_VIEW', '合并视图展示日期不合法');
    }

    let resolutions;
    if (has('resolutions')) {
      if (!body.resolutions || typeof body.resolutions !== 'object' || Array.isArray(body.resolutions)) {
        throw makeStoreError('INVALID_MERGED_VIEW', '合并冲突裁决不合法');
      }
      resolutions = {};
      for (const [key, value] of Object.entries(body.resolutions)) {
        const sourceId = String(value);
        if (!sourceIds.includes(sourceId)) {
          throw makeStoreError(
            'INVALID_MERGED_VIEW',
            `合并冲突裁决指向非来源检查：${key}`,
            { conflict_key: key }
          );
        }
        resolutions[String(key)] = sourceId;
      }
    } else if (existing) {
      // Keep prior resolutions that still point at a current source.
      resolutions = {};
      for (const [key, value] of Object.entries(parseJsonObject(existing.resolutions_json))) {
        if (sourceIds.includes(String(value))) resolutions[key] = String(value);
      }
    } else {
      resolutions = {};
    }

    return {
      patient_id: patientId,
      source_ids: sourceIds,
      source_ids_json: JSON.stringify(sourceIds),
      display_date: displayDate,
      strategy,
      resolutions,
      resolutions_json: JSON.stringify(resolutions),
    };
  }

  function assertChartNotInMergedView(chartId, patientId) {
    const ids = activeMergedViewRows(patientId)
      .filter((row) => parseJsonArray(row.source_ids_json).map(String).includes(chartId))
      .map((row) => row.id);
    if (ids.length) {
      throw makeStoreError(
        'CHART_IN_MERGED_VIEW',
        `该检查表是合并视图的来源，不能直接删除（合并视图：${ids.join('、')}），请先解除合并`,
        { status: 409, merged_view_ids: ids }
      );
    }
  }

  // Cascade used by patient deletion / import overwrite / user deletion:
  // soft-delete every merged view of the patient (active + conflict
  // copies) in the caller's transaction context.
  function softDeleteMergedViewsForPatient(patientId, ts) {
    const info = db
      .prepare(
        `UPDATE merged_views SET deleted_at = ?, updated_at = ?, version = version + 1,
           dirty = CASE WHEN conflict_of_id IS NULL THEN 1 ELSE dirty END,
           local_rev = local_rev + 1
         WHERE patient_id = ? AND owner_id IS ? AND deleted_at IS NULL`
      )
      .run(ts, ts, patientId, ownerId());
    return Number(info.changes ?? 0);
  }

  function chartSummary(row) {
    return {
      id: row.id,
      patient_id: row.patient_id,
      chart_date: row.chart_date,
      bone_loss_percent: row.bone_loss_percent == null ? null : Number(row.bone_loss_percent),
      smoking: row.smoking,
      smoking_cigs_per_day: row.smoking_cigs_per_day == null ? null : Number(row.smoking_cigs_per_day),
      systemic: row.systemic,
      hba1c: row.hba1c == null ? null : Number(row.hba1c),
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
      merged_views: mergedViewsForPatient(row.id),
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
    let smoking = payload.smoking === undefined ? fallback.smoking ?? '' : String(payload.smoking);
    if (!SMOKING_VALUES.has(smoking)) throw new Error('吸烟状态不合法');
    let smokingCigs = fallback.smoking_cigs_per_day ?? null;
    if ('smoking_cigs_per_day' in payload) {
      if (payload.smoking_cigs_per_day == null || payload.smoking_cigs_per_day === '') {
        smokingCigs = null;
      } else if (typeof payload.smoking_cigs_per_day === 'boolean') {
        throw new Error('每日吸烟支数须为 0–200 的整数');
      } else {
        const c = Number(payload.smoking_cigs_per_day);
        if (!Number.isInteger(c) || c < 0 || c > 200) {
          throw new Error('每日吸烟支数须为 0–200 的整数');
        }
        smokingCigs = c;
      }
    } else if (payload.smoking === 'none') {
      smokingCigs = null;
    } else if (payload.smoking !== undefined && smoking !== (fallback.smoking ?? '')) {
      smokingCigs = null;
    }
    if (smokingCigs !== null) {
      const folded = smokingTierFromCigs(smokingCigs);
      if (payload.smoking !== undefined && payload.smoking !== '' && payload.smoking !== folded) {
        throw new Error(`吸烟档位 ${payload.smoking} 与每日吸烟支数 ${smokingCigs} 矛盾`);
      }
      if (payload.smoking === undefined || payload.smoking === '') smoking = folded;
    }
    let systemic =
      payload.systemic === undefined ? fallback.systemic ?? '' : String(payload.systemic);
    if (!SYSTEMIC_VALUES.has(systemic)) throw new Error('全身因素不合法');
    let hba1c = fallback.hba1c ?? null;
    if ('hba1c' in payload) {
      if (payload.hba1c == null || payload.hba1c === '') {
        hba1c = null;
      } else if (typeof payload.hba1c === 'boolean') {
        throw new Error('HbA1c 须在 3.0–20.0 之间');
      } else {
        const h = Number(payload.hba1c);
        if (!Number.isFinite(h) || h < 3.0 || h > 20.0) {
          throw new Error('HbA1c 须在 3.0–20.0 之间');
        }
        hba1c = h;
      }
    } else if (payload.systemic === 'none') {
      hba1c = null;
    }
    if (hba1c !== null) {
      if (payload.systemic === 'none') {
        throw new Error(`全身因素 none 与 HbA1c=${hba1c} 矛盾`);
      }
      if (payload.systemic === undefined || payload.systemic === '') systemic = 'present';
    }
    return {
      bone_loss_percent: bone,
      smoking,
      smoking_cigs_per_day: smokingCigs,
      systemic,
      hba1c,
    };
  }

  // --- local audit (best-effort: failures never break business writes) ---
  function chartState(row) {
    return {
      chart_date: row.chart_date,
      data: JSON.parse(row.data_json || '{}'),
      bone_loss_percent: row.bone_loss_percent == null ? null : Number(row.bone_loss_percent),
      smoking: row.smoking || '',
      smoking_cigs_per_day: row.smoking_cigs_per_day == null ? null : Number(row.smoking_cigs_per_day),
      systemic: row.systemic || '',
      hba1c: row.hba1c == null ? null : Number(row.hba1c),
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
    const baseState = JSON.parse(buf.base_state_json || '{}');
    const latestState = JSON.parse(buf.latest_state_json || '{}');
    const changes = diffChartStates(baseState, latestState);
    if (changes.length) {
      recordEvent({
        patientId: buf.patient_id, chartId, entityType: 'chart', entityId: chartId,
        action: 'chart.update', changes,
        metadata: {
          ...(buf.source ? { source: buf.source } : {}),
          ...buildChartDslPatch(baseState, latestState),
        },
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
    dataDir,
    auth,
    sync,
    currentOwnerId: ownerId,
    // Per-account isolated DSL extension state & append-only consent log (Decision 5B/6B).
    dslExtDb: {
      listPackages() {
        return db
          .prepare('SELECT * FROM dsl_extension_packages ORDER BY extension_id')
          .all()
          .map((row) => ({
            extension_id: row.extension_id,
            version: row.version,
            previous_version: row.previous_version ?? null,
            manifest: JSON.parse(row.manifest_json || '{}'),
            package_sha256: row.package_sha256,
            previous_package_sha256: row.previous_package_sha256 ?? null,
            trust_level: row.trust_level,
            signing_key_id: row.signing_key_id || '',
            updated_at: row.updated_at,
          }));
      },
      getPackage(extId) {
        const row = db
          .prepare('SELECT * FROM dsl_extension_packages WHERE extension_id = ?')
          .get(String(extId));
        if (!row) return null;
        return {
          extension_id: row.extension_id,
          version: row.version,
          previous_version: row.previous_version ?? null,
          manifest: JSON.parse(row.manifest_json || '{}'),
          package_sha256: row.package_sha256,
          previous_package_sha256: row.previous_package_sha256 ?? null,
          trust_level: row.trust_level,
          signing_key_id: row.signing_key_id || '',
          updated_at: row.updated_at,
        };
      },
      upsertPackage({ extension_id, version, manifest, package_sha256, trust_level, signing_key_id }) {
        const existing = db
          .prepare('SELECT version, package_sha256, previous_version, previous_package_sha256 FROM dsl_extension_packages WHERE extension_id = ?')
          .get(extension_id);
        const prevVer = existing && existing.version !== version ? existing.version : (existing?.previous_version ?? null);
        const prevSha =
          existing && existing.version !== version
            ? existing.package_sha256
            : (existing?.previous_package_sha256 ?? null);
        db.prepare(
          `INSERT INTO dsl_extension_packages
             (extension_id, version, previous_version, manifest_json, package_sha256,
              previous_package_sha256, trust_level, signing_key_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(extension_id) DO UPDATE SET
             version = excluded.version,
             previous_version = excluded.previous_version,
             manifest_json = excluded.manifest_json,
             package_sha256 = excluded.package_sha256,
             previous_package_sha256 = excluded.previous_package_sha256,
             trust_level = excluded.trust_level,
             signing_key_id = excluded.signing_key_id,
             updated_at = excluded.updated_at`
        ).run(
          extension_id,
          version,
          prevVer,
          JSON.stringify(manifest),
          package_sha256,
          prevSha,
          trust_level,
          signing_key_id || '',
          nowIso()
        );
      },
      setPackageAfterRollback({ extension_id, version, manifest, package_sha256, trust_level, signing_key_id }) {
        db.prepare(
          `UPDATE dsl_extension_packages
           SET version = ?, previous_version = NULL, manifest_json = ?,
               package_sha256 = ?, previous_package_sha256 = NULL,
               trust_level = ?, signing_key_id = ?, updated_at = ?
           WHERE extension_id = ?`
        ).run(version, JSON.stringify(manifest), package_sha256, trust_level, signing_key_id || '', nowIso(), extension_id);
      },
      deletePackage(extId) {
        db.prepare('DELETE FROM user_dsl_extension_state WHERE extension_id = ?').run(String(extId));
        db.prepare('DELETE FROM dsl_extension_packages WHERE extension_id = ?').run(String(extId));
      },
      getUserState(owner, extId) {
        const row = db
          .prepare('SELECT * FROM user_dsl_extension_state WHERE owner_id = ? AND extension_id = ?')
          .get(String(owner), String(extId));
        if (!row) return { enabled: false, consented_at: null, consented_version: null };
        return {
          enabled: Boolean(row.enabled),
          consented_at: row.consented_at ?? null,
          consented_version: row.consented_version ?? null,
        };
      },
      setUserEnabled(owner, extId, enabled, consentedVersion = null) {
        const now = nowIso();
        const cur = db
          .prepare('SELECT consented_at, consented_version FROM user_dsl_extension_state WHERE owner_id = ? AND extension_id = ?')
          .get(String(owner), String(extId));
        const nextConsentedAt = consentedVersion ? now : (cur?.consented_at ?? null);
        const nextConsentedVer = consentedVersion || (cur?.consented_version ?? null);
        db.prepare(
          `INSERT INTO user_dsl_extension_state
             (owner_id, extension_id, enabled, consented_at, consented_version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(owner_id, extension_id) DO UPDATE SET
             enabled = excluded.enabled,
             consented_at = excluded.consented_at,
             consented_version = excluded.consented_version,
             updated_at = excluded.updated_at`
        ).run(String(owner), String(extId), enabled ? 1 : 0, nextConsentedAt, nextConsentedVer, now);
      },
      appendConsent({ owner_id, extension_id, extension_version, package_sha256, consent_version, consent_text_sha256 }) {
        db.prepare(
          `INSERT INTO dsl_extension_consents
             (id, owner_id, extension_id, extension_version, package_sha256, consent_version, consent_text_sha256, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          randomUUID(),
          String(owner_id),
          extension_id,
          extension_version,
          package_sha256,
          Number(consent_version || 1),
          String(consent_text_sha256).toLowerCase(),
          nowIso()
        );
      },
      listConsentsForOwner(owner) {
        return db
          .prepare('SELECT * FROM dsl_extension_consents WHERE owner_id = ? ORDER BY created_at DESC')
          .all(String(owner));
      },
      disableAllOwnersForExtension(extId) {
        db.prepare(
          'UPDATE user_dsl_extension_state SET enabled = 0, updated_at = ? WHERE extension_id = ?'
        ).run(nowIso(), String(extId));
      },
      recordLocalExtensionAudit(owner, action, summary, metadata = {}) {
        try {
          db.prepare(
            `INSERT INTO local_audit_events
               (id, occurred_at, actor_name, patient_id, chart_id, entity_type, entity_id,
                action, summary, changes_json, metadata_json)
             VALUES (?, ?, ?, NULL, NULL, 'dsl_extension', NULL, ?, ?, '[]', ?)`
          ).run(
            randomUUID(),
            nowIso(),
            String(owner || 'local'),
            String(action),
            String(summary || ''),
            JSON.stringify(metadata || {})
          );
        } catch {
          // Local audit failure must not break extension management flows.
        }
      },
    },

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
          'patients', 'charts', 'merged_views', 'local_audit_events',
          'local_chart_snapshots', 'local_edit_audit_buffer',
        ]) {
          const exists = db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
            .get(table);
          if (!exists) continue; // unmigrated legacy DB in tests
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
          `UPDATE merged_views SET deleted_at = ?, updated_at = ?, version = version + 1,
             dirty = CASE WHEN conflict_of_id IS NULL THEN 1 ELSE dirty END,
             local_rev = local_rev + 1
           WHERE owner_id = ? AND deleted_at IS NULL`
        ).run(ts, ts, owner);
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
        if (
          db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'voice_secrets'")
            .get()
        ) {
          db.prepare('DELETE FROM voice_secrets WHERE local_user_id = ?').run(owner);
        }
        db.prepare('DELETE FROM sync_meta WHERE key = ?').run(`voice_channel_mode:${owner}`);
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
      db.exec('BEGIN');
      try {
        // Cascade: merged views go with the patient (no 409 here —
        // that guard is only for deleting a single source chart).
        softDeleteMergedViewsForPatient(id, ts);
        db.prepare(
          `UPDATE charts SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
             local_rev = local_rev + 1
           WHERE patient_id = ? AND deleted_at IS NULL`
        ).run(ts, ts, id);
        db.prepare(
          `UPDATE patients SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
             local_rev = local_rev + 1 WHERE id = ?`
        ).run(ts, ts, id);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      auditSafe(() => recordEvent({
        patientId: id, entityType: 'patient', entityId: id, action: 'patient.delete',
        summary: summarize('patient.delete', [], row.record_no),
      }));
      return { deleted: true };
    },


    patientsBatchExport(patientIds, auditMeta) {
      const ids = [...new Set(patientIds || [])];
      if (!ids.length) throw new Error('未选择患者');
      const auditExtra = normalizePackageAuditMeta(auditMeta, 'export');
      const patients = ids.map((id) => {
        const row = patientRow(id);
        if (!row) throw new Error('部分患者不存在');
        const charts = db.prepare(
          `SELECT * FROM charts WHERE patient_id = ? AND deleted_at IS NULL
           ORDER BY chart_date ASC, created_at ASC`
        ).all(id);
        // v2: package-local export_id per chart so merged_views can
        // reference sources without exposing DB ids; reordering the
        // charts array cannot silently remap a reference.
        const exportIdByChartId = new Map(charts.map((c, i) => [c.id, `c${i}`]));
        const mergedViews = [];
        for (const view of activeMergedViewRows(id)) {
          const sourceIds = parseJsonArray(view.source_ids_json).map(String);
          if (sourceIds.length < 2 || sourceIds.some((sid) => !exportIdByChartId.has(sid))) {
            continue; // non-exportable zombie (source gone); never emit dangling refs
          }
          const resolutions = {};
          for (const [key, value] of Object.entries(parseJsonObject(view.resolutions_json))) {
            if (exportIdByChartId.has(String(value))) {
              resolutions[key] = exportIdByChartId.get(String(value));
            }
          }
          mergedViews.push({
            source_refs: sourceIds.map((sid) => exportIdByChartId.get(sid)),
            display_date: view.display_date,
            strategy: view.strategy,
            resolutions,
          });
        }
        auditSafe(() => recordEvent({
          patientId: id, entityType: 'patient', entityId: id, action: 'patient.export',
          summary: `患者 ${row.record_no} 批量导出（含 ${charts.length} 张检查表）`,
          metadata: {
            chart_count: charts.length, batch_size: ids.length,
            merged_view_count: mergedViews.length,
            ...auditExtra,
          },
        }));
        return {
          record_no: row.record_no, name: row.name, gender: row.gender,
          birth_date: row.birth_date, phone: row.phone || '', id_card: row.id_card || '',
          charts: charts.map((c) => ({
            export_id: exportIdByChartId.get(c.id),
            chart_date: c.chart_date, data: JSON.parse(c.data_json || '{}'),
            bone_loss_percent: c.bone_loss_percent == null ? null : Number(c.bone_loss_percent),
            smoking: c.smoking || '',
            smoking_cigs_per_day: c.smoking_cigs_per_day == null ? null : Number(c.smoking_cigs_per_day),
            systemic: c.systemic || '',
            hba1c: c.hba1c == null ? null : Number(c.hba1c),
            visible_items: parseVisibleItems(c.visible_items_json),
          })),
          merged_views: mergedViews,
        };
      });
      return {
        format: 'perio-chart-patient-export', schema_version: 4,
        exported_at: nowIso(), patients,
      };
    },

    patientsBatchImport(payload) {
      const pkg = payload?.package;
      const strategy = payload?.conflict_strategy || 'skip';
      const auditExtra = normalizePackageAuditMeta(payload?.audit_meta, 'import');
      // v2/v3/v4 carry merged_views via package-local export_id refs;
      // v1 (no merged_views / export_id) imports charts only.
      if (!pkg || pkg.format !== 'perio-chart-patient-export'
          || ![1, 2, 3, 4].includes(pkg.schema_version)
          || !Array.isArray(pkg.patients) || !pkg.patients.length) {
        throw new Error('导入文件格式不正确');
      }
      if (!['skip', 'overwrite', 'rename'].includes(strategy)) throw new Error('冲突处理方式不合法');

      // Preflight the whole package before writing anything: any bad
      // merged-view reference blocks the entire import (no silent loss
      // of merge relations), regardless of per-patient skip strategy.
      const prepared = pkg.patients.map((item) => {
        const charts = Array.isArray(item?.charts) ? item.charts : [];
        const chartByExportId = new Map();
        if (pkg.schema_version >= 2) {
          for (const c of charts) {
            const exportId = typeof c?.export_id === 'string' ? c.export_id : '';
            if (!exportId || chartByExportId.has(exportId)) {
              throw makeStoreError('INVALID_IMPORT_PACKAGE', '导入文件检查表引用（export_id）缺失或重复');
            }
            chartByExportId.set(exportId, c);
          }
        }
        const rawViews = pkg.schema_version >= 2 && Array.isArray(item?.merged_views)
          ? item.merged_views
          : [];
        const occupiedRefs = new Set();
        const mergedViews = rawViews.map((view) => {
          const refs = Array.isArray(view?.source_refs)
            ? [...new Set(view.source_refs.map(String))]
            : [];
          if (refs.length < 2 || refs.some((r) => !chartByExportId.has(r))) {
            throw makeStoreError('INVALID_IMPORT_PACKAGE', '导入文件合并视图来源引用不完整');
          }
          for (const r of refs) {
            if (occupiedRefs.has(r)) {
              throw makeStoreError('INVALID_IMPORT_PACKAGE', '导入文件合并视图来源重复占用');
            }
            occupiedRefs.add(r);
          }
          const viewStrategy = view.strategy === undefined ? 'worst' : String(view.strategy);
          if (!MERGE_STRATEGIES.includes(viewStrategy)) {
            throw makeStoreError('INVALID_IMPORT_PACKAGE', '导入文件合并策略不合法');
          }
          let displayDate = view.display_date ? String(view.display_date) : '';
          if (!displayDate) {
            displayDate = refs
              .map((r) => chartByExportId.get(r)?.chart_date || '')
              .filter(Boolean)
              .sort()[0] || '';
          }
          if (!isValidDateString(displayDate)) {
            throw makeStoreError('INVALID_IMPORT_PACKAGE', '导入文件合并视图展示日期不合法');
          }
          const resolutions = {};
          const rawResolutions = view.resolutions ?? {};
          if (!rawResolutions || typeof rawResolutions !== 'object' || Array.isArray(rawResolutions)) {
            throw makeStoreError('INVALID_IMPORT_PACKAGE', '导入文件合并冲突裁决不合法');
          }
          for (const [key, value] of Object.entries(rawResolutions)) {
            if (!refs.includes(String(value))) {
              throw makeStoreError('INVALID_IMPORT_PACKAGE', '导入文件合并冲突裁决指向非来源检查');
            }
            resolutions[String(key)] = String(value);
          }
          return { source_refs: refs, display_date: displayDate, strategy: viewStrategy, resolutions };
        });
        return { item, charts, mergedViews };
      });

      const result = {
        imported: 0, overwritten: 0, renamed: 0, skipped: 0,
        charts: 0, merged_views: 0, details: [],
      };
      db.exec('BEGIN');
      try {
        for (const { item, charts, mergedViews } of prepared) {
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
              softDeleteMergedViewsForPatient(row.id, ts);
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
          const newIdByExportId = new Map();
          for (const c of charts) {
            const pra = normalizePra(c, {});
            const chartId = randomUUID();
            if (typeof c.export_id === 'string' && c.export_id) {
              newIdByExportId.set(c.export_id, chartId);
            }
            db.prepare(
              `INSERT INTO charts (id, owner_id, patient_id, chart_date, data_json, bone_loss_percent,
                 smoking, smoking_cigs_per_day, systemic, hba1c, visible_items_json, dirty, dirty_fields,
                 local_rev, base_version, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, NULL, ?, ?)`
            ).run(chartId, ownerId(), patientId, c.chart_date || ts.slice(0, 10),
              JSON.stringify(c.data || {}), pra.bone_loss_percent, pra.smoking, pra.smoking_cigs_per_day,
              pra.systemic, pra.hba1c, normalizeVisibleItemsPayload(c, null), ALL_CHART_DIRTY_FIELDS_JSON, ts, ts);
          }
          for (const view of mergedViews) {
            const sourceIds = view.source_refs.map((r) => newIdByExportId.get(r));
            const resolutions = {};
            for (const [key, ref] of Object.entries(view.resolutions)) {
              resolutions[key] = newIdByExportId.get(ref);
            }
            db.prepare(
              `INSERT INTO merged_views (id, owner_id, patient_id, source_ids_json, display_date,
                 strategy, resolutions_json, conflict_of_id, dirty, dirty_fields, local_rev,
                 base_version, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, 1, NULL, ?, ?)`
            ).run(randomUUID(), ownerId(), patientId, JSON.stringify(sourceIds),
              view.display_date, view.strategy, JSON.stringify(resolutions),
              ALL_MERGED_VIEW_DIRTY_FIELDS_JSON, ts, ts);
          }
          result[status] += 1;
          result.charts += charts.length;
          result.merged_views += mergedViews.length;
          result.details.push({
            record_no: originalRecordNo, status, saved_record_no: recordNo,
            charts: charts.length, merged_views: mergedViews.length,
          });
          auditSafe(() => recordEvent({
            patientId, entityType: 'patient', entityId: patientId, action: 'patient.import',
            summary: `患者 ${recordNo} 批量导入（${status}，${charts.length} 张检查表）`,
            metadata: {
              status, chart_count: charts.length,
              merged_view_count: mergedViews.length, conflict_strategy: strategy,
              ...auditExtra,
            },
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
      let mergedViewTotal = 0;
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
          mergedViewTotal += softDeleteMergedViewsForPatient(row.id, ts);
          db.prepare(
            `UPDATE charts SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
               local_rev = local_rev + 1
             WHERE patient_id = ? AND deleted_at IS NULL`
          ).run(ts, ts, row.id);
          db.prepare(
            `UPDATE patients SET deleted_at = ?, updated_at = ?, version = version + 1, dirty = 1,
               local_rev = local_rev + 1 WHERE id = ?`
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
      return { deleted: rows.length, charts: chartTotal, merged_views: mergedViewTotal };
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
      if (!payload.copy_from_chart_id && payload.inherit_tooth_types === true && latest) {
        data = applyInheritedToothTypes(data, parseJsonObject(latest.data_json));
      }
      if (!payload.copy_from_chart_id && payload.data !== undefined) {
        validateChartDataMetrics(data);
      }
      const pra = normalizePra(payload, latest ?? {});
      const id = randomUUID();
      const ts = nowIso();
      db.prepare(
        `INSERT INTO charts (id, owner_id, patient_id, chart_date, data_json, bone_loss_percent,
           smoking, smoking_cigs_per_day, systemic, hba1c, visible_items_json, dirty, dirty_fields,
           local_rev, base_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, NULL, ?, ?)`
      ).run(
        id,
        ownerId(),
        patientId,
        payload.chart_date || new Date().toISOString().slice(0, 10),
        JSON.stringify(data),
        pra.bone_loss_percent,
        pra.smoking,
        pra.smoking_cigs_per_day,
        pra.systemic,
        pra.hba1c,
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
      if (payload.data !== undefined) {
        validateChartDataMetrics(payload.data);
      }
      const dslAuditMeta = DSL_AUDIT_SOURCES.has(payload.audit_source)
        ? normalizeDslAuditMeta(payload.dsl_meta, payload.audit_source)
        : null;
      const before = chartState(row);
      const baseVersion = Number(row.version ?? 1);
      const next = {
        patient_id: row.patient_id,
        chart_date: payload.chart_date ?? row.chart_date,
        data_json: payload.data !== undefined ? JSON.stringify(payload.data) : row.data_json,
        bone_loss_percent: pra.bone_loss_percent,
        smoking: pra.smoking,
        smoking_cigs_per_day: pra.smoking_cigs_per_day,
        systemic: pra.systemic,
        hba1c: pra.hba1c,
        visible_items_json: normalizeVisibleItemsPayload(payload, row.visible_items_json),
      };
      const syncState = computeNextDirty(row, changedChartFields(row, next));
      db.prepare(
        `UPDATE charts SET chart_date = ?, data_json = ?, bone_loss_percent = ?,
           smoking = ?, smoking_cigs_per_day = ?, systemic = ?, hba1c = ?, visible_items_json = ?,
           updated_at = ?, version = version + 1, dirty = ?, dirty_fields = ?, local_rev = ?
         WHERE id = ?`
      ).run(
        next.chart_date,
        next.data_json,
        next.bone_loss_percent,
        next.smoking,
        next.smoking_cigs_per_day,
        next.systemic,
        next.hba1c,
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
            metadata: buildChartDslPatch(before, after),
            baseVersion, newVersion: Number(updated.version ?? 1), snapshotId,
          });
        } else if (dslAuditMeta) {
          flushBuffer(id);
          const changes = diffChartStates(before, after);
          if (changes.length) {
            const snapshotId = saveSnapshot(updated, 'pre_dsl', before);
            recordEvent({
              patientId: row.patient_id, chartId: id, entityType: 'chart', entityId: id,
              action: 'chart.dsl_apply', changes,
              summary: summarize('chart.dsl_apply', changes),
              metadata: { ...dslAuditMeta, ...buildChartDslPatch(before, after) },
              baseVersion, newVersion: Number(updated.version ?? 1), snapshotId,
            });
          }
        } else {
          bufferChartEdit(updated, before, after, baseVersion, payload.audit_source);
        }
      });
      return chartDetail(chartRow(id));
    },

    chartsDelete(id) {
      const row = chartRow(id);
      if (!row) throw new Error('未找到');
      // A source chart of an active merged view cannot be deleted
      // directly (409); delete the merged view first. Patient-level
      // cascade deletion bypasses this guard by design.
      assertChartNotInMergedView(id, row.patient_id);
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

    // --- merged views CRUD (IPC: mergedViewsList/Create/Get/Update/Delete)
    mergedViewsList(patientId) {
      if (!patientRow(patientId)) throw new Error('未找到');
      return { items: mergedViewsForPatient(patientId) };
    },

    mergedViewsGet(id) {
      const row = mergedViewRow(id);
      if (!row) throw new Error('未找到');
      return mergedViewSummary(row);
    },

    mergedViewsCreate(patientId, payload = {}) {
      const patient = patientRow(patientId);
      if (!patient) throw new Error('未找到');
      const next = normalizeMergedViewPayload(patientId, payload);
      const id = randomUUID();
      const ts = nowIso();
      db.prepare(
        `INSERT INTO merged_views (id, owner_id, patient_id, source_ids_json, display_date,
           strategy, resolutions_json, conflict_of_id, dirty, dirty_fields, local_rev,
           base_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, 1, NULL, ?, ?)`
      ).run(id, ownerId(), patientId, next.source_ids_json, next.display_date,
        next.strategy, next.resolutions_json, ALL_MERGED_VIEW_DIRTY_FIELDS_JSON, ts, ts);
      touchPatient(patientId);
      auditSafe(() => recordEvent({
        patientId, entityType: 'merged_view', entityId: id,
        action: 'merged_view.create',
        summary: `患者 ${patient.record_no} 新建合并视图（${next.source_ids.length} 张来源检查表）`,
        metadata: { source_count: next.source_ids.length, strategy: next.strategy },
        newVersion: 1,
      }));
      return mergedViewSummary(mergedViewRow(id));
    },

    mergedViewsUpdate(id, payload = {}) {
      const row = mergedViewRow(id);
      if (!row) throw new Error('未找到');
      const expectedVersion = payload.expected_version ?? payload.expectedVersion;
      if (
        expectedVersion != null &&
        Number(expectedVersion) !== Number(row.version ?? 1)
      ) {
        throw makeStoreError('VERSION_CONFLICT', '合并视图已被其他设备修改', {
          version: Number(row.version ?? 1),
        });
      }
      const next = normalizeMergedViewPayload(row.patient_id, payload, row);
      const syncState = computeNextDirty(row, changedMergedViewFields(row, next));
      db.prepare(
        `UPDATE merged_views SET source_ids_json = ?, display_date = ?, strategy = ?,
           resolutions_json = ?, updated_at = ?, version = version + 1,
           dirty = ?, dirty_fields = ?, local_rev = ?
         WHERE id = ?`
      ).run(next.source_ids_json, next.display_date, next.strategy,
        next.resolutions_json, nowIso(), syncState.dirty,
        syncState.dirty_fields, syncState.local_rev, id);
      touchPatient(row.patient_id);
      auditSafe(() => recordEvent({
        patientId: row.patient_id, entityType: 'merged_view', entityId: id,
        action: 'merged_view.update', summary: '修改合并视图',
        metadata: { source_count: next.source_ids.length, strategy: next.strategy },
        baseVersion: Number(row.version ?? 1),
        newVersion: Number(row.version ?? 1) + 1,
      }));
      return mergedViewSummary(mergedViewRow(id));
    },

    mergedViewsDelete(id, payload = {}) {
      const row = mergedViewRow(id);
      if (!row) throw new Error('未找到');
      const expectedVersion = payload?.expected_version ?? payload?.expectedVersion;
      if (
        expectedVersion != null &&
        Number(expectedVersion) !== Number(row.version ?? 1)
      ) {
        throw makeStoreError('VERSION_CONFLICT', '合并视图已被其他设备修改', {
          version: Number(row.version ?? 1),
        });
      }
      const ts = nowIso();
      db.prepare(
        `UPDATE merged_views SET deleted_at = ?, updated_at = ?, version = version + 1,
           dirty = 1, local_rev = local_rev + 1 WHERE id = ?`
      ).run(ts, ts, id);
      touchPatient(row.patient_id);
      auditSafe(() => recordEvent({
        patientId: row.patient_id, entityType: 'merged_view', entityId: id,
        action: 'merged_view.delete', summary: '删除合并视图（来源检查表保留）',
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
      if (!['export.qr', 'export.perio', 'print'].includes(action)) throw new Error('不支持的审计动作');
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
