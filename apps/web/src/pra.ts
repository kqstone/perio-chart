import { normalizeVisibleItems, type ChartData, type PerioItem } from '@kqstone/perio-chart';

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
  systemic: SystemicFactor;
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
  bopPercent: number;
  pdMean: number;
  pd4Plus: number;
  pd5Plus: number;
  pd6Plus: number;
  plaquePercent: number;
  recMax: number;
  mobilityTeeth: number;
  furcationTeeth: number;
}

const WISDOM_TEETH = new Set(['18', '28', '38', '48']);

export function computeExamStats(data: ChartData): ExamStats {
  let probableTeeth = 0;
  let missingTeeth = 0;
  let toothLoss28 = 0;
  let bopSites = 0;
  let pdSum = 0;
  let pdSites = 0;
  let pd4Plus = 0;
  let pd5Plus = 0;
  let pd6Plus = 0;
  let plaqueSurfaces = 0;
  let recMax = 0;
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
    for (const v of [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual]) {
      if (v == null) continue; // blank is not a measured 0
      pdSum += v;
      pdSites += 1;
      if (v >= 4) pd4Plus += 1;
      if (v >= 5) pd5Plus += 1;
      if (v >= 6) pd6Plus += 1;
    }
    for (const b of [...tooth.bleeding_buccal, ...tooth.bleeding_lingual]) {
      if (b) bopSites += 1;
    }
    for (const p of tooth.plaque ?? []) {
      if (p) plaqueSurfaces += 1;
    }
    for (const r of [...tooth.recession_buccal, ...tooth.recession_lingual]) {
      if (r != null && r > recMax) recMax = r;
    }
    if ((tooth.mobility ?? 0) >= 1) mobilityTeeth += 1;
    const furcation = tooth.tooth_type === 'implant' ? [] : [...(tooth.furcation_buccal ?? []), ...(tooth.furcation_lingual ?? [])];
    if (furcation.some((g) => (g ?? 0) >= 1)) furcationTeeth += 1;
  }

  const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
  return {
    probableTeeth,
    missingTeeth,
    toothLoss28,
    bopSites,
    bopPercent: pct(bopSites, probableTeeth * 6),
    pdMean: pdSites > 0 ? Math.round((pdSum / pdSites) * 10) / 10 : 0,
    pd4Plus,
    pd5Plus,
    pd6Plus,
    plaquePercent: pct(plaqueSurfaces, probableTeeth * 4),
    recMax,
    mobilityTeeth,
    furcationTeeth,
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
      value: visible.has('bop') ? `${stats.bopPercent}%` : '未录入',
      level: visible.has('bop') ? levelOf(stats.bopPercent, 10, 25) : null,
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
      value: inputs.systemic ? SYSTEMIC_LABELS[inputs.systemic] : '待补充',
      level: inputs.systemic ? (inputs.systemic === 'present' ? 'high' : 'low') : null,
    },
    {
      key: 'smoking',
      label: '吸烟',
      value: inputs.smoking ? SMOKING_LABELS[inputs.smoking] : '待补充',
      level: inputs.smoking
        ? inputs.smoking === 'heavy'
          ? 'high'
          : inputs.smoking === 'light'
            ? 'moderate'
            : 'low'
        : null,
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
