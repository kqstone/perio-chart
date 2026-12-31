/**
 * Single canonical virtual demo case for PerioChart website revamp (Decision 7A).
 *
 * - Pure deterministic PerioDSL 2.0 core syntax (zero extensions, zero legacy aliases, zero PII).
 * - 3-visit periodontal care timeline:
 *   1) 2025-03-10 baseline (high PRA reference tier, recall reference 3 months)
 *   2) 2025-06-16 re-evaluation (improving, moderate PRA tier)
 *   3) 2025-12-15 maintenance (stable moderate PRA tier, all 4 PD color bands & 8 metrics covered)
 *
 * All statistics and PRA reference stratifications are computed dynamically by the
 * real `computeExamStats` and `computePra` functions in `apps/web/src/pra.ts`.
 */
import { ALL_PERIO_ITEMS, type ChartData } from '@kqstone/perio-chart';
import { applyPerioDsl, serializeChartToDsl } from '@kqstone/perio-chart/dsl';
import {
  RISK_LABELS,
  computeExamStats,
  computePra,
  nextRecallDate,
  type ExamStats,
  type PraInputs,
  type PraResult,
} from '../../web/src/pra';

export interface DemoPatientMeta {
  readonly name: string;
  readonly recordNo: string;
  readonly birthDate: string;
  readonly sex: string;
  readonly disclaimer: string;
}

export interface DemoExamSpec {
  readonly id: string;
  readonly date: string;
  readonly stageLabel: string;
  readonly praInputs: PraInputs;
  readonly dsl: string;
}

export interface DemoExamResolved {
  readonly id: string;
  readonly date: string;
  readonly stageLabel: string;
  readonly praInputs: PraInputs;
  readonly dsl: string;
  readonly compactDsl: string;
  readonly chartData: ChartData;
  readonly stats: ExamStats;
  readonly pra: PraResult;
  readonly praScore: number;
  readonly recallDate: string | null;
}

export interface DemoTooth16Row {
  readonly chartId: string;
  readonly chartDate: string;
  readonly stageLabel: string;
  readonly maxPd: number;
  readonly meanPd: number;
  readonly bopCount: number;
  readonly supCount: number;
  readonly piCount: number;
  readonly mob: number | null;
  readonly maxFurc: number | null;
  readonly ktw: number | null;
}

export interface DemoStatsRow extends ExamStats {
  chartId: string;
  chartDate: string;
  data: ChartData;
  pra: PraResult;
  praInputs: PraInputs;
}

export interface DemoCaseBundle {
  readonly patient: DemoPatientMeta;
  readonly exams: readonly DemoExamResolved[];
  readonly latest: DemoExamResolved;
  readonly statsRows: DemoStatsRow[];
  readonly tooth16Timeline: readonly DemoTooth16Row[];
}

export const DEMO_PATIENT: DemoPatientMeta = {
  name: '示例病例（虚拟）',
  recordNo: 'DEMO-001',
  birthDate: '1979-05-12',
  sex: '男',
  disclaimer: '虚拟脱敏示例病例，仅用于功能展示与测试，非真实患者记录',
};

/**
 * Shared baseline dentition across all 3 visits:
 * - 18, 28, 38, 48 missing (missingTeeth = 4, toothLoss28 = 0 for PRA)
 * - 26 implant (demonstrates implant tooth graphic and KMW wording)
 * - KTW spans 0 (alert red), 1 (warning amber), and 3–6 mm (normal)
 */
const COMMON_DENTITION_DSL = [
  '18,28,38,48 missing',
  '26 implant',
  '41 ktw=0',
  '16,31 ktw=1',
  '14,22,25,32,35,36,42,45 ktw=3',
  '17,27,37,47,15,24,34,44 ktw=5',
  '11,21 ktw=6',
  'default ktw=4',
].join('\n');

