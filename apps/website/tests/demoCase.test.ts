import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyPerioDsl } from '@kqstone/perio-chart/dsl';
import { DEMO_EXAMS, DEMO_PATIENT, buildDemoCase, formatDemoSummaryRow } from '../scripts/demoCase';
import { DEMO_SUMMARY } from '../src/demoSummary';

const WEBSITE_DIR = resolve(import.meta.dirname, '..');

describe('website canonical virtual demo case baseline (Decision 7A)', () => {
  it('parses and applies all 3 visits cleanly in strict PerioDSL 2.0 mode', () => {
    expect(DEMO_EXAMS).toHaveLength(3);
    for (const exam of DEMO_EXAMS) {
      const res = applyPerioDsl(exam.dsl, { mode: 'strict', policy: 'allow-ovr' });
      const errors = res.diagnostics.filter((d) => d.severity === 'error');
      expect(errors, `${exam.date} errors: ${JSON.stringify(errors)}`).toEqual([]);
      expect(res.applied).toBe(true);
    }
  });

  it('contains explicit virtual labeling and zero forbidden/PII wording', () => {
    expect(DEMO_PATIENT.name).toContain('虚拟');
    expect(DEMO_PATIENT.disclaimer).toContain('虚拟');
    const serialized = JSON.stringify({ patient: DEMO_PATIENT, exams: DEMO_EXAMS });
    const forbidden = [
      /医院/,
      /叫号/,
      /分诊/,
      /PRA\s*风险评估/,
      /用于诊断/,
      /疗效/,
      /保证治愈/,
      /1[3-9]\d{9}/,
      /\d{17}[\dXx]/,
    ];
    for (const pat of forbidden) {
      expect(pat.test(serialized), `demo case matched forbidden pattern ${pat}`).toBe(false);
    }
  });

  it('covers all 8 metrics, 4 PD bands, BOP+SUP co-positive, KTW 0/1/>=2, implant and missing teeth on latest exam', () => {
    const bundle = buildDemoCase();
    const latest = bundle.latest;
    // All 4 PD severity color bands present
    expect(latest.stats.pdDistribution[0]).toBeGreaterThan(0);
    expect(latest.stats.pdDistribution[1]).toBeGreaterThan(0);
    expect(latest.stats.pdDistribution[2]).toBeGreaterThan(0);
    expect(latest.stats.pdDistribution[3]).toBeGreaterThan(0);

    // Co-positive BOP + SUP site exists
    expect(latest.stats.sup.positiveSites).toBeGreaterThanOrEqual(2);
    expect(latest.stats.sup.coPositiveSites).toBeGreaterThanOrEqual(2);

    // KTW covers =0, =1 (<2), and >=2 with full 28-tooth coverage
    expect(latest.stats.ktw.eq0Count).toBeGreaterThanOrEqual(1);
    expect(latest.stats.ktw.lt2Count).toBeGreaterThanOrEqual(2);
    expect(latest.stats.ktw.recordedTeeth).toBe(28);
    expect(latest.stats.ktw.eligibleTeeth).toBe(28);

    // Implant (26) and missing wisdom teeth (18/28/38/48)
    expect(latest.chartData['26'].tooth_type).toBe('implant');
    expect(latest.stats.missingTeeth).toBe(4);
    expect(latest.stats.toothLoss28).toBe(0);

    // Mobility and furcation represented
    expect(latest.stats.mobilityTeeth).toBeGreaterThanOrEqual(2);
    expect(latest.stats.furcationTeeth).toBeGreaterThanOrEqual(3);
  });

  it('shows monotonic periodontal improvement from baseline (high PRA) to maintenance (moderate PRA)', () => {
    const bundle = buildDemoCase();
    const [v1, v2, v3] = bundle.exams;

    expect(v1.pra.overall).toBe('high');
    expect(v1.pra.recallMonths).toBe(3);
    expect(v3.pra.overall).toBe('moderate');
    expect(v3.pra.recallMonths).toBe(6);

    expect(v1.stats.bopPercent!).toBeGreaterThan(v2.stats.bopPercent!);
    expect(v2.stats.bopPercent!).toBeGreaterThan(v3.stats.bopPercent!);

    expect(v1.stats.pdMean).toBeGreaterThan(v2.stats.pdMean);
    expect(v2.stats.pdMean).toBeGreaterThan(v3.stats.pdMean);

    expect(v1.stats.pd5Plus).toBeGreaterThan(v2.stats.pd5Plus);
    expect(v2.stats.pd5Plus).toBeGreaterThan(v3.stats.pd5Plus);

    expect(v1.praScore).toBeGreaterThanOrEqual(v2.praScore);
    expect(v2.praScore).toBeGreaterThanOrEqual(v3.praScore);
    expect(v1.praScore).toBeGreaterThan(v3.praScore);

    const [t1, t2, t3] = bundle.tooth16Timeline;
    expect(t1.maxPd).toBeGreaterThan(t2.maxPd);
    expect(t2.maxPd).toBeGreaterThan(t3.maxPd);
  });

  it('keeps demo-case.generated.json strictly synchronized with demoCase.ts', () => {
    const generatedPath = resolve(WEBSITE_DIR, 'scripts/demo-case.generated.json');
    const generated = JSON.parse(readFileSync(generatedPath, 'utf8'));
    const live = buildDemoCase();
    expect(generated.patient).toEqual(live.patient);
    expect(generated.summary).toEqual(live.exams.map((e) => formatDemoSummaryRow(e)));
    expect(generated.tooth16Timeline).toEqual(live.tooth16Timeline);
  });

  it('keeps lightweight src/demoSummary.ts synchronized with live DEMO-001 calculation', () => {
    const live = buildDemoCase();
    const latest = live.latest;
    expect(DEMO_SUMMARY.recordNo).toBe(live.patient.recordNo);
    expect(DEMO_SUMMARY.patientLabel).toBe(live.patient.name);
    expect(DEMO_SUMMARY.date).toBe(latest.date);
    expect(DEMO_SUMMARY.pdMean).toBe(latest.stats.pdMean);
    expect(DEMO_SUMMARY.pd4Plus).toBe(latest.stats.pd4Plus);
    expect(DEMO_SUMMARY.pd5Plus).toBe(latest.stats.pd5Plus);
    expect(DEMO_SUMMARY.pd6Plus).toBe(latest.stats.pd6Plus);
    expect(DEMO_SUMMARY.bopPercent).toBe(latest.stats.bopPercent);
    expect(DEMO_SUMMARY.bopSites).toBe(latest.stats.bopSites);
    expect(DEMO_SUMMARY.bopTotalSites).toBe(latest.stats.bopTotalSites);
    expect(DEMO_SUMMARY.supPercent).toBe(Math.round((latest.stats.sup.percent ?? 0) * 10) / 10);
    expect(DEMO_SUMMARY.supPositiveSites).toBe(latest.stats.sup.positiveSites);
    expect(DEMO_SUMMARY.supTotalSites).toBe(latest.stats.sup.totalSites);
    expect(DEMO_SUMMARY.plaquePercent).toBe(latest.stats.plaquePercent);
    expect(DEMO_SUMMARY.missingTeeth).toBe(latest.stats.missingTeeth);
    expect(DEMO_SUMMARY.ktwMean).toBe(latest.stats.ktw.mean);
    expect(DEMO_SUMMARY.ktwLt2Count).toBe(latest.stats.ktw.lt2Count);
    expect(DEMO_SUMMARY.ktwEq0Count).toBe(latest.stats.ktw.eq0Count);
    expect(DEMO_SUMMARY.ktwRecordedTeeth).toBe(latest.stats.ktw.recordedTeeth);
    expect(DEMO_SUMMARY.ktwEligibleTeeth).toBe(latest.stats.ktw.eligibleTeeth);
    expect(DEMO_SUMMARY.mobilityTeeth).toBe(latest.stats.mobilityTeeth);
    expect(DEMO_SUMMARY.furcationTeeth).toBe(latest.stats.furcationTeeth);
    expect(DEMO_SUMMARY.psrMax).toBe(latest.stats.psrMax);
    expect(DEMO_SUMMARY.praOverall).toBe(latest.pra.overall);
    expect(DEMO_SUMMARY.recallMonths).toBe(latest.pra.recallMonths);
    expect(DEMO_SUMMARY.recallDate).toBe(latest.recallDate);
    expect(DEMO_SUMMARY.tooth16MaxPdSeries).toEqual(live.tooth16Timeline.map((t) => t.maxPd));
    expect(DEMO_SUMMARY.compactDslLines).toBe(latest.compactDsl.split('\n').length);
    expect(DEMO_SUMMARY.compactDslSnippet).toBe(latest.compactDsl.split('\n').slice(0, 12).join('\n'));
    expect(DEMO_SUMMARY.praRows.map((r) => ({ key: r.key, value: r.value, level: r.level }))).toEqual(
      latest.pra.parameters.map((p) => ({ key: p.key, value: p.value, level: p.level })),
    );
  });
});
