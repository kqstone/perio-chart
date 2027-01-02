import { describe, expect, it } from 'vitest';
import { createDefaultChartData, type ToothData } from '@kqstone/perio-chart';
import {
  buildDisplayChartList,
  deriveMerge,
  pruneMergedViews,
  type MergeSourceChart,
  type MergedView,
} from '../src/mergeCharts';

function makeChart(
  id: string,
  chartDate: string,
  patch: Record<string, Partial<ToothData>> = {},
  extra: Partial<Omit<MergeSourceChart, 'id' | 'chart_date' | 'data'>> = {},
): MergeSourceChart {
  const data = createDefaultChartData();
  for (const [fdi, partial] of Object.entries(patch)) {
    data[fdi] = { ...data[fdi], ...partial };
  }
  return {
    id,
    chart_date: chartDate,
    data,
    bone_loss_percent: null,
    smoking: '',
    systemic: '',
    visible_items: null,
    ...extra,
  };
}

describe('deriveMerge', () => {
  it('silently complements blank/null sites without reporting conflicts', () => {
    const a = makeChart('a', '2026-11-01', {
      '16': {
        probing_depth_buccal: [4, null, null],
        recession_buccal: [1, null, null],
        bleeding_buccal: [true, false, false],
      },
    });
    const b = makeChart('b', '2026-12-01', {
      '16': {
        probing_depth_buccal: [null, 5, 3],
        recession_buccal: [null, -1, 0],
      },
      '26': {
        probing_depth_buccal: [3, 3, 3],
        bleeding_buccal: [false, true, false],
      },
    });

    const result = deriveMerge([b, a], 'worst');
    expect(result.defaultDisplayDate).toBe('2026-11-01');
    expect(result.data['16'].probing_depth_buccal).toEqual([4, 5, 3]);
    expect(result.data['16'].recession_buccal).toEqual([1, -1, 0]);
    expect(result.data['16'].bleeding_buccal).toEqual([true, false, false]);
    expect(result.data['16'].bleeding_lingual).toBeNull();
    expect(result.data['26'].probing_depth_buccal).toEqual([3, 3, 3]);
    expect(result.data['26'].bleeding_buccal).toEqual([false, true, false]);
    // Chart b did NOT examine BOP on 16 (null), so 16 BOP is silently complemented with no conflict.
    expect(result.conflicts).toEqual([]);

    // When chart b EXPLICITLY examines 16 bleeding_buccal as all-negative, BOP MB IS a conflict.
    const bExamined = makeChart('b', '2026-12-01', {
      '16': {
        probing_depth_buccal: [null, 5, 3],
        recession_buccal: [null, -1, 0],
        bleeding_buccal: [false, false, false],
      },
      '26': {
        probing_depth_buccal: [3, 3, 3],
        bleeding_buccal: [false, true, false],
      },
    });
    const conflictResult = deriveMerge([bExamined, a], 'worst');
    expect(conflictResult.conflicts.map((c) => c.key)).toEqual(['16.bop.buccal.0']);
  });

  it('resolves PD/GM/BOP/PI/MOB/FURC with worst, latest, and earliest strategies', () => {
    const early = makeChart('c1', '2026-11-08', {
      '16': {
        probing_depth_buccal: [4, 3, 5],
        recession_buccal: [2, -1, 0],
        bleeding_buccal: [true, false, false],
        plaque: [false, true, false, false],
        mobility: 1,
        furcation_buccal: [1],
        furcation_lingual: [2, 0],
      },
    });
    const late = makeChart('c2', '2026-12-20', {
      '16': {
        probing_depth_buccal: [6, 3, 2],
        recession_buccal: [1, -2, 0],
        bleeding_buccal: [false, false, true],
        plaque: [true, false, false, true],
        mobility: 2,
        furcation_buccal: [0],
        furcation_lingual: [1, 3],
      },
    });

    const worst = deriveMerge([early, late], 'worst');
    expect(worst.data['16'].probing_depth_buccal).toEqual([6, 3, 5]);
    // GM: positive recession is worse than smaller positive / negative coronal margin
    expect(worst.data['16'].recession_buccal).toEqual([2, -1, 0]);
    expect(worst.data['16'].bleeding_buccal).toEqual([true, false, true]);
    expect(worst.data['16'].plaque).toEqual([true, true, false, true]);
    expect(worst.data['16'].mobility).toBe(2);
    expect(worst.data['16'].furcation_buccal).toEqual([1]);
    expect(worst.data['16'].furcation_lingual).toEqual([2, 3]);
    expect(worst.conflictByKey['16.pd.buccal.0'].worstSourceId).toBe('c2');
    expect(worst.conflictByKey['16.gm.buccal.0'].worstSourceId).toBe('c1');
    expect(worst.conflictByKey['16.gm.buccal.1'].worstSourceId).toBe('c1');
    expect(worst.conflictByKey['16.mob'].worstSourceId).toBe('c2');
    expect(worst.conflictByKey['16.furc.buccal.0'].worstSourceId).toBe('c1');
    expect(worst.conflictByKey['16.furc.lingual.1'].worstSourceId).toBe('c2');

    const latest = deriveMerge([early, late], 'latest');
    expect(latest.data['16'].probing_depth_buccal).toEqual([6, 3, 2]);
    expect(latest.data['16'].recession_buccal).toEqual([1, -2, 0]);
    expect(latest.data['16'].mobility).toBe(2);
    expect(latest.data['16'].furcation_buccal).toEqual([0]);

    const earliest = deriveMerge([early, late], 'earliest');
    expect(earliest.data['16'].probing_depth_buccal).toEqual([4, 3, 5]);
    expect(earliest.data['16'].recession_buccal).toEqual([2, -1, 0]);
    expect(earliest.data['16'].mobility).toBe(1);
    expect(earliest.data['16'].furcation_buccal).toEqual([1]);
  });

  it('handles tooth type conflicts including missing vs has-data and implant furcation clearing', () => {
    const a = makeChart('a', '2026-10-01', {
      '46': { tooth_type: 'natural', probing_depth_buccal: [5, 4, 4] },
      '36': { tooth_type: 'natural', probing_depth_buccal: [3, 3, 3], furcation_buccal: [2] },
      '26': { tooth_type: 'crown', probing_depth_buccal: [3, 3, 3] },
      '18': { tooth_type: 'missing' },
    });
    const b = makeChart('b', '2026-11-01', {
      '46': { tooth_type: 'missing' },
      '36': { tooth_type: 'implant', probing_depth_buccal: [3, 3, 3] },
      '26': { tooth_type: 'natural', probing_depth_buccal: [3, 3, 3] },
      // 18 left blank untouched in b
    });

    const result = deriveMerge([a, b], 'worst');
    // 46: missing vs has-data preserves non-missing under worst and flags conflict
    expect(result.data['46'].tooth_type).toBe('natural');
    expect(result.data['46'].probing_depth_buccal).toEqual([5, 4, 4]);
    expect(result.conflictByKey['46.tooth_type']).toBeDefined();

    // 36: non-missing type conflict defaults to latest (implant), clears furcation
    expect(result.data['36'].tooth_type).toBe('implant');
    expect(result.data['36'].furcation_buccal).toBeNull();
    expect(result.conflictByKey['36.tooth_type']).toBeDefined();

    // 26: crown vs natural defaults to latest (natural) and flags conflict
    expect(result.data['26'].tooth_type).toBe('natural');
    expect(result.conflictByKey['26.tooth_type']).toBeDefined();

    // 18: missing vs untouched blank silently complements to missing (no conflict)
    expect(result.data['18'].tooth_type).toBe('missing');
    expect(result.conflictByKey['18.tooth_type']).toBeUndefined();
  });

  it('merges PRA inputs worst-wins and unions visibleItems', () => {
    const a = makeChart('a', '2026-09-01', {}, {
      bone_loss_percent: 30,
      smoking: 'light',
      systemic: '',
      visible_items: ['pd', 'bop'],
    });
    const b = makeChart('b', '2026-12-01', {}, {
      bone_loss_percent: 55,
      smoking: 'heavy',
      systemic: 'present',
      visible_items: ['pd', 'gm', 'mob'],
    });

    const result = deriveMerge([a, b], 'worst');
    expect(result.praInputs).toEqual({
      boneLossPercent: 55,
      smoking: 'heavy',
      smokingCigsPerDay: null,
      systemic: 'present',
      hba1c: null,
    });
    expect(result.conflictByKey['pra.bone_loss_percent'].worstSourceId).toBe('b');
    expect(result.conflictByKey['pra.smoking'].worstSourceId).toBe('b');
    // systemic only recorded on b -> silent complement
    expect(result.conflictByKey['pra.systemic']).toBeUndefined();
    expect(result.visibleItems).toEqual(['pd', 'gm', 'bop', 'mob']);
  });

  it('respects explicit resolutions and marks resolved even when confirming default value', () => {
    const a = makeChart('a', '2026-11-01', { '16': { probing_depth_buccal: [4, null, null] } });
    const b = makeChart('b', '2026-12-01', { '16': { probing_depth_buccal: [6, null, null] } });

    const override = deriveMerge([a, b], 'worst', {
      '16.pd.buccal.0': 'a',
    });
    expect(override.data['16'].probing_depth_buccal[0]).toBe(4);
    expect(override.conflictByKey['16.pd.buccal.0'].resolved).toBe(true);
    expect(override.conflictByKey['16.pd.buccal.0'].adoptedSourceId).toBe('a');

    const confirmDefault = deriveMerge([a, b], 'worst', {
      '16.pd.buccal.0': 'b',
    });
    expect(confirmDefault.data['16'].probing_depth_buccal[0]).toBe(6);
    expect(confirmDefault.conflictByKey['16.pd.buccal.0'].resolved).toBe(true);

    const invalid = deriveMerge([a, b], 'worst', {
      '16.pd.buccal.0': 'deleted-id',
    });
    expect(invalid.data['16'].probing_depth_buccal[0]).toBe(6);
    expect(invalid.conflictByKey['16.pd.buccal.0'].resolved).toBe(false);
  });

  it('never mutates source chart data', () => {
    const a = makeChart('a', '2026-11-01', { '16': { probing_depth_buccal: [4, null, null] } });
    const b = makeChart('b', '2026-12-01', { '16': { probing_depth_buccal: [6, 5, null] } });
    const snapshot = JSON.stringify([a, b]);
    deriveMerge([a, b], 'worst');
    expect(JSON.stringify([a, b])).toBe(snapshot);
  });
});

