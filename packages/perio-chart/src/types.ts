// Type definitions for Periodontal Chart

export type ToothType = 'natural' | 'implant' | 'crown' | 'bridge' | 'removable' | 'missing';

/** One recorded site value; null = not recorded (blank), 0 = measured zero. */
export type SiteValue = number | null;
export type SiteTriple = [SiteValue, SiteValue, SiteValue];

export const KTW_MIN = 0;
export const KTW_MAX = 15;

export interface ToothData {
  tooth_type: ToothType;
  mobility?: number | null;            // 0-3
  // Buccal side (颊侧): MB, B, DB
  probing_depth_buccal: SiteTriple;
  bleeding_buccal: [boolean, boolean, boolean];
  recession_buccal: SiteTriple;
  // Lingual side (舌侧): ML, L, DL
  probing_depth_lingual: SiteTriple;
  bleeding_lingual: [boolean, boolean, boolean];
  recession_lingual: SiteTriple;
  // Furcation — stored separately by side
  // Upper molars: furcation_buccal=[B] (1 site), furcation_lingual=[ML, DL] (2 sites)
  // Lower molars: furcation_buccal=[B] (1 site), furcation_lingual=[L] (1 site)
  // Values: 0=none, 1=I, 2=II, 3=III, 4=IV; null entrance = not recorded (blank)
  furcation_buccal?: Array<number | null> | null;
  furcation_lingual?: Array<number | null> | null;
  // Plaque / PCR: 4 sites [mesial, buccal, distal, lingual]
  plaque?: [boolean, boolean, boolean, boolean];
  // Keratinized tissue width (KTW, KMW for implants): buccal mid value, integer 0-15mm.
  // null / undefined = not recorded; 0 = measured 0 mm (no keratinized tissue).
  keratinized_tissue_width?: number | null;
  // Suppuration (SUP): 6 sites [MB, B, DB] / [ML, L, DL].
  // Omitted / undefined = not examined (legacy data); array = examined (all false = negative).
  suppuration_buccal?: [boolean, boolean, boolean];
  suppuration_lingual?: [boolean, boolean, boolean];
}

export type ChartData = Record<string, ToothData>;

// FDI tooth layout for display
// Upper jaw: patient's right (18→11) | midline | patient's left (21→28)
// Lower jaw: patient's right (48→41) | midline | patient's left (31→38)

export const UPPER_TEETH_LEFT_TO_RIGHT = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
export const LOWER_TEETH_LEFT_TO_RIGHT = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];

// Site triples are stored anatomically [mesial, center, distal] for every
// tooth. On screen the patient's right quadrants (18-11, 48-41) sit left of
// the midline with mesial towards it, so their cells/markers must render
// distal-first: display order [2, 1, 0]. Left quadrants render [0, 1, 2].
// Data, QR and DSL order never change; only rendering uses this.
export const isRightSideTooth = (fdi: number) => {
  const quadrant = Math.floor(fdi / 10);
  return quadrant === 1 || quadrant === 4;
};
const SITE_ORDER_LEFT: readonly [number, number, number] = [0, 1, 2];
const SITE_ORDER_RIGHT: readonly [number, number, number] = [2, 1, 0];
export const siteDisplayOrder = (
  fdi: number,
): readonly [number, number, number] =>
  isRightSideTooth(fdi) ? SITE_ORDER_RIGHT : SITE_ORDER_LEFT;

// Molars that have furcation
const UPPER_MOLARS = new Set([16, 17, 18, 26, 27, 28]);
const LOWER_MOLARS = new Set([36, 37, 38, 46, 47, 48]);
export const isMolar = (fdi: number) => UPPER_MOLARS.has(fdi) || LOWER_MOLARS.has(fdi);
export const isUpperMolar = (fdi: number) => UPPER_MOLARS.has(fdi);

