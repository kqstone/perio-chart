import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  type ChartData,
} from '@kqstone/perio-chart';
import type { PraInputs } from './pra';

const KNOWN_TEETH = new Set<string>(
  [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT].map(String),
);

const KNOWN_TOOTH_FIELDS = new Set<string>([
  'tooth_type',
  'mobility',
  'probing_depth_buccal',
  'bleeding_buccal',
  'recession_buccal',
  'probing_depth_lingual',
  'bleeding_lingual',
  'recession_lingual',
  'furcation_buccal',
  'furcation_lingual',
  'plaque',
  'keratinized_tissue_width',
  'suppuration_buccal',
  'suppuration_lingual',
]);

const NULLABLE_ARRAY_FIELDS = [
  'probing_depth_buccal',
  'probing_depth_lingual',
  'recession_buccal',
  'recession_lingual',
  'furcation_buccal',
  'furcation_lingual',
] as const;

const BOOLEAN_ARRAY_FIELDS = [
  'bleeding_buccal',
  'bleeding_lingual',
  'suppuration_buccal',
  'suppuration_lingual',
] as const;

/** Local calendar date formatted as YYYY-MM-DD (avoids UTC midnight drift). */
export function getLocalTodayDate(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Validate a strict YYYY-MM-DD calendar date string. */
export function isValidDateKey(value?: string | null): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return (
    date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
  );
}

/**
 * Returns true only when `chartDate` is a valid YYYY-MM-DD equal to local today.
 * Missing or malformed dates are conservatively treated as non-today (false).
 */
export function isChartToday(
  chartDate?: string | null,
  today: string = getLocalTodayDate(),
): boolean {
  if (!chartDate) return false;
  const trimmed = chartDate.trim();
  if (!isValidDateKey(trimmed)) return false;
  return trimmed === today;
}

/**
 * Pick the chart_date to assign when creating a new record from a QR scan:
 * valid metadata chart_date when present, otherwise local today.
 */
export function resolveQrNewChartDate(
  decodedDate?: string | null,
  today: string = getLocalTodayDate(),
): string {
  if (decodedDate && isValidDateKey(decodedDate)) {
    return decodedDate.trim();
  }
  return today;
}

/**
 * Returns true only when a chart contains no clinical data and no PRA inputs.
 * - PD/GM: any non-null/non-undefined value (including 0 and negative GM) => non-empty.
 * - BOP/SUP: any examined side (non-null/non-undefined array, even all false) => non-empty.
 * - PI: any examined site (true or false, i.e. non-null/non-undefined) => non-empty.
 * - tooth_type !== 'natural' => non-empty.
 * - mobility / furcation: any non-null/non-undefined value (including 0) => non-empty.
 * - PRA: boneLossPercent != null (including 0), or smoking/systemic non-empty => non-empty.
 * - Unknown tooth keys or malformed/unexpected non-null fields => conservatively non-empty.
 */
export function isChartContentEmpty(
  data: ChartData | null | undefined,
  pra?: PraInputs | null,
): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return false;
  }

  for (const [fdi, rawTooth] of Object.entries(data)) {
    if (!KNOWN_TEETH.has(fdi)) return false;
    if (!rawTooth || typeof rawTooth !== 'object' || Array.isArray(rawTooth)) {
      return false;
    }

    const tooth = rawTooth as unknown as Record<string, unknown>;
    for (const [field, value] of Object.entries(tooth)) {
      if (!KNOWN_TOOTH_FIELDS.has(field) && value !== null && value !== undefined) {
        return false;
      }
    }

    if (tooth.tooth_type !== 'natural') return false;

    if (tooth.mobility !== null && tooth.mobility !== undefined) {
      return false;
    }

    if (tooth.keratinized_tissue_width !== null && tooth.keratinized_tissue_width !== undefined) {
      return false;
    }

    for (const field of NULLABLE_ARRAY_FIELDS) {
      const value = tooth[field];
      if (value === null || value === undefined) continue;
      if (!Array.isArray(value)) return false;
      if (value.some((entry) => entry !== null && entry !== undefined)) {
        return false;
      }
    }

    for (const field of BOOLEAN_ARRAY_FIELDS) {
      const value = tooth[field];
      if (value !== null && value !== undefined) {
        return false;
      }
    }

    const plaque = tooth.plaque;
    if (plaque !== null && plaque !== undefined) {
      if (!Array.isArray(plaque)) return false;
      if (plaque.some((entry) => entry !== null && entry !== undefined)) {
        return false;
      }
    }
  }

  if (pra) {
    if (pra.boneLossPercent !== null && pra.boneLossPercent !== undefined) {
      return false;
    }
    if (pra.smoking !== '' && pra.smoking !== null && pra.smoking !== undefined) {
      return false;
    }
    if (pra.systemic !== '' && pra.systemic !== null && pra.systemic !== undefined) {
      return false;
    }
  }

  return true;
}

