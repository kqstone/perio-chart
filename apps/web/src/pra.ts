import {
  computeBopStats,
  computeKtwStats,
  computePiStats,
  computeSupStats,
  normalizeBoolTriple,
  normalizeVisibleItems,
  type BopStats,
  type ChartData,
  type KtwStats,
  type PerioItem,
  type PiStats,
  type SupStats,
} from '@kqstone/perio-chart';

/**
 * Per-exam statistics and PRA (Lang & Tonetti 2003) for the
 * web/desktop app. Lives in apps/web on purpose: the npm package API
 * in src/ stays untouched.
 */

export type SmokingStatus = '' | 'none' | 'light' | 'heavy';
export type SystemicFactor = '' | 'none' | 'present';

export interface PraInputs {
  boneLossPercent: number | null;
  smoking: SmokingStatus;
  /** Exact daily cigarette count (0..200); optional for backward compatibility. */
  smokingCigsPerDay?: number | null;
  systemic: SystemicFactor;
  /** Exact HbA1c percentage (3.0..20.0); optional for backward compatibility. */
  hba1c?: number | null;
}

export function smokingTierFromCigs(cigs: number): Exclude<SmokingStatus, ''> {
  if (cigs <= 0) return 'none';
  if (cigs < 20) return 'light';
  return 'heavy';
}

export function resolveEffectiveSmoking(
  smoking: SmokingStatus,
  cigs?: number | null,
): SmokingStatus {
  if (cigs != null && Number.isFinite(cigs)) {
    return smokingTierFromCigs(Math.round(cigs));
  }
  return smoking;
}

export function resolveEffectiveSystemic(
  systemic: SystemicFactor,
  hba1c?: number | null,
): SystemicFactor {
  if (hba1c != null && Number.isFinite(hba1c)) {
    return 'present';
  }
  return systemic;
}

export function formatSmokingDisplay(
  smoking: SmokingStatus,
  cigs?: number | null,
): string {
  if (cigs != null && Number.isFinite(cigs)) {
    const n = Math.round(cigs);
    if (n <= 0) return '0 支/天（不吸烟）';
    const gradeHint = n < 10 ? '<10支' : '≥10支';
    return `${n} 支/天（${gradeHint}）`;
  }
  return SMOKING_LABELS[smoking];
}

export function formatSystemicDisplay(
  systemic: SystemicFactor,
  hba1c?: number | null,
): string {
  if (hba1c != null && Number.isFinite(hba1c)) {
    const gradeHint = hba1c < 7.0 ? '<7.0%' : '≥7.0%';
    return `有（HbA1c ${hba1c}%，${gradeHint}）`;
  }
  return SYSTEMIC_LABELS[systemic];
}

export const SMOKING_LABELS: Record<SmokingStatus, string> = {
  '': '未记录',
  none: '不吸烟/戒烟>5年',
  light: '1–19 支/天',
  heavy: '≥20 支/天',
};

export const SYSTEMIC_LABELS: Record<SystemicFactor, string> = {
  '': '未记录',
  none: '无',
  present: '有（糖尿病等）',
};

export interface ExamStats {
  probableTeeth: number;
  missingTeeth: number;
  /** Missing teeth out of 28 (third molars excluded), for PRA. */
  toothLoss28: number;
  bopSites: number;
  /** Whole-number percentage over examined BOP sites; null when unexamined. */
  bopPercent: number | null;
  pdMean: number;
  pd4Plus: number;
  pd5Plus: number;
  pd6Plus: number;
  /** Whole-number percentage over examined PI sites; null when unexamined. */
  plaquePercent: number | null;
  recMax: number;
  mobilityTeeth: number;
  furcationTeeth: number;
  /** Recorded PD sites and the four severity bands (green/yellow/light/dark). */
  pdSites: number;
  pdDistribution: [number, number, number, number];
  bopTotalSites: number;
  plaqueSites: number;
  plaqueTotalSites: number;
  /** Where recMax was seen, e.g. 16 颊侧; empty when none recorded. */
  recMaxLabel: string;
  /** Simplified PSR sextants in display order; score null = X (all missing). */
  psrSextants: Array<{ score: number | null; asterisk: boolean }>;
  /** Highest sextant score; standard PSR has no total or risk grade. */
  psrMax: number | null;
  /** Detailed BOP statistics (denominator = examined sides only). */
  bop: BopStats;
  /** Detailed PI / PCR statistics (denominator = examined sites only). */
  pi: PiStats;
  /** Supplementary KTW (KMW for implants) statistics; does not alter PRA/PSR. */
  ktw: KtwStats;
  /** Supplementary SUP statistics; does not alter PRA/PSR. */
  sup: SupStats;
}

