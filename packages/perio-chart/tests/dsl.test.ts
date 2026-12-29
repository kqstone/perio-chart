import { describe, expect, it } from 'vitest';
import {
  createDefaultChartData,
  createDefaultToothData,
  siteDisplayOrder,
} from '@kqstone/perio-chart';
import {
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  KTW_LIMITS,
  MOB_LIMITS,
  NORMAL_DEFAULTS,
  PD_LIMITS,
  applyPerioDsl,
  formatDiagnosticsForRepair,
  parsePerioDsl,
} from '@kqstone/perio-chart/dsl';
import {
  createRandomDslExtension,
  hashStringToSeed,
} from '@kqstone/perio-chart/dsl-random';

describe('PerioDSL 2.0 core syntax & clinical presets', () => {
  it('supports all 4 orthogonal statement forms, @perio 2, and @meta', () => {
    const dsl = [
      '@perio 2',
      '@meta date=2026-12-30 bl=35 smoking=light systemic=none items=pd,gm,bop,pi,mob,furc,ktw,sup',
      '18,28,38,48 missing',
      '26 implant',
      '16 pd=748/637 gm=202/101 bop=+-+/+-+ sup=--+/- pi=+-_- mob=1 furc=2/1,_ ktw=2',
      'bop + 27.db 36.ml',
      'mob 46=2 47=1',
      'seq pd 14-15 b @m2d: 323 434',
      'preset normal',
    ].join('\n');

    const res = applyPerioDsl(dsl);
    expect(res.applied).toBe(true);
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(res.meta).toEqual({
      date: '2026-12-30',
      bl: 35,
      smoking: 'light',
      systemic: 'none',
      items: ['pd', 'gm', 'bop', 'pi', 'mob', 'furc', 'ktw', 'sup'],
    });
    expect(res.chartData['18'].tooth_type).toBe('missing');
    expect(res.chartData['26'].tooth_type).toBe('implant');
    expect(res.chartData['16'].probing_depth_buccal).toEqual([7, 4, 8]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([6, 3, 7]);
    expect(res.chartData['16'].recession_buccal).toEqual([2, 0, 2]);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, false, true]);
    expect(res.chartData['16'].suppuration_buccal).toEqual([false, false, true]);
    expect(res.chartData['16'].plaque).toEqual([true, false, null, false]);
    expect(res.chartData['16'].mobility).toBe(1);
    expect(res.chartData['16'].furcation_buccal).toEqual([2]);
    expect(res.chartData['16'].furcation_lingual).toEqual([1, null]);
    expect(res.chartData['16'].keratinized_tissue_width).toBe(2);
    expect(res.chartData['27'].bleeding_buccal).toEqual([false, false, true]);
    expect(res.chartData['27'].bleeding_lingual).toEqual([false, false, false]);
    expect(res.chartData['36'].bleeding_lingual).toEqual([true, false, false]);
    expect(res.chartData['46'].mobility).toBe(2);
    expect(res.chartData['14'].probing_depth_buccal).toEqual([3, 2, 3]);
    expect(res.chartData['15'].probing_depth_buccal).toEqual([4, 3, 4]);
    // preset normal leaves KTW null (never fills KTW)
    expect(res.chartData['11'].probing_depth_buccal).toEqual([3, 2, 3]);
    expect(res.chartData['11'].recession_buccal).toEqual([-2, -1, -2]);
    expect(res.chartData['11'].keratinized_tissue_width).toBeNull();
  });

  it('uses preset normal defaults (pd=323, gm=-2,-1,-2) and rejects preset health', () => {
    expect(NORMAL_DEFAULTS.pd).toEqual([3, 2, 3]);
    expect(NORMAL_DEFAULTS.gm).toEqual([-2, -1, -2]);

    const res = applyPerioDsl('18,28,38,48 missing\npreset normal\ndefault ktw=4');
    expect(res.applied).toBe(true);
    expect(res.chartData['11'].probing_depth_buccal).toEqual([3, 2, 3]);
    expect(res.chartData['11'].recession_buccal).toEqual([-2, -1, -2]);
    expect(res.chartData['11'].probing_depth_buccal[0]! + res.chartData['11'].recession_buccal[0]!).toBe(1);
    expect(res.chartData['11'].bleeding_buccal).toEqual([false, false, false]);
    expect(res.chartData['11'].suppuration_buccal).toEqual([false, false, false]);
    expect(res.chartData['11'].plaque).toEqual([false, false, false, false]);
    expect(res.chartData['11'].mobility).toBe(0);
    expect(res.chartData['11'].furcation_buccal).toBeNull(); // non-molar
    expect(res.chartData['16'].furcation_buccal).toEqual([0]);
    expect(res.chartData['16'].furcation_lingual).toEqual([0, 0]);
    expect(res.chartData['11'].keratinized_tissue_width).toBe(4);
    expect(res.chartData['18'].keratinized_tissue_width).toBeNull();

    // preset health rejected
    const bad = applyPerioDsl('preset health');
    expect(bad.applied).toBe(false);
    const err = bad.diagnostics.find((d) => d.code === 'UNKNOWN_PRESET');
    expect(err).toBeDefined();
    expect(err?.expected).toBe('normal');
    expect(err?.actual).toBe('health');
    expect(err?.fixSuggestion).toContain('preset normal');

    // negative CAL warning on custom preset normal
    const neg = applyPerioDsl('preset normal pd=111');
    expect(neg.applied).toBe(true);
    expect(neg.diagnostics.some((d) => d.code === 'NORMAL_CAL_NEGATIVE')).toBe(true);
  });

  it('supports comma-separated depth triples alongside compact 3-char triples', () => {
    const res = applyPerioDsl('16 pd=10,4,6/7,3,5 gm=-2,-1,-2/0,1,2');
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([10, 4, 6]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([7, 3, 5]);
    expect(res.chartData['16'].recession_buccal).toEqual([-2, -1, -2]);
    expect(res.chartData['16'].recession_lingual).toEqual([0, 1, 2]);
  });

  it('rejects all legacy aliases (REC/PLQ/PCR/PLAQUE/TM/FI/KMW) in BOTH strict and lenient modes (Decision 2B)', () => {
    const cases = [
      { dsl: '16 rec=101/000', legacy: 'rec', replacement: 'GM' },
      { dsl: '16 plq=+-+-', legacy: 'plq', replacement: 'PI' },
      { dsl: '16 pcr=+', legacy: 'pcr', replacement: 'PI' },
      { dsl: '16 plaque=-', legacy: 'plaque', replacement: 'PI' },
      { dsl: '16 tm=1', legacy: 'tm', replacement: 'MOB' },
      { dsl: '16 fi.b=2', legacy: 'fi', replacement: 'FURC' },
      { dsl: '16 kmw=3', legacy: 'kmw', replacement: 'KTW' },
      { dsl: 'rec 16.b=1', legacy: 'rec', replacement: 'GM' },
      { dsl: 'tm 46=1', legacy: 'tm', replacement: 'MOB' },
      { dsl: 'kmw 16=2', legacy: 'kmw', replacement: 'KTW' },
    ];

    for (const mode of ['strict', 'lenient'] as const) {
      for (const c of cases) {
        const res = applyPerioDsl(c.dsl, { mode });
        expect(res.applied, `${mode}: ${c.dsl}`).toBe(false);
        const err = res.diagnostics.find((d) => d.code === 'LEGACY_ALIAS_REJECTED');
        expect(err, `${mode}: expected LEGACY_ALIAS_REJECTED for ${c.dsl}`).toBeDefined();
        expect(err?.field).toBe(c.replacement);
        expect(err?.expected).toBe(c.replacement);
        expect(err?.fixSuggestion).toContain(c.replacement);
      }
    }
  });

  it('rejects removed v1 syntax (PD:, MISSING:, TYPE:, HEALTH, *_DEFAULT)', () => {
    for (const line of ['PD: 16 B = 5', 'MISSING: 18', 'TYPE:IMPLANT: 26', 'HEALTH', 'PD_DEFAULT: 2']) {
      const res = applyPerioDsl(line);
      expect(res.applied, line).toBe(false);
      expect(res.diagnostics.some((d) => d.severity === 'error'), line).toBe(true);
    }
  });
});

