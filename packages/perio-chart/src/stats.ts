import {
  calcAttachedGingiva,
  normalizeBoolTriple,
  normalizeKtw,
  normalizePlaque,
  type ChartData,
  type ToothData,
} from './types';

export interface KtwGroupStats {
  recordedTeeth: number;
  mean: number | null;
  min: number | null;
  lt2Count: number;
  eq0Count: number;
  lt2Percent: number | null;
}

export interface KtwStats extends KtwGroupStats {
  /** Non-missing, non-bridge, non-removable teeth (natural, crown, implant). */
  eligibleTeeth: number;
  /** Ratio 0..1 of recordedTeeth / eligibleTeeth; null when eligibleTeeth is 0. */
  coverage: number | null;
  coveragePercent: number | null;
  /** Teeth where both KTW and central buccal PD are recorded and max(0, KTW - PD) === 0. */
  agZeroCount: number;
  natural: KtwGroupStats;
  implant: KtwGroupStats;
}

export interface BoolGroupStats {
  recordedTeeth: number;
  positiveSites: number;
  totalSites: number;
  /** Percentage 0..100 (1 decimal); null when no sites are examined (never fake 0%). */
  percent: number | null;
}

export interface BoolSideStats extends BoolGroupStats {
  /** True when at least one eligible tooth has at least one side examined. */
  hasData: boolean;
  positiveTeeth: number;
  buccalPositiveSites: number;
  buccalTotalSites: number;
  lingualPositiveSites: number;
  lingualTotalSites: number;
  upperPositiveSites: number;
  upperTotalSites: number;
  lowerPositiveSites: number;
  lowerTotalSites: number;
  natural: BoolGroupStats;
  implant: BoolGroupStats;
}

export type SupGroupStats = BoolGroupStats;
export type BopGroupStats = BoolGroupStats;
export type BopStats = BoolSideStats;

export interface SupStats extends BoolSideStats {
  /** Sites where both BOP and SUP are positive. */
  coPositiveSites: number;
}

export type PiGroupStats = BoolGroupStats;

export interface PiStats extends BoolGroupStats {
  /** True when at least one eligible tooth has at least one PI site examined. */
  hasData: boolean;
  positiveTeeth: number;
  buccalPositiveSites: number;
  buccalTotalSites: number;
  lingualPositiveSites: number;
  lingualTotalSites: number;
  natural: BoolGroupStats;
  implant: BoolGroupStats;
}

const isEligible = (tooth?: ToothData): tooth is ToothData =>
  Boolean(
    tooth
    && tooth.tooth_type !== 'missing'
    && tooth.tooth_type !== 'bridge'
    && tooth.tooth_type !== 'removable',
  );

const isUpperFdi = (fdiStr: string): boolean => {
  const q = Math.floor(Number(fdiStr) / 10);
  return q === 1 || q === 2;
};

function summarizeKtwGroup(values: readonly number[]): KtwGroupStats {
  const recordedTeeth = values.length;
  if (recordedTeeth === 0) {
    return {
      recordedTeeth: 0,
      mean: null,
      min: null,
      lt2Count: 0,
      eq0Count: 0,
      lt2Percent: null,
    };
  }
  const sum = values.reduce((acc, v) => acc + v, 0);
  const min = values.reduce((acc, v) => (v < acc ? v : acc), values[0]);
  const lt2Count = values.filter((v) => v < 2).length;
  const eq0Count = values.filter((v) => v === 0).length;
  return {
    recordedTeeth,
    mean: Math.round((sum / recordedTeeth) * 10) / 10,
    min,
    lt2Count,
    eq0Count,
    lt2Percent: Math.round((lt2Count / recordedTeeth) * 1000) / 10,
  };
}

function summarizeBoolGroup(
  recordedTeeth: number,
  positiveSites: number,
  totalSites: number,
): BoolGroupStats {
  return {
    recordedTeeth,
    positiveSites,
    totalSites,
    percent:
      totalSites > 0 ? Math.round((positiveSites / totalSites) * 1000) / 10 : null,
  };
}

/**
 * Pure KTW statistics. Denominator includes ONLY eligible teeth with
 * non-null `keratinized_tissue_width` (null is never treated as 0).
 */
