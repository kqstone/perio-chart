import {
  KTW_CONFLICT_REVIEW_DIFF,
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  autoRevealDataItems,
  buildChartData,
  createDefaultToothData,
  isBlankTooth,
  isMolar,
  isUpperMolar,
  normalizeBoolTriple,
  normalizeKtw,
  normalizePlaque,
  normalizeSuppurationTriple,
  normalizeVisibleItems,
  type BoolTriple,
  type ChartData,
  type PerioItem,
  type PlaqueQuad,
  type SiteTriple,
  type ToothData,
  type ToothType,
} from '@kqstone/perio-chart';
import {
  SMOKING_LABELS,
  SYSTEMIC_LABELS,
  type PraInputs,
  type SmokingStatus,
  type SystemicFactor,
} from './pra';

export type MergeStrategy = 'worst' | 'latest' | 'earliest';

export interface MergeSourceChart {
  id: string;
  chart_date: string;
  created_at?: string;
  updated_at?: string;
  data: ChartData;
  bone_loss_percent: number | null;
  smoking: SmokingStatus;
  smoking_cigs_per_day?: number | null;
  systemic: SystemicFactor;
  hba1c?: number | null;
  visible_items: PerioItem[] | null;
}

export interface MergedView {
  id: string;
  /** Owning patient once persisted; absent only for optimistic temp views. */
  patientId?: string;
  sourceIds: string[];
  /** Display-only merged date (YYYY-MM-DD), defaults to earliest source date. */
  displayDate: string;
  /** Pure UI fold state: localStorage only, never sent to the server. */
  collapsed: boolean;
  strategy: MergeStrategy;
  /** User-explicitly resolved conflicts: conflictKey -> chosen sourceId. */
  resolutions: Record<string, string>;
  /** Optimistic-lock version from the persisted record, when known. */
  version?: number;
}

/**
 * Persisted merged-view record as exchanged with the backend / desktop
 * store. Field names are camelCase by contract:
 * GET/POST /patients/{patientId}/merged-views,
 * PATCH/DELETE /merged-views/{id}. No measurement data and no `collapsed`
 * ever cross this boundary; the merged chart is always derived locally
 * from the source charts.
 */
export interface MergedViewRecord {
  id: string;
  patientId: string;
  sourceIds: string[];
  displayDate: string;
  strategy: MergeStrategy;
  resolutions: Record<string, string>;
  version?: number;
}

export interface MergedViewCreatePayload {
  sourceIds: string[];
  displayDate: string;
  strategy: MergeStrategy;
  resolutions: Record<string, string>;
  /** Patient edit-lock holder (web); omitted on desktop. */
  lockHolderId?: string;
}

export interface MergedViewUpdatePayload {
  sourceIds?: string[];
  displayDate?: string;
  strategy?: MergeStrategy;
  resolutions?: Record<string, string>;
  expectedVersion?: number;
  lockHolderId?: string;
  /** Owning patient, when known (nested-route fallback in http.ts). */
  patientId?: string;
}

export interface MergedViewDeletePayload {
  expectedVersion?: number;
  lockHolderId?: string;
  patientId?: string;
}

export type ConflictKind = 'site' | 'mob' | 'furc' | 'ktw' | 'tooth_type' | 'pra';

export type ConflictField =
  | 'pd'
  | 'gm'
  | 'ktw'
  | 'bop'
  | 'sup'
  | 'pi'
  | 'mob'
  | 'furc'
  | 'tooth_type'
  | 'bone_loss_percent'
  | 'smoking'
  | 'smoking_cigs_per_day'
  | 'systemic'
  | 'hba1c';

export interface ConflictOption<T = unknown> {
  sourceId: string;
  chartDate: string;
  value: T;
  displayValue: string;
  isWorst: boolean;
  isLatest: boolean;
  isEarliest: boolean;
}

export interface ConflictItem {
  key: string;
  kind: ConflictKind;
  fdi?: number;
  side?: 'buccal' | 'lingual';
  index?: number;
  field: ConflictField;
  label: string;
  options: ConflictOption[];
  worstSourceId: string | null;
  defaultSourceId: string;
  adoptedSourceId: string;
  resolved: boolean;
  /** True for KTW conflicts where max - min >= 2 mm (manual review recommended). */
  needsReview?: boolean;
}

export interface DerivedMergeResult {
  data: ChartData;
  praInputs: PraInputs;
  visibleItems: PerioItem[];
  conflicts: ConflictItem[];
  orderedSources: MergeSourceChart[];
  defaultDisplayDate: string;
  /** Convenience lookup by conflict key. */
  conflictByKey: Record<string, ConflictItem>;
}

