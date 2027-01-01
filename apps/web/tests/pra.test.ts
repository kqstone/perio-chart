import { describe, expect, it } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '@kqstone/perio-chart';
import { computeExamStats, computePra, nextRecallDate, type ExamStats } from '../src/pra';

const baseStats: ExamStats = {
  probableTeeth: 28,
  missingTeeth: 0,
  toothLoss28: 0,
  bopSites: 0,
  bopPercent: 0,
  pdMean: 2,
  pd4Plus: 0,
  pd5Plus: 0,
  pd6Plus: 0,
  plaquePercent: 0,
  recMax: 0,
  mobilityTeeth: 0,
  furcationTeeth: 0,
  pdSites: 0,
  pdDistribution: [0, 0, 0, 0],
  bopTotalSites: 168,
  plaqueSites: 0,
  plaqueTotalSites: 112,
  recMaxLabel: '',
  psrSextants: Array.from({ length: 6 }, () => ({ score: 0, asterisk: false })),
  psrMax: 0,
  bop: {
    hasData: true,
    recordedTeeth: 28,
    positiveTeeth: 0,
    positiveSites: 0,
    totalSites: 168,
    percent: 0,
    buccalPositiveSites: 0,
    buccalTotalSites: 84,
    lingualPositiveSites: 0,
    lingualTotalSites: 84,
    upperPositiveSites: 0,
    upperTotalSites: 84,
    lowerPositiveSites: 0,
    lowerTotalSites: 84,
    natural: { recordedTeeth: 28, positiveSites: 0, totalSites: 168, percent: 0 },
    implant: { recordedTeeth: 0, positiveSites: 0, totalSites: 0, percent: null },
  },
  pi: {
    hasData: false,
    recordedTeeth: 0,
    positiveTeeth: 0,
    positiveSites: 0,
    totalSites: 0,
    percent: null,
    buccalPositiveSites: 0,
    buccalTotalSites: 0,
    lingualPositiveSites: 0,
    lingualTotalSites: 0,
    natural: { recordedTeeth: 0, positiveSites: 0, totalSites: 0, percent: null },
    implant: { recordedTeeth: 0, positiveSites: 0, totalSites: 0, percent: null },
  },
  ktw: {
    eligibleTeeth: 28,
    recordedTeeth: 0,
    coverage: 0,
    coveragePercent: 0,
    mean: null,
    min: null,
    lt2Count: 0,
    eq0Count: 0,
    lt2Percent: null,
    agZeroCount: 0,
    natural: { recordedTeeth: 0, mean: null, min: null, lt2Count: 0, eq0Count: 0, lt2Percent: null },
    implant: { recordedTeeth: 0, mean: null, min: null, lt2Count: 0, eq0Count: 0, lt2Percent: null },
  },
  sup: {
    hasData: false,
    recordedTeeth: 0,
    positiveTeeth: 0,
    positiveSites: 0,
    totalSites: 0,
    percent: null,
    coPositiveSites: 0,
    buccalPositiveSites: 0,
    buccalTotalSites: 0,
    lingualPositiveSites: 0,
    lingualTotalSites: 0,
    upperPositiveSites: 0,
    upperTotalSites: 0,
    lowerPositiveSites: 0,
    lowerTotalSites: 0,
    natural: { recordedTeeth: 0, positiveSites: 0, totalSites: 0, percent: null },
    implant: { recordedTeeth: 0, positiveSites: 0, totalSites: 0, percent: null },
  },
};