describe('pruneMergedViews', () => {
  const baseViews: MergedView[] = [
    {
      id: 'm1',
      sourceIds: ['c1', 'c2', 'c3'],
      displayDate: '2026-10-01',
      collapsed: false,
      strategy: 'worst',
      resolutions: { '16.pd.buccal.0': 'c1', '16.gm.buccal.0': 'c2' },
    },
    {
      id: 'm2',
      sourceIds: ['c4', 'c5'],
      displayDate: '2026-11-01',
      collapsed: true,
      strategy: 'latest',
      resolutions: { '26.mob': 'c4' },
    },
  ];

  it('keeps views with >=2 remaining sources, prunes stale resolutions, and dissolves <=1', () => {
    const { nextViews, dissolvedCount } = pruneMergedViews(baseViews, new Set(['c1', 'c3', 'c4']));
    expect(dissolvedCount).toBe(1);
    expect(nextViews).toHaveLength(1);
    expect(nextViews[0].id).toBe('m1');
    expect(nextViews[0].sourceIds).toEqual(['c1', 'c3']);
    expect(nextViews[0].resolutions).toEqual({ '16.pd.buccal.0': 'c1' });
  });
});

describe('buildDisplayChartList', () => {
  it('sorts merged items by displayDate descending and hides source charts from top level', () => {
    const charts = [
      { id: 'c1', chart_date: '2026-12-20' },
      { id: 'c2', chart_date: '2026-11-08' },
      { id: 'c3', chart_date: '2026-12-01' },
      { id: 'c4', chart_date: '2026-09-15' },
    ];
    const views: MergedView[] = [
      {
        id: 'm1',
        sourceIds: ['c1', 'c2'],
        displayDate: '2026-11-08',
        collapsed: false,
        strategy: 'worst',
        resolutions: {},
      },
    ];

    const list = buildDisplayChartList(charts, views);
    expect(list.map((e) => (e.kind === 'merged' ? `merged:${e.view.id}` : e.chart.id))).toEqual([
      'c3',
      'merged:m1',
      'c4',
    ]);
    const mergedEntry = list[1];
    expect(mergedEntry.kind).toBe('merged');
    if (mergedEntry.kind === 'merged') {
      expect(mergedEntry.sources.map((s) => s.id)).toEqual(['c1', 'c2']);
    }
  });

  it('merges and resolves conflicts for smoking_cigs_per_day and hba1c', () => {
    const s1 = makeChart('c1', '2026-01-01', {}, {
      smoking: 'light',
      smoking_cigs_per_day: 6,
      systemic: 'present',
      hba1c: 6.4,
    });
    const s2 = makeChart('c2', '2026-06-01', {}, {
      smoking: 'heavy',
      smoking_cigs_per_day: 24,
      systemic: 'present',
      hba1c: 8.2,
    });
    const worst = deriveMerge([s1, s2], 'worst', {});
    expect(worst.praInputs.smokingCigsPerDay).toBe(24);
    expect(worst.praInputs.hba1c).toBe(8.2);
    expect(worst.conflicts.some((c) => c.key === 'pra.smoking_cigs_per_day')).toBe(true);
    expect(worst.conflicts.some((c) => c.key === 'pra.hba1c')).toBe(true);

    const resolved = deriveMerge([s1, s2], 'worst', {
      'pra.smoking_cigs_per_day': 'c1',
      'pra.hba1c': 'c1',
    });
    expect(resolved.praInputs.smokingCigsPerDay).toBe(6);
    expect(resolved.praInputs.hba1c).toBe(6.4);
  });
});