export const DEMO_EXAMS: readonly DemoExamSpec[] = [
  {
    id: 'demo-exam-1',
    date: '2025-03-10',
    stageLabel: '初诊基线（虚拟）',
    praInputs: { boneLossPercent: 30, smoking: 'none', systemic: 'none' },
    dsl: [
      '@perio 2',
      COMMON_DENTITION_DSL,
      '17 pd=645/535 gm=101/001 bop=+-+/+-+ sup=--+/--- pi=++-+ mob=1 furc=1/1,0',
      '16 pd=748/647 gm=212/101 bop=+++/+-+ sup=-++/+-- pi=++++ mob=2 furc=2/1,2',
      '15 pd=434/324 gm=001/000 bop=+-+/+-- sup=---/--- pi=++--',
      '14 pd=435/334 gm=100/000 bop=-++/+-+ sup=---/--- pi=+-++',
      '13 pd=323/323 gm=000/000 bop=---/--+ pi=+---',
      '12 pd=324/323 gm=000/000 bop=-+-/--- pi=-+--',
      '11 pd=323/223 gm=000/000 bop=---/--- pi=+---',
      '21 pd=323/223 gm=000/000 bop=---/--- pi=---+',
      '22 pd=324/323 gm=000/000 bop=--+/--- pi=+-+-',
      '23 pd=423/323 gm=000/000 bop=+--/+-- pi=++--',
      '24 pd=435/434 gm=101/000 bop=+-+/+-+ sup=--+/--- pi=+-++',
      '25 pd=424/323 gm=000/000 bop=+--/--+ pi=++--',
      '26 pd=535/434 gm=101/000 bop=+-+/+-+ sup=+--/--- pi=+-++ mob=0',
      '27 pd=536/435 gm=101/001 bop=+++/--+ sup=---/--+ pi=++++ mob=1 furc=1/1,1',
      '37 pd=535/434 gm=100/000 bop=+-+/+-+ pi=++--',
      '36 pd=636/535 gm=101/001 bop=+++/+-+ sup=--+/--- pi=+++- mob=1 furc=2/1',
      '35 pd=424/323 gm=000/000 bop=--+/--- pi=+---',
      '34 pd=434/324 gm=000/000 bop=+--/+-- pi=++--',
      '33 pd=323/323 gm=000/000 bop=---/--+ pi=-+--',
      '32 pd=323/323 gm=000/000 bop=--+/--- pi=+---',
      '31 pd=423/323 gm=100/000 bop=+--/--- pi=+-+-',
      '41 pd=424/323 gm=101/000 bop=+-+/--+ pi=++--',
      '42 pd=323/323 gm=000/000 bop=---/--+ pi=+---',
      '43 pd=323/323 gm=000/000 bop=--+/--- pi=-+--',
      '44 pd=424/323 gm=000/000 bop=+--/+-- pi=++--',
      '45 pd=434/324 gm=000/000 bop=--+/--+ pi=+-++',
      '46 pd=647/536 gm=201/101 bop=+++/+-+ sup=+-+/--- pi=++++ mob=2 furc=2/1',
      '47 pd=535/434 gm=100/000 bop=+-+/--+ pi=+++- mob=1 furc=1/0',
      'preset normal',
    ].join('\n'),
  },
  {
    id: 'demo-exam-2',
    date: '2025-06-16',
    stageLabel: '治疗中复查（虚拟）',
    praInputs: { boneLossPercent: 28, smoking: 'none', systemic: 'none' },
    dsl: [
      '@perio 2',
      COMMON_DENTITION_DSL,
      '17 pd=434/424 gm=101/000 bop=--+/+-- pi=+--- mob=0 furc=1/0,0',
      '16 pd=536/535 gm=212/101 bop=+-+/+-+ sup=-++/--- pi=++-+ mob=1 furc=1/1,1',
      '15 pd=323/323 gm=000/000 bop=--+/--- pi=+---',
      '14 pd=424/323 gm=100/000 bop=+--/--- pi=+-+-',
      '13 pd=323/223 gm=000/000 bop=---/--- pi=----',
      '12 pd=323/223 gm=000/000 bop=---/--- pi=-+--',
      '11 pd=223/212 gm=000/000 bop=---/--- pi=----',
      '21 pd=223/212 gm=000/000 bop=---/--- pi=----',
      '22 pd=323/223 gm=000/000 bop=--+/--- pi=+---',
      '23 pd=323/223 gm=000/000 bop=---/--- pi=+---',
      '24 pd=424/323 gm=100/000 bop=--+/+-- pi=++--',
      '25 pd=323/223 gm=000/000 bop=---/--- pi=+---',
      '26 pd=434/323 gm=100/000 bop=+-+/--- sup=+--/--- pi=+-+- mob=0',
      '27 pd=435/424 gm=101/000 bop=+-+/--+ sup=---/--- pi=++-+ mob=0 furc=1/0,1',
      '37 pd=424/323 gm=000/000 bop=--+/--- pi=+---',
      '36 pd=525/434 gm=101/001 bop=+-+/+-- sup=--+/--- pi=++-- mob=1 furc=1/1',
      '35 pd=323/223 gm=000/000 bop=---/--- pi=----',
      '34 pd=323/223 gm=000/000 bop=+--/--- pi=+---',
      '33 pd=312/212 gm=000/000 bop=---/--- pi=----',
      '32 pd=323/212 gm=000/000 bop=---/--- pi=+---',
      '31 pd=323/223 gm=100/000 bop=+--/--- pi=+-+-',
      '41 pd=323/223 gm=101/000 bop=--+/--- pi=+---',
      '42 pd=312/212 gm=000/000 bop=---/--- pi=----',
      '43 pd=312/212 gm=000/000 bop=---/--- pi=----',
      '44 pd=323/223 gm=000/000 bop=--+/--- pi=+---',
      '45 pd=323/223 gm=000/000 bop=---/--+ pi=++--',
      '46 pd=536/435 gm=201/101 bop=+-+/+-+ sup=--+/--- pi=+++- mob=1 furc=1/1',
      '47 pd=424/323 gm=100/000 bop=+--/--- pi=++-- mob=0 furc=0/0',
      'preset normal',
    ].join('\n'),
  },
  {
    id: 'demo-exam-3',
    date: '2025-12-15',
    stageLabel: '维护期复查（虚拟）',
    praInputs: { boneLossPercent: 25, smoking: 'none', systemic: 'none' },
    dsl: [
      '@perio 2',
      COMMON_DENTITION_DSL,
      '17 pd=324/323 gm=100/000 bop=--+/--- pi=+--- mob=0 furc=0/0,0',
      '16 pd=435/434 gm=211/101 bop=+-+/--+ sup=--+/--- pi=++-- mob=1 furc=1/1,0',
      '15 pd=323/223 gm=000/000 bop=---/--- pi=+---',
      '14 pd=324/323 gm=100/000 bop=--+/--- pi=+-+-',
      '13 pd=223/212 gm=000/000 bop=---/--- pi=----',
      '12 pd=312/212 gm=000/000 bop=---/--- pi=----',
      '11 pd=212/212 gm=-1,0,-1/0,0,0 bop=---/--- pi=----',
      '21 pd=212/212 gm=-1,0,-1/0,0,0 bop=---/--- pi=----',
      '22 pd=312/212 gm=000/000 bop=--+/--- pi=+---',
      '23 pd=223/212 gm=000/000 bop=---/--- pi=----',
      '24 pd=423/323 gm=000/000 bop=+--/--- pi=++--',
      '25 pd=312/212 gm=000/000 bop=---/--- pi=----',
      '26 pd=423/323 gm=100/000 bop=+--/--- sup=+--/--- pi=+--- mob=0',
      '27 pd=424/323 gm=100/000 bop=--+/+-- pi=++-- mob=0 furc=1/0,0',
      '37 pd=323/223 gm=000/000 bop=---/--- pi=+---',
      '36 pd=524/423 gm=101/000 bop=+--/--+ pi=++-- mob=0 furc=1/0',
      '35 pd=312/212 gm=000/000 bop=---/--- pi=----',
      '34 pd=323/212 gm=000/000 bop=---/--- pi=+---',
      '33 pd=212/212 gm=000/000 bop=---/--- pi=----',
      '32 pd=223/212 gm=000/000 bop=---/--- pi=----',
      '31 pd=323/212 gm=100/000 bop=+--/--- pi=+-+-',
      '41 pd=323/212 gm=100/000 bop=--+/--- pi=+---',
      '42 pd=212/212 gm=000/000 bop=---/--- pi=----',
      '43 pd=212/212 gm=000/000 bop=---/--- pi=----',
      '44 pd=312/212 gm=000/000 bop=---/--- pi=+---',
      '45 pd=323/212 gm=000/000 bop=---/--+ pi=+---',
      '46 pd=536/435 gm=201/101 bop=+-+/--+ sup=--+/--- pi=++-+ mob=1 furc=1/1',
      '47 pd=324/323 gm=100/000 bop=--+/--- pi=+--- mob=0 furc=0/0',
      'preset normal',
    ].join('\n'),
  },
];