export function computeKtwStats(data: ChartData): KtwStats {
  let eligibleTeeth = 0;
  let agZeroCount = 0;
  const allVals: number[] = [];
  const naturalVals: number[] = [];
  const implantVals: number[] = [];

  for (const tooth of Object.values(data)) {
    if (!isEligible(tooth)) continue;
    eligibleTeeth += 1;
    const ktw = normalizeKtw(tooth.keratinized_tissue_width);
    if (ktw == null) continue;
    allVals.push(ktw);
    if (tooth.tooth_type === 'implant') {
      implantVals.push(ktw);
    } else {
      naturalVals.push(ktw);
    }
    const ag = calcAttachedGingiva(tooth);
    if (ag === 0) {
      agZeroCount += 1;
    }
  }

  const all = summarizeKtwGroup(allVals);
  return {
    ...all,
    eligibleTeeth,
    coverage: eligibleTeeth > 0 ? all.recordedTeeth / eligibleTeeth : null,
    coveragePercent:
      eligibleTeeth > 0 ? Math.round((all.recordedTeeth / eligibleTeeth) * 1000) / 10 : null,
    agZeroCount,
    natural: summarizeKtwGroup(naturalVals),
    implant: summarizeKtwGroup(implantVals),
  };
}

function computeSixSiteBoolStats(
  data: ChartData,
  buccalField: 'bleeding_buccal' | 'suppuration_buccal',
  lingualField: 'bleeding_lingual' | 'suppuration_lingual',
  coCheck?: {
    buccalField: 'bleeding_buccal' | 'suppuration_buccal';
    lingualField: 'bleeding_lingual' | 'suppuration_lingual';
  },
): SupStats {
  let recordedTeeth = 0;
  let positiveTeeth = 0;
  let positiveSites = 0;
  let totalSites = 0;
  let coPositiveSites = 0;

  let buccalPositiveSites = 0;
  let buccalTotalSites = 0;
  let lingualPositiveSites = 0;
  let lingualTotalSites = 0;
  let upperPositiveSites = 0;
  let upperTotalSites = 0;
  let lowerPositiveSites = 0;
  let lowerTotalSites = 0;

  let natRecorded = 0;
  let natPos = 0;
  let natTotal = 0;
  let impRecorded = 0;
  let impPos = 0;
  let impTotal = 0;

  for (const [fdi, tooth] of Object.entries(data)) {
    if (!isEligible(tooth)) continue;
    const bArr = normalizeBoolTriple(tooth[buccalField]);
    const lArr = normalizeBoolTriple(tooth[lingualField]);
    if (bArr === null && lArr === null) continue;

    const coB = coCheck ? normalizeBoolTriple(tooth[coCheck.buccalField]) : null;
    const coL = coCheck ? normalizeBoolTriple(tooth[coCheck.lingualField]) : null;

    recordedTeeth += 1;
    const isImplant = tooth.tooth_type === 'implant';
    const isUpper = isUpperFdi(fdi);
    let toothPos = 0;
    let toothTotal = 0;

    if (bArr !== null) {
      for (let i = 0; i < 3; i += 1) {
        toothTotal += 1;
        buccalTotalSites += 1;
        if (isUpper) upperTotalSites += 1;
        else lowerTotalSites += 1;
        if (bArr[i]) {
          toothPos += 1;
          buccalPositiveSites += 1;
          if (isUpper) upperPositiveSites += 1;
          else lowerPositiveSites += 1;
          if (coB?.[i]) coPositiveSites += 1;
        }
      }
    }

    if (lArr !== null) {
      for (let i = 0; i < 3; i += 1) {
        toothTotal += 1;
        lingualTotalSites += 1;
        if (isUpper) upperTotalSites += 1;
        else lowerTotalSites += 1;
        if (lArr[i]) {
          toothPos += 1;
          lingualPositiveSites += 1;
          if (isUpper) upperPositiveSites += 1;
          else lowerPositiveSites += 1;
          if (coL?.[i]) coPositiveSites += 1;
        }
      }
    }

    if (toothPos > 0) positiveTeeth += 1;
    positiveSites += toothPos;
    totalSites += toothTotal;

    if (isImplant) {
      impRecorded += 1;
      impPos += toothPos;
      impTotal += toothTotal;
    } else {
      natRecorded += 1;
      natPos += toothPos;
      natTotal += toothTotal;
    }
  }

  return {
    ...summarizeBoolGroup(recordedTeeth, positiveSites, totalSites),
    hasData: totalSites > 0,
    positiveTeeth,
    coPositiveSites,
    buccalPositiveSites,
    buccalTotalSites,
    lingualPositiveSites,
    lingualTotalSites,
    upperPositiveSites,
    upperTotalSites,
    lowerPositiveSites,
    lowerTotalSites,
    natural: summarizeBoolGroup(natRecorded, natPos, natTotal),
    implant: summarizeBoolGroup(impRecorded, impPos, impTotal),
  };
}