// Standard PSR sextants (third molars excluded), display order:
// upper right / upper anterior / upper left, then lower right /
// lower anterior / lower left.
const PSR_SEXTANTS: number[][] = [
  [17, 16, 15, 14],
  [13, 12, 11, 21, 22, 23],
  [24, 25, 26, 27],
  [47, 46, 45, 44],
  [43, 42, 41, 31, 32, 33],
  [34, 35, 36, 37],
];

// A sextant with a single remaining tooth is scored with the adjacent
// sextant (PSR rule) and shown as X itself.
const PSR_ADJACENT = [1, 0, 1, 4, 3, 4];

const WISDOM_TEETH = new Set(['18', '28', '38', '48']);

export function computeExamStats(data: ChartData): ExamStats {
  let probableTeeth = 0;
  let missingTeeth = 0;
  let toothLoss28 = 0;
  let pdSum = 0;
  let pdSites = 0;
  let pd4Plus = 0;
  let pd5Plus = 0;
  let pd6Plus = 0;
  const pdDistribution: [number, number, number, number] = [0, 0, 0, 0];
  let recMax = 0;
  let recMaxLabel = '';
  let mobilityTeeth = 0;
  let furcationTeeth = 0;

  for (const [fdi, tooth] of Object.entries(data)) {
    if (tooth.tooth_type === 'missing') {
      missingTeeth += 1;
      if (!WISDOM_TEETH.has(fdi)) toothLoss28 += 1;
      continue;
    }
    if (tooth.tooth_type === 'bridge' || tooth.tooth_type === 'removable') continue;
    probableTeeth += 1;
    const pdAll = [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual];
    const bopB = normalizeBoolTriple(tooth.bleeding_buccal);
    const bopL = normalizeBoolTriple(tooth.bleeding_lingual);
    const bopAll = [...(bopB ?? [false, false, false]), ...(bopL ?? [false, false, false])];
    pdAll.forEach((v, i) => {
      if (v == null) return; // blank is not a measured 0
      pdSum += v;
      pdSites += 1;
      if (v >= 4) pd4Plus += 1;
      if (v >= 5) pd5Plus += 1;
      if (v >= 6) pd6Plus += 1;
      if (v >= 6) pdDistribution[3] += 1;
      else if (v === 5) pdDistribution[2] += 1;
      else if (v === 4 && bopAll[i]) pdDistribution[1] += 1;
      else pdDistribution[0] += 1;
    });
    tooth.recession_buccal.forEach((r) => {
      if (r != null && r > recMax) { recMax = r; recMaxLabel = `${fdi} 颊侧`; }
    });
    tooth.recession_lingual.forEach((r) => {
      if (r != null && r > recMax) { recMax = r; recMaxLabel = `${fdi} 舌侧`; }
    });
    if ((tooth.mobility ?? 0) >= 1) mobilityTeeth += 1;
    const furcation = tooth.tooth_type === 'implant' ? [] : [...(tooth.furcation_buccal ?? []), ...(tooth.furcation_lingual ?? [])];
    if (furcation.some((g) => (g ?? 0) >= 1)) furcationTeeth += 1;
  }

  // Simplified PSR: calculus (score 2) is not collected, so sextants score
  // 0/1/3/4/X from PD+BOP; * flags furcation/mobility >= II or GM >= 3.
  const sextantRaw = PSR_SEXTANTS.map((teeth) => {
    let score: number | null = null;
    let asterisk = false;
    let present = 0;
    for (const fdi of teeth) {
      const tooth = data[String(fdi)];
      if (!tooth || tooth.tooth_type === 'missing' || tooth.tooth_type === 'bridge' || tooth.tooth_type === 'removable') continue;
      present += 1;
      const pds = [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual].filter(
        (v): v is number => v != null
      );
      if (pds.length === 0) continue;
      const maxPd = Math.max(...pds);
      const bop = [
        ...(tooth.bleeding_buccal ?? []),
        ...(tooth.bleeding_lingual ?? []),
      ].some(Boolean);
      const toothScore = maxPd >= 6 ? 4 : maxPd >= 4 ? 3 : bop ? 1 : 0;
      score = score == null ? toothScore : Math.max(score, toothScore);
      const furc = tooth.tooth_type === 'implant' ? [] : [...(tooth.furcation_buccal ?? []), ...(tooth.furcation_lingual ?? [])];
      const gm = [...tooth.recession_buccal, ...tooth.recession_lingual].some((r) => (r ?? 0) >= 3);
      if ((tooth.mobility ?? 0) >= 2 || furc.some((g) => (g ?? 0) >= 2) || gm) asterisk = true;
    }
    return { score, asterisk, present };
  });
  const psrSextants = sextantRaw.map((s) => ({ score: s.score, asterisk: s.asterisk }));
  sextantRaw.forEach((s, i) => {
    if (s.present !== 1) return;
    const target = psrSextants[PSR_ADJACENT[i]];
    if (s.score != null) {
      target.score = target.score == null ? s.score : Math.max(target.score, s.score);
    }
    if (s.asterisk) target.asterisk = true;
    psrSextants[i] = { score: null, asterisk: false };
  });
  const psrScores = psrSextants.map((s) => s.score).filter((s): s is number => s != null);
  const psrMax = psrScores.length ? Math.max(...psrScores) : null;

  const bopStats = computeBopStats(data);
  const piStats = computePiStats(data);
  return {
    probableTeeth,
    missingTeeth,
    toothLoss28,
    bopSites: bopStats.positiveSites,
    bopPercent: bopStats.percent != null ? Math.round(bopStats.percent) : null,
    pdMean: pdSites > 0 ? Math.round((pdSum / pdSites) * 10) / 10 : 0,
    pd4Plus,
    pd5Plus,
    pd6Plus,
    plaquePercent: piStats.percent != null ? Math.round(piStats.percent) : null,
    recMax,
    mobilityTeeth,
    furcationTeeth,
    pdSites,
    pdDistribution,
    bopTotalSites: bopStats.totalSites,
    plaqueSites: piStats.positiveSites,
    plaqueTotalSites: piStats.totalSites,
    recMaxLabel,
    psrSextants,
    psrMax,
    bop: bopStats,
    pi: piStats,
    ktw: computeKtwStats(data),
    sup: computeSupStats(data),
  };
}