describe('right-side direction anti-regression & seq across all 8 metrics (Decision 6A)', () => {
  it('stores explicit tooth triples anatomically [M,C,D] regardless of quadrant', () => {
    const res = applyPerioDsl('16 pd=536/435\n26 pd=536/435');
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([5, 3, 6]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([4, 3, 5]);
    expect(res.chartData['26'].probing_depth_buccal).toEqual([5, 3, 6]);
  });

  it('maps seq 18-11 b @d2m: 345 into [5,4,3] matching siteDisplayOrder(18) left-to-right [3,4,5]', () => {
    const res = applyPerioDsl('seq pd 18-11 b @d2m: 345 234 323 121 222 222 222 222');
    expect(res.applied).toBe(true);
    const stored18 = res.chartData['18'].probing_depth_buccal;
    expect(stored18).toEqual([5, 4, 3]); // MB=5, BC=4, DB=3
    const rendered18 = siteDisplayOrder(18).map((idx) => stored18[idx]);
    expect(rendered18).toEqual([3, 4, 5]); // Screen left-to-right DB->BC->MB matches dictated sequence!
  });

  it('supports @flow on mixed descending/ascending segments', () => {
    const res = applyPerioDsl('seq pd 18-16,21-22 b @flow: 345 234 123 654 765');
    expect(res.applied).toBe(true);
    expect(res.chartData['18'].probing_depth_buccal).toEqual([5, 4, 3]); // reversed (@d2m)
    expect(res.chartData['16'].probing_depth_buccal).toEqual([3, 2, 1]); // reversed (@d2m)
    expect(res.chartData['21'].probing_depth_buccal).toEqual([6, 5, 4]); // anatomical (@m2d)
    expect(res.chartData['22'].probing_depth_buccal).toEqual([7, 6, 5]); // anatomical (@m2d)
  });

  it('errors on descending seq without direction in strict mode, warns & defaults @m2d in lenient', () => {
    const dsl = 'seq pd 18-16 b: 345 234 123';
    const strictRes = applyPerioDsl(dsl, { mode: 'strict' });
    expect(strictRes.applied).toBe(false);
    expect(strictRes.diagnostics.some((d) => d.code === 'SEQ_DIRECTION_REQUIRED' && d.severity === 'error')).toBe(true);

    const lenientRes = applyPerioDsl(dsl, { mode: 'lenient' });
    expect(lenientRes.applied).toBe(true);
    expect(lenientRes.diagnostics.some((d) => d.code === 'SEQ_DIRECTION_IMPLICIT' && d.severity === 'warning')).toBe(true);
    expect(lenientRes.chartData['18'].probing_depth_buccal).toEqual([3, 4, 5]); // defaulted @m2d
  });

  it('supports seq across all 8 metrics and auto-skips missing/non-probable teeth', () => {
    const dsl = [
      '17 missing',
      'seq pd 18-16 b @d2m: 345 546',
      'seq gm 18-16 b @d2m: 0,-1,0 1,0,2',
      'seq bop 18-16 b @d2m: +-- -++',
      'seq sup 18-16 b @d2m: - --+',
      'seq pi 18,16: +-_- ++++',
      'seq mob 18,16: 0 1',
      'seq furc 18,16 b: 0 2',
      'seq ktw 18-16: 3 2',
    ].join('\n');

    const res = applyPerioDsl(dsl);
    expect(res.applied).toBe(true);
    expect(res.chartData['17'].tooth_type).toBe('missing');
    expect(res.chartData['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['18'].probing_depth_buccal).toEqual([5, 4, 3]);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([6, 4, 5]);
    expect(res.chartData['16'].recession_buccal).toEqual([2, 0, 1]);
    expect(res.chartData['18'].bleeding_buccal).toEqual([false, false, true]);
    expect(res.chartData['16'].suppuration_buccal).toEqual([true, false, false]);
    expect(res.chartData['18'].plaque).toEqual([true, false, null, false]);
    expect(res.chartData['16'].mobility).toBe(1);
    expect(res.chartData['16'].furcation_buccal).toEqual([2]);
    expect(res.chartData['16'].keratinized_tissue_width).toBe(2);
  });
});

describe('null vs 0, unexamined states, and @keep/@ovr semantics', () => {
  it('never confuses null (_) with measured 0 across PD, GM, MOB, FURC, KTW', () => {
    const res = applyPerioDsl([
      '16 pd=0,_,0/000 gm=-19,0,19/_,0,_ mob=0 furc=0 ktw=0',
      '17 pd=_ gm=_ mob=_ furc=_ ktw=_',
      'default pd=2 gm=1 mob=1 furc=1 ktw=3',
      'preset normal',
    ].join('\n'));
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([0, null, 0]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([0, 0, 0]);
    expect(res.chartData['16'].recession_buccal).toEqual([-19, 0, 19]);
    expect(res.chartData['16'].recession_lingual).toEqual([null, 0, null]);
    expect(res.chartData['16'].mobility).toBe(0);
    expect(res.chartData['16'].furcation_buccal).toEqual([0]);
    expect(res.chartData['16'].keratinized_tissue_width).toBe(0);

    // Explicit `_` on 17 is protected from default and preset normal refill
    expect(res.chartData['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['17'].recession_buccal).toEqual([null, null, null]);
    expect(res.chartData['17'].mobility).toBeNull();
    expect(res.chartData['17'].furcation_buccal).toBeNull();
    expect(res.chartData['17'].keratinized_tissue_width).toBeNull();
  });

  it('maintains BOP/SUP single-side unexamined state and does not auto-fill negatives on exception lists', () => {
    const res1 = applyPerioDsl('bop + 16.db 26.mb\n14 sup.b=+--');
    expect(res1.applied).toBe(true);
    // Lingual stays null (unexamined)!
    expect(res1.chartData['16'].bleeding_buccal).toEqual([false, false, true]);
    expect(res1.chartData['16'].bleeding_lingual).toBeNull();
    expect(res1.chartData['26'].bleeding_buccal).toEqual([true, false, false]);
    expect(res1.chartData['26'].bleeding_lingual).toBeNull();
    expect(res1.chartData['14'].suppuration_buccal).toEqual([true, false, false]);
    expect(res1.chartData['14'].suppuration_lingual).toBeNull();
    // Untouched tooth stays null
    expect(res1.chartData['11'].bleeding_buccal).toBeNull();

    // Explicit default bop=- fills only unexamined sides, preserving positive side
    const res2 = applyPerioDsl('bop + 16.db\ndefault bop=-');
    expect(res2.chartData['16'].bleeding_buccal).toEqual([false, false, true]);
    expect(res2.chartData['16'].bleeding_lingual).toEqual([false, false, false]);
    expect(res2.chartData['11'].bleeding_buccal).toEqual([false, false, false]);

    // Reset lingual back to unexamined with bop.l=_
    const res3 = applyPerioDsl('@ovr 16 bop.l=_', { baseChart: res2.chartData });
    expect(res3.chartData['16'].bleeding_buccal).toEqual([false, false, true]);
    expect(res3.chartData['16'].bleeding_lingual).toBeNull();

    // Single-site `_` rejected
    const bad = applyPerioDsl('@ovr 16 bop.mb=_');
    expect(bad.applied).toBe(false);
    expect(bad.diagnostics.some((d) => d.code === 'INVALID_VALUE')).toBe(true);
  });

  it('supports PI 4-site tri-state independently', () => {
    const res = applyPerioDsl('pi + 16.m\npi - 16.d\n34 pi=+-_-');
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].plaque).toEqual([true, null, false, null]);
    expect(res.chartData['34'].plaque).toEqual([true, false, null, false]);
  });

  it('protects existing values including 0 and false under @keep and overwrites with @ovr', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [0, 3, 4],
      bleeding_buccal: [false, false, false],
      keratinized_tissue_width: 0,
    };
    const keepRes = applyPerioDsl('16 pd.b=555 bop.b=+++ ktw=3', { baseChart: base });
    expect(keepRes.applied).toBe(true);
    expect(keepRes.chartData['16'].probing_depth_buccal).toEqual([0, 3, 4]);
    expect(keepRes.chartData['16'].bleeding_buccal).toEqual([false, false, false]);
    expect(keepRes.chartData['16'].keratinized_tissue_width).toBe(0);
    expect(keepRes.diagnostics.some((d) => d.code === 'KEEP_SKIPPED')).toBe(true);

    const ovrRes = applyPerioDsl('@ovr 16 pd.b=555 bop.b=+++ ktw=3', { baseChart: base });
    expect(ovrRes.applied).toBe(true);
    expect(ovrRes.chartData['16'].probing_depth_buccal).toEqual([5, 5, 5]);
    expect(ovrRes.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    expect(ovrRes.chartData['16'].keratinized_tissue_width).toBe(3);
  });

  it('supports relative delta (+= / -=) and WHERE clauses', () => {
    const base = createDefaultChartData();
    base['46'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [6, 3, 5],
      probing_depth_lingual: [5, 2, 4],
      keratinized_tissue_width: 3,
    };
    const res = applyPerioDsl([
      '@ovr 46 pd.prox-=2 ktw-=1',
      '46 where pd>=4 bop=+',
    ].join('\n'), { baseChart: base });
    expect(res.applied).toBe(true);
    expect(res.chartData['46'].probing_depth_buccal).toEqual([4, 3, 3]);
    expect(res.chartData['46'].probing_depth_lingual).toEqual([3, 2, 2]);
    expect(res.chartData['46'].keratinized_tissue_width).toBe(2);
    expect(res.chartData['46'].bleeding_buccal).toEqual([true, false, false]);
    expect(res.chartData['46'].bleeding_lingual).toBeNull();
  });
});

describe('clinical random isolation & opt-in /dsl-random extension', () => {
  it('blocks ranges and ~s/~t/~adj in clinical mode', () => {
    const dsl = [
      '16 pd.prox=5-8',
      '17 pd.b=4-6~s',
      '11 gm.b=0-2~t',
      'default pd=2-4~adj',
      '@ovr 11 pd-=1-4~s',
    ].join('\n');
    const res = applyPerioDsl(dsl);
    expect(res.applied).toBe(false);
    expect(res.diagnostics.filter((d) => d.code === 'RANDOM_DISABLED_IN_CLINICAL')).toHaveLength(5);
  });

  it('allows deterministic ranges when createRandomDslExtension() is injected', () => {
    const ext = createRandomDslExtension();
    const dsl = '11-16 pd.prox=4-8~s\n21-26 pd.b=2-5~t\ndefault pd=1-3~adj';
    const r1 = applyPerioDsl(dsl, { extensions: [ext], seed: 99 });
    const r2 = applyPerioDsl(dsl, { extensions: [ext], seed: 99 });
    expect(r1.applied).toBe(true);
    expect(r1.chartData).toEqual(r2.chartData);
    expect(hashStringToSeed('seed')).toBe(hashStringToSeed('seed'));
    expect(r1.summaryLines.some((l) => l.includes('扩展(random)'))).toBe(true);
  });
});

describe('diagnostic completeness (line/column/expected/actual/fixSuggestion)', () => {
  it('populates full structured diagnostic fields and formats repair text for LLM', () => {
    expect(PD_LIMITS).toEqual({ minMm: 0, maxMm: 19 });
    expect(GM_SIGN_CONTRACT.minMm).toBe(-19);
    expect(GM_SIGN_CONTRACT.maxMm).toBe(19);
    expect(MOB_LIMITS).toEqual({ min: 0, max: 3 });
    expect(FURC_LIMITS).toEqual({ min: 0, max: 4 });
    expect(KTW_LIMITS).toEqual({ minMm: 0, maxMm: 15 });

    const ast = parsePerioDsl('@perio 2\n16 pd.db=20');
    const err = ast.diagnostics.find((d) => d.code === 'VALUE_OUT_OF_RANGE');
    expect(err).toBeDefined();
    expect(err?.line).toBe(2);
    expect(err?.column).toBeGreaterThan(1);
    expect(err?.tooth).toBe(16);
    expect(err?.field).toBe('PD');
    expect(err?.actual).toBe('20');
    expect(err?.expected).toContain('0..19');
    expect(err?.fixSuggestion).toBeTruthy();

    const formatted = formatDiagnosticsForRepair([err!]);
    expect(formatted).toContain(`[L2:${err!.column} ERROR VALUE_OUT_OF_RANGE tooth=16 field=PD]`);
    expect(formatted).toContain('actual="20"');
    expect(formatted).toContain('expected=');
    expect(formatted).toContain('fix=');
  });
});
