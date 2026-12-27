/**
 * Persistence glue for merged views: wire-format normalization, the
 * localStorage-only `collapsed` fold state, patient-export v2 validation,
 * and the scan-import guard. Pure helpers (storage injectable) so the
 * rules are unit-testable without a DOM.
 */
import type {
  MergeStrategy,
  MergedView,
  MergedViewRecord,
} from './mergeCharts';

const STRATEGIES: readonly MergeStrategy[] = ['worst', 'latest', 'earliest'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string');
}

function asResolutions(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/**
 * Normalize one wire record. The contract is camelCase; snake_case is
 * tolerated on read so a backend naming slip degrades to working UI
 * instead of silently empty merged views.
 */
export function normalizeMergedViewRecord(value: unknown): MergedViewRecord | null {
  const raw = isRecord(value)
    ? isRecord(value.mergedView)
      ? value.mergedView
      : isRecord(value.item)
        ? value.item
        : isRecord(value.data)
          ? value.data
          : value
    : null;
  if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
  const strategy = STRATEGIES.includes(raw.strategy as MergeStrategy)
    ? (raw.strategy as MergeStrategy)
    : 'worst';
  return {
    id: raw.id,
    patientId:
      typeof raw.patientId === 'string'
        ? raw.patientId
        : typeof raw.patient_id === 'string'
          ? raw.patient_id
          : '',
    sourceIds: asStringArray(raw.sourceIds ?? raw.source_ids),
    displayDate:
      typeof raw.displayDate === 'string'
        ? raw.displayDate
        : typeof raw.display_date === 'string'
          ? raw.display_date
          : '',
    strategy,
    resolutions: asResolutions(raw.resolutions),
    version: typeof raw.version === 'number' ? raw.version : undefined,
  };
}

/** Accept a bare array or an {items|mergedViews|merged_views} envelope. */
export function normalizeMergedViewList(value: unknown): MergedViewRecord[] {
  const list = Array.isArray(value)
    ? value
    : isRecord(value)
      ? (value.items ?? value.mergedViews ?? value.merged_views)
      : null;
  if (!Array.isArray(list)) return [];
  return list
    .map(normalizeMergedViewRecord)
    .filter((r): r is MergedViewRecord => r !== null);
}

// ---- collapsed: localStorage only, keyed by merged view id --------------

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function mergedCollapsedKey(viewId: string): string {
  return `perio_merged_collapsed:${viewId}`;
}

export function loadMergedCollapsed(
  viewId: string,
  storage: KeyValueStorage | null = defaultStorage(),
): boolean {
  try {
    // No stored value defaults to collapsed; only an explicit '0'
    // (user expanded it) unfolds the source charts.
    return storage?.getItem(mergedCollapsedKey(viewId)) !== '0';
  } catch {
    return true;
  }
}

export function saveMergedCollapsed(
  viewId: string,
  collapsed: boolean,
  storage: KeyValueStorage | null = defaultStorage(),
): void {
  try {
    storage?.setItem(mergedCollapsedKey(viewId), collapsed ? '1' : '0');
  } catch {
    // Storage unavailable: fold state just won't persist.
  }
}

export function clearMergedCollapsed(
  viewId: string,
  storage: KeyValueStorage | null = defaultStorage(),
): void {
  try {
    storage?.removeItem(mergedCollapsedKey(viewId));
  } catch {
    // Best effort.
  }
}

/** Wire record -> UI view, folding in the local collapsed state. */
export function mergedViewFromRecord(
  record: MergedViewRecord,
  storage: KeyValueStorage | null = defaultStorage(),
): MergedView {
  return {
    id: record.id,
    patientId: record.patientId || undefined,
    sourceIds: [...record.sourceIds],
    displayDate: record.displayDate,
    collapsed: loadMergedCollapsed(record.id, storage),
    strategy: record.strategy,
    resolutions: { ...record.resolutions },
    version: record.version,
  };
}

// ---- scan-import guard ----------------------------------------------------

/**
 * Merged views are read-only derivations: scan import may never write
 * into one (apply-to-current), whatever entry point or async race
 * produced the decoded payload. Importing as a brand-new independent
 * chart stays allowed and simply leaves the merged view.
 */
export function canApplyScanToCurrent(activeMergedViewId: string | null): boolean {
  return activeMergedViewId === null;
}

export const MERGED_SCAN_BLOCKED_MESSAGE =
  '合并视图只读，不支持扫码导入，请切换或新建普通检查';

// ---- patient export package (v1 read, v2 with merged views) ---------------

export interface PatientExportMergedView {
  source_refs: string[];
  display_date: string;
  strategy: MergeStrategy;
  resolutions: Record<string, string>;
}

/**
 * Validate a patient export package before handing it to the importer.
 * v1 (charts only), v2 (charts carry package-local `export_id`s,
 * patients may carry `merged_views` referencing them), and v3 (same plus
 * optional KTW/SUP fields on ToothData) are accepted.
 * Any broken merged-view reference blocks the whole package: silently
 * dropping a merge relation would lose clinical grouping on restore.
 * Returns an error message, or null when valid.
 */
export function validatePatientExportPackage(pkg: unknown): string | null {
  if (!isRecord(pkg)) return '不是有效的 perio-chart 患者导出文件';
  if (pkg.format !== 'perio-chart-patient-export') {
    return '不是有效的 perio-chart 患者导出文件';
  }
  if (
    pkg.schema_version !== 1
    && pkg.schema_version !== 2
    && pkg.schema_version !== 3
    && pkg.schema_version !== 4
  ) {
    return '不是有效的 perio-chart 患者导出文件';
  }
  if (!Array.isArray(pkg.patients) || pkg.patients.length === 0) {
    return '不是有效的 perio-chart 患者导出文件';
  }
  if (pkg.schema_version === 1) return null;

  for (const patient of pkg.patients) {
    if (!isRecord(patient)) return '导出文件中的患者记录无效';
    const charts = Array.isArray(patient.charts) ? patient.charts : [];
    const exportIds = new Set<string>();
    for (const chart of charts) {
      if (!isRecord(chart)) return '导出文件中的检查表记录无效';
      if (chart.export_id !== undefined) {
        if (typeof chart.export_id !== 'string' || !chart.export_id) {
          return '导出文件中的检查表引用（export_id）无效';
        }
        if (exportIds.has(chart.export_id)) {
          return `导出文件中检查表引用重复：${chart.export_id}`;
        }
        exportIds.add(chart.export_id);
      }
      if ((pkg.schema_version === 3 || pkg.schema_version === 4) && isRecord(chart.data)) {
        for (const [fdi, tooth] of Object.entries(chart.data)) {
          if (!isRecord(tooth)) continue;
          if ('keratinized_tissue_width' in tooth && tooth.keratinized_tissue_width !== null && tooth.keratinized_tissue_width !== undefined) {
            const ktw = tooth.keratinized_tissue_width;
            if (typeof ktw !== 'number' || !Number.isInteger(ktw) || ktw < 0 || ktw > 15) {
              return `导出文件中牙位 ${fdi} 的角化组织宽度（KTW）须为 0–15 整数或 null`;
            }
          }
          for (const field of ['suppuration_buccal', 'suppuration_lingual'] as const) {
            if (field in tooth && tooth[field] !== null && tooth[field] !== undefined) {
              const arr = tooth[field];
              if (!Array.isArray(arr) || arr.length !== 3 || !arr.every((v) => typeof v === 'boolean')) {
                return `导出文件中牙位 ${fdi} 的溢脓（${field}）须为 3 个布尔值或 null`;
              }
            }
          }
          if (pkg.schema_version === 4) {
            for (const field of ['bleeding_buccal', 'bleeding_lingual'] as const) {
              if (field in tooth && tooth[field] !== null && tooth[field] !== undefined) {
                const arr = tooth[field];
                if (!Array.isArray(arr) || arr.length !== 3 || !arr.every((v) => typeof v === 'boolean')) {
                  return `导出文件中牙位 ${fdi} 的探诊出血（${field}）须为 3 个布尔值或 null`;
                }
              }
            }
            if ('plaque' in tooth && tooth.plaque !== null && tooth.plaque !== undefined) {
              const arr = tooth.plaque;
              if (!Array.isArray(arr) || arr.length !== 4 || !arr.every((v) => v === null || typeof v === 'boolean')) {
                return `导出文件中牙位 ${fdi} 的菌斑（plaque）须为 4 个布尔值或 null`;
              }
            }
          }
        }
      }
    }
    const mergedViews = patient.merged_views ?? [];
    if (!Array.isArray(mergedViews)) return '导出文件中的合并视图无效';
    const claimed = new Set<string>();
    for (const view of mergedViews) {
      if (!isRecord(view)) return '导出文件中的合并视图无效';
      const refs = asStringArray(view.source_refs);
      const uniqueRefs = [...new Set(refs)];
      if (uniqueRefs.length < 2) {
        return '导出文件中的合并视图源检查少于 2 次';
      }
      for (const ref of uniqueRefs) {
        if (!exportIds.has(ref)) {
          return `导出文件中的合并视图引用了不存在的检查表：${ref}`;
        }
        if (claimed.has(ref)) {
          return '导出文件中的同一检查表被多个合并视图占用';
        }
        claimed.add(ref);
      }
      if (!STRATEGIES.includes(view.strategy as MergeStrategy)) {
        return '导出文件中的合并策略无效';
      }
      const resolutions = asResolutions(view.resolutions);
      for (const sourceRef of Object.values(resolutions)) {
        if (!uniqueRefs.includes(sourceRef)) {
          return '导出文件中的合并冲突裁决引用了合并范围外的检查表';
        }
      }
    }
  }
  return null;
}