export type RiskLevel = 'low' | 'moderate' | 'high';

export const RISK_LABELS: Record<RiskLevel, string> = {
  low: '低',
  moderate: '中',
  high: '高',
};

export interface PraParameter {
  key: 'bop' | 'pockets' | 'toothLoss' | 'boneAge' | 'systemic' | 'smoking';
  label: string;
  /** Display value, or 待补充 when the input is missing. */
  value: string;
  level: RiskLevel | null;
}

export interface PraResult {
  parameters: PraParameter[];
  /** Null when inputs are incomplete and risk cannot be settled. */
  overall: RiskLevel | null;
  complete: boolean;
  /** Suggested recall interval in months; null when incomplete. */
  recallMonths: number | null;
}

function levelOf(value: number, moderateFrom: number, highAbove: number): RiskLevel {
  if (value > highAbove) return 'high';
  if (value >= moderateFrom) return 'moderate';
  return 'low';
}

/** Age in whole years at the exam date; null when birth date is unknown. */
export function ageAt(birthDate: string, examDate: string): number | null {
  if (!birthDate || !examDate) return null;
  const birth = new Date(`${birthDate}T00:00:00`);
  const exam = new Date(`${examDate}T00:00:00`);
  if (Number.isNaN(birth.getTime()) || Number.isNaN(exam.getTime())) return null;
  let age = exam.getFullYear() - birth.getFullYear();
  const monthDiff = exam.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && exam.getDate() < birth.getDate())) age -= 1;
  return age > 0 ? age : null;
}

