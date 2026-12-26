import { describe, expect, it } from 'vitest';
import {
  createDefaultChartData,
  createDefaultToothData,
} from '@kqstone/perio-chart';
import {
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  HEALTH_DEFAULTS,
  MOB_LIMITS,
  PD_LIMITS,
  applyPerioRuleDsl,
  parsePerioRuleDsl,
  serializeChartToDsl,
  serializeKtwSupToDsl,
} from '@kqstone/perio-chart/dsl';
import {
  createRandomDslExtension,
  hashStringToSeed,
} from '@kqstone/perio-chart/dsl-random';

describe('@kqstone/perio-chart/dsl clinical mode & random extension boundary', () => {
  it('blocks ranges and ~s/~t/~adj in clinical mode with RANDOM_DISABLED_IN_CLINICAL', () => {
    const dsl = [
      'PD: 16 PROX = 5-8',
      'PD: 17 B = 4-6~s',
      'GM: 11 B = 0-2~t',
      'PD_DEFAULT: 2-4~adj',
      'GM_DEFAULT: 0-1',
      '@OVR PD: 11 ALL -= 1-4~s',
    ].join('\n');

    const res = applyPerioRuleDsl(dsl);
    const errors = res.diagnostics.filter((d) => d.code === 'RANDOM_DISABLED_IN_CLINICAL');
    expect(errors).toHaveLength(6);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['11'].recession_buccal).toEqual([null, null, null]);
    expect(res.chartData['21'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('allows deterministic *_DEFAULT commands in clinical mode without overwriting existing/cleared/skipped values', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [5, 0, null],
      bleeding_buccal: [true, false, false],
      keratinized_tissue_width: 0,
    };
    const res = applyPerioRuleDsl(
      [
        'SKIP: 18',
        'PD: 17 B = _',
        'PD_DEFAULT: 2',
        'GM_DEFAULT: 0',
        'BOP_DEFAULT: -',
        'SUP_DEFAULT: -',
        'PI_DEFAULT: -',
        'MOB_DEFAULT: 0',
        'FURC_DEFAULT: 0',
        'KTW_DEFAULT: 3',
      ].join('\n'),
      { baseChart: base, resetScopedFields: false },
    );

    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([5, 0, 2]);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, false, false]);
    expect(res.chartData['16'].bleeding_lingual).toEqual([false, false, false]);
    expect(res.chartData['16'].keratinized_tissue_width).toBe(0);
    expect(res.chartData['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['18'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['18'].keratinized_tissue_width).toBeNull();
    expect(res.chartData['11'].probing_depth_buccal).toEqual([2, 2, 2]);
    expect(res.chartData['11'].recession_buccal).toEqual([0, 0, 0]);
    expect(res.chartData['11'].suppuration_buccal).toEqual([false, false, false]);
    expect(res.chartData['11'].plaque).toEqual([false, false, false, false]);
    expect(res.chartData['11'].mobility).toBe(0);
    expect(res.chartData['11'].furcation_buccal).toBeNull();
    expect(res.chartData['16'].furcation_buccal).toEqual([0]);
    expect(res.chartData['16'].furcation_lingual).toEqual([0, 0]);
    expect(res.chartData['11'].keratinized_tissue_width).toBe(3);
  });

  it('enables ranges, ~s, ~t, ~adj, and random deltas when random extension is injected', () => {
    const ext = createRandomDslExtension();
    const dsl = 'PD: 11-16 PROX = 4-8~s\nPD: 21-26 B = 2-5~t\nPD_DEFAULT: 1-3~adj';
    const r1 = applyPerioRuleDsl(dsl, { extensions: [ext] });
    const r2 = applyPerioRuleDsl(dsl, { extensions: [ext] });
    expect(r1.chartData).toEqual(r2.chartData);
    expect(hashStringToSeed('abc')).toBe(hashStringToSeed('abc'));
    expect(r1.summaryLines.some((l) => l.includes('扩展(random)'))).toBe(true);
    expect(r1.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('does not fabricate PD values on autoFillMentionedSites without defaultPdValue or random extension', () => {
    const res = applyPerioRuleDsl('PD: 16 MB = 5', { autoFillMentionedSites: true });
    expect(res.chartData['16'].probing_depth_buccal).toEqual([5, null, null]);

    const withDet = applyPerioRuleDsl('PD: 16 MB = 5', {
      autoFillMentionedSites: true,
      defaultPdValue: 2,
    });
    expect(withDet.chartData['16'].probing_depth_buccal).toEqual([5, 2, 2]);
  });
});

describe('unified bounds and bug fixes', () => {
  it('enforces PD 0-19, GM -19..19, MOB 0-3, FURC 0-4', () => {
    expect(PD_LIMITS).toEqual({ minMm: 0, maxMm: 19 });
    expect(GM_SIGN_CONTRACT.minMm).toBe(-19);
    expect(GM_SIGN_CONTRACT.maxMm).toBe(19);
    expect(MOB_LIMITS).toEqual({ min: 0, max: 3 });
    expect(FURC_LIMITS).toEqual({ min: 0, max: 4 });

    const ok = applyPerioRuleDsl(
      ['PD: 16 B = 19', 'GM: 16 B = 19', 'GM: 16 L = -19', 'MOB: 16 = 3', 'FURC: 16 B = 4'].join('\n'),
    );
    expect(ok.chartData['16'].probing_depth_buccal).toEqual([19, 19, 19]);
    expect(ok.chartData['16'].recession_buccal).toEqual([19, 19, 19]);
    expect(ok.chartData['16'].recession_lingual).toEqual([-19, -19, -19]);
    expect(ok.chartData['16'].mobility).toBe(3);
    expect(ok.chartData['16'].furcation_buccal).toEqual([4]);

    const bad = applyPerioRuleDsl(
      ['PD: 16 B = 20', 'GM: 16 B = 20', 'GM: 16 L = -20', 'MOB: 16 = 4', 'FURC: 16 B = 5'].join('\n'),
    );
    expect(bad.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(5);
    expect(bad.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(bad.chartData['16'].recession_buccal).toEqual([null, null, null]);
    expect(bad.chartData['16'].mobility).toBeNull();
    expect(bad.chartData['16'].furcation_buccal).toBeNull();
  });

  it('supports compound lines starting with += / -= and KTW deltas', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [18, 4, 6],
      keratinized_tissue_width: 2,
    };
    const res = applyPerioRuleDsl('16 PD+=2;KTW-=1', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(res.chartData['16'].probing_depth_buccal).toEqual([19, 6, 8]);
    expect(res.chartData['16'].keratinized_tissue_width).toBe(1);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('enforces SKIP on explicit rules across all fields', () => {
    const res = applyPerioRuleDsl(
      ['SKIP: 16', 'PD: 16 B = 6', 'GM: 16 B = 2', 'BOP: 16 B', 'PI: 16 M', 'MOB: 16 = 2', 'FURC: 16 B = 2', 'KTW: 16 = 4', 'SUP: 16 B'].join('\n'),
    );
    expect(res.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['16'].recession_buccal).toEqual([null, null, null]);
    expect(res.chartData['16'].bleeding_buccal).toBeNull();
    expect(res.chartData['16'].plaque).toEqual([null, null, null, null]);
    expect(res.chartData['16'].mobility).toBeNull();
    expect(res.chartData['16'].furcation_buccal).toBeNull();
    expect(res.chartData['16'].keratinized_tissue_width).toBeNull();
    expect(res.chartData['16'].suppuration_buccal).toBeNull();
    expect(res.diagnostics.filter((d) => d.code === 'SKIP_BLOCKED')).toHaveLength(8);
  });

  it('honors @KEEP consistently for MISSING, clears, KTW same-value, SUP/BOP single-side NONE, and false->true', () => {
    const base = createDefaultChartData();
    base['18'] = { ...createDefaultToothData(), probing_depth_buccal: [4, 4, 4] };
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [5, 5, 5],
      keratinized_tissue_width: 3,
      bleeding_buccal: [false, true, false],
      suppuration_buccal: [true, false, false],
      suppuration_lingual: null,
    };

    const keepRes = applyPerioRuleDsl(
      [
        'MISSING: 18',
        'PD: 16 B = _',
        'KTW: 16 = 3',
        'BOP: 16 +MB,-DB',
        'SUP: 16 = NONE',
      ].join('\n'),
      { baseChart: base, resetScopedFields: false },
    );

    expect(keepRes.chartData['18'].tooth_type).toBe('natural');
    expect(keepRes.diagnostics.some((d) => d.code === 'KEEP_SKIPPED' && d.tooth === 18 && d.line === 1)).toBe(true);
    expect(keepRes.chartData['16'].probing_depth_buccal).toEqual([5, 5, 5]);
    // KTW equal value under @KEEP emits no warning.
    expect(keepRes.diagnostics.some((d) => d.code === 'KEEP_SKIPPED' && d.message.includes('KTW'))).toBe(false);
    // BOP false -> true blocked under @KEEP.
    expect(keepRes.chartData['16'].bleeding_buccal).toEqual([false, true, false]);
    // SUP examined buccal preserved while unexamined lingual filled [false, false, false].
    expect(keepRes.chartData['16'].suppuration_buccal).toEqual([true, false, false]);
    expect(keepRes.chartData['16'].suppuration_lingual).toEqual([false, false, false]);
  });
});

describe('ChartPatchOp IR, WHERE selector, SEQ shorthand, and lossless full-chart serializer', () => {
  it('supports WHERE selectors and SEQ shorthand skipping missing teeth', () => {
    const base = createDefaultChartData();
    base['17'] = { ...createDefaultToothData(), tooth_type: 'missing' };

    const seqRes = applyPerioRuleDsl('SEQ PD 18-16 B: 323 546', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(seqRes.chartData['18'].probing_depth_buccal).toEqual([3, 2, 3]);
    expect(seqRes.chartData['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(seqRes.chartData['16'].probing_depth_buccal).toEqual([5, 4, 6]);

    const whereRes = applyPerioRuleDsl(
      [
        'BOP: ALL WHERE PD>=4 = +',
        'SUP: ALL WHERE PD>=6 AND BOP==+ = +',
      ].join('\n'),
      { baseChart: seqRes.chartData, resetScopedFields: false },
    );
    expect(whereRes.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    expect(whereRes.chartData['18'].bleeding_buccal).toBeNull();
    expect(whereRes.chartData['16'].suppuration_buccal).toEqual([false, false, true]);
    expect(whereRes.patches.length).toBeGreaterThan(0);
    expect(whereRes.patches.every((p) => p.fdi && p.field && 'before' in p && 'after' in p)).toBe(true);
  });

  it('losslessly roundtrips serializeChartToDsl -> applyPerioRuleDsl across all metrics', () => {
    const chart = createDefaultChartData();
    chart['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [0, 5, 19],
      probing_depth_lingual: [4, null, 6],
      recession_buccal: [-19, 0, 19],
      recession_lingual: [null, 1, -2],
      bleeding_buccal: [true, false, true],
      bleeding_lingual: null,
      suppuration_buccal: [false, false, false],
      suppuration_lingual: [false, false, true],
      plaque: [true, false, null, true],
      mobility: 2,
      furcation_buccal: [4],
      furcation_lingual: [2, null],
      keratinized_tissue_width: 0,
    };
    chart['26'] = {
      ...createDefaultToothData(),
      tooth_type: 'implant',
      probing_depth_buccal: [3, 4, 3],
      bleeding_buccal: [false, false, false],
      bleeding_lingual: [false, false, false],
      plaque: [false, false, false, false],
      keratinized_tissue_width: 15,
    };
    chart['46'] = {
      ...createDefaultToothData(),
      mobility: 0,
      furcation_buccal: [0],
      furcation_lingual: [3],
    };

    const dsl = serializeChartToDsl(chart);
    const parsed = parsePerioRuleDsl(dsl);
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    const round = applyPerioRuleDsl(dsl).chartData;
    expect(round).toEqual(chart);

    const ktwSup = serializeKtwSupToDsl(chart);
    expect(ktwSup).toContain('KTW: 16 = 0');
    expect(ktwSup).toContain('KTW: 26 = 15');
    expect(ktwSup).toContain('SUP: 16 = -B,+DL');
  });

  it('supports single-side SUP clear in both standalone and compound forms', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      suppuration_buccal: [true, false, false],
      suppuration_lingual: [false, true, false],
    };

    const standalone = applyPerioRuleDsl('@OVR SUP: 16 B = _', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(standalone.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(standalone.chartData['16'].suppuration_buccal).toBeNull();
    expect(standalone.chartData['16'].suppuration_lingual).toEqual([false, true, false]);

    const compound = applyPerioRuleDsl('@OVR 16 SUP:B=_', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(compound.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(compound.chartData['16'].suppuration_buccal).toBeNull();
    expect(compound.chartData['16'].suppuration_lingual).toEqual([false, true, false]);

    const sideNeg = applyPerioRuleDsl('@OVR 16 SUP:B=NONE', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(sideNeg.chartData['16'].suppuration_buccal).toEqual([false, false, false]);
    expect(sideNeg.chartData['16'].suppuration_lingual).toEqual([false, true, false]);
  });

  it('maps lingual sites in WHERE for PI and avoids false some() matches on PI/FURC/!=', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [2, 2, 2],
      probing_depth_lingual: [6, 2, 2], // only lingual mesial is >= 4
      plaque: [true, false, false, false],
      bleeding_buccal: [true, false, false],
      bleeding_lingual: [false, false, false],
      furcation_buccal: [0],
      furcation_lingual: [3, 0], // ML=3, DL=0
    };

    // Lingual mesial PD>=4 should match proximal PI M (index 0), not B/D/L.
    const piWhere = applyPerioRuleDsl('@OVR PI: 16 WHERE PD>=4 = +', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(piWhere.chartData['16'].plaque).toEqual([true, false, false, false]);

    // Using PD>=5 on an empty plaque tooth should set only M (index 0) via lingual mesial.
    const emptyPlq = createDefaultChartData();
    emptyPlq['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [2, 2, 2],
      probing_depth_lingual: [5, 2, 2],
    };
    const piLingual = applyPerioRuleDsl('PI: 16 WHERE PD>=5 = +', {
      baseChart: emptyPlq,
      resetScopedFields: false,
    });
    expect(piLingual.chartData['16'].plaque).toEqual([true, null, null, null]);

    // Per-site PI==+ must NOT falsely match buccal mid/distal just because M is true.
    const bopByPi = applyPerioRuleDsl('@OVR BOP: 16 WHERE PI==+ = +', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(bopByPi.chartData['16'].bleeding_buccal).toEqual([true, false, false]);
    expect(bopByPi.chartData['16'].bleeding_lingual).toEqual([true, false, false]);

    // Per-site FURC>=2 must match only lingual mesial (ML=3), not buccal or DL.
    const bopByFurc = applyPerioRuleDsl('@OVR BOP: 16 WHERE FURC>=2 = +', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(bopByFurc.chartData['16'].bleeding_buccal).toEqual([true, false, false]);
    expect(bopByFurc.chartData['16'].bleeding_lingual).toEqual([true, false, false]);

    // Tooth-level != must require all recorded sites to satisfy != (not just some).
    const mobNeg = applyPerioRuleDsl('MOB: 16 WHERE BOP!=+ = 1', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(mobNeg.chartData['16'].mobility).toBeNull();
  });

  it('preserves explicit zero values in serializeChartToDsl without legacyZeroBlank migration', () => {
    const allZero = createDefaultChartData();
    for (const fdi of Object.keys(allZero)) {
      allZero[fdi] = {
        ...createDefaultToothData(),
        probing_depth_buccal: [0, 0, 0],
        probing_depth_lingual: [0, 0, 0],
        recession_buccal: [0, 0, 0],
        recession_lingual: [0, 0, 0],
      };
    }
    const dsl = serializeChartToDsl(allZero);
    expect(dsl).toContain('PD: 16 = 0,0,0/0,0,0');
    expect(dsl).toContain('GM: 16 = 0,0,0/0,0,0');
  });

  it('does not block PD_DEFAULT/GM_DEFAULT when delta has no base value', () => {
    const res = applyPerioRuleDsl('PD: 16 B += 1\nPD_DEFAULT: 2', {
      resetScopedFields: false,
    });
    expect(res.chartData['16'].probing_depth_buccal).toEqual([2, 2, 2]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([2, 2, 2]);
  });

  it('does not fabricate auto-fill counts or affected teeth for FI/TM when no value is written', () => {
    const tmRes = applyPerioRuleDsl('TM: 46 = 1', {
      autoFillUnmentionedTeeth: true,
      autoFillMentionedSites: true,
    });
    expect(tmRes.summaryLines.some((l) => l.includes('未提及牙'))).toBe(false);
    expect(tmRes.summaryLines.some((l) => l.includes('提及牙未提及位点'))).toBe(false);
    expect(tmRes.affectedTeeth).toEqual([46]);

    const fiRes = applyPerioRuleDsl('FI: 46 B = 2', {
      autoFillUnmentionedTeeth: true,
      autoFillMentionedSites: true,
    });
    expect(fiRes.summaryLines.some((l) => l.includes('未提及牙'))).toBe(false);
    expect(fiRes.summaryLines.some((l) => l.includes('提及牙未提及位点'))).toBe(false);
    expect(fiRes.affectedTeeth).toEqual([46]);
  });
});

describe('HEALTH and *_HEALTH clinical presets', () => {
  it('fills all 7 healthy defaults with CAL=0 and respects missing/implant/molar/KTW guards', () => {
    expect(HEALTH_DEFAULTS.pd).toEqual([3, 2, 3]);
    expect(HEALTH_DEFAULTS.gm).toEqual([-3, -2, -3]);

    const res = applyPerioRuleDsl(
      ['MISSING: 18', 'TYPE:IMPLANT: 26', 'HEALTH'].join('\n'),
    );
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

    // Upper molar 16
    expect(res.chartData['16'].probing_depth_buccal).toEqual([3, 2, 3]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([3, 2, 3]);
    expect(res.chartData['16'].recession_buccal).toEqual([-3, -2, -3]);
    expect(res.chartData['16'].recession_lingual).toEqual([-3, -2, -3]);
    expect(res.chartData['16'].bleeding_buccal).toEqual([false, false, false]);
    expect(res.chartData['16'].bleeding_lingual).toEqual([false, false, false]);
    expect(res.chartData['16'].suppuration_buccal).toEqual([false, false, false]);
    expect(res.chartData['16'].suppuration_lingual).toEqual([false, false, false]);
    expect(res.chartData['16'].plaque).toEqual([false, false, false, false]);
    expect(res.chartData['16'].mobility).toBe(0);
    expect(res.chartData['16'].furcation_buccal).toEqual([0]);
    expect(res.chartData['16'].furcation_lingual).toEqual([0, 0]);
    expect(res.chartData['16'].keratinized_tissue_width).toBeNull();
    // CAL = PD + GM = 0
    for (let i = 0; i < 3; i += 1) {
      expect(
        res.chartData['16'].probing_depth_buccal[i]! + res.chartData['16'].recession_buccal[i]!,
      ).toBe(0);
      expect(
        res.chartData['16'].probing_depth_lingual[i]! + res.chartData['16'].recession_lingual[i]!,
      ).toBe(0);
    }

    // Lower molar 46 has single lingual furcation entrance
    expect(res.chartData['46'].furcation_buccal).toEqual([0]);
    expect(res.chartData['46'].furcation_lingual).toEqual([0]);

    // Non-molar 11 has no furcation
    expect(res.chartData['11'].furcation_buccal).toBeNull();
    expect(res.chartData['11'].furcation_lingual).toBeNull();

    // Implant 26 gets PD/GM/BOP/SUP/PI/MOB but NO furcation
    expect(res.chartData['26'].probing_depth_buccal).toEqual([3, 2, 3]);
    expect(res.chartData['26'].mobility).toBe(0);
    expect(res.chartData['26'].furcation_buccal).toBeNull();
    expect(res.chartData['26'].furcation_lingual).toBeNull();

    // Missing 18 stays completely empty
    expect(res.chartData['18'].tooth_type).toBe('missing');
    expect(res.chartData['18'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['18'].mobility).toBeNull();
    expect(res.summaryLines.some((l) => l.includes('健康预设'))).toBe(true);
  });

  it('keeps individual *_HEALTH commands orthogonal and supports triple/six-site overrides and aliases', () => {
    const pdOnly = applyPerioRuleDsl('PD_HEALTH');
    expect(pdOnly.chartData['11'].probing_depth_buccal).toEqual([3, 2, 3]);
    expect(pdOnly.chartData['11'].recession_buccal).toEqual([null, null, null]);
    expect(pdOnly.chartData['11'].bleeding_buccal).toBeNull();
    expect(pdOnly.chartData['11'].mobility).toBeNull();

    const custom = applyPerioRuleDsl(
      [
        'PD_HEALTH: 4,2,3/3,2,4',
        'REC_HEALTH: -4,-2,-3/-3,-2,-4',
        'BOP_HEALTH: -',
        'SUP_HEALTH: -',
        'PLQ_HEALTH: -',
        'TM_HEALTH: 0',
        'FI_HEALTH: 0',
      ].join('\n'),
    );
    expect(custom.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(custom.chartData['16'].probing_depth_buccal).toEqual([4, 2, 3]);
    expect(custom.chartData['16'].probing_depth_lingual).toEqual([3, 2, 4]);
    expect(custom.chartData['16'].recession_buccal).toEqual([-4, -2, -3]);
    expect(custom.chartData['16'].recession_lingual).toEqual([-3, -2, -4]);
    expect(custom.chartData['16'].bleeding_buccal).toEqual([false, false, false]);
    expect(custom.chartData['16'].plaque).toEqual([false, false, false, false]);
    expect(custom.chartData['16'].mobility).toBe(0);
    expect(custom.chartData['16'].furcation_buccal).toEqual([0]);
  });

  it('enforces precedence: explicit rules > *_DEFAULT > HEALTH > autoFill, and supports tooth/field scoping', () => {
    const res = applyPerioRuleDsl(
      [
        'PD: 16 MB = 6',
        'PD_DEFAULT: 2',
        'HEALTH: 11-16',
        'SKIP: 14',
      ].join('\n'),
      { autoFillMentionedSites: true, defaultPdValue: 1 },
    );
    // Explicit MB=6 kept, remaining 16 PD sites filled by PD_DEFAULT=2 (not HEALTH 3,2,3)
    expect(res.chartData['16'].probing_depth_buccal).toEqual([6, 2, 2]);
    // 16 GM/BOP/SUP/PI/MOB/FURC filled by HEALTH
    expect(res.chartData['16'].recession_buccal).toEqual([-3, -2, -3]);
    expect(res.chartData['16'].bleeding_buccal).toEqual([false, false, false]);
    // 14 skipped completely
    expect(res.chartData['14'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['14'].recession_buccal).toEqual([null, null, null]);
    expect(res.chartData['14'].bleeding_buccal).toBeNull();
    // 21 outside HEALTH: 11-16 gets PD_DEFAULT=2 only, no HEALTH GM/BOP
    expect(res.chartData['21'].probing_depth_buccal).toEqual([2, 2, 2]);
    expect(res.chartData['21'].recession_buccal).toEqual([null, null, null]);
    expect(res.chartData['21'].bleeding_buccal).toBeNull();

    // SCOPE_FIELDS: PD restricts HEALTH silently; explicit out-of-scope GM_HEALTH warns
    const scoped = applyPerioRuleDsl('SCOPE_FIELDS: PD\nHEALTH');
    expect(scoped.chartData['11'].probing_depth_buccal).toEqual([3, 2, 3]);
    expect(scoped.chartData['11'].recession_buccal).toEqual([null, null, null]);
    expect(scoped.diagnostics.filter((d) => d.code === 'OUT_OF_SCOPE')).toHaveLength(0);

    const scopedExplicit = applyPerioRuleDsl('SCOPE_FIELDS: PD\nGM_HEALTH: -3,-2,-3');
    expect(scopedExplicit.diagnostics.some((d) => d.code === 'OUT_OF_SCOPE')).toBe(true);
  });

  it('protects explicit clears (_/CLR) on BOP/SUP/PI/MOB/FURC from HEALTH and *_DEFAULT re-fill', () => {
    const res = applyPerioRuleDsl(
      [
        'BOP: 16 B = _',
        'SUP: 16 L = CLR',
        'PI: 16 M = _',
        'MOB: 16 = _',
        'FURC: 16 B = _',
        'FURC: 46 L = _',
        'HEALTH',
      ].join('\n'),
    );
    expect(res.chartData['16'].bleeding_buccal).toBeNull();
    expect(res.chartData['16'].bleeding_lingual).toEqual([false, false, false]);
    expect(res.chartData['16'].suppuration_buccal).toEqual([false, false, false]);
    expect(res.chartData['16'].suppuration_lingual).toBeNull();
    expect(res.chartData['16'].plaque).toEqual([null, false, false, false]);
    expect(res.chartData['16'].mobility).toBeNull();
    expect(res.chartData['16'].furcation_buccal).toBeNull();
    expect(res.chartData['16'].furcation_lingual).toEqual([0, 0]);
    expect(res.chartData['46'].furcation_buccal).toEqual([0]);
    expect(res.chartData['46'].furcation_lingual).toBeNull();
  });

  it('warns on negative CAL mismatch and rejects invalid/bracket/random syntax in clinical mode', () => {
    const negCal = applyPerioRuleDsl('HEALTH\nPD_HEALTH: 2,2,2');
    expect(negCal.diagnostics.some((d) => d.code === 'HEALTH_CAL_NEGATIVE')).toBe(true);
    expect(negCal.chartData['11'].probing_depth_buccal).toEqual([2, 2, 2]);
    expect(negCal.chartData['11'].recession_buccal).toEqual([-3, -2, -3]);

    const invalid = applyPerioRuleDsl(
      [
        'PD_HEALTH[3,2,3]',
        'PD_HEALTH: 3,_,3',
        'PD_HEALTH: 2-3',
        'GM_HEALTH: -1cm',
      ].join('\n'),
    );
    expect(invalid.diagnostics.some((d) => d.code === 'INVALID_LINE')).toBe(true);
    expect(invalid.diagnostics.some((d) => d.code === 'INVALID_VALUE')).toBe(true);
    expect(invalid.diagnostics.some((d) => d.code === 'RANDOM_DISABLED_IN_CLINICAL')).toBe(true);
    expect(invalid.diagnostics.some((d) => d.code === 'CM_SCALE_BLOCKED')).toBe(true);
  });
});
