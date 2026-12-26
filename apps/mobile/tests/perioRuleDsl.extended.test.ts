import { describe, expect, it, vi } from 'vitest';
import {
  UPPER_TEETH_LEFT_TO_RIGHT,
  createDefaultChartData,
  createDefaultToothData,
} from '@kqstone/perio-chart';
import {
  ALL_FDI_TEETH,
  GM_SIGN_CONTRACT,
  TOOTH_GROUPS,
  applyPerioRuleDsl as applyCoreDsl,
  extractChartTypeSummary,
  formatGmSignPromptRule,
  normalizeGmValue,
  parsePerioRuleDsl as parseCoreDsl,
  parseToothSpec,
  type ApplyDslOptions,
  type ParseDslOptions,
} from '@kqstone/perio-chart/dsl';
import { createRandomDslExtension, hashStringToSeed } from '@kqstone/perio-chart/dsl-random';
import { buildPerioLlmSystemPrompt } from '../src/llm/promptBuilder';
import { generateAndApplyEntry } from '../src/llm/applyVoiceEntry';

const randomExt = createRandomDslExtension();
const applyPerioRuleDsl = (dsl: string, opts: ApplyDslOptions = {}) =>
  applyCoreDsl(dsl, { ...opts, extensions: opts.extensions ?? [randomExt] });
const parsePerioRuleDsl = (dsl: string, opts: ParseDslOptions = {}) =>
  parseCoreDsl(dsl, { ...opts, extensions: opts.extensions ?? [randomExt] });

