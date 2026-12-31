/**
 * Synchronized lightweight snapshot of the canonical virtual demo case (`DEMO-001`).
 * Verified against live `buildDemoCase()` in `apps/website/tests/demoCase.test.ts`
 * so `apps/website` stays free of heavy workbench dependencies while numbers across
 * all screenshots and copy stay 100% consistent.
 */
export interface DemoPraRow {
  readonly key: 'bop' | 'pockets' | 'toothLoss' | 'boneAge' | 'systemic' | 'smoking';
  readonly label: string;
  readonly value: string;
  readonly level: 'low' | 'moderate' | 'high';
  readonly levelText: '低' | '中' | '高';
}

export const DEMO_SUMMARY = {
  recordNo: 'DEMO-001',
  patientLabel: '示例病例（虚拟）',
  disclaimer: '虚拟脱敏示例病例，仅用于功能展示与测试，非真实患者记录',
  date: '2025-12-15',
  pdMean: 2.4,
  pd4Plus: 18,
  pd5Plus: 5,
  pd6Plus: 1,
  bopPercent: 11,
  bopSites: 19,
  bopTotalSites: 168,
  supPercent: 1.8,
  supPositiveSites: 3,
  supTotalSites: 168,
  plaquePercent: 22,
  missingTeeth: 4,
  ktwMean: 3.8,
  ktwLt2Count: 3,
  ktwEq0Count: 1,
  ktwRecordedTeeth: 28,
  ktwEligibleTeeth: 28,
  mobilityTeeth: 2,
  furcationTeeth: 4,
  psrMax: 4,
  praOverall: 'moderate' as const,
  praOverallLabel: '中风险',
  recallMonths: 6,
  recallDate: '2026-06-15',
  tooth16MaxPdSeries: [8, 6, 5] as const,
  compactDslLines: 26,
  compactDslSnippet: [
    '@perio 2',
    '18,28,48,38 missing',
    'default gm=000/000 bop=- sup=- mob=0',
    '17,47 pd=324/323 gm=100/000 bop=--+/- pi=+--- furc=0 ktw=5',
    '16 pd=435/434 gm=211/101 bop=+-+/--+ sup=--+/- pi=++-- mob=1 furc=1/1,0 ktw=1',
    '15 pd=323/223 pi=+--- ktw=5',
    '14 pd=324/323 gm=100/000 bop=--+/- pi=+-+- ktw=3',
    '13,23 pd=223/212 pi=- ktw=4',
    '12 pd=312/212 pi=- ktw=4',
    '11,21 pd=212/212 gm=-1,0,-1/000 pi=- ktw=6',
    '22 pd=312/212 bop=--+/- pi=+--- ktw=3',
    '24 pd=423/323 bop=+--/- pi=++-- ktw=5',
  ].join('\n'),
  praRows: [
    { key: 'bop', label: 'BOP', value: '11%', level: 'moderate', levelText: '中' },
    { key: 'pockets', label: '残余袋', value: '5 位点', level: 'moderate', levelText: '中' },
    { key: 'toothLoss', label: '失牙', value: '0 颗', level: 'low', levelText: '低' },
    { key: 'boneAge', label: '骨吸收/年龄', value: '25% / 46 = 0.54', level: 'moderate', levelText: '中' },
    { key: 'systemic', label: '全身/遗传', value: '无', level: 'low', levelText: '低' },
    { key: 'smoking', label: '吸烟', value: '不吸烟/戒烟>5年', level: 'low', levelText: '低' },
  ] as readonly DemoPraRow[],
} as const;