function computePraScore(pra: PraResult): number {
  return pra.parameters.reduce(
    (sum, p) => sum + (p.level === 'high' ? 2 : p.level === 'moderate' ? 1 : 0),
    0,
  );
}

function resolveTooth16(exam: DemoExamResolved): DemoTooth16Row {
  const t = exam.chartData['16'];
  const pds = [...t.probing_depth_buccal, ...t.probing_depth_lingual].filter(
    (v): v is number => v != null,
  );
  const bops = [...(t.bleeding_buccal ?? []), ...(t.bleeding_lingual ?? [])].filter(Boolean);
  const sups = [...(t.suppuration_buccal ?? []), ...(t.suppuration_lingual ?? [])].filter(Boolean);
  const pis = (t.plaque ?? []).filter((v) => v === true);
  const furcs = [...(t.furcation_buccal ?? []), ...(t.furcation_lingual ?? [])].filter(
    (v): v is number => v != null,
  );
  return {
    chartId: exam.id,
    chartDate: exam.date,
    stageLabel: exam.stageLabel,
    maxPd: pds.length ? Math.max(...pds) : 0,
    meanPd: pds.length ? Math.round((pds.reduce((a, b) => a + b, 0) / pds.length) * 10) / 10 : 0,
    bopCount: bops.length,
    supCount: sups.length,
    piCount: pis.length,
    mob: t.mobility ?? null,
    maxFurc: furcs.length ? Math.max(...furcs) : null,
    ktw: t.keratinized_tissue_width ?? null,
  };
}