describe('semantic tooth groups and exclusions', () => {
  it('expands ALL!WISDOM to 28 teeth excluding 18/28/38/48', () => {
    const warnings: string[] = [];
    const teeth = parseToothSpec('ALL!WISDOM', warnings);
    expect(warnings).toEqual([]);
    expect(teeth).toHaveLength(28);
    for (const w of [18, 28, 38, 48]) {
      expect(teeth).not.toContain(w);
    }
    expect(teeth).toContain(17);
    expect(teeth).toContain(47);
  });

  it('supports WISDOM, MOLARS, PREMOLARS, ANTERIOR, POSTERIOR groups', () => {
    const warnings: string[] = [];
    expect(parseToothSpec('WISDOM', warnings)).toEqual([18, 28, 38, 48]);
    expect(parseToothSpec('MOLARS', warnings)).toEqual([...TOOTH_GROUPS.MOLARS]);
    expect(parseToothSpec('PREMOLARS', warnings)).toEqual([...TOOTH_GROUPS.PREMOLARS]);
    expect(parseToothSpec('ANTERIOR', warnings)).toEqual([...TOOTH_GROUPS.ANTERIOR]);
    expect(parseToothSpec('POSTERIOR', warnings)).toEqual([...TOOTH_GROUPS.POSTERIOR]);
    expect(parseToothSpec('MOLARS!WISDOM', warnings)).toEqual([16, 17, 26, 27, 36, 37, 46, 47]);
    expect(warnings).toEqual([]);
  });

  it('supports comma exclusions, chained ! exclusions, ranges, and standalone !token', () => {
    const warnings: string[] = [];
    expect(parseToothSpec('ALL!18,28', warnings)).toHaveLength(30);
    expect(parseToothSpec('ALL!18!28!38!48', warnings)).toHaveLength(28);
    expect(parseToothSpec('Q1!17-18', warnings)).toEqual([11, 12, 13, 14, 15, 16]);
    expect(parseToothSpec('ALL !WISDOM', warnings)).toHaveLength(28);
    expect(parseToothSpec('Q1!18, 21', warnings)).toEqual([11, 12, 13, 14, 15, 16, 17, 21]);
    expect(warnings).toEqual([]);
  });

  it('warns when exclusion empties the tooth set', () => {
    const warnings: string[] = [];
    expect(parseToothSpec('18!18', warnings)).toEqual([]);
    expect(warnings.some((w) => w.includes('为空'))).toBe(true);
  });

  it('applies rules with ALL!WISDOM and leaves wisdom teeth untouched', () => {
    const res = applyPerioRuleDsl('PD: ALL!WISDOM B = 3', { autoFillMentionedSites: false });
    expect(res.chartData['16'].probing_depth_buccal).toEqual([3, 3, 3]);
    expect(res.chartData['18'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['48'].probing_depth_buccal).toEqual([null, null, null]);
  });
});

describe('blank (_ / CLR) vs true zero (0)', () => {
  it('distinguishes PD blank from true 0 and prevents auto-fill from filling cleared sites', () => {
    const res = applyPerioRuleDsl(
      ['PD: 16 B = _', 'PD: 16 L = 0', 'PD: 17 B = CLR', 'PD: 17 L = 0', 'PD_DEFAULT: 2-3'].join('\n'),
      { autoFillMentionedSites: true },
    );
    expect(res.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([0, 0, 0]);
    expect(res.chartData['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['17'].probing_depth_lingual).toEqual([0, 0, 0]);
  });

  it('supports _ inside 3-site and 6-site PD/GM sequences', () => {
    const res = applyPerioRuleDsl(
      ['PD: 16 B = 4,_,0', 'PD: 26 = 3,_,5/0,_,4', 'GM: 16 B = _,0,-2'].join('\n'),
      { autoFillMentionedSites: true },
    );
    expect(res.chartData['16'].probing_depth_buccal).toEqual([4, null, 0]);
    expect(res.chartData['26'].probing_depth_buccal).toEqual([3, null, 5]);
    expect(res.chartData['26'].probing_depth_lingual).toEqual([0, null, 4]);
    expect(res.chartData['16'].recession_buccal).toEqual([null, 0, -2]);
  });

  it('distinguishes TM/FI clear (_/CLR) from explicit 0', () => {
    const base = createDefaultChartData();
    base['46'] = {
      ...createDefaultToothData(),
      mobility: 2,
      furcation_buccal: [2],
      furcation_lingual: [1],
    };
    const cleared = applyPerioRuleDsl('@OVR TM: 46 = _\n@OVR FI: 46 B = CLR', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(cleared.chartData['46'].mobility).toBeNull();
    expect(cleared.chartData['46'].furcation_buccal).toBeNull();
    expect(cleared.chartData['46'].furcation_lingual).toEqual([1]);

    const zeroed = applyPerioRuleDsl('@OVR TM: 46 = 0\n@OVR FI: 46 B = 0', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(zeroed.chartData['46'].mobility).toBe(0);
    expect(zeroed.chartData['46'].furcation_buccal).toEqual([0]);
  });

  it('clears BOP/PI to null with _ or CLR using tri-state unexamined schema', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      bleeding_buccal: [true, true, true],
      plaque: [true, true, true, true],
    };
    const res = applyPerioRuleDsl('@OVR BOP: 16 B = _\n@OVR PI: 16 M = CLR', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(res.chartData['16'].bleeding_buccal).toBeNull();
    expect(res.chartData['16'].plaque).toEqual([null, true, true, true]);
  });
});

describe('BOP/PLQ per-site signed +/- and NONE', () => {
  it('supports +MB,-DB on BOP and respects @KEEP vs @OVR on negatives', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      bleeding_buccal: [false, true, true],
      bleeding_lingual: [true, false, false],
    };
    // Under incremental default @KEEP: both examined false and true stay protected
    const keepRes = applyPerioRuleDsl('BOP: 16 +MB,-DB', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(keepRes.chartData['16'].bleeding_buccal).toEqual([false, true, true]);
    expect(keepRes.diagnostics?.some((d) => d.code === 'KEEP_SKIPPED')).toBe(true);

    // Under @OVR: -DB turns false
    const ovrRes = applyPerioRuleDsl('@OVR BOP: 16 +MB,-DB', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(ovrRes.chartData['16'].bleeding_buccal).toEqual([true, true, false]);
  });

  it('supports NONE for BOP and PI', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      bleeding_buccal: [true, false, true],
      bleeding_lingual: [true, true, false],
      plaque: [true, true, false, true],
    };
    const res = applyPerioRuleDsl('@OVR BOP: 16 NONE\n@OVR PI: 16 NONE', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(res.chartData['16'].bleeding_buccal).toEqual([false, false, false]);
    expect(res.chartData['16'].bleeding_lingual).toEqual([false, false, false]);
    expect(res.chartData['16'].plaque).toEqual([false, false, false, false]);
  });

  it('supports PI per-site +M,-D and = +B,-L forms', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      plaque: [false, false, true, true],
    };
    const res = applyPerioRuleDsl('@OVR PI: 16 = +M,-D,+B,-L', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(res.chartData['16'].plaque).toEqual([true, true, false, false]);
  });
});

describe('single-tooth and multi-tooth compound lines', () => {
  it('parses the full compound line example with buccal order MB/B/DB', () => {
    const res = applyPerioRuleDsl('16 PD:B=4,3,5;REC:B=1,0,2;BOP:+DB;TM:1;FI:B=2', {
      autoFillMentionedSites: false,
    });
    const t = res.chartData['16'];
    expect(t.probing_depth_buccal).toEqual([4, 3, 5]);
    expect(t.recession_buccal).toEqual([1, 0, 2]);
    expect(t.bleeding_buccal).toEqual([false, false, true]);
    expect(t.mobility).toBe(1);
    expect(t.furcation_buccal).toEqual([2]);
    expect(res.diagnostics?.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('supports multi-tooth compound lines and @OVR prefix/clause override', () => {
    const base = createDefaultChartData();
    base['16'] = { ...createDefaultToothData(), probing_depth_buccal: [2, 2, 2], bleeding_buccal: [true, true, true] };
    base['26'] = { ...createDefaultToothData(), probing_depth_buccal: [2, 2, 2], bleeding_buccal: [true, true, true] };

    const res = applyPerioRuleDsl('@OVR 16,26 PD:B=5,4,6;BOP:-DB', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(res.chartData['16'].probing_depth_buccal).toEqual([5, 4, 6]);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, true, false]);
    expect(res.chartData['26'].probing_depth_buccal).toEqual([5, 4, 6]);
    expect(res.chartData['26'].bleeding_buccal).toEqual([true, true, false]);
  });

  it('isolates bad clause inside a compound line without losing valid clauses', () => {
    const res = applyPerioRuleDsl('16 PD:B=4,3,5;PD:L=34;TM:2', {
      autoFillMentionedSites: false,
    });
    expect(res.chartData['16'].probing_depth_buccal).toEqual([4, 3, 5]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([null, null, null]);
    expect(res.chartData['16'].mobility).toBe(2);
    expect(res.diagnostics?.some((d) => d.code === 'GLUED_DIGITS_BLOCKED' && d.tooth === 16)).toBe(true);
  });

  it('keeps semicolon-separated standalone top-level commands working', () => {
    const res = applyPerioRuleDsl('MISSING: 18; PD: 16 B = 5; BOP: 16 B', {
      autoFillMentionedSites: false,
    });
    expect(res.chartData['18'].tooth_type).toBe('missing');
    expect(res.chartData['16'].probing_depth_buccal).toEqual([5, 5, 5]);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
  });
});

describe('SKIP command', () => {
  it('prevents auto-fill A, B, and PD_DEFAULT on skipped teeth', () => {
    const res = applyPerioRuleDsl(
      ['PD: 16 PROX = 5', 'SKIP: 16', 'SKIP: 17', 'PD_DEFAULT: 2-3'].join('\n'),
      { autoFillUnmentionedTeeth: true, autoFillMentionedSites: true },
    );
    expect(res.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([null, null, null]);
    expect(res.diagnostics?.some((d) => d.code === 'SKIP_BLOCKED' && d.tooth === 16)).toBe(true);
    // 17 stays completely blank despite PD_DEFAULT and A
    expect(res.chartData['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['17'].probing_depth_lingual).toEqual([null, null, null]);
    // 11 gets PD_DEFAULT normally
    expect(res.chartData['11'].probing_depth_buccal[0]).toBeGreaterThanOrEqual(2);
  });

  it('supports field-specific SKIP (e.g. SKIP: 16 PD) and compound 16 SKIP', () => {
    const res = applyPerioRuleDsl('16 SKIP\nPD: 16 PROX = 6', {
      autoFillMentionedSites: true,
    });
    expect(res.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([null, null, null]);
    expect(res.diagnostics?.some((d) => d.code === 'SKIP_BLOCKED' && d.tooth === 16)).toBe(true);
  });
});

describe('@KEEP / @OVR semantics', () => {
  it('preserves existing recorded 0 and non-null values under default incremental @KEEP', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [0, 5, null],
      recession_buccal: [0, 2, null],
      mobility: 0,
      furcation_buccal: [0],
    };
    const res = applyPerioRuleDsl(
      ['PD: 16 B = 7', 'GM: 16 B = 4', 'TM: 16 = 2', 'FI: 16 B = 3'].join('\n'),
      { baseChart: base, resetScopedFields: false, autoFillMentionedSites: false },
    );
    expect(res.chartData['16'].probing_depth_buccal).toEqual([0, 5, 7]);
    expect(res.chartData['16'].recession_buccal).toEqual([0, 2, 4]);
    expect(res.chartData['16'].mobility).toBe(0);
    expect(res.chartData['16'].furcation_buccal).toEqual([0]);
    expect(res.diagnostics?.filter((d) => d.code === 'KEEP_SKIPPED').length).toBeGreaterThanOrEqual(4);
  });

  it('supports sticky @OVR directive and per-line @KEEP override', () => {
    const base = createDefaultChartData();
    base['16'] = { ...createDefaultToothData(), probing_depth_buccal: [5, 5, 5] };
    base['26'] = { ...createDefaultToothData(), probing_depth_buccal: [5, 5, 5] };
    const res = applyPerioRuleDsl(['@OVR', 'PD: 16 B = 3', '@KEEP PD: 26 B = 3'].join('\n'), {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(res.chartData['16'].probing_depth_buccal).toEqual([3, 3, 3]);
    expect(res.chartData['26'].probing_depth_buccal).toEqual([5, 5, 5]);
  });
});

describe('controllable deterministic randomness (~s, ~t, ~adj)', () => {
  it('produces identical output across repeated runs without explicit seed', () => {
    const dsl = 'PD: 11-16 PROX = 4-8~s\nPD: 21-26 B = 2-5~t\nPD_DEFAULT: 1-4~adj';
    const r1 = applyPerioRuleDsl(dsl);
    const r2 = applyPerioRuleDsl(dsl);
    expect(r1.chartData).toEqual(r2.chartData);
    expect(hashStringToSeed('hello')).toBe(hashStringToSeed('hello'));
  });

  it('~s keeps tooth 16 completely unchanged when unrelated rule on tooth 26 is added or edited', () => {
    const baseDsl = 'PD: 16 ALL = 3-9~s';
    const modifiedDsl = 'PD: 26 ALL = 4-8~s\nPD: 16 ALL = 3-9~s\nPD: 36 ALL = 2-6~s';
    const r1 = applyPerioRuleDsl(baseDsl, { seed: 123 });
    const r2 = applyPerioRuleDsl(modifiedDsl, { seed: 123 });
    expect(r1.chartData['16']).toEqual(r2.chartData['16']);
  });

  it('~t assigns one consistent value to all targeted sites on the same tooth', () => {
    const res = applyPerioRuleDsl('PD: 11-16 ALL = 2-8~t', { seed: 77 });
    for (const fdi of [11, 12, 13, 14, 15, 16]) {
      const vals = [
        ...res.chartData[String(fdi)].probing_depth_buccal,
        ...res.chartData[String(fdi)].probing_depth_lingual,
      ];
      expect(new Set(vals).size).toBe(1);
      expect(vals[0]).toBeGreaterThanOrEqual(2);
      expect(vals[0]).toBeLessThanOrEqual(8);
    }
  });

  it('~adj produces smoother adjacent arch differences than independent ~s', () => {
    const avgAdjDiff = (dsl: string) => {
      let total = 0;
      let count = 0;
      for (const seed of [1, 7, 19, 42, 99]) {
        const res = applyPerioRuleDsl(dsl, { seed });
        for (let i = 0; i < UPPER_TEETH_LEFT_TO_RIGHT.length - 1; i += 1) {
          const a = res.chartData[String(UPPER_TEETH_LEFT_TO_RIGHT[i])].probing_depth_buccal[0]!;
          const b = res.chartData[String(UPPER_TEETH_LEFT_TO_RIGHT[i + 1])].probing_depth_buccal[0]!;
          total += Math.abs(a - b);
          count += 1;
        }
      }
      return total / count;
    };
    const adjDiff = avgAdjDiff('PD: UPPER B = 1-9~adj');
    const indDiff = avgAdjDiff('PD: UPPER B = 1-9~s');
    expect(adjDiff).toBeLessThan(indDiff);
  });

  it('applyVoiceEntry uses stable input-hash seed across repeated calls', async () => {
    const makeRun = () =>
      generateAndApplyEntry({
        inputText: '全口探诊深度2到6毫米',
        config: {} as never,
        currentChart: createDefaultChartData(),
        autoFillUnmentionedTeeth: false,
        autoFillMentionedSites: true,
        convertFn: async () => 'PD: 11-16 PROX = 2-6~s',
      });
    const r1 = await makeRun();
    const r2 = await makeRun();
    expect(r1.result.chartData).toEqual(r2.result.chartData);
  });
});

describe('clinical safety gates and structured diagnostics', () => {
  it('blocks glued two-digit PD values (e.g. 34) without clamping to 20', () => {
    const res = applyPerioRuleDsl('PD: 16 B = 34\nPD: 17 B = 4', {
      autoFillMentionedSites: false,
    });
    expect(res.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['17'].probing_depth_buccal).toEqual([4, 4, 4]);
    const diag = res.diagnostics?.find((d) => d.code === 'GLUED_DIGITS_BLOCKED');
    expect(diag).toMatchObject({ severity: 'error', line: 1, tooth: 16 });
    expect(diag?.hint).toBeTruthy();
  });

  it('blocks cm-scale values in PD, GM, and PD_DEFAULT', () => {
    const res = applyPerioRuleDsl(
      ['PD: 16 B = 1.5cm', 'GM: 16 B = 0.5cm', 'PD_DEFAULT: 1-2cm', 'PD: 17 B = 5mm'].join('\n'),
      { autoFillMentionedSites: false },
    );
    expect(res.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['16'].recession_buccal).toEqual([null, null, null]);
    expect(res.chartData['17'].probing_depth_buccal).toEqual([5, 5, 5]);
    const cmDiags = res.diagnostics?.filter((d) => d.code === 'CM_SCALE_BLOCKED') ?? [];
    expect(cmDiags).toHaveLength(3);
  });

  it('rejects out-of-range PD (<0, >19), GM (<-19, >19), TM (>3), FI (>4)', () => {
    const res = applyPerioRuleDsl(
      ['PD: 16 B = -1', 'GM: 16 B = -25', 'TM: 16 = 4', 'FI: 16 B = 5'].join('\n'),
      { autoFillMentionedSites: false },
    );
    expect(res.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['16'].recession_buccal).toEqual([null, null, null]);
    expect(res.chartData['16'].mobility).toBeNull();
    expect(res.chartData['16'].furcation_buccal).toBeNull();
    expect(res.diagnostics?.filter((d) => d.code === 'VALUE_OUT_OF_RANGE')).toHaveLength(4);
  });

  it('rounds decimals and emits DECIMAL_ROUNDED warning; keeps PD=0 as true zero', () => {
    const res = applyPerioRuleDsl('PD: 16 B = 4.5,3.2,0\nGM: 16 B = -0.4,-1.6,2.5', {
      autoFillMentionedSites: false,
    });
    expect(res.chartData['16'].probing_depth_buccal).toEqual([5, 3, 0]);
    expect(res.chartData['16'].recession_buccal).toEqual([0, -2, 3]);
    expect(Object.is(res.chartData['16'].recession_buccal[0], -0)).toBe(false);
    expect(res.diagnostics?.filter((d) => d.code === 'DECIMAL_ROUNDED').length).toBe(5);
  });

  it('blocks FI on single-root / premolar teeth and does not special-case 14/24 or wisdom teeth', () => {
    const res = applyPerioRuleDsl('FI: 11 B = 2\nFI: 14 B = 2\nFI: 18 B = 1\nFI: 16 B = 2');
    expect(res.chartData['11'].furcation_buccal).toBeNull();
    expect(res.chartData['14'].furcation_buccal).toBeNull();
    expect(res.chartData['18'].furcation_buccal).toEqual([1]);
    expect(res.chartData['16'].furcation_buccal).toEqual([2]);
    const blocked = res.diagnostics?.filter((d) => d.code === 'SINGLE_ROOT_FI_BLOCKED') ?? [];
    expect(blocked.map((d) => d.tooth)).toEqual([11, 14]);
  });

  it('clears FI when tooth is implant (both existing and newly set)', () => {
    const base = createDefaultChartData();
    base['16'] = { ...createDefaultToothData(), furcation_buccal: [2], furcation_lingual: [1, 2] };
    const r1 = applyPerioRuleDsl('@OVR TYPE: IMPLANT: 16\nFI: 16 B = 3', {
      baseChart: base,
      resetScopedFields: false,
    });
    expect(r1.chartData['16'].tooth_type).toBe('implant');
    expect(r1.chartData['16'].furcation_buccal).toBeNull();
    expect(r1.chartData['16'].furcation_lingual).toBeNull();
    expect(r1.diagnostics?.some((d) => d.code === 'IMPLANT_FI_CLEARED')).toBe(true);
    // No special implant TM warning (user decision #5)
    const tmOnImplant = applyPerioRuleDsl('TYPE: IMPLANT: 16\nTM: 16 = 2');
    expect(tmOnImplant.chartData['16'].mobility).toBe(2);
    expect(tmOnImplant.warnings).toEqual([]);
  });

  it('cascades cleanup for missing teeth idempotently', () => {
    const base = createDefaultChartData();
    base['18'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [6, 5, 6],
      bleeding_buccal: [true, true, true],
      mobility: 2,
      furcation_buccal: [2],
    };
    const once = applyPerioRuleDsl('@OVR MISSING: 18\nPD: 18 B = 5', {
      baseChart: base,
      resetScopedFields: false,
    });
    const twice = applyPerioRuleDsl('MISSING: 18', {
      baseChart: once.chartData,
      resetScopedFields: false,
    });
    expect(once.chartData['18'].tooth_type).toBe('missing');
    expect(once.chartData['18'].probing_depth_buccal).toEqual([null, null, null]);
    expect(once.chartData['18'].bleeding_buccal).toBeNull();
    expect(once.chartData['18'].mobility).toBeNull();
    expect(once.chartData['18'].furcation_buccal).toBeNull();
    expect(twice.chartData['18']).toEqual(once.chartData['18']);
    expect(once.diagnostics?.some((d) => d.code === 'NON_PROBABLE_IGNORED')).toBe(true);
  });

  it('skips bad lines while preserving all valid lines and accurate line numbers', () => {
    const dsl = [
      'MISSING: 18',
      'FOOBAR: 123',
      'PD: 16 B = 5',
      'PD: 17 B',
      'BOP: 16 B',
    ].join('\n');
    const parsed = parsePerioRuleDsl(dsl);
    expect(parsed.diagnostics?.filter((d) => d.severity === 'error').map((d) => d.line)).toEqual([2, 4]);
    const res = applyPerioRuleDsl(dsl, { autoFillMentionedSites: false });
    expect(res.chartData['18'].tooth_type).toBe('missing');
    expect(res.chartData['16'].probing_depth_buccal).toEqual([5, 5, 5]);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    expect(res.chartData['17'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('GM sign contract single source aligns with CAL = PD + GM', () => {
    expect(GM_SIGN_CONTRACT.formula).toBe('CAL = PD + GM');
    expect(GM_SIGN_CONTRACT.minMm).toBe(-19);
    expect(GM_SIGN_CONTRACT.maxMm).toBe(19);
    expect(formatGmSignPromptRule()).toContain(GM_SIGN_CONTRACT.positiveLabel);
    expect(formatGmSignPromptRule()).toContain(GM_SIGN_CONTRACT.negativeLabel);
    expect(normalizeGmValue(-0.2)).toBe(0);
    expect(Object.is(normalizeGmValue(-0.2), -0)).toBe(false);
    expect(normalizeGmValue(1.6)).toBe(2);
    expect(normalizeGmValue(-1.6)).toBe(-2);
    expect(buildPerioLlmSystemPrompt()).toContain(GM_SIGN_CONTRACT.positiveLabel);
    expect(buildPerioLlmSystemPrompt()).toContain(GM_SIGN_CONTRACT.negativeLabel);
  });
});

describe('diagnostic repair loop in generateAndApplyEntry (max 1 retry)', () => {
  it('does NOT trigger a second LLM call when first output has no error diagnostics', async () => {
    const convertFn = vi.fn(async () => 'PD: 16 B = 4.5'); // DECIMAL_ROUNDED is warning, not error
    const out = await generateAndApplyEntry({
      inputText: '16颊侧4.5毫米',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      convertFn,
    });
    expect(convertFn).toHaveBeenCalledTimes(1);
    expect(out.repairAttempted).toBe(false);
    expect(out.result.chartData['16'].probing_depth_buccal).toEqual([5, 5, 5]);
  });

  it('retries exactly once with error diagnostics and adopts repaired DSL', async () => {
    const convertFn = vi
      .fn()
      .mockResolvedValueOnce('PD: 16 B = 34\nBOP: 16 B')
      .mockResolvedValueOnce('PD: 16 B = 3,4,4\nBOP: 16 B');

    const out = await generateAndApplyEntry({
      inputText: '16颊侧3和4毫米出血',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      convertFn,
    });

    expect(convertFn).toHaveBeenCalledTimes(2);
    expect(convertFn.mock.calls[1][0].inputText).toContain('GLUED_DIGITS_BLOCKED');
    expect(out.repairAttempted).toBe(true);
    expect(out.repairSucceeded).toBe(true);
    expect(out.result.chartData['16'].probing_depth_buccal).toEqual([3, 4, 4]);
    expect(out.result.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
  });

  it('degrades gracefully when retry still fails without looping or losing valid lines', async () => {
    const convertFn = vi
      .fn()
      .mockResolvedValueOnce('PD: 16 B = 34\nPD: 17 B = 5')
      .mockResolvedValueOnce('PD: 16 B = 99\nPD: 17 B = 88');

    const out = await generateAndApplyEntry({
      inputText: '16颊侧异常，17颊侧5毫米',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      convertFn,
    });

    expect(convertFn).toHaveBeenCalledTimes(2); // hard cap 1 retry
    expect(out.repairAttempted).toBe(true);
    expect(out.repairSucceeded).toBe(false);
    // Kept first result where tooth 17 parsed cleanly!
    expect(out.result.chartData['17'].probing_depth_buccal).toEqual([5, 5, 5]);
    expect(out.result.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('degrades gracefully when retry call throws an exception', async () => {
    const convertFn = vi
      .fn()
      .mockResolvedValueOnce('BADCMD: x\nPD: 17 B = 4')
      .mockRejectedValueOnce(new Error('network timeout'));

    const out = await generateAndApplyEntry({
      inputText: '17颊侧4毫米',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      convertFn,
    });

    expect(convertFn).toHaveBeenCalledTimes(2);
    expect(out.repairAttempted).toBe(true);
    expect(out.repairSucceeded).toBe(false);
    expect(out.result.chartData['17'].probing_depth_buccal).toEqual([4, 4, 4]);
  });
});

describe('prompt context summary and new syntax guidance', () => {
  it('injects missing/implant chart summary and incremental @KEEP/@OVR hint', () => {
    const chart = createDefaultChartData();
    chart['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
    chart['36'] = { ...createDefaultToothData(), tooth_type: 'implant' };

    const summary = extractChartTypeSummary(chart);
    expect(summary.missing).toEqual([18]);
    expect(summary.implant).toEqual([36]);

    const prompt = buildPerioLlmSystemPrompt({
      currentChart: chart,
      incremental: true,
    });
    expect(prompt).toContain('缺失牙：18');
    expect(prompt).toContain('种植体：36');
    expect(prompt).toContain('ALL!WISDOM');
    expect(prompt).toContain('SKIP');
    expect(prompt).toContain('@OVR');
    expect(prompt).toContain('@KEEP');
    expect(prompt).toContain('~s');
    expect(prompt).toContain('~t');
    expect(prompt).toContain('~adj');
    expect(prompt).toContain('UNDO');
    expect(prompt).toContain(String(ALL_FDI_TEETH.length - 32 + 18)); // '18'
  });
});

describe('relative delta (+= / -=)', () => {
  const baseWith11 = () => {
    const chart = createDefaultChartData();
    chart['11'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [6, 5, 7],
      probing_depth_lingual: [6, null, 4],
    };
    return chart;
  };

  it('随机减少1-4mm: each recorded site drops by 1-4, empty stays empty', () => {
    const res = applyPerioRuleDsl('@OVR PD: 11 ALL -= 1-4~s', {
      baseChart: baseWith11(),
      resetScopedFields: false,
      seed: 42,
    });
    const before = { b: [6, 5, 7], l: [6, null, 4] as Array<number | null> };
    res.chartData['11'].probing_depth_buccal.forEach((v, i) => {
      expect(v).not.toBeNull();
      expect(before.b[i] - (v as number)).toBeGreaterThanOrEqual(1);
      expect(before.b[i] - (v as number)).toBeLessThanOrEqual(4);
    });
    expect(res.chartData['11'].probing_depth_lingual[1]).toBeNull();
    expect(res.summaryLines.join('；')).toContain('相对增减已应用 5 个位点');
    expect(res.summaryLines.join('；')).not.toContain('异常 PD');
    expect((res.diagnostics ?? []).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('fixed increase clamps at range max and works in compound lines', () => {
    const chart = baseWith11();
    chart['11'].probing_depth_buccal = [19, 5, 7];
    const res = applyPerioRuleDsl('11 PD:B+=2', {
      baseChart: chart,
      resetScopedFields: false,
      autoFillMentionedSites: false,
    });
    expect(res.chartData['11'].probing_depth_buccal).toEqual([19, 7, 9]);
    expect(res.chartData['11'].probing_depth_lingual).toEqual([6, null, 4]);
  });

  it('delta without base values warns DELTA_NO_BASE and fabricates nothing', () => {
    const res = applyPerioRuleDsl('@OVR PD: 11 ALL -= 1-4~s', {
      baseChart: createDefaultChartData(),
      resetScopedFields: false,
      autoFillMentionedSites: false,
    });
    expect(res.chartData['11'].probing_depth_buccal).toEqual([null, null, null]);
    expect((res.diagnostics ?? []).some((d) => d.code === 'DELTA_NO_BASE')).toBe(true);
  });

  it('GM delta and negative magnitude rejection', () => {
    const chart = createDefaultChartData();
    chart['16'] = { ...createDefaultToothData(), recession_buccal: [2, 1, 0] };
    const res = applyPerioRuleDsl('@OVR GM: 16 B -= 1', {
      baseChart: chart,
      resetScopedFields: false,
    });
    expect(res.chartData['16'].recession_buccal).toEqual([1, 0, -1]);

    const bad = parsePerioRuleDsl('PD: 11 ALL -= -2');
    expect(bad.pdRules).toEqual([]);
    expect((bad.diagnostics ?? []).some((d) => d.severity === 'error')).toBe(true);
  });

  it('prompt teaches relative delta and forbids absolute conversion', () => {
    const prompt = buildPerioLlmSystemPrompt({ incremental: true, enableRandom: true });
    expect(prompt).toContain('@OVR PD: 11 ALL -= 1-4~s');
    expect(prompt).toContain('严禁自行猜测原值并换算成绝对值区间');
  });
});