// Tooth icon lookup
export const TOOTH_TYPE_CONFIG: Record<ToothType, { label: string; symbol: string; className: string }> = {
  natural:   { label: '天然牙', symbol: '🦷', className: 'natural-tooth'  },
  implant:   { label: '种植体', symbol: '⬛', className: 'implant-tooth'  },
  crown:     { label: '冠修复', symbol: '👑', className: 'crown-tooth'    },
  bridge:    { label: '桥体',   symbol: '🌉', className: 'bridge-tooth'   },
  removable: { label: '活动义齿', symbol: '↕', className: 'removable-tooth' },
  missing:   { label: '缺失',   symbol: '✕',  className: 'missing-tooth'  },
};

export const createDefaultToothData = (): ToothData => ({
  tooth_type: 'natural',
  mobility: null,
  probing_depth_buccal: [null, null, null],
  bleeding_buccal: [false, false, false],
  recession_buccal: [null, null, null],
  probing_depth_lingual: [null, null, null],
  bleeding_lingual: [false, false, false],
  recession_lingual: [null, null, null],
  furcation_buccal: null,
  furcation_lingual: null,
  plaque: [false, false, false, false],
  keratinized_tissue_width: null,
});

const plaqueBit = (value: unknown): boolean => {
  if (typeof value === 'number') {
    return value > 0;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') {
      return false;
    }
    const numeric = Number(trimmed);
    if (!Number.isNaN(numeric)) {
      return numeric > 0;
    }
    return ['true', '+', 'x', 'y'].includes(trimmed.toLowerCase());
  }
  return Boolean(value);
};

export const normalizePlaque = (raw?: unknown): [boolean, boolean, boolean, boolean] => {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [false, false, false, false];
  }
  const bits = raw.map(plaqueBit);
  if (bits.length >= 6) {
    return [Boolean(bits[0]), Boolean(bits[1]), Boolean(bits[2]), Boolean(bits[4])];
  }
  if (bits.length >= 4) {
    return [Boolean(bits[0]), Boolean(bits[1]), Boolean(bits[2]), Boolean(bits[3])];
  }
  const padded = [...bits, false, false, false, false];
  return [Boolean(padded[0]), Boolean(padded[1]), Boolean(padded[2]), Boolean(padded[3])];
};

export const plaqueBuccal = (plaque?: unknown): [boolean, boolean, boolean] => {
  const sites = normalizePlaque(plaque);
  return [sites[0], sites[1], sites[2]];
};

export const plaqueLingual = (plaque?: unknown): boolean => normalizePlaque(plaque)[3];

/**
 * Normalize KTW / KMW: integer 0..15; null / undefined / invalid -> null.
 * Strictly preserves 0 (measured zero mm) distinct from null (unrecorded).
 */
export const normalizeKtw = (raw?: unknown): number | null => {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) return null;
  if (raw < KTW_MIN || raw > KTW_MAX) return null;
  return raw;
};

/**
 * Normalize one side's suppuration array.
 * Returns undefined when omitted/invalid (preserving "unexamined" semantics).
 */
export const normalizeSuppurationTriple = (
  raw?: unknown,
): [boolean, boolean, boolean] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  return [Boolean(raw[0]), Boolean(raw[1]), Boolean(raw[2])];
};
export const normalizeSuppuration = normalizeSuppurationTriple;

/** True if the tooth has a recorded non-null KTW/KMW value (and is not missing). */
export const hasToothKtwData = (tooth?: ToothData): boolean => (
  tooth != null
  && tooth.tooth_type !== 'missing'
  && tooth.keratinized_tissue_width != null
  && Number.isInteger(tooth.keratinized_tissue_width)
);

/** True if the tooth has at least one SUP side examined (even if all false). */
export const hasToothSupData = (tooth?: ToothData): boolean => (
  tooth != null
  && tooth.tooth_type !== 'missing'
  && (Array.isArray(tooth.suppuration_buccal) || Array.isArray(tooth.suppuration_lingual))
);

/** True if any non-missing tooth in the chart has a recorded KTW/KMW value (including 0). */
export const hasKtwData = (chart?: ChartData | null): boolean => (
  chart != null && Object.values(chart).some((tooth) => hasToothKtwData(tooth))
);

/** True if any non-missing tooth in the chart has SUP examined (even if all false). */
export const hasSupData = (chart?: ChartData | null): boolean => (
  chart != null && Object.values(chart).some((tooth) => hasToothSupData(tooth))
);