const ALL_TEETH = [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT];
const FURC_ROMAN = ['0', 'I', 'II', 'III', 'IV'];
const MOB_ROMAN = ['0', 'I', 'II', 'III'];
const SITE_LABELS_ZH = ['近中', '中', '远中'] as const;
const SITE_LABELS_SHORT = ['M', 'C', 'D'] as const;
const PLAQUE_SITE_SHORT = ['MB', 'B', 'DB', 'L'] as const;
const TOOTH_TYPE_LABELS: Record<ToothType, string> = {
  natural: '天然牙',
  implant: '种植体',
  crown: '冠修复',
  bridge: '桥体',
  removable: '活动义齿',
  missing: '缺失',
};
const SMOKING_RANK: Record<Exclude<SmokingStatus, ''>, number> = {
  none: 0,
  light: 1,
  heavy: 2,
};
const SYSTEMIC_RANK: Record<Exclude<SystemicFactor, ''>, number> = {
  none: 0,
  present: 1,
};

export function createMergedViewId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `merged-${crypto.randomUUID()}`;
  }
  return `merged-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Sort source charts chronologically (earliest first). */
export function sortSourcesChronologically<
  T extends { id: string; chart_date: string; created_at?: string },
>(sources: readonly T[]): T[] {
  return [...sources].sort((a, b) => {
    const dateCmp = a.chart_date.localeCompare(b.chart_date);
    if (dateCmp !== 0) return dateCmp;
    const createdCmp = (a.created_at ?? '').localeCompare(b.created_at ?? '');
    if (createdCmp !== 0) return createdCmp;
    return a.id.localeCompare(b.id);
  });
}

function isUpperFdi(fdi: number): boolean {
  const q = Math.floor(fdi / 10);
  return q === 1 || q === 2;
}

function sideLabelZh(fdi: number, side: 'buccal' | 'lingual'): string {
  if (side === 'buccal') return '颊侧';
  return isUpperFdi(fdi) ? '腭侧' : '舌侧';
}

function siteCode(fdi: number, side: 'buccal' | 'lingual', index: number): string {
  const suffix = side === 'buccal' ? 'B' : isUpperFdi(fdi) ? 'P' : 'L';
  const pos = SITE_LABELS_SHORT[index];
  return pos === 'C' ? suffix : `${pos}${suffix}`;
}

function pickDefaultSourceId<T>(
  options: Array<{ sourceId: string; value: T; orderIndex: number }>,
  strategy: MergeStrategy,
  score: (value: T) => number,
): string {
  if (strategy === 'earliest') {
    return options.reduce((a, b) => (b.orderIndex < a.orderIndex ? b : a)).sourceId;
  }
  if (strategy === 'latest') {
    return options.reduce((a, b) => (b.orderIndex > a.orderIndex ? b : a)).sourceId;
  }
  // 'worst': highest severity score; tie-break by latest exam.
  return options.reduce((best, cur) => {
    const bs = score(best.value);
    const cs = score(cur.value);
    if (cs > bs) return cur;
    if (cs === bs && cur.orderIndex > best.orderIndex) return cur;
    return best;
  }).sourceId;
}

function buildOrderedConflict<T>(params: {
  key: string;
  kind: ConflictKind;
  field: ConflictField;
  label: string;
  fdi?: number;
  side?: 'buccal' | 'lingual';
  index?: number;
  entries: Array<{ sourceId: string; chartDate: string; orderIndex: number; value: T }>;
  strategy: MergeStrategy;
  resolutions: Record<string, string>;
  score: (value: T) => number;
  format: (value: T) => string;
}): { value: T; conflict: ConflictItem } {
  const { entries, strategy, resolutions, score, format } = params;
  const minOrder = Math.min(...entries.map((e) => e.orderIndex));
  const maxOrder = Math.max(...entries.map((e) => e.orderIndex));
  const maxScore = Math.max(...entries.map((e) => score(e.value)));
  const defaultSourceId = pickDefaultSourceId(entries, strategy, score);
  const worstEntry = entries.reduce((best, cur) => {
    const bs = score(best.value);
    const cs = score(cur.value);
    if (cs > bs) return cur;
    if (cs === bs && cur.orderIndex > best.orderIndex) return cur;
    return best;
  });

  const resolvedId = resolutions[params.key];
  const validResolved =
    resolvedId !== undefined && entries.some((e) => e.sourceId === resolvedId);
  const adoptedSourceId = validResolved ? resolvedId : defaultSourceId;
  const adopted = entries.find((e) => e.sourceId === adoptedSourceId) ?? entries[0];

  const options: ConflictOption<T>[] = entries.map((e) => ({
    sourceId: e.sourceId,
    chartDate: e.chartDate,
    value: e.value,
    displayValue: format(e.value),
    isWorst: score(e.value) === maxScore,
    isLatest: e.orderIndex === maxOrder,
    isEarliest: e.orderIndex === minOrder,
  }));

  return {
    value: adopted.value,
    conflict: {
      key: params.key,
      kind: params.kind,
      field: params.field,
      label: params.label,
      fdi: params.fdi,
      side: params.side,
      index: params.index,
      options,
      worstSourceId: worstEntry.sourceId,
      defaultSourceId,
      adoptedSourceId,
      resolved: validResolved,
    },
  };
}

function mergeNumericTriple(params: {
  fdi: number;
  side: 'buccal' | 'lingual';
  field: 'pd' | 'gm';
  dataField: 'probing_depth_buccal' | 'probing_depth_lingual' | 'recession_buccal' | 'recession_lingual';
  activeSources: Array<{ source: MergeSourceChart; tooth: ToothData; orderIndex: number }>;
  strategy: MergeStrategy;
  resolutions: Record<string, string>;
  conflicts: ConflictItem[];
}): SiteTriple {
  const { fdi, side, field, dataField, activeSources, strategy, resolutions, conflicts } = params;
  const fieldUpper = field.toUpperCase();
  const result: SiteTriple = [null, null, null];

  for (let i = 0; i < 3; i += 1) {
    const entries = activeSources
      .map(({ source, tooth, orderIndex }) => ({
        sourceId: source.id,
        chartDate: source.chart_date,
        orderIndex,
        value: tooth[dataField][i],
      }))
      .filter((e): e is { sourceId: string; chartDate: string; orderIndex: number; value: number } =>
        e.value != null && Number.isFinite(e.value),
      );

    if (entries.length === 0) {
      result[i] = null;
      continue;
    }
    const distinct = new Set(entries.map((e) => e.value));
    if (distinct.size === 1) {
      result[i] = entries[0].value;
      continue;
    }

    // Both PD and GM: larger signed value is clinically worse.
    // Verified in packages/perio-chart/src/calValue.ts: CAL = PD + GM,
    // where positive GM is apical to CEJ (recession) and negative GM is coronal.
    const { value, conflict } = buildOrderedConflict({
      key: `${fdi}.${field}.${side}.${i}`,
      kind: 'site',
      field,
      fdi,
      side,
      index: i,
      label: `${fdi} · ${sideLabelZh(fdi, side)} ${siteCode(fdi, side, i)} · ${fieldUpper}`,
      entries,
      strategy,
      resolutions,
      score: (v) => v,
      format: (v) => `${v}mm`,
    });
    result[i] = value;
    conflicts.push(conflict);
  }
  return result;
}

function mergeBoolTriple(params: {
  fdi: number;
  side: 'buccal' | 'lingual';
  dataField: 'bleeding_buccal' | 'bleeding_lingual';
  activeSources: Array<{ source: MergeSourceChart; tooth: ToothData; orderIndex: number }>;
  strategy: MergeStrategy;
  resolutions: Record<string, string>;
  conflicts: ConflictItem[];
}): BoolTriple | null {
  const { fdi, side, dataField, activeSources, strategy, resolutions, conflicts } = params;
  // Only sources that actually examined BOP on this side participate;
  // null/undefined stays unexamined (never silently treated as false).
  const examined = activeSources
    .map(({ source, tooth, orderIndex }) => ({
      sourceId: source.id,
      chartDate: source.chart_date,
      orderIndex,
      value: normalizeBoolTriple(tooth[dataField]),
    }))
    .filter((e): e is { sourceId: string; chartDate: string; orderIndex: number; value: BoolTriple } =>
      e.value !== null,
    );
  if (examined.length === 0) return null;

  const result: BoolTriple = [false, false, false];
  for (let i = 0; i < 3; i += 1) {
    const entries = examined.map((e) => ({
      sourceId: e.sourceId,
      chartDate: e.chartDate,
      orderIndex: e.orderIndex,
      value: Boolean(e.value[i]),
    }));
    const distinct = new Set(entries.map((e) => e.value));
    if (distinct.size === 1) {
      result[i] = entries[0].value;
      continue;
    }

    const { value, conflict } = buildOrderedConflict({
      key: `${fdi}.bop.${side}.${i}`,
      kind: 'site',
      field: 'bop',
      fdi,
      side,
      index: i,
      label: `${fdi} · ${sideLabelZh(fdi, side)} ${siteCode(fdi, side, i)} · BOP`,
      entries,
      strategy,
      resolutions,
      score: (v) => (v ? 1 : 0),
      format: (v) => (v ? '阳性 (+)' : '阴性 (−)'),
    });
    result[i] = value;
    conflicts.push(conflict);
  }
  return result;
}

function mergePlaque(params: {
  fdi: number;
  activeSources: Array<{ source: MergeSourceChart; tooth: ToothData; orderIndex: number }>;
  strategy: MergeStrategy;
  resolutions: Record<string, string>;
  conflicts: ConflictItem[];
}): PlaqueQuad {
  const { fdi, activeSources, strategy, resolutions, conflicts } = params;
  const result: PlaqueQuad = [null, null, null, null];

  for (let i = 0; i < 4; i += 1) {
    // Only sources that examined this specific PI site participate (null excluded).
    const entries = activeSources
      .map(({ source, tooth, orderIndex }) => ({
        sourceId: source.id,
        chartDate: source.chart_date,
        orderIndex,
        value: normalizePlaque(tooth.plaque)[i],
      }))
      .filter((e): e is { sourceId: string; chartDate: string; orderIndex: number; value: boolean } =>
        e.value !== null,
      );
    if (entries.length === 0) {
      result[i] = null;
      continue;
    }
    const distinct = new Set(entries.map((e) => e.value));
    if (distinct.size === 1) {
      result[i] = entries[0].value;
      continue;
    }
    const side: 'buccal' | 'lingual' = i < 3 ? 'buccal' : 'lingual';
    const { value, conflict } = buildOrderedConflict({
      key: `${fdi}.pi.${i}`,
      kind: 'site',
      field: 'pi',
      fdi,
      side,
      index: i,
      label: `${fdi} · ${sideLabelZh(fdi, side)} ${PLAQUE_SITE_SHORT[i]} · PI`,
      entries,
      strategy,
      resolutions,
      score: (v) => (v ? 1 : 0),
      format: (v) => (v ? '阳性 (+)' : '阴性 (−)'),
    });
    result[i] = value;
    conflicts.push(conflict);
  }
  return result;
}

function mergeSupSideSources(params: {
  fdi: number;
  side: 'buccal' | 'lingual';
  activeSources: Array<{ source: MergeSourceChart; tooth: ToothData; orderIndex: number }>;
  strategy: MergeStrategy;
  resolutions: Record<string, string>;
  conflicts: ConflictItem[];
}): BoolTriple | null {
  const { fdi, side, activeSources, strategy, resolutions, conflicts } = params;
  const dataField = side === 'buccal' ? 'suppuration_buccal' : 'suppuration_lingual';
  // Only sources that actually examined SUP on this side participate;
  // null/undefined stays unexamined (never silently treated as false).
  const examined = activeSources
    .map(({ source, tooth, orderIndex }) => ({
      sourceId: source.id,
      chartDate: source.chart_date,
      orderIndex,
      value: normalizeSuppurationTriple(tooth[dataField]),
    }))
    .filter((e): e is { sourceId: string; chartDate: string; orderIndex: number; value: BoolTriple } =>
      e.value !== null,
    );
  if (examined.length === 0) return null;

  const result: [boolean, boolean, boolean] = [false, false, false];
  for (let i = 0; i < 3; i += 1) {
    const entries = examined.map((e) => ({
      sourceId: e.sourceId,
      chartDate: e.chartDate,
      orderIndex: e.orderIndex,
      value: Boolean(e.value[i]),
    }));
    const distinct = new Set(entries.map((e) => e.value));
    if (distinct.size === 1) {
      result[i] = entries[0].value;
      continue;
    }
    const { value, conflict } = buildOrderedConflict({
      key: `${fdi}.sup.${side}.${i}`,
      kind: 'site',
      field: 'sup',
      fdi,
      side,
      index: i,
      label: `${fdi} · ${sideLabelZh(fdi, side)} ${siteCode(fdi, side, i)} · SUP`,
      entries,
      strategy,
      resolutions,
      // Positive wins under 'worst'.
      score: (v) => (v ? 1 : 0),
      format: (v) => (v ? '阳性 (+)' : '阴性 (−)'),
    });
    result[i] = value;
    conflicts.push(conflict);
  }
  return result;
}

function mergeFurcationSide(params: {
  fdi: number;
  side: 'buccal' | 'lingual';
  activeSources: Array<{ source: MergeSourceChart; tooth: ToothData; orderIndex: number }>;
  strategy: MergeStrategy;
  resolutions: Record<string, string>;
  conflicts: ConflictItem[];
}): Array<number | null> | null {
  const { fdi, side, activeSources, strategy, resolutions, conflicts } = params;
  if (!isMolar(fdi)) return null;
  const count = side === 'lingual' && isUpperMolar(fdi) ? 2 : 1;
  const dataField = side === 'buccal' ? 'furcation_buccal' : 'furcation_lingual';
  // Implants have no root furcation.
  const eligible = activeSources.filter((s) => s.tooth.tooth_type !== 'implant');
  if (eligible.length === 0) return null;

  const result: Array<number | null> = Array<number | null>(count).fill(null);
  for (let i = 0; i < count; i += 1) {
    const entries = eligible
      .map(({ source, tooth, orderIndex }) => ({
        sourceId: source.id,
        chartDate: source.chart_date,
        orderIndex,
        value: tooth[dataField]?.[i] ?? null,
      }))
      .filter((e): e is { sourceId: string; chartDate: string; orderIndex: number; value: number } =>
        e.value != null && Number.isFinite(e.value),
      );

    if (entries.length === 0) {
      result[i] = null;
      continue;
    }
    const distinct = new Set(entries.map((e) => e.value));
    if (distinct.size === 1) {
      result[i] = entries[0].value;
      continue;
    }

    const posLabel = count > 1 ? ` ${SITE_LABELS_ZH[i === 0 ? 0 : 2]}` : '';
    const { value, conflict } = buildOrderedConflict({
      key: `${fdi}.furc.${side}.${i}`,
      kind: 'furc',
      field: 'furc',
      fdi,
      side,
      index: i,
      label: `${fdi} · ${sideLabelZh(fdi, side)}${posLabel} · FURC`,
      entries,
      strategy,
      resolutions,
      score: (v) => v,
      format: (v) => `FURC ${FURC_ROMAN[v] ?? v}`,
    });
    result[i] = value;
    conflicts.push(conflict);
  }
  return result.every((v) => v == null) ? null : result;
}

/**
 * Pure derivation of a merged periodontal chart from 2+ source exams.
 * Never mutates the source charts.
 */
export function deriveMerge(
  sources: readonly MergeSourceChart[],
  strategy: MergeStrategy = 'worst',
  resolutions: Record<string, string> = {},
): DerivedMergeResult {
  const orderedSources = sortSourcesChronologically(
    sources.map((s) => ({ ...s, data: buildChartData(s.data) })),
  );
  const defaultDisplayDate = orderedSources[0]?.chart_date ?? '';
  const conflicts: ConflictItem[] = [];
  const data: ChartData = {};

  for (const fdi of ALL_TEETH) {
    const fdiKey = String(fdi);
    const perSource = orderedSources.map((source, orderIndex) => {
      const tooth = source.data[fdiKey] ?? createDefaultToothData();
      return {
        source,
        tooth,
        orderIndex,
        blank: isBlankTooth(tooth),
        missing: tooth.tooth_type === 'missing',
      };
    });

    // 1. Resolve tooth type.
    const withData = perSource.filter((s) => !s.blank);
    let resolvedType: ToothType;

    if (withData.length === 0) {
      resolvedType = 'natural';
    } else if (withData.length === 1) {
      // Only one source recorded anything (including 'missing') on this tooth: silent complement.
      resolvedType = withData[0].tooth.tooth_type;
    } else {
      const distinctTypes = new Set(withData.map((s) => s.tooth.tooth_type));
      if (distinctTypes.size === 1) {
        resolvedType = withData[0].tooth.tooth_type;
      } else {
        const hasMissing = withData.some((s) => s.missing);
        const hasNonMissing = withData.some((s) => !s.missing);
        const minOrder = Math.min(...withData.map((s) => s.orderIndex));
        const maxOrder = Math.max(...withData.map((s) => s.orderIndex));

        let defaultEntry: (typeof withData)[number];
        if (strategy === 'earliest') {
          defaultEntry = withData[0];
        } else if (strategy === 'worst' && hasMissing && hasNonMissing) {
          // Spec: missing vs has-data preserves non-missing (avoids losing measurements).
          const nonMissing = withData.filter((s) => !s.missing);
          defaultEntry = nonMissing[nonMissing.length - 1];
        } else {
          // Tooth type has no severity order: default latest.
          defaultEntry = withData[withData.length - 1];
        }

        const conflictKey = `${fdi}.tooth_type`;
        const resolvedId = resolutions[conflictKey];
        const validResolved =
          resolvedId !== undefined && withData.some((s) => s.source.id === resolvedId);
        const adoptedId = validResolved ? resolvedId : defaultEntry.source.id;
        const adoptedEntry = withData.find((s) => s.source.id === adoptedId) ?? defaultEntry;
        resolvedType = adoptedEntry.tooth.tooth_type;

        conflicts.push({
          key: conflictKey,
          kind: 'tooth_type',
          field: 'tooth_type',
          fdi,
          label: `${fdi} · 牙型`,
          options: withData.map((s) => ({
            sourceId: s.source.id,
            chartDate: s.source.chart_date,
            value: s.tooth.tooth_type,
            displayValue:
              hasMissing && hasNonMissing && !s.missing
                ? `${TOOTH_TYPE_LABELS[s.tooth.tooth_type]}（有数据）`
                : TOOTH_TYPE_LABELS[s.tooth.tooth_type],
            isWorst: false,
            isLatest: s.orderIndex === maxOrder,
            isEarliest: s.orderIndex === minOrder,
          })),
          worstSourceId: null,
          defaultSourceId: defaultEntry.source.id,
          adoptedSourceId: adoptedId,
          resolved: validResolved,
        });
      }
    }

    if (resolvedType === 'missing') {
      data[fdiKey] = { ...createDefaultToothData(), tooth_type: 'missing' };
      continue;
    }

    // Only non-missing sources contribute clinical measurements.
    const activeSources = perSource.filter((s) => !s.missing);

    // 2. Mobility (tooth-level).
    let mobility: number | null = null;
    const mobEntries = activeSources
      .map(({ source, tooth, orderIndex }) => ({
        sourceId: source.id,
        chartDate: source.chart_date,
        orderIndex,
        value: tooth.mobility ?? null,
      }))
      .filter((e): e is { sourceId: string; chartDate: string; orderIndex: number; value: number } =>
        e.value != null && Number.isFinite(e.value),
      );
    if (mobEntries.length > 0) {
      const distinct = new Set(mobEntries.map((e) => e.value));
      if (distinct.size === 1) {
        mobility = mobEntries[0].value;
      } else {
        const merged = buildOrderedConflict({
          key: `${fdi}.mob`,
          kind: 'mob',
          field: 'mob',
          fdi,
          label: `${fdi} · MOB 松动度`,
          entries: mobEntries,
          strategy,
          resolutions,
          score: (v) => v,
          format: (v) => `MOB ${MOB_ROMAN[v] ?? v}`,
        });
        mobility = merged.value;
        conflicts.push(merged.conflict);
      }
    }

    // 3. Site-level PD / GM / BOP / PI.
    const probing_depth_buccal = mergeNumericTriple({
      fdi,
      side: 'buccal',
      field: 'pd',
      dataField: 'probing_depth_buccal',
      activeSources,
      strategy,
      resolutions,
      conflicts,
    });
    const probing_depth_lingual = mergeNumericTriple({
      fdi,
      side: 'lingual',
      field: 'pd',
      dataField: 'probing_depth_lingual',
      activeSources,
      strategy,
      resolutions,
      conflicts,
    });
    const recession_buccal = mergeNumericTriple({
      fdi,
      side: 'buccal',
      field: 'gm',
      dataField: 'recession_buccal',
      activeSources,
      strategy,
      resolutions,
      conflicts,
    });
    const recession_lingual = mergeNumericTriple({
      fdi,
      side: 'lingual',
      field: 'gm',
      dataField: 'recession_lingual',
      activeSources,
      strategy,
      resolutions,
      conflicts,
    });
    const bleeding_buccal = mergeBoolTriple({
      fdi,
      side: 'buccal',
      dataField: 'bleeding_buccal',
      activeSources,
      strategy,
      resolutions,
      conflicts,
    });
    const bleeding_lingual = mergeBoolTriple({
      fdi,
      side: 'lingual',
      dataField: 'bleeding_lingual',
      activeSources,
      strategy,
      resolutions,
      conflicts,
    });
    const suppuration_buccal = mergeSupSideSources({
      fdi,
      side: 'buccal',
      activeSources,
      strategy,
      resolutions,
      conflicts,
    });
    const suppuration_lingual = mergeSupSideSources({
      fdi,
      side: 'lingual',
      activeSources,
      strategy,
      resolutions,
      conflicts,
    });
    const plaque = mergePlaque({ fdi, activeSources, strategy, resolutions, conflicts });

    // KTW (buccal single value): smaller is worse; |max - min| >= 2 flags review.
    let keratinized_tissue_width: number | null = null;
    const ktwEntries = activeSources
      .map(({ source, tooth, orderIndex }) => ({
        sourceId: source.id,
        chartDate: source.chart_date,
        orderIndex,
        value: normalizeKtw(tooth.keratinized_tissue_width),
      }))
      .filter((e): e is { sourceId: string; chartDate: string; orderIndex: number; value: number } =>
        e.value != null,
      );
    if (ktwEntries.length > 0) {
      const distinct = new Set(ktwEntries.map((e) => e.value));
      if (distinct.size === 1) {
        keratinized_tissue_width = ktwEntries[0].value;
      } else {
        const minVal = Math.min(...ktwEntries.map((e) => e.value));
        const maxVal = Math.max(...ktwEntries.map((e) => e.value));
        const needsReview = maxVal - minVal >= KTW_CONFLICT_REVIEW_DIFF;
        const mergedKtw = buildOrderedConflict({
          key: `${fdi}.ktw`,
          kind: 'ktw',
          field: 'ktw',
          fdi,
          side: 'buccal',
          label: needsReview
            ? `${fdi} · 颊侧 · ${resolvedType === 'implant' ? 'KMW' : 'KTW'}（差值 ${maxVal - minVal} mm ≥2，请复核）`
            : `${fdi} · 颊侧 · ${resolvedType === 'implant' ? 'KMW' : 'KTW'}`,
          entries: ktwEntries,
          strategy,
          resolutions,
          // Smaller KTW is clinically worse (0 mm worst).
          score: (v) => -v,
          format: (v) => `${v}mm`,
        });
        keratinized_tissue_width = mergedKtw.value;
        mergedKtw.conflict.needsReview = needsReview;
        conflicts.push(mergedKtw.conflict);
      }
    }

    // 4. Furcation (cleared if resolved tooth is implant).
    const furcation_buccal =
      resolvedType === 'implant'
        ? null
        : mergeFurcationSide({ fdi, side: 'buccal', activeSources, strategy, resolutions, conflicts });
    const furcation_lingual =
      resolvedType === 'implant'
        ? null
        : mergeFurcationSide({ fdi, side: 'lingual', activeSources, strategy, resolutions, conflicts });

    const mergedTooth: ToothData = {
      tooth_type: resolvedType,
      mobility,
      probing_depth_buccal,
      bleeding_buccal,
      recession_buccal,
      probing_depth_lingual,
      bleeding_lingual,
      recession_lingual,
      furcation_buccal,
      furcation_lingual,
      plaque,
      keratinized_tissue_width,
      suppuration_buccal,
      suppuration_lingual,
    };
    data[fdiKey] = mergedTooth;
  }

  // 5. PRA snapshot inputs (three fields, worst wins; PRA itself is recomputed from merged data).
  let boneLossPercent: number | null = null;
  const boneEntries = orderedSources
    .map((s, orderIndex) => ({
      sourceId: s.id,
      chartDate: s.chart_date,
      orderIndex,
      value: s.bone_loss_percent,
    }))
    .filter((e): e is { sourceId: string; chartDate: string; orderIndex: number; value: number } =>
      e.value != null && Number.isFinite(e.value),
    );
  if (boneEntries.length > 0) {
    if (new Set(boneEntries.map((e) => e.value)).size === 1) {
      boneLossPercent = boneEntries[0].value;
    } else {
      const merged = buildOrderedConflict({
        key: 'pra.bone_loss_percent',
        kind: 'pra',
        field: 'bone_loss_percent',
        label: 'PRA · 最大骨吸收',
        entries: boneEntries,
        strategy,
        resolutions,
        score: (v) => v,
        format: (v) => `${v}%`,
      });
      boneLossPercent = merged.value;
      conflicts.push(merged.conflict);
    }
  }

  let smoking: SmokingStatus = '';
  const smokingEntries = orderedSources
    .map((s, orderIndex) => ({
      sourceId: s.id,
      chartDate: s.chart_date,
      orderIndex,
      value: s.smoking,
    }))
    .filter((e): e is { sourceId: string; chartDate: string; orderIndex: number; value: Exclude<SmokingStatus, ''> } =>
      e.value !== '',
    );
  if (smokingEntries.length > 0) {
    if (new Set(smokingEntries.map((e) => e.value)).size === 1) {
      smoking = smokingEntries[0].value;
    } else {
      const merged = buildOrderedConflict({
        key: 'pra.smoking',
        kind: 'pra',
        field: 'smoking',
        label: 'PRA · 吸烟',
        entries: smokingEntries,
        strategy,
        resolutions,
        score: (v) => SMOKING_RANK[v],
        format: (v) => SMOKING_LABELS[v],
      });
      smoking = merged.value;
      conflicts.push(merged.conflict);
    }
  }

  let systemic: SystemicFactor = '';
  const systemicEntries = orderedSources
    .map((s, orderIndex) => ({
      sourceId: s.id,
      chartDate: s.chart_date,
      orderIndex,
      value: s.systemic,
    }))
    .filter((e): e is { sourceId: string; chartDate: string; orderIndex: number; value: Exclude<SystemicFactor, ''> } =>
      e.value !== '',
    );
  if (systemicEntries.length > 0) {
    if (new Set(systemicEntries.map((e) => e.value)).size === 1) {
      systemic = systemicEntries[0].value;
    } else {
      const merged = buildOrderedConflict({
        key: 'pra.systemic',
        kind: 'pra',
        field: 'systemic',
        label: 'PRA · 全身/遗传',
        entries: systemicEntries,
        strategy,
        resolutions,
        score: (v) => SYSTEMIC_RANK[v],
        format: (v) => SYSTEMIC_LABELS[v],
      });
      systemic = merged.value;
      conflicts.push(merged.conflict);
    }
  }

  let smokingCigsPerDay: number | null = null;
  const cigsEntries = orderedSources
    .map((s, orderIndex) => ({
      sourceId: s.id,
      chartDate: s.chart_date,
      orderIndex,
      value: s.smoking_cigs_per_day ?? null,
    }))
    .filter(
      (e): e is { sourceId: string; chartDate: string; orderIndex: number; value: number } =>
        e.value != null && Number.isFinite(e.value),
    );
  if (cigsEntries.length > 0) {
    if (new Set(cigsEntries.map((e) => e.value)).size === 1) {
      smokingCigsPerDay = cigsEntries[0].value;
    } else {
      const merged = buildOrderedConflict({
        key: 'pra.smoking_cigs_per_day',
        kind: 'pra',
        field: 'smoking_cigs_per_day',
        label: 'PRA · 每日吸烟支数',
        entries: cigsEntries,
        strategy,
        resolutions,
        score: (v) => v,
        format: (v) => `${v} 支/天`,
      });
      smokingCigsPerDay = merged.value;
      conflicts.push(merged.conflict);
    }
  }

  let hba1c: number | null = null;
  const hba1cEntries = orderedSources
    .map((s, orderIndex) => ({
      sourceId: s.id,
      chartDate: s.chart_date,
      orderIndex,
      value: s.hba1c ?? null,
    }))
    .filter(
      (e): e is { sourceId: string; chartDate: string; orderIndex: number; value: number } =>
        e.value != null && Number.isFinite(e.value),
    );
  if (hba1cEntries.length > 0) {
    if (new Set(hba1cEntries.map((e) => e.value)).size === 1) {
      hba1c = hba1cEntries[0].value;
    } else {
      const merged = buildOrderedConflict({
        key: 'pra.hba1c',
        kind: 'pra',
        field: 'hba1c',
        label: 'PRA · HbA1c',
        entries: hba1cEntries,
        strategy,
        resolutions,
        score: (v) => v,
        format: (v) => `${v}%`,
      });
      hba1c = merged.value;
      conflicts.push(merged.conflict);
    }
  }

  // 6. Visible items: union of all sources + auto-reveal KTW/SUP if data exists.
  const unionItems = new Set<PerioItem>();
  for (const s of orderedSources) {
    for (const item of normalizeVisibleItems(s.visible_items)) {
      unionItems.add(item);
    }
  }
  const visibleItems = autoRevealDataItems([...unionItems], data);

  const conflictByKey: Record<string, ConflictItem> = {};
  for (const c of conflicts) conflictByKey[c.key] = c;

  return {
    data,
    praInputs: { boneLossPercent, smoking, smokingCigsPerDay, systemic, hba1c },
    visibleItems,
    conflicts,
    orderedSources,
    defaultDisplayDate,
    conflictByKey,
  };
}

/**
 * After source charts are deleted or synced away, recompute merged views:
 * - remaining >= 2: keep view with pruned sourceIds and valid resolutions
 * - remaining <= 1: automatically dissolve (remove view)
 */
export function pruneMergedViews(
  views: readonly MergedView[],
  existingChartIds: ReadonlySet<string>,
): { nextViews: MergedView[]; dissolvedCount: number } {
  const nextViews: MergedView[] = [];
  let dissolvedCount = 0;

  for (const view of views) {
    const remaining = view.sourceIds.filter((id) => existingChartIds.has(id));
    if (remaining.length < 2) {
      dissolvedCount += 1;
      continue;
    }
    if (remaining.length === view.sourceIds.length) {
      nextViews.push(view);
      continue;
    }
    const remainingSet = new Set(remaining);
    const nextResolutions: Record<string, string> = {};
    for (const [k, sourceId] of Object.entries(view.resolutions)) {
      if (remainingSet.has(sourceId)) nextResolutions[k] = sourceId;
    }
    nextViews.push({
      ...view,
      sourceIds: remaining,
      resolutions: nextResolutions,
    });
  }

  return { nextViews, dissolvedCount };
}

export type DisplayChartEntry<T extends { id: string; chart_date: string }> =
  | { kind: 'single'; chart: T; sortDate: string }
  | { kind: 'merged'; view: MergedView; sources: T[]; sortDate: string };

/**
 * Build the sidebar display list sorted by date descending (displayDate for
 * merged items, chart_date for standalone items). Source charts belonging to
 * a merged view are excluded from top-level entries (they render indented
 * inside their merged item when expanded).
 */
export function buildDisplayChartList<T extends { id: string; chart_date: string }>(
  charts: readonly T[],
  mergedViews: readonly MergedView[],
): DisplayChartEntry<T>[] {
  const chartById = new Map(charts.map((c) => [c.id, c]));
  const mergedSourceIds = new Set<string>();
  const entries: DisplayChartEntry<T>[] = [];

  for (const view of mergedViews) {
    const sources = view.sourceIds
      .map((id) => chartById.get(id))
      .filter((c): c is T => Boolean(c))
      .sort((a, b) => b.chart_date.localeCompare(a.chart_date));
    if (sources.length < 2) continue;
    sources.forEach((s) => mergedSourceIds.add(s.id));
    entries.push({
      kind: 'merged',
      view,
      sources,
      sortDate: view.displayDate,
    });
  }

  for (const chart of charts) {
    if (mergedSourceIds.has(chart.id)) continue;
    entries.push({
      kind: 'single',
      chart,
      sortDate: chart.chart_date,
    });
  }

  // Descending by date (matching the existing chart list where newest is first).
  // When dates tie, place merged items before standalone items.
  return entries.sort((a, b) => {
    const cmp = b.sortDate.localeCompare(a.sortDate);
    if (cmp !== 0) return cmp;
    if (a.kind !== b.kind) return a.kind === 'merged' ? -1 : 1;
    return 0;
  });
}

/** Return the set of chart IDs already belonging to any merged view. */
export function getMergedSourceIdSet(views: readonly MergedView[]): Set<string> {
  const ids = new Set<string>();
  for (const v of views) {
    for (const id of v.sourceIds) ids.add(id);
  }
  return ids;
}