/**
 * Pure BOP statistics. Denominator counts ONLY examined sides
 * (`bleeding_buccal` / `bleeding_lingual` !== null).
 */
export function computeBopStats(data: ChartData): BopStats {
  const result = computeSixSiteBoolStats(data, 'bleeding_buccal', 'bleeding_lingual');
  return {
    recordedTeeth: result.recordedTeeth,
    positiveSites: result.positiveSites,
    totalSites: result.totalSites,
    percent: result.percent,
    hasData: result.hasData,
    positiveTeeth: result.positiveTeeth,
    buccalPositiveSites: result.buccalPositiveSites,
    buccalTotalSites: result.buccalTotalSites,
    lingualPositiveSites: result.lingualPositiveSites,
    lingualTotalSites: result.lingualTotalSites,
    upperPositiveSites: result.upperPositiveSites,
    upperTotalSites: result.upperTotalSites,
    lowerPositiveSites: result.lowerPositiveSites,
    lowerTotalSites: result.lowerTotalSites,
    natural: result.natural,
    implant: result.implant,
  };
}

/**
 * Pure SUP statistics. Strictly distinguishes unexamined (`null` / `undefined` ->
 * `hasData: false, percent: null`) from examined all-negative
 * (arrays present, all `false` -> `hasData: true, percent: 0`).
 */
export function computeSupStats(data: ChartData): SupStats {
  return computeSixSiteBoolStats(data, 'suppuration_buccal', 'suppuration_lingual', {
    buccalField: 'bleeding_buccal',
    lingualField: 'bleeding_lingual',
  });
}

/**
 * Pure plaque (PI / PCR) statistics over the 4 independent sites [M, B, D, L].
 * Denominator counts ONLY examined sites (value !== null).
 */
export function computePiStats(data: ChartData): PiStats {
  let recordedTeeth = 0;
  let positiveTeeth = 0;
  let positiveSites = 0;
  let totalSites = 0;

  let buccalPositiveSites = 0;
  let buccalTotalSites = 0;
  let lingualPositiveSites = 0;
  let lingualTotalSites = 0;

  let natRecorded = 0;
  let natPos = 0;
  let natTotal = 0;
  let impRecorded = 0;
  let impPos = 0;
  let impTotal = 0;

  for (const tooth of Object.values(data)) {
    if (!isEligible(tooth)) continue;
    const plq = normalizePlaque(tooth.plaque);
    let toothPos = 0;
    let toothTotal = 0;

    for (let i = 0; i < 4; i += 1) {
      const v = plq[i];
      if (v === null) continue;
      toothTotal += 1;
      if (i < 3) buccalTotalSites += 1;
      else lingualTotalSites += 1;
      if (v) {
        toothPos += 1;
        if (i < 3) buccalPositiveSites += 1;
        else lingualPositiveSites += 1;
      }
    }

    if (toothTotal === 0) continue;
    recordedTeeth += 1;
    if (toothPos > 0) positiveTeeth += 1;
    positiveSites += toothPos;
    totalSites += toothTotal;

    if (tooth.tooth_type === 'implant') {
      impRecorded += 1;
      impPos += toothPos;
      impTotal += toothTotal;
    } else {
      natRecorded += 1;
      natPos += toothPos;
      natTotal += toothTotal;
    }
  }

  return {
    ...summarizeBoolGroup(recordedTeeth, positiveSites, totalSites),
    hasData: totalSites > 0,
    positiveTeeth,
    buccalPositiveSites,
    buccalTotalSites,
    lingualPositiveSites,
    lingualTotalSites,
    natural: summarizeBoolGroup(natRecorded, natPos, natTotal),
    implant: summarizeBoolGroup(impRecorded, impPos, impTotal),
  };
}
