import { describe, expect, it } from 'vitest';
import { createDefaultChartData } from '@kqstone/perio-chart';
import type { ChartSummary } from '../src/api';
import {
  EMPTY_PRA_INPUTS,
  buildNewChartPraPayload,
  countCorePraInputs,
  extractPraInputsFromChart,
  formatPraSummaryRows,
  praInputsToExplicitPayload,
} from '../src/newChartPra';
import { computeExamStats, computePra } from '../src/pra';

const latestChart: ChartSummary = {
  id: 'c-latest',
  patient_id: 'p-1',
  chart_date: '2026-10-18',
  bone_loss_percent: 45,
  smoking: 'light',
  smoking_cigs_per_day: 12,
  systemic: 'present',
  hba1c: 7.4,
  visible_items: null,
  version: 1,
  created_at: '2026-10-18T10:00:00Z',
  updated_at: '2026-10-18T10:00:00Z',
};

const ALL_FIVE_KEYS = [
  'bone_loss_percent',
  'hba1c',
  'smoking',
  'smoking_cigs_per_day',
  'systemic',
];

describe('newChartPra explicit payload contract', () => {
  it('always emits all 5 keys explicitly when carryPra=true (copies latestChart)', () => {
    const payload = buildNewChartPraPayload({
      hasExisting: true,
      latestChart,
      carryPra: true,
      praDraft: EMPTY_PRA_INPUTS,
    });
    expect(Object.keys(payload).sort()).toEqual(ALL_FIVE_KEYS);
    expect(payload).toEqual({
      bone_loss_percent: 45,
      smoking: 'light',
      smoking_cigs_per_day: 12,
      systemic: 'present',
      hba1c: 7.4,
    });
  });

  it('emits explicit null/empty (never omitted, never 0) when carryPra=false and blank', () => {
    const payload = buildNewChartPraPayload({
      hasExisting: true,
      latestChart,
      carryPra: false,
      praDraft: EMPTY_PRA_INPUTS,
    });
    expect(Object.keys(payload).sort()).toEqual(ALL_FIVE_KEYS);
    expect(payload).toEqual({
      bone_loss_percent: null,
      smoking: '',
      smoking_cigs_per_day: null,
      systemic: '',
      hba1c: null,
    });
  });

  it('distinguishes explicit 0% bone loss from unrecorded null', () => {
    const zeroPayload = praInputsToExplicitPayload({
      ...EMPTY_PRA_INPUTS,
      boneLossPercent: 0,
    });
    expect(zeroPayload.bone_loss_percent).toBe(0);
    expect(zeroPayload.smoking_cigs_per_day).toBeNull();
    expect(zeroPayload.smoking).toBe('');

    const nullPayload = praInputsToExplicitPayload(EMPTY_PRA_INPUTS);
    expect(nullPayload.bone_loss_percent).toBeNull();
  });

  it('reconciles smoking_cigs_per_day and hba1c linkage consistently', () => {
    expect(
      praInputsToExplicitPayload({
        ...EMPTY_PRA_INPUTS,
        smokingCigsPerDay: 0,
      }),
    ).toMatchObject({ smoking: 'none', smoking_cigs_per_day: 0 });

    expect(
      praInputsToExplicitPayload({
        ...EMPTY_PRA_INPUTS,
        smokingCigsPerDay: 22,
      }),
    ).toMatchObject({ smoking: 'heavy', smoking_cigs_per_day: 22 });

    expect(
      praInputsToExplicitPayload({
        ...EMPTY_PRA_INPUTS,
        hba1c: 6.8,
      }),
    ).toMatchObject({ systemic: 'present', hba1c: 6.8 });
  });

  it('counts core groups and formats summary rows for NewChartModal', () => {
    expect(countCorePraInputs(EMPTY_PRA_INPUTS)).toBe(0);
    const extracted = extractPraInputsFromChart(latestChart);
    expect(countCorePraInputs(extracted)).toBe(3);

    const rows = formatPraSummaryRows(extracted);
    expect(rows.map((r) => r.value)).toEqual([
      '45%',
      '12 支/天（≥10支）',
      '有（HbA1c 7.4%，≥7.0%）',
    ]);

    const emptyRows = formatPraSummaryRows(EMPTY_PRA_INPUTS);
    expect(emptyRows.every((r) => r.empty && r.value === '未记录')).toBe(true);
  });

  it('keeps PRA manual axes as missing/待补充 and overall null when blank inputs are saved', () => {
    const stats = computeExamStats(createDefaultChartData());
    const pra = computePra(stats, EMPTY_PRA_INPUTS, '1990-01-01', '2027-01-02');
    const byKey = Object.fromEntries(pra.parameters.map((p) => [p.key, p]));
    expect(byKey.boneAge).toMatchObject({ level: null, value: '待补充' });
    expect(byKey.systemic).toMatchObject({ level: null, value: '待补充' });
    expect(byKey.smoking).toMatchObject({ level: null, value: '待补充' });
    expect(pra.complete).toBe(false);
    expect(pra.overall).toBeNull();
    expect(pra.recallMonths).toBeNull();
  });
});
