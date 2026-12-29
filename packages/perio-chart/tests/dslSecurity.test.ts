import { describe, expect, it } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '@kqstone/perio-chart';
import { applyPerioDsl, parsePerioDsl } from '@kqstone/perio-chart/dsl';

describe('PerioDSL 2.0 hard bounds, conflicts, and security', () => {
  it('enforces hard numeric bounds with no clamping and no legacy 20 compatibility', () => {
    const outOfRangeCases = [
      '16 pd.db=20',
      '16 pd.db=-1',
      '16 gm.db=20',
      '16 gm.db=-20',
      '16 mob=4',
      '16 mob=-1',
      '16 furc.b=5',
      '16 furc.b=-1',
      '16 ktw=16',
      '16 ktw=-1',
    ];
    for (const mode of ['strict', 'lenient'] as const) {
      for (const dsl of outOfRangeCases) {
        const res = applyPerioDsl(dsl, { mode });
        expect(res.applied, `${mode}: ${dsl}`).toBe(false);
        expect(res.diagnostics.some((d) => d.code === 'VALUE_OUT_OF_RANGE'), `${mode}: ${dsl}`).toBe(true);
        expect(res.patches).toEqual([]);
      }
    }

    // Decimals rejected by default in both strict and lenient
    for (const mode of ['strict', 'lenient'] as const) {
      const dec = applyPerioDsl('16 pd.db=3.5', { mode });
      expect(dec.applied).toBe(false);
      expect(dec.diagnostics.some((d) => d.code === 'NON_INTEGER_VALUE')).toBe(true);
    }

    // Opt-in decimal rounding only in lenient with allowDecimalRounding: true
    const rounded = applyPerioDsl('16 pd.db=3.5', { mode: 'lenient', allowDecimalRounding: true });
    expect(rounded.applied).toBe(true);
    expect(rounded.chartData['16'].probing_depth_buccal[2]).toBe(4);
    expect(rounded.diagnostics.some((d) => d.code === 'DECIMAL_ROUNDED' && d.severity === 'warning')).toBe(true);

    // cm units blocked in both modes
    for (const dsl of ['16 pd.db=0.5cm', '16 pd.db=1厘米']) {
      const res = applyPerioDsl(dsl, { mode: 'lenient' });
      expect(res.applied).toBe(false);
      expect(res.diagnostics.some((d) => d.code === 'CM_SCALE_BLOCKED')).toBe(true);
    }

    // Delta overflow rejected instead of clamped
    const base = createDefaultChartData();
    base['16'].probing_depth_buccal = [18, 1, 1];
    const over = applyPerioDsl('@ovr 16 pd.mb+=3', { baseChart: base });
    expect(over.applied).toBe(false);
    expect(over.diagnostics.some((d) => d.code === 'VALUE_OUT_OF_RANGE')).toBe(true);
    expect(over.chartData['16'].probing_depth_buccal[0]).toBe(18);
  });

  it('blocks FURC on single-root teeth, implants, and ML/DL on lower molars', () => {
    const singleRoot = applyPerioDsl('11 furc.b=2');
    expect(singleRoot.applied).toBe(false);
    expect(singleRoot.diagnostics.some((d) => d.code === 'SINGLE_ROOT_FURC_BLOCKED')).toBe(true);

    const implant = applyPerioDsl('26 implant\n26 furc.b=2');
    expect(implant.applied).toBe(false);
    expect(implant.diagnostics.some((d) => d.code === 'IMPLANT_FURC_BLOCKED')).toBe(true);

    const lowerMl = applyPerioDsl('46 furc.ml=2');
    expect(lowerMl.applied).toBe(false);
    expect(lowerMl.diagnostics.some((d) => d.code === 'FURC_ENTRANCE_MISMATCH')).toBe(true);

    const lowerPair = applyPerioDsl('46 furc=2/1,2');
    expect(lowerPair.applied).toBe(false);
    expect(lowerPair.diagnostics.some((d) => d.code === 'FURC_ENTRANCE_MISMATCH')).toBe(true);
  });

  it('enforces input byte, line, statement, and patch-op limits', () => {
    const overBytes = ' '.repeat(65537);
    const rBytes = applyPerioDsl(overBytes);
    expect(rBytes.applied).toBe(false);
    expect(rBytes.diagnostics.some((d) => d.code === 'INPUT_LIMIT_EXCEEDED')).toBe(true);

    const overLines = Array.from({ length: 1001 }, () => '').join('\n');
    const rLines = applyPerioDsl(overLines);
    expect(rLines.applied).toBe(false);
    expect(rLines.diagnostics.some((d) => d.code === 'INPUT_LIMIT_EXCEEDED')).toBe(true);

    const overStmts = Array.from({ length: 11 }, () => '16 mob=1').join('\n');
    const rStmts = applyPerioDsl(overStmts, { limits: { maxStatements: 10 } });
    expect(rStmts.applied).toBe(false);
    expect(rStmts.diagnostics.some((d) => d.code === 'INPUT_LIMIT_EXCEEDED')).toBe(true);

    const rPatches = applyPerioDsl('preset normal', { limits: { maxPatchOps: 5 } });
    expect(rPatches.applied).toBe(false);
    expect(rPatches.diagnostics.some((d) => d.code === 'INPUT_LIMIT_EXCEEDED')).toBe(true);
  });

  it('rejects PII and prototype-pollution keys in @meta', () => {
    const piiKeys = ['name=Alice', 'patient=P1', 'record_no=123', 'id_card=110', 'phone=138', 'birth_date=1990-01-01', '姓名=测试', '身份证=110', '__proto__=bad', 'constructor=bad'];
    for (const kv of piiKeys) {
      const res = applyPerioDsl(`@meta ${kv}`);
      expect(res.applied, kv).toBe(false);
      expect(res.diagnostics.some((d) => d.code === 'PII_FIELD_FORBIDDEN'), kv).toBe(true);
    }

    // Unpersisted examiner key only emits info
    const ex = applyPerioDsl('@meta examiner=doc1\n16 mob=1');
    expect(ex.applied).toBe(true);
    expect(ex.diagnostics.some((d) => d.code === 'META_KEY_UNPERSISTED' && d.severity === 'info')).toBe(true);
  });

  it('atomically blocks MODE_CONFLICT when policy is keep-only and DSL uses @ovr or @mode ovr (Decision 8A)', () => {
    const base = createDefaultChartData();
    base['16'] = { ...createDefaultToothData(), probing_depth_buccal: [3, 2, 3] };

    for (const dsl of ['@mode ovr\n16 pd.db=6', '17 mob=1\n@ovr 16 pd.db=6']) {
      const res = applyPerioDsl(dsl, { baseChart: base, policy: 'keep-only', atomic: true });
      expect(res.applied).toBe(false);
      expect(res.patches).toEqual([]);
      expect(res.blockedOps.some((op) => op.reason === 'MODE_CONFLICT')).toBe(true);
      expect(res.diagnostics.some((d) => d.code === 'MODE_CONFLICT')).toBe(true);
      // Verify untouched (atomic rollback)
      expect(res.chartData['16'].probing_depth_buccal).toEqual([3, 2, 3]);
      expect(res.chartData['17'].mobility).toBeNull();
    }
  });

  it('atomically blocks SCOPE_CONFLICT when @scope widens host-locked UI scope', () => {
    const res1 = applyPerioDsl('@scope teeth=11-18\n16 mob=1', { uiScopeTeeth: [16, 17] });
    expect(res1.applied).toBe(false);
    expect(res1.blockedOps.some((op) => op.reason === 'SCOPE_CONFLICT')).toBe(true);
    expect(res1.effectiveScopeTeeth).toEqual([16, 17]);

    const res2 = applyPerioDsl('@scope fields=pd,bop\n16 mob=1', { uiScopeFields: ['PD'] });
    expect(res2.applied).toBe(false);
    expect(res2.blockedOps.some((op) => op.reason === 'SCOPE_CONFLICT')).toBe(true);
    expect(res2.effectiveScopeFields).toEqual(['PD']);
  });

  it('rejects unsupported @perio version headers and adversarial syntax cleanly', () => {
    const v3 = parsePerioDsl('@perio 3\n16 mob=1');
    expect(v3.diagnostics.some((d) => d.code === 'UNSUPPORTED_DSL_VERSION')).toBe(true);

    const late = parsePerioDsl('16 mob=1\n@perio 2');
    expect(late.diagnostics.some((d) => d.code === 'SYNTAX_ERROR')).toBe(true);

    // Control characters / deeply repeated punctuation do not hang or throw
    const adversarial = '16 pd=' + '/'.repeat(500) + '\n' + '!'.repeat(200);
    const advRes = applyPerioDsl(adversarial);
    expect(advRes.applied).toBe(false);
    expect(advRes.diagnostics.some((d) => d.severity === 'error')).toBe(true);
  });

  it('supports lenient Markdown code-fence stripping and full-width punctuation without corrupting line numbers', () => {
    const fenced = [
      '```perio',
      '１６　pd＝５３６／４３５',
      '```',
    ].join('\n');
    // wait: full-width digits are not mapped; test ASCII digits with full-width punctuation
    const fencedAscii = [
      '```perio',
      '16 pd＝536／435',
      '17 pd.db＝20',
      '```',
    ].join('\n');
    const res = applyPerioDsl(fencedAscii, { mode: 'lenient' });
    expect(res.applied).toBe(false);
    const err = res.diagnostics.find((d) => d.code === 'VALUE_OUT_OF_RANGE');
    expect(err?.line).toBe(3); // preserved original line number despite fence on line 1!
    expect(applyPerioDsl(fenced, { mode: 'lenient' }).applied).toBe(false);
  });
});
