import { describe, expect, it } from 'vitest';
import { createDefaultChartData, type ChartData } from '@kqstone/perio-chart';
import {
  evaluateQrOverwriteGuard,
  getLocalTodayDate,
  isChartContentEmpty,
  isChartToday,
  isValidDateKey,
  resolveOpenChartTarget,
  resolveQrNewChartDate,
  summarizeChartContent,
} from '../src/chartGuards';
import type { PraInputs } from '../src/pra';

const EMPTY_PRA: PraInputs = {
  boneLossPercent: null,
  smoking: '',
  systemic: '',
};

describe('local date helpers', () => {
  it('formats local calendar date without UTC shift', () => {
    const date = new Date(2026, 11, 25, 0, 15, 0); // Dec 25, 2026 00:15 local
    expect(getLocalTodayDate(date)).toBe('2026-12-25');
  });

  it('validates strict YYYY-MM-DD calendar dates', () => {
    expect(isValidDateKey('2026-12-25')).toBe(true);
    expect(isValidDateKey('2024-02-29')).toBe(true);
    expect(isValidDateKey('2026-02-29')).toBe(false);
    expect(isValidDateKey('2026-02-30')).toBe(false);
    expect(isValidDateKey('2026-13-01')).toBe(false);
    expect(isValidDateKey('2026-12-5')).toBe(false);
    expect(isValidDateKey('')).toBe(false);
    expect(isValidDateKey(null)).toBe(false);
  });

  it('checks isChartToday conservatively on missing/invalid dates', () => {
    expect(isChartToday('2026-12-25', '2026-12-25')).toBe(true);
    expect(isChartToday(' 2026-12-25 ', '2026-12-25')).toBe(true);
    expect(isChartToday('2026-12-24', '2026-12-25')).toBe(false);
    expect(isChartToday('', '2026-12-25')).toBe(false);
    expect(isChartToday(null, '2026-12-25')).toBe(false);
    expect(isChartToday('invalid', '2026-12-25')).toBe(false);
    expect(isChartToday('2026-02-30', '2026-02-30')).toBe(false);
  });

  it('picks valid QR metadata date for new chart, falling back to local today', () => {
    expect(resolveQrNewChartDate('2026-12-18', '2026-12-25')).toBe('2026-12-18');
    expect(resolveQrNewChartDate(' 2026-12-18 ', '2026-12-25')).toBe('2026-12-18');
    expect(resolveQrNewChartDate('', '2026-12-25')).toBe('2026-12-25');
    expect(resolveQrNewChartDate('bad-date', '2026-12-25')).toBe('2026-12-25');
    expect(resolveQrNewChartDate(null, '2026-12-25')).toBe('2026-12-25');
  });
});

