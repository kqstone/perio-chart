#!/usr/bin/env node
/**
 * Reproducibly generates `apps/website/scripts/demo-case.generated.json`
 * from `demoCase.ts` using the repo's local esbuild + real `computeExamStats`/`computePra`.
 *
 * Usage (from repo root):
 *   node apps/website/scripts/generate-demo-case.mjs
 */
import { writeFileSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');
const esbuildBin = resolve(repoRoot, 'node_modules/.bin/esbuild');

const entry = resolve(__dirname, 'demoCase.ts');
const tmpBundle = resolve(__dirname, '.demo-case.bundle.tmp.mjs');
const outFile = resolve(__dirname, 'demo-case.generated.json');

execFileSync(
  esbuildBin,
  [
    entry,
    '--bundle',
    '--platform=node',
    '--format=esm',
    `--outfile=${tmpBundle}`,
    `--alias:@kqstone/perio-chart/dsl=${resolve(repoRoot, 'packages/perio-chart/src/dsl/index.ts')}`,
    `--alias:@kqstone/perio-chart=${resolve(repoRoot, 'packages/perio-chart/src/index.ts')}`,
    '--external:react',
    '--external:react-dom',
    '--external:antd',
    '--external:@ant-design/icons',
    '--external:fflate',
    '--log-level=silent',
  ],
  { stdio: 'inherit' },
);

try {
  const mod = await import(`${pathToFileURL(tmpBundle).href}?t=${Date.now()}`);
  const bundle = mod.buildDemoCase();
  const payload = {
    generatedFrom: 'apps/website/scripts/demoCase.ts',
    patient: bundle.patient,
    summary: bundle.exams.map((e) => mod.formatDemoSummaryRow(e)),
    tooth16Timeline: bundle.tooth16Timeline,
    exams: bundle.exams.map((e) => ({
      id: e.id,
      date: e.date,
      stageLabel: e.stageLabel,
      praInputs: e.praInputs,
      dsl: e.dsl,
      compactDsl: e.compactDsl,
      stats: e.stats,
      pra: e.pra,
      praScore: e.praScore,
      recallDate: e.recallDate,
      chartData: e.chartData,
    })),
  };
  writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  console.log(`Generated: ${outFile}`);
  console.log(`Patient: ${bundle.patient.name} (${bundle.patient.recordNo}, DOB ${bundle.patient.birthDate})`);
  console.log('--- 3-visit summary ---');
  for (const row of payload.summary) {
    console.log(
      `${row.date} (${row.stageLabel}) | PD mean=${row.pdMean} dist=[${row.pdDistribution.join(',')}] >=4/${row.pd4Plus} >=5/${row.pd5Plus} >=6/${row.pd6Plus} | BOP=${row.bopPercent}% (${row.bopSites}/${row.bopTotalSites}) | SUP=${row.supPercent}% (${row.supPositiveSites}/${row.supTotalSites}) | PCR=${row.plaquePercent}% (${row.plaqueSites}/${row.plaqueTotalSites}) | KTW mean=${row.ktwMean} <2:${row.ktwLt2Count} =0:${row.ktwEq0Count} (${row.ktwRecordedTeeth}/${row.ktwEligibleTeeth}) | MOB>=I:${row.mobilityTeeth} FURC>=I:${row.furcationTeeth} | Missing:${row.missingTeeth} PSRmax:${row.psrMax} | PRA:${row.praOverallLabel} (score ${row.praScore}, recall ${row.recallMonths}m -> ${row.recallDate})`,
    );
  }
  console.log('--- Tooth 16 timeline ---');
  for (const t of bundle.tooth16Timeline) {
    console.log(
      `${t.chartDate} | maxPD=${t.maxPd} meanPD=${t.meanPd} | BOP=${t.bopCount} SUP=${t.supCount} PI=${t.piCount} | MOB=${t.mob} FURC=${t.maxFurc} KTW=${t.ktw}`,
    );
  }
} finally {
  try {
    unlinkSync(tmpBundle);
  } catch {
    // ignore cleanup error
  }
}