let cachedBundle: DemoCaseBundle | null = null;

export function buildDemoCase(): DemoCaseBundle {
  if (cachedBundle) return cachedBundle;
  const exams: DemoExamResolved[] = DEMO_EXAMS.map((spec) => {
    const res = applyPerioDsl(spec.dsl, { mode: 'strict', policy: 'allow-ovr' });
    const errors = res.diagnostics.filter((d) => d.severity === 'error');
    if (errors.length > 0 || !res.applied) {
      throw new Error(
        `Demo case DSL failed for ${spec.date}: ${JSON.stringify(errors)}`,
      );
    }
    const stats = computeExamStats(res.chartData);
    const pra = computePra(
      stats,
      spec.praInputs,
      DEMO_PATIENT.birthDate,
      spec.date,
      ALL_PERIO_ITEMS,
    );
    const recallDate =
      pra.recallMonths != null ? nextRecallDate(spec.date, pra.recallMonths) : null;
    const compactDsl = serializeChartToDsl(res.chartData, { compact: true });
    return {
      id: spec.id,
      date: spec.date,
      stageLabel: spec.stageLabel,
      praInputs: spec.praInputs,
      dsl: spec.dsl,
      compactDsl,
      chartData: res.chartData,
      stats,
      pra,
      praScore: computePraScore(pra),
      recallDate,
    };
  });

  const statsRows: DemoStatsRow[] = exams.map((exam) => ({
    ...exam.stats,
    chartId: exam.id,
    chartDate: exam.date,
    data: exam.chartData,
    pra: exam.pra,
    praInputs: exam.praInputs,
  }));

  cachedBundle = {
    patient: DEMO_PATIENT,
    exams,
    latest: exams[exams.length - 1],
    statsRows,
    tooth16Timeline: exams.map(resolveTooth16),
  };
  return cachedBundle;
}

export function formatDemoSummaryRow(exam: DemoExamResolved): Record<string, unknown> {
  return {
    id: exam.id,
    date: exam.date,
    stageLabel: exam.stageLabel,
    missingTeeth: exam.stats.missingTeeth,
    toothLoss28: exam.stats.toothLoss28,
    pdMean: exam.stats.pdMean,
    pdDistribution: exam.stats.pdDistribution,
    pd4Plus: exam.stats.pd4Plus,
    pd5Plus: exam.stats.pd5Plus,
    pd6Plus: exam.stats.pd6Plus,
    bopSites: exam.stats.bopSites,
    bopTotalSites: exam.stats.bopTotalSites,
    bopPercent: exam.stats.bopPercent,
    supPositiveSites: exam.stats.sup.positiveSites,
    supTotalSites: exam.stats.sup.totalSites,
    supPercent: exam.stats.sup.percent != null ? Math.round(exam.stats.sup.percent * 10) / 10 : null,
    plaqueSites: exam.stats.plaqueSites,
    plaqueTotalSites: exam.stats.plaqueTotalSites,
    plaquePercent: exam.stats.plaquePercent,
    recMax: exam.stats.recMax,
    recMaxLabel: exam.stats.recMaxLabel,
    ktwMean: exam.stats.ktw.mean,
    ktwLt2Count: exam.stats.ktw.lt2Count,
    ktwEq0Count: exam.stats.ktw.eq0Count,
    ktwRecordedTeeth: exam.stats.ktw.recordedTeeth,
    ktwEligibleTeeth: exam.stats.ktw.eligibleTeeth,
    mobilityTeeth: exam.stats.mobilityTeeth,
    furcationTeeth: exam.stats.furcationTeeth,
    psrMax: exam.stats.psrMax,
    psrSextants: exam.stats.psrSextants,
    praOverall: exam.pra.overall,
    praOverallLabel: exam.pra.overall ? `${RISK_LABELS[exam.pra.overall]}风险` : '待补充',
    praScore: exam.praScore,
    recallMonths: exam.pra.recallMonths,
    recallDate: exam.recallDate,
    praParameters: exam.pra.parameters,
  };
}
