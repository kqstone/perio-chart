import { describe, expect, it } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '@kqstone/perio-chart';
import { isChartContentEmpty, summarizeChartContent } from '../src/chartGuards';
import { planImportBatch } from '../src/importCompat';
import { deriveMerge, type MergeSourceChart } from '../src/mergeCharts';
import { validatePatientExportPackage } from '../src/mergedViewPersistence';
import { computeExamStats, computePra } from '../src/pra';

function makeSource(id: string, date: string, mutate: (c: ReturnType<typeof createDefaultChartData>) => void): MergeSourceChart {
  const data = createDefaultChartData();
  mutate(data);
  return {
    id,
    chart_date: date,
    data,
    bone_loss_percent: null,
    smoking: '',
    systemic: '',
    visible_items: null,
  };
}

describe('KTW & SUP web integration', () => {
  it('does not alter PRA or PSR formulas when KTW=0 or SUP is positive', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [3, 3, 3],
      probing_depth_lingual: [3, 3, 3],
      bleeding_buccal: [false, false, false],
      bleeding_lingual: [false, false, false],
    };
    const withNew = createDefaultChartData();
    withNew['16'] = {
      ...base['16'],
      keratinized_tissue_width: 0,
      suppuration_buccal: [true, true, false],
      suppuration_lingual: [false, false, false],
    };

    const s1 = computeExamStats(base);
    const s2 = computeExamStats(withNew);
    expect(s2.psrSextants).toEqual(s1.psrSextants);
    expect(s2.psrMax).toBe(s1.psrMax);

    const praInputs = { boneLossPercent: 20, smoking: 'none' as const, systemic: 'none' as const };
    expect(computePra(s2, praInputs, '1980-01-01', '2026-01-01')).toEqual(
      computePra(s1, praInputs, '1980-01-01', '2026-01-01'),
    );
    expect(s1.sup.hasData).toBe(false);
    expect(s1.sup.percent).toBeNull();
    expect(s2.sup.hasData).toBe(true);
    expect(s2.sup.positiveSites).toBe(2);
    expect(s2.ktw.eq0Count).toBe(1);
  });

  it('treats KTW=0 and examined BOP/SUP/PI (including all-negative) as non-empty in chartGuards', () => {
    const c1 = createDefaultChartData();
    c1['16'].keratinized_tissue_width = 0;
    expect(isChartContentEmpty(c1)).toBe(false);
    expect(summarizeChartContent(c1).labels).toContain('KTW');

    const c2 = createDefaultChartData();
    c2['16'].suppuration_buccal = [false, false, false];
    expect(isChartContentEmpty(c2)).toBe(false);
    expect(summarizeChartContent(c2).labels).toContain('SUP');

    const c3 = createDefaultChartData();
    c3['16'].bleeding_buccal = [false, false, false];
    expect(isChartContentEmpty(c3)).toBe(false);
    expect(summarizeChartContent(c3).labels).toContain('BOP');

    const c4 = createDefaultChartData();
    c4['16'].plaque = [false, null, null, null];
    expect(isChartContentEmpty(c4)).toBe(false);
    expect(summarizeChartContent(c4).labels).toContain('菌斑');
  });

  it('merges KTW by min (review flag when diff >= 2) and SUP by per-site OR', () => {
    const sA = makeSource('a', '2026-01-01', (c) => {
      c['16'].keratinized_tissue_width = 4;
      c['16'].suppuration_buccal = [true, false, false];
      c['16'].suppuration_lingual = [false, false, false];
      c['17'].keratinized_tissue_width = 0;
      c['26'].tooth_type = 'implant';
      c['26'].keratinized_tissue_width = 3;
      c['26'].suppuration_buccal = [false, true, false];
      c['26'].suppuration_lingual = [false, false, false];
    });
    const sB = makeSource('b', '2026-02-01', (c) => {
      c['16'].keratinized_tissue_width = 1;
      c['16'].suppuration_buccal = [false, false, true];
      c['16'].suppuration_lingual = [false, false, false];
      c['17'].keratinized_tissue_width = null;
      c['26'].tooth_type = 'implant';
      c['26'].keratinized_tissue_width = 2;
      c['26'].suppuration_buccal = [false, false, false];
      c['26'].suppuration_lingual = [false, false, false];
    });

    const derived = deriveMerge([sA, sB], 'worst');
    expect(derived.data['16'].keratinized_tissue_width).toBe(1);
    expect(derived.conflictByKey['16.ktw'].needsReview).toBe(true);
    expect(derived.data['16'].suppuration_buccal).toEqual([true, false, true]);
    expect(derived.data['17'].keratinized_tissue_width).toBe(0);
    expect(derived.data['26'].tooth_type).toBe('implant');
    expect(derived.data['26'].keratinized_tissue_width).toBe(2);
    expect(derived.conflictByKey['26.ktw'].needsReview).toBe(false);
    expect(derived.data['26'].suppuration_buccal).toEqual([false, true, false]);
    expect(derived.visibleItems).toContain('ktw');
    expect(derived.visibleItems).toContain('sup');
  });

  it('always outputs schema_version 4 and validates v3/v4 metric bounds', () => {
    const plan = planImportBatch([
      {
        name: 'v3.json',
        text: JSON.stringify({
          format: 'perio-chart-patient-export',
          schema_version: 3,
          patients: [{
            record_no: 'SYN-001',
            name: 'Synthetic Patient',
            gender: '',
            birth_date: '',
            charts: [{
              export_id: 'c1',
              chart_date: '2026-03-01',
              data: {
                '16': {
                  ...createDefaultToothData(),
                  keratinized_tissue_width: 0,
                  suppuration_buccal: [false, true, false],
                  suppuration_lingual: [false, false, false],
                },
              },
              bone_loss_percent: null,
              smoking: '',
              systemic: '',
            }],
          }],
        }),
      },
    ]);
    expect(plan.files[0].format).toBe('perio-chart-v3');
    expect(plan.package?.schema_version).toBe(4);

    // v4 allows explicit null for BOP/SUP/PI
    expect(validatePatientExportPackage({
      format: 'perio-chart-patient-export',
      schema_version: 4,
      patients: [{
        record_no: 'SYN-V4',
        name: 'V4 Nulls',
        gender: '',
        birth_date: '',
        charts: [{
          export_id: 'c1',
          chart_date: '2026-03-01',
          data: {
            '16': {
              bleeding_buccal: null,
              suppuration_buccal: null,
              plaque: [null, false, true, null],
            },
          },
          bone_loss_percent: null,
          smoking: '',
          systemic: '',
        }],
      }],
    })).toBeNull();

    expect(validatePatientExportPackage({
      format: 'perio-chart-patient-export',
      schema_version: 3,
      patients: [{
        record_no: 'SYN-002',
        name: 'Bad KTW',
        gender: '',
        birth_date: '',
        charts: [{
          export_id: 'c1',
          chart_date: '2026-03-01',
          data: { '16': { keratinized_tissue_width: 16 } },
          bone_loss_percent: null,
          smoking: '',
          systemic: '',
        }],
      }],
    })).toMatch(/KTW/);

    expect(validatePatientExportPackage({
      format: 'perio-chart-patient-export',
      schema_version: 3,
      patients: [{
        record_no: 'SYN-003',
        name: 'Bad SUP',
        gender: '',
        birth_date: '',
        charts: [{
          export_id: 'c1',
          chart_date: '2026-03-01',
          data: { '16': { suppuration_buccal: [true, false] } },
          bone_loss_percent: null,
          smoking: '',
          systemic: '',
        }],
      }],
    })).toMatch(/SUP|溢脓/);
  });
});