export interface ChartContentSummary {
  teethCount: number;
  itemCount: number;
  labels: string[];
}

/** Human-readable summary of recorded chart contents for the overwrite confirmation modal. */
export function summarizeChartContent(
  data: ChartData | null | undefined,
  pra?: PraInputs | null,
): ChartContentSummary {
  let teethCount = 0;
  let itemCount = 0;
  const labelSet = new Set<string>();

  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [fdi, rawTooth] of Object.entries(data)) {
      if (!KNOWN_TEETH.has(fdi) || !rawTooth || typeof rawTooth !== 'object' || Array.isArray(rawTooth)) {
        teethCount += 1;
        itemCount += 1;
        labelSet.add('异常字段');
        continue;
      }
      const tooth = rawTooth as unknown as Record<string, unknown>;
      let toothHasData = false;

      if (tooth.tooth_type !== 'natural') {
        toothHasData = true;
        itemCount += 1;
        labelSet.add('牙体状态');
      }
      if (tooth.mobility !== null && tooth.mobility !== undefined) {
        toothHasData = true;
        itemCount += 1;
        labelSet.add('松动');
      }
      if (tooth.keratinized_tissue_width !== null && tooth.keratinized_tissue_width !== undefined) {
        toothHasData = true;
        itemCount += 1;
        labelSet.add('KTW');
      }
      for (const f of ['suppuration_buccal', 'suppuration_lingual'] as const) {
        const arr = tooth[f];
        if (Array.isArray(arr)) {
          toothHasData = true;
          itemCount += Math.max(1, arr.filter((v) => v === true).length);
          labelSet.add('SUP');
        }
      }
      const pdFields = ['probing_depth_buccal', 'probing_depth_lingual'] as const;
      for (const f of pdFields) {
        const arr = tooth[f];
        if (Array.isArray(arr)) {
          const n = arr.filter((v) => v !== null && v !== undefined).length;
          if (n > 0) {
            toothHasData = true;
            itemCount += n;
            labelSet.add('PD');
          }
        } else if (arr !== null && arr !== undefined) {
          toothHasData = true;
          itemCount += 1;
          labelSet.add('异常字段');
        }
      }
      const gmFields = ['recession_buccal', 'recession_lingual'] as const;
      for (const f of gmFields) {
        const arr = tooth[f];
        if (Array.isArray(arr)) {
          const n = arr.filter((v) => v !== null && v !== undefined).length;
          if (n > 0) {
            toothHasData = true;
            itemCount += n;
            labelSet.add('GM');
          }
        } else if (arr !== null && arr !== undefined) {
          toothHasData = true;
          itemCount += 1;
          labelSet.add('异常字段');
        }
      }
      const furcFields = ['furcation_buccal', 'furcation_lingual'] as const;
      for (const f of furcFields) {
        const arr = tooth[f];
        if (Array.isArray(arr)) {
          const n = arr.filter((v) => v !== null && v !== undefined).length;
          if (n > 0) {
            toothHasData = true;
            itemCount += n;
            labelSet.add('根分叉');
          }
        } else if (arr !== null && arr !== undefined) {
          toothHasData = true;
          itemCount += 1;
          labelSet.add('异常字段');
        }
      }
      for (const f of ['bleeding_buccal', 'bleeding_lingual'] as const) {
        const arr = tooth[f];
        if (Array.isArray(arr)) {
          toothHasData = true;
          itemCount += Math.max(1, arr.filter((v) => v === true).length);
          labelSet.add('BOP');
        }
      }
      if (Array.isArray(tooth.plaque)) {
        const examined = tooth.plaque.filter((v) => v === true || v === false);
        if (examined.length > 0) {
          toothHasData = true;
          itemCount += examined.length;
          labelSet.add('菌斑');
        }
      }
      for (const [field, value] of Object.entries(tooth)) {
        if (!KNOWN_TOOTH_FIELDS.has(field) && value !== null && value !== undefined) {
          toothHasData = true;
          itemCount += 1;
          labelSet.add('异常字段');
        }
      }
      if (toothHasData) teethCount += 1;
    }
  }

  if (pra) {
    let praCount = 0;
    if (pra.boneLossPercent !== null && pra.boneLossPercent !== undefined) praCount += 1;
    if (pra.smoking !== '' && pra.smoking !== null && pra.smoking !== undefined) praCount += 1;
    if (pra.systemic !== '' && pra.systemic !== null && pra.systemic !== undefined) praCount += 1;
    if (praCount > 0) {
      itemCount += praCount;
      labelSet.add('PRA');
    }
  }

  return { teethCount, itemCount, labels: [...labelSet] };
}