export function computePra(
  stats: ExamStats,
  inputs: PraInputs,
  birthDate: string,
  examDate: string,
  visibleItems?: readonly PerioItem[] | null
): PraResult {
  const visible = new Set(normalizeVisibleItems(visibleItems));
  const age = ageAt(birthDate, examDate);
  const boneAgeRatio =
    inputs.boneLossPercent != null && age != null ? inputs.boneLossPercent / age : null;

  const parameters: PraParameter[] = [
    {
      key: 'bop',
      label: 'BOP',
      value: !visible.has('bop')
        ? '未录入'
        : stats.bopPercent == null
          ? '未检查'
          : `${stats.bopPercent}%`,
      level:
        visible.has('bop') && stats.bopPercent != null
          ? levelOf(stats.bopPercent, 10, 25)
          : null,
    },
    {
      key: 'pockets',
      label: '残余袋',
      value: visible.has('pd') ? `${stats.pd5Plus} 位点` : '未录入',
      level: visible.has('pd') ? levelOf(stats.pd5Plus, 5, 8) : null,
    },
    {
      key: 'toothLoss',
      label: '失牙',
      value: `${stats.toothLoss28} 颗`,
      level: levelOf(stats.toothLoss28, 5, 8),
    },
    {
      key: 'boneAge',
      label: '骨吸收/年龄',
      value:
        boneAgeRatio != null
          ? `${inputs.boneLossPercent}% / ${age} = ${boneAgeRatio.toFixed(2)}`
          : inputs.boneLossPercent != null && age == null
            ? '缺出生日期'
            : '待补充',
      level:
        boneAgeRatio != null
          ? boneAgeRatio > 1
            ? 'high'
            : boneAgeRatio > 0.5
              ? 'moderate'
              : 'low'
          : null,
    },
    {
      key: 'systemic',
      label: '全身/遗传',
      value:
        inputs.hba1c != null && Number.isFinite(inputs.hba1c)
          ? formatSystemicDisplay(inputs.systemic, inputs.hba1c)
          : inputs.systemic
            ? SYSTEMIC_LABELS[inputs.systemic]
            : '待补充',
      level: (() => {
        const eff = resolveEffectiveSystemic(inputs.systemic, inputs.hba1c);
        return eff ? (eff === 'present' ? 'high' : 'low') : null;
      })(),
    },
    {
      key: 'smoking',
      label: '吸烟',
      value:
        inputs.smokingCigsPerDay != null && Number.isFinite(inputs.smokingCigsPerDay)
          ? formatSmokingDisplay(inputs.smoking, inputs.smokingCigsPerDay)
          : inputs.smoking
            ? SMOKING_LABELS[inputs.smoking]
            : '待补充',
      level: (() => {
        const eff = resolveEffectiveSmoking(inputs.smoking, inputs.smokingCigsPerDay);
        return eff ? (eff === 'heavy' ? 'high' : eff === 'light' ? 'moderate' : 'low') : null;
      })(),
    },
  ];

  const levels = parameters.map((p) => p.level);
  const complete = levels.every((l) => l != null);
  const highCount = levels.filter((l) => l === 'high').length;
  const moderateCount = levels.filter((l) => l === 'moderate').length;

  // Lang & Tonetti: low = all low or at most one moderate;
  // high = at least two high; otherwise moderate. With missing inputs
  // the overall stays unset unless two highs already settle it.
  let overall: RiskLevel | null = null;
  if (highCount >= 2) overall = 'high';
  else if (complete) overall = moderateCount <= 1 && highCount === 0 ? 'low' : 'moderate';

  const recallMonths = overall === 'low' ? 12 : overall === 'moderate' ? 6 : overall === 'high' ? 3 : null;
  return { parameters, overall, complete, recallMonths };
}

/** Exam date + recall months, as YYYY-MM-DD. */
export function nextRecallDate(examDate: string, recallMonths: number): string {
  const date = new Date(`${examDate}T00:00:00`);
  if (Number.isNaN(date.getTime())) return '';
  date.setMonth(date.getMonth() + recallMonths);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