/**
 * Derived attached gingiva width at the buccal center site:
 * AG = max(0, KTW - central buccal PD). Returns null when either value is missing
 * or the tooth is missing/non-probable. Never persisted as a redundant field.
 */
export const calcAttachedGingiva = (tooth?: ToothData): number | null => {
  if (
    !tooth
    || tooth.tooth_type === 'missing'
    || tooth.tooth_type === 'bridge'
    || tooth.tooth_type === 'removable'
  ) {
    return null;
  }
  const ktw = normalizeKtw(tooth.keratinized_tissue_width);
  const pd = tooth.probing_depth_buccal?.[1];
  if (ktw == null || pd == null || !Number.isFinite(pd)) return null;
  return Math.max(0, ktw - pd);
};

export const createDefaultChartData = (): ChartData => {
  const data: ChartData = {};
  [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT].forEach(fdi => {
    data[String(fdi)] = createDefaultToothData();
  });
  return data;
};

const SITE_FIELDS = [
  'probing_depth_buccal',
  'probing_depth_lingual',
  'recession_buccal',
  'recession_lingual',
] as const;

const normalizeSiteTriple = (raw: unknown, legacyZeroBlank: boolean): SiteTriple => {
  const arr = Array.isArray(raw) ? raw : [];
  return [0, 1, 2].map((i) => {
    const v = arr[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    // Legacy charts stored 0 for "not recorded"; only convert those.
    if (legacyZeroBlank && v === 0) return null;
    return v;
  }) as SiteTriple;
};

export interface BuildChartDataOptions {
  /**
   * Controls how `0` values in PD/GM site arrays are interpreted:
   * - `true`: force legacy format and migrate `0` to `null` (blank).
   * - `false`: force new format and preserve all `0` values (`null` stays blank).
   * - `undefined` (omitted): auto-detect using the 0.3.0 heuristic (when there is
   *   at least one tooth entry and no `null` site in PD/GM, treat as legacy and
   *   migrate `0` -> `null`).
   */
  legacyZeroBlank?: boolean;
}

/**
 * Normalize raw/partial chart data into a full 32-tooth `ChartData`.
 *
 * `options.legacyZeroBlank` selects how PD/GM `0` values are handled:
 * - `true`: force legacy format and migrate every PD/GM `0` to `null` (blank).
 * - `false`: force new format and preserve every finite `0` (`null` stays blank).
 * - omitted / `undefined`: keep the 0.3.0 auto-detection heuristic. Historical
 *   data used `0` as blank for PD/GM and contained no `null`s in those fields;
 *   new data uses `null` for blank, so any `null` marks the new format and its
 *   `0` values survive. (A fully-recorded new chart with no `null` sites is
 *   indistinguishable from legacy under auto-detection; pass
 *   `{ legacyZeroBlank: false }` when the source format is known.)
 */
export const buildChartData = (
  chartData?: ChartData,
  options?: BuildChartDataOptions,
): ChartData => {
  const data = createDefaultChartData();
  const entries = Object.entries(chartData || {});
  const hasNullSite = () => entries.some(([, tooth]) =>
    tooth && SITE_FIELDS.some((f) => Array.isArray(tooth[f]) && tooth[f].some((v) => v == null)));
  const legacyZeroBlank = options?.legacyZeroBlank ?? (entries.length > 0 && !hasNullSite());
  entries.forEach(([fdi, tooth]) => {
    if (!tooth) {
      return;
    }
    const isMissing = tooth.tooth_type === 'missing';
    const supBuccal = isMissing ? undefined : normalizeSuppuration(tooth.suppuration_buccal);
    const supLingual = isMissing ? undefined : normalizeSuppuration(tooth.suppuration_lingual);
    const next: ToothData = {
      ...createDefaultToothData(),
      ...tooth,
      probing_depth_buccal: normalizeSiteTriple(tooth.probing_depth_buccal, legacyZeroBlank),
      probing_depth_lingual: normalizeSiteTriple(tooth.probing_depth_lingual, legacyZeroBlank),
      recession_buccal: normalizeSiteTriple(tooth.recession_buccal, legacyZeroBlank),
      recession_lingual: normalizeSiteTriple(tooth.recession_lingual, legacyZeroBlank),
      plaque: normalizePlaque(tooth.plaque),
      // Missing teeth clear KTW and SUP; implants preserve KTW (KMW) and SUP.
      keratinized_tissue_width: isMissing ? null : normalizeKtw(tooth.keratinized_tissue_width),
      // Implants have no root furcation: drop any stale FURC values on load/import.
      ...(tooth.tooth_type === 'implant'
        ? { furcation_buccal: null, furcation_lingual: null }
        : {}),
    };
    if (supBuccal !== undefined) {
      next.suppuration_buccal = supBuccal;
    } else {
      delete next.suppuration_buccal;
    }
    if (supLingual !== undefined) {
      next.suppuration_lingual = supLingual;
    } else {
      delete next.suppuration_lingual;
    }
    data[fdi] = next;
  });
  return data;
};

export type ToothFieldValue =
  | ToothType
  | number
  | null
  | undefined
  | number[]
  | Array<number | null>
  | boolean[];

export type ToothUncertain = {
  probing_depth_buccal?: [boolean, boolean, boolean];
  probing_depth_lingual?: [boolean, boolean, boolean];
  bleeding_buccal?: [boolean, boolean, boolean];
  bleeding_lingual?: [boolean, boolean, boolean];
  recession_buccal?: [boolean, boolean, boolean];
  recession_lingual?: [boolean, boolean, boolean];
  plaque?: [boolean, boolean, boolean, boolean];
  suppuration_buccal?: [boolean, boolean, boolean];
  suppuration_lingual?: [boolean, boolean, boolean];
};

export const UNCERTAIN_THRESHOLD = 0.7;

export const isBlankTooth = (tooth?: ToothData) => {
  if (!tooth) {
    return true;
  }
  if (tooth.tooth_type === 'missing') {
    return false;
  }
  const probing = [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual];
  const bleeding = [...tooth.bleeding_buccal, ...tooth.bleeding_lingual];
  const recession = [...tooth.recession_buccal, ...tooth.recession_lingual];
  const plaque = normalizePlaque(tooth.plaque);
  const furcation = [...(tooth.furcation_buccal ?? []), ...(tooth.furcation_lingual ?? [])];
  return (
    tooth.tooth_type === 'natural'
    && tooth.mobility == null
    && probing.every((value) => value == null)
    && bleeding.every((value) => !value)
    && recession.every((value) => value == null)
    && plaque.every((value) => !value)
    && furcation.every((value) => value == null)
    && tooth.keratinized_tissue_width == null
    && !hasToothSupData(tooth)
  );
};

const mergeNumericRow = (current: SiteTriple, incoming?: SiteTriple | null): SiteTriple => {
  if (!incoming) {
    return current;
  }
  // Only blank (null) cells are filled; a measured 0 is never overwritten.
  return current.map((value, index) => (value != null ? value : incoming[index] ?? null)) as SiteTriple;
};

const mergeBoolRow = (current: boolean[], incoming?: boolean[] | null) => {
  if (!incoming) {
    return current;
  }
  return current.map((value, index) => value || Boolean(incoming[index]));
};

const mergeSupRow = (
  current?: [boolean, boolean, boolean],
  incoming?: [boolean, boolean, boolean],
): [boolean, boolean, boolean] | undefined => {
  if (!current && !incoming) return undefined;
  if (!current) return [...incoming!] as [boolean, boolean, boolean];
  if (!incoming) return [...current] as [boolean, boolean, boolean];
  return [
    current[0] || incoming[0],
    current[1] || incoming[1],
    current[2] || incoming[2],
  ];
};

export const mergeChartFillEmpty = (current: ChartData, incoming: ChartData): ChartData => {
  const next: ChartData = { ...current };
  Object.entries(incoming).forEach(([fdi, tooth]) => {
    const existing = next[fdi];
    if (!existing || isBlankTooth(existing)) {
      next[fdi] = tooth;
      return;
    }
    if (existing.tooth_type === 'missing' || tooth.tooth_type === 'missing') {
      return;
    }
    const mergedSupBuccal = mergeSupRow(existing.suppuration_buccal, tooth.suppuration_buccal);
    const mergedSupLingual = mergeSupRow(existing.suppuration_lingual, tooth.suppuration_lingual);
    const mergedTooth: ToothData = {
      ...existing,
      tooth_type: existing.tooth_type === 'natural' ? tooth.tooth_type : existing.tooth_type,
      mobility: existing.mobility ?? tooth.mobility,
      probing_depth_buccal: mergeNumericRow(existing.probing_depth_buccal, tooth.probing_depth_buccal) as ToothData['probing_depth_buccal'],
      probing_depth_lingual: mergeNumericRow(existing.probing_depth_lingual, tooth.probing_depth_lingual) as ToothData['probing_depth_lingual'],
      recession_buccal: mergeNumericRow(existing.recession_buccal, tooth.recession_buccal) as ToothData['recession_buccal'],
      recession_lingual: mergeNumericRow(existing.recession_lingual, tooth.recession_lingual) as ToothData['recession_lingual'],
      bleeding_buccal: mergeBoolRow(existing.bleeding_buccal, tooth.bleeding_buccal) as ToothData['bleeding_buccal'],
      bleeding_lingual: mergeBoolRow(existing.bleeding_lingual, tooth.bleeding_lingual) as ToothData['bleeding_lingual'],
      plaque: mergeBoolRow(normalizePlaque(existing.plaque), normalizePlaque(tooth.plaque)) as ToothData['plaque'],
      // Only blank (null/undefined) KTW is filled; measured 0 is never overwritten.
      keratinized_tissue_width: existing.keratinized_tissue_width ?? tooth.keratinized_tissue_width ?? null,
    };
    if (mergedSupBuccal !== undefined) {
      mergedTooth.suppuration_buccal = mergedSupBuccal;
    } else {
      delete mergedTooth.suppuration_buccal;
    }
    if (mergedSupLingual !== undefined) {
      mergedTooth.suppuration_lingual = mergedSupLingual;
    } else {
      delete mergedTooth.suppuration_lingual;
    }
    next[fdi] = mergedTooth;
  });
  return next;
};

export const chartHasMeaningfulData = (chart: ChartData) => (
  Object.values(chart).some((tooth) => !isBlankTooth(tooth) || tooth.tooth_type === 'missing')
);

const TRIPLE_FIELDS = new Set([
  'probing_depth_buccal',
  'probing_depth_lingual',
  'bleeding_buccal',
  'bleeding_lingual',
  'recession_buccal',
  'recession_lingual',
  'suppuration_buccal',
  'suppuration_lingual',
]);

export const groupUncertainByTooth = (
  cellConfidence: Record<string, number>,
  threshold = UNCERTAIN_THRESHOLD,
): Record<string, ToothUncertain> => {
  const grouped: Record<string, ToothUncertain> = {};
  Object.entries(cellConfidence).forEach(([key, score]) => {
    if (score >= threshold) {
      return;
    }
    const [fdi, field, indexText] = key.split('.');
    if (!fdi || !field) {
      return;
    }
    const index = Number(indexText);
    if (field === 'plaque') {
      if (!Number.isInteger(index) || index < 0 || index > 3) {
        return;
      }
      const tooth = grouped[fdi] ?? {};
      const current = (tooth.plaque ?? [false, false, false, false]) as [boolean, boolean, boolean, boolean];
      current[index] = true;
      grouped[fdi] = { ...tooth, plaque: current };
      return;
    }
    if (!TRIPLE_FIELDS.has(field)) {
      return;
    }
    if (!Number.isInteger(index) || index < 0 || index > 2) {
      return;
    }
    const tooth = grouped[fdi] ?? {};
    const current = (tooth[field as keyof ToothUncertain] ?? [false, false, false]) as [boolean, boolean, boolean];
    current[index] = true;
    grouped[fdi] = { ...tooth, [field]: current };
  });
  return grouped;
};