export interface QrOverwriteGuardInput {
  hasActiveChart: boolean;
  mergedViewActive: boolean;
  readOnly: boolean;
  chartDate: string | null | undefined;
  chartData: ChartData | null | undefined;
  pra?: PraInputs | null;
  today?: string;
}

export interface QrOverwriteGuardResult {
  canOverwrite: boolean;
  blockReason: 'merged' | 'readonly' | 'no-chart' | null;
  needsConfirm: boolean;
  isNotToday: boolean;
  isNonEmpty: boolean;
  defaultFocus: 'new' | 'cancel' | null;
  message: string;
}

/**
 * Evaluate whether applying a QR scan over the active chart is allowed
 * and whether it requires a confirmation modal.
 * Matrix:
 * - Today + Empty => direct overwrite (needsConfirm: false)
 * - Today + Non-empty => confirm modal, default focus Cancel
 * - Non-today + Empty => confirm modal, default focus Create New
 * - Non-today + Non-empty => confirm modal, default focus Create New
 * Merged-view block always takes priority over confirmation.
 */
export function evaluateQrOverwriteGuard(
  input: QrOverwriteGuardInput,
): QrOverwriteGuardResult {
  const today = input.today ?? getLocalTodayDate();
  if (input.mergedViewActive) {
    return {
      canOverwrite: false,
      blockReason: 'merged',
      needsConfirm: false,
      isNotToday: false,
      isNonEmpty: false,
      defaultFocus: null,
      message: '',
    };
  }
  if (!input.hasActiveChart) {
    return {
      canOverwrite: false,
      blockReason: 'no-chart',
      needsConfirm: false,
      isNotToday: false,
      isNonEmpty: false,
      defaultFocus: null,
      message: '',
    };
  }
  if (input.readOnly) {
    return {
      canOverwrite: false,
      blockReason: 'readonly',
      needsConfirm: false,
      isNotToday: false,
      isNonEmpty: false,
      defaultFocus: null,
      message: '',
    };
  }

  const isNotToday = !isChartToday(input.chartDate, today);
  const isNonEmpty = !isChartContentEmpty(input.chartData, input.pra);
  const needsConfirm = isNotToday || isNonEmpty;

  let defaultFocus: 'new' | 'cancel' | null = null;
  let message = '';
  if (isNotToday && isNonEmpty) {
    defaultFocus = 'new';
    message = '当前表不是今日记录且已有数据，建议新建检查记录以免改动历史档案。';
  } else if (isNotToday) {
    defaultFocus = 'new';
    message = '当前表不是今日记录，确认是否直接覆盖？';
  } else if (isNonEmpty) {
    defaultFocus = 'cancel';
    message = '当前表已有录入数据，覆盖后原数据将被替换。';
  }

  return {
    canOverwrite: true,
    blockReason: null,
    needsConfirm,
    isNotToday,
    isNonEmpty,
    defaultFocus,
    message,
  };
}

export type OpenPatientMode = 'enter' | 'explicit' | 'refresh' | 'delete';

/**
 * Determine which chart ID (if any) `openPatient` should select.
 * - `enter`: opening an existing patient from list / hospital plugin => never auto-open a chart.
 * - `explicit`: opening a specific newly created / requested chart => open if present.
 * - `refresh`: refreshing the same patient (takeover / sync reload) => keep current if still present.
 * - `delete`: after deleting a chart => return to unselected empty state.
 */
export function resolveOpenChartTarget(
  mode: OpenPatientMode,
  charts: readonly { id: string }[],
  options: { preferredChartId?: string; currentChartId?: string | null } = {},
): string | null {
  if (charts.length === 0) return null;
  if (mode === 'enter' || mode === 'delete') return null;
  if (mode === 'explicit') {
    const id = options.preferredChartId;
    return id && charts.some((c) => c.id === id) ? id : null;
  }
  const currentId = options.currentChartId ?? options.preferredChartId;
  return currentId && charts.some((c) => c.id === currentId) ? currentId : null;
}