describe('computeExamStats', () => {
  it('counts sites and excludes wisdom teeth from PRA tooth loss', () => {
    const chart = createDefaultChartData();
    chart['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [5, 6, 4],
      bleeding_buccal: [true, false, true],
      mobility: 2,
      furcation_buccal: [1],
    };
    const stats = computeExamStats(chart);
    expect(stats.missingTeeth).toBe(1);
    expect(stats.toothLoss28).toBe(0);
    expect(stats.pd5Plus).toBe(2);
    expect(stats.pd6Plus).toBe(1);
    expect(stats.bopSites).toBe(2);
    expect(stats.mobilityTeeth).toBe(1);
    expect(stats.furcationTeeth).toBe(1);
  });

  it('computes PD distribution and simplified PSR sextants/max', () => {
    const chart = createDefaultChartData();
    for (const fdi of Object.keys(chart)) {
      chart[fdi] = { ...createDefaultToothData(), probing_depth_buccal: [2, 2, 2], probing_depth_lingual: [2, 2, 2] };
    }
    chart['16'] = { ...chart['16'], probing_depth_buccal: [6, 5, 4], bleeding_buccal: [false, false, true], mobility: 2 };
    for (const fdi of ['48', '47', '46', '45', '44']) chart[fdi] = { ...createDefaultToothData(), tooth_type: 'missing' };
    const stats = computeExamStats(chart);
    expect(stats.pdDistribution[3]).toBe(1);
    expect(stats.pdDistribution[2]).toBe(1);
    expect(stats.pdDistribution[1]).toBe(1);
    expect(stats.psrSextants[0]).toEqual({ score: 4, asterisk: true });
    expect(stats.psrSextants[3].score).toBeNull();
    expect(stats.psrMax).toBe(4);
  });

  it('PSR excludes third molars and merges single-tooth sextants', () => {
    const chart = createDefaultChartData();
    for (const fdi of Object.keys(chart)) {
      chart[fdi] = { ...createDefaultToothData(), probing_depth_buccal: [2, 2, 2], probing_depth_lingual: [2, 2, 2] };
    }
    // Deep third molar must not raise the upper-right sextant.
    chart['18'] = { ...chart['18'], probing_depth_buccal: [9, 9, 9] };
    // Upper-left sextant keeps only 27 (deep): scored with anterior, shown X.
    for (const fdi of ['24', '25', '26']) chart[fdi] = { ...createDefaultToothData(), tooth_type: 'missing' };
    chart['27'] = { ...chart['27'], probing_depth_buccal: [7, 7, 7] };
    const stats = computeExamStats(chart);
    expect(stats.psrSextants[0].score).toBe(0);
    expect(stats.psrSextants[2].score).toBeNull();
    expect(stats.psrSextants[1].score).toBe(4);
    expect(stats.psrMax).toBe(4);
  });

  it('does not count implant furcation in stats', () => {
    const chart = createDefaultChartData();
    chart['16'] = { ...createDefaultToothData(), tooth_type: 'implant', furcation_buccal: [2] };
    expect(computeExamStats(chart).furcationTeeth).toBe(0);
  });
});