describe('isChartContentEmpty', () => {
  it('treats default 32-tooth chart with empty PRA as empty', () => {
    const data = createDefaultChartData();
    expect(isChartContentEmpty(data, EMPTY_PRA)).toBe(true);
    expect(isChartContentEmpty(data, null)).toBe(true);
  });

  it('treats examined all-false BOP/PI as non-empty (distinct from null unexamined)', () => {
    const data = createDefaultChartData();
    data['16'].bleeding_buccal = [false, false, false];
    expect(isChartContentEmpty(data, EMPTY_PRA)).toBe(false);

    const piOnly = createDefaultChartData();
    piOnly['16'].plaque = [false, null, null, null];
    expect(isChartContentEmpty(piOnly, EMPTY_PRA)).toBe(false);
  });

  it('treats PD 0 and negative GM as non-empty', () => {
    const pdZero = createDefaultChartData();
    pdZero['16'].probing_depth_buccal = [0, null, null];
    expect(isChartContentEmpty(pdZero, EMPTY_PRA)).toBe(false);

    const gmZero = createDefaultChartData();
    gmZero['16'].recession_lingual = [null, 0, null];
    expect(isChartContentEmpty(gmZero, EMPTY_PRA)).toBe(false);

    const gmNeg = createDefaultChartData();
    gmNeg['11'].recession_buccal = [null, -2, null];
    expect(isChartContentEmpty(gmNeg, EMPTY_PRA)).toBe(false);
  });

  it('treats BOP true or PI true as non-empty', () => {
    const bop = createDefaultChartData();
    bop['21'].bleeding_lingual = [false, true, false];
    expect(isChartContentEmpty(bop, EMPTY_PRA)).toBe(false);

    const pi = createDefaultChartData();
    pi['21'].plaque = [false, false, false, true];
    expect(isChartContentEmpty(pi, EMPTY_PRA)).toBe(false);
  });

  it('treats non-natural tooth_type, mobility 0, and furcation 0 as non-empty', () => {
    for (const type of ['missing', 'implant', 'crown', 'bridge', 'removable'] as const) {
      const data = createDefaultChartData();
      data['18'].tooth_type = type;
      expect(isChartContentEmpty(data, EMPTY_PRA)).toBe(false);
    }

    const mobZero = createDefaultChartData();
    mobZero['11'].mobility = 0;
    expect(isChartContentEmpty(mobZero, EMPTY_PRA)).toBe(false);

    const furcZero = createDefaultChartData();
    furcZero['16'].furcation_buccal = [0];
    expect(isChartContentEmpty(furcZero, EMPTY_PRA)).toBe(false);

    const furcNull = createDefaultChartData();
    furcNull['16'].furcation_buccal = [null];
    furcNull['16'].furcation_lingual = [null, null];
    expect(isChartContentEmpty(furcNull, EMPTY_PRA)).toBe(true);
  });

  it('treats any PRA input (including 0% bone loss or none) as non-empty', () => {
    const data = createDefaultChartData();
    expect(isChartContentEmpty(data, { ...EMPTY_PRA, boneLossPercent: 0 })).toBe(false);
    expect(isChartContentEmpty(data, { ...EMPTY_PRA, smoking: 'none' })).toBe(false);
    expect(isChartContentEmpty(data, { ...EMPTY_PRA, systemic: 'none' })).toBe(false);
  });

  it('conservatively treats unknown tooth keys and abnormal fields as non-empty', () => {
    const unknownTooth = createDefaultChartData();
    unknownTooth['99'] = { ...unknownTooth['11'] };
    expect(isChartContentEmpty(unknownTooth, EMPTY_PRA)).toBe(false);

    const extraField = createDefaultChartData() as unknown as Record<string, Record<string, unknown>>;
    extraField['11'].unexpected = 'x';
    expect(isChartContentEmpty(extraField as unknown as ChartData, EMPTY_PRA)).toBe(false);

    const badPd = createDefaultChartData() as unknown as Record<string, Record<string, unknown>>;
    badPd['11'].probing_depth_buccal = '3,3,3';
    expect(isChartContentEmpty(badPd as unknown as ChartData, EMPTY_PRA)).toBe(false);

    expect(isChartContentEmpty(null, EMPTY_PRA)).toBe(false);
  });

  it('summarizes recorded content accurately', () => {
    const data = createDefaultChartData();
    data['16'].probing_depth_buccal = [3, 4, 3];
    data['16'].bleeding_buccal = [false, true, false];
    data['18'].tooth_type = 'missing';
    const summary = summarizeChartContent(data, { ...EMPTY_PRA, smoking: 'light' });
    expect(summary.teethCount).toBe(2);
    expect(summary.itemCount).toBe(6); // 3 PD + 1 BOP + 1 tooth_type + 1 PRA
    expect(summary.labels).toContain('PD');
    expect(summary.labels).toContain('BOP');
    expect(summary.labels).toContain('牙体状态');
    expect(summary.labels).toContain('PRA');
  });
});