describe('computePra thresholds (Lang & Tonetti 2003)', () => {
  const full = { boneLossPercent: 10, smoking: 'none' as const, systemic: 'none' as const };

  it('BOP 9 low, 10 moderate, 26 high', () => {
    const level = (bopPercent: number) =>
      computePra({ ...baseStats, bopPercent }, full, '1990-01-01', '2026-12-18').parameters[0]
        .level;
    expect(level(9)).toBe('low');
    expect(level(10)).toBe('moderate');
    expect(level(25)).toBe('moderate');
    expect(level(26)).toBe('high');
  });

  it('residual pockets 4 low, 5 moderate, 9 high', () => {
    const level = (pd5Plus: number) =>
      computePra({ ...baseStats, pd5Plus }, full, '1990-01-01', '2026-12-18').parameters[1]
        .level;
    expect(level(4)).toBe('low');
    expect(level(5)).toBe('moderate');
    expect(level(8)).toBe('moderate');
    expect(level(9)).toBe('high');
  });

  it('bone loss / age 0.5 low, above moderate, above 1 high', () => {
    const level = (boneLossPercent: number) =>
      computePra(baseStats, { ...full, boneLossPercent }, '1986-12-18', '2026-12-18')
        .parameters[3].level;
    expect(level(20)).toBe('low');
    expect(level(21)).toBe('moderate');
    expect(level(40)).toBe('moderate');
    expect(level(41)).toBe('high');
  });

  it('overall: one moderate is low, two moderate is moderate, two high is high', () => {
    const one = computePra({ ...baseStats, bopPercent: 18 }, full, '1990-01-01', '2026-12-18');
    expect(one.overall).toBe('low');
    expect(one.recallMonths).toBe(12);
    const two = computePra(
      { ...baseStats, bopPercent: 18 },
      { ...full, smoking: 'light' },
      '1990-01-01',
      '2026-12-18'
    );
    expect(two.overall).toBe('moderate');
    expect(two.recallMonths).toBe(6);
    const high = computePra(
      { ...baseStats, bopPercent: 40, pd5Plus: 12 },
      full,
      '1990-01-01',
      '2026-12-18'
    );
    expect(high.overall).toBe('high');
    expect(high.recallMonths).toBe(3);
  });

  it('missing inputs stay partial unless two highs settle it', () => {
    const partial = computePra(
      baseStats,
      { boneLossPercent: null, smoking: '', systemic: '' },
      '',
      '2026-12-18'
    );
    expect(partial.complete).toBe(false);
    expect(partial.overall).toBeNull();
    expect(partial.recallMonths).toBeNull();
    const settled = computePra(
      { ...baseStats, bopPercent: 40, pd5Plus: 12 },
      { boneLossPercent: null, smoking: '', systemic: '' },
      '',
      '2026-12-18'
    );
    expect(settled.overall).toBe('high');
  });

  it('hidden pd/bop make those PRA factors unrecorded, and unexamined bop stays unset', () => {
    const pra = computePra(
      baseStats,
      { boneLossPercent: 30, smoking: 'none', systemic: 'none' },
      '1990-01-01',
      '2026-12-18',
      ['gm', 'pi', 'mob', 'furc']
    );
    const bop = pra.parameters.find((p) => p.key === 'bop');
    const pockets = pra.parameters.find((p) => p.key === 'pockets');
    expect(bop?.level).toBeNull();
    expect(bop?.value).toBe('未录入');
    expect(pockets?.level).toBeNull();
    expect(pra.complete).toBe(false);

    const unexaminedBop = computePra(
      { ...baseStats, bopPercent: null, bop: { ...baseStats.bop, hasData: false, totalSites: 0, percent: null } },
      { boneLossPercent: 10, smoking: 'none', systemic: 'none' },
      '1990-01-01',
      '2026-12-18',
    );
    expect(unexaminedBop.parameters[0]).toMatchObject({ key: 'bop', value: '未检查', level: null });
    expect(unexaminedBop.complete).toBe(false);
  });

  it('next recall date adds months', () => {
    expect(nextRecallDate('2026-12-18', 6)).toBe('2027-06-18');
  });

  it('derives PRA levels and 2018 grade hints from exact cigs and hba1c (Decision 2B)', () => {
    const lowPra = computePra(
      baseStats,
      { boneLossPercent: 10, smoking: '', smokingCigsPerDay: 0, systemic: 'none', hba1c: null },
      '1990-01-01',
      '2026-12-18',
    );
    expect(lowPra.parameters.find((p) => p.key === 'smoking')).toMatchObject({
      level: 'low',
      value: '0 支/天（不吸烟）',
    });

    const modPra = computePra(
      baseStats,
      { boneLossPercent: 20, smoking: '', smokingCigsPerDay: 8, systemic: '', hba1c: 6.5 },
      '1990-01-01',
      '2026-12-18',
    );
    expect(modPra.parameters.find((p) => p.key === 'smoking')).toMatchObject({
      level: 'moderate',
      value: '8 支/天（<10支）',
    });
    expect(modPra.parameters.find((p) => p.key === 'systemic')).toMatchObject({
      level: 'high',
      value: '有（HbA1c 6.5%，<7.0%）',
    });

    const heavyPra = computePra(
      baseStats,
      { boneLossPercent: 30, smoking: '', smokingCigsPerDay: 22, systemic: '', hba1c: 8.1 },
      '1990-01-01',
      '2026-12-18',
    );
    expect(heavyPra.parameters.find((p) => p.key === 'smoking')).toMatchObject({
      level: 'high',
      value: '22 支/天（≥10支）',
    });
    expect(heavyPra.parameters.find((p) => p.key === 'systemic')).toMatchObject({
      level: 'high',
      value: '有（HbA1c 8.1%，≥7.0%）',
    });
  });
});