describe('evaluateQrOverwriteGuard', () => {
  it('allows direct overwrite only for today + empty chart', () => {
    const res = evaluateQrOverwriteGuard({
      hasActiveChart: true,
      mergedViewActive: false,
      readOnly: false,
      chartDate: '2026-12-25',
      chartData: createDefaultChartData(),
      pra: EMPTY_PRA,
      today: '2026-12-25',
    });
    expect(res.canOverwrite).toBe(true);
    expect(res.needsConfirm).toBe(false);
    expect(res.isNotToday).toBe(false);
    expect(res.isNonEmpty).toBe(false);
    expect(res.defaultFocus).toBeNull();
  });

  it('confirms today + non-empty with default focus on cancel', () => {
    const data = createDefaultChartData();
    data['11'].probing_depth_buccal = [2, 2, 2];
    const res = evaluateQrOverwriteGuard({
      hasActiveChart: true,
      mergedViewActive: false,
      readOnly: false,
      chartDate: '2026-12-25',
      chartData: data,
      pra: EMPTY_PRA,
      today: '2026-12-25',
    });
    expect(res.canOverwrite).toBe(true);
    expect(res.needsConfirm).toBe(true);
    expect(res.isNotToday).toBe(false);
    expect(res.isNonEmpty).toBe(true);
    expect(res.defaultFocus).toBe('cancel');
  });

  it('confirms non-today + empty with default focus on new', () => {
    const res = evaluateQrOverwriteGuard({
      hasActiveChart: true,
      mergedViewActive: false,
      readOnly: false,
      chartDate: '2026-12-18',
      chartData: createDefaultChartData(),
      pra: EMPTY_PRA,
      today: '2026-12-25',
    });
    expect(res.canOverwrite).toBe(true);
    expect(res.needsConfirm).toBe(true);
    expect(res.isNotToday).toBe(true);
    expect(res.isNonEmpty).toBe(false);
    expect(res.defaultFocus).toBe('new');
  });

  it('confirms non-today + non-empty with default focus on new', () => {
    const data = createDefaultChartData();
    data['11'].bleeding_buccal = [true, false, false];
    const res = evaluateQrOverwriteGuard({
      hasActiveChart: true,
      mergedViewActive: false,
      readOnly: false,
      chartDate: '2026-12-18',
      chartData: data,
      pra: EMPTY_PRA,
      today: '2026-12-25',
    });
    expect(res.canOverwrite).toBe(true);
    expect(res.needsConfirm).toBe(true);
    expect(res.isNotToday).toBe(true);
    expect(res.isNonEmpty).toBe(true);
    expect(res.defaultFocus).toBe('new');
  });

  it('blocks merged view ahead of confirmation', () => {
    const res = evaluateQrOverwriteGuard({
      hasActiveChart: true,
      mergedViewActive: true,
      readOnly: false,
      chartDate: '2026-12-18',
      chartData: createDefaultChartData(),
      pra: EMPTY_PRA,
      today: '2026-12-25',
    });
    expect(res.canOverwrite).toBe(false);
    expect(res.blockReason).toBe('merged');
    expect(res.needsConfirm).toBe(false);
  });

  it('blocks readonly and missing active chart', () => {
    expect(
      evaluateQrOverwriteGuard({
        hasActiveChart: false,
        mergedViewActive: false,
        readOnly: false,
        chartDate: '2026-12-25',
        chartData: createDefaultChartData(),
        today: '2026-12-25',
      }),
    ).toMatchObject({ canOverwrite: false, blockReason: 'no-chart' });

    expect(
      evaluateQrOverwriteGuard({
        hasActiveChart: true,
        mergedViewActive: false,
        readOnly: true,
        chartDate: '2026-12-25',
        chartData: createDefaultChartData(),
        today: '2026-12-25',
      }),
    ).toMatchObject({ canOverwrite: false, blockReason: 'readonly' });
  });
});

describe('resolveOpenChartTarget', () => {
  const charts = [{ id: 'c1' }, { id: 'c2' }];

  it('returns null on enter and delete even when charts exist', () => {
    expect(resolveOpenChartTarget('enter', charts)).toBeNull();
    expect(resolveOpenChartTarget('enter', charts, { preferredChartId: 'c1' })).toBeNull();
    expect(resolveOpenChartTarget('delete', charts, { currentChartId: 'c1' })).toBeNull();
  });

  it('opens preferred chart only when present in explicit mode', () => {
    expect(resolveOpenChartTarget('explicit', charts, { preferredChartId: 'c2' })).toBe('c2');
    expect(resolveOpenChartTarget('explicit', charts, { preferredChartId: 'missing' })).toBeNull();
    expect(resolveOpenChartTarget('explicit', charts)).toBeNull();
  });

  it('keeps current chart on refresh, falling back to null if deleted', () => {
    expect(resolveOpenChartTarget('refresh', charts, { currentChartId: 'c1' })).toBe('c1');
    expect(resolveOpenChartTarget('refresh', charts, { currentChartId: 'gone' })).toBeNull();
    expect(resolveOpenChartTarget('refresh', charts, { currentChartId: null })).toBeNull();
    expect(resolveOpenChartTarget('refresh', [])).toBeNull();
  });
});
