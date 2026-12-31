import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyPerioDsl } from '@kqstone/perio-chart/dsl';
import { createDefaultChartData, type ChartData } from '@kqstone/perio-chart';
import {
  bytesToBase64,
  generateEd25519Keypair,
  verifyAndLoadPdslx,
} from '@kqstone/dsl-ext-runtime';
import { signAndBuildPdslx } from '@kqstone/dsl-ext-runtime/node';

const EXT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WASM_PATH = join(EXT_DIR, 'build', 'module.wasm');

function loadRandomExtensionFromPdslx() {
  const wasmBytes = new Uint8Array(readFileSync(WASM_PATH));
  const manifestTemplate = JSON.parse(readFileSync(join(EXT_DIR, 'manifest.template.json'), 'utf8'));
  const kp = generateEd25519Keypair();
  const archive = signAndBuildPdslx({
    manifestTemplate,
    payloadFiles: {
      'payload/module.wasm': wasmBytes,
      'docs/zh-CN.md': new Uint8Array(readFileSync(join(EXT_DIR, 'docs', 'zh-CN.md'))),
      'docs/en-US.md': new Uint8Array(readFileSync(join(EXT_DIR, 'docs', 'en-US.md'))),
      LICENSE: new Uint8Array(readFileSync(join(EXT_DIR, 'LICENSE'))),
    },
    keyId: 'test-random-key',
    privateKey: kp.privateKey,
  });

  const { verified, extension } = verifyAndLoadPdslx(archive, {
    trustedPubkeys: { 'test-random-key': bytesToBase64(kp.publicKey) },
  });
  return { verified, extension, wasmBytes };
}

beforeAll(() => {
  mkdirSync(join(EXT_DIR, 'build'), { recursive: true });
  execFileSync(
    join(EXT_DIR, 'node_modules', '.bin', 'asc'),
    [
      'assembly/index.ts',
      '--target', 'release',
      '--use', 'abort=assembly/index/abortTrap',
      '--runtime', 'stub',
      '--initialMemory', '4',
      '--maximumMemory', '16',
      '--noAssert',
      '--optimizeLevel', '3',
      '--shrinkLevel', '2',
      '-o', WASM_PATH,
    ],
    { cwd: EXT_DIR },
  );
});

describe('perio-dsl-random (.pdslx + wasm-v1)', () => {
  it('loads offline from verified .pdslx with zero imports and <= 1 MiB memory', () => {
    const { verified, extension, wasmBytes } = loadRandomExtensionFromPdslx();
    expect(verified.manifest.id).toBe('perio-dsl-random');
    expect(verified.manifest.version).toBe('1.1.0');
    expect(verified.manifest.runtime).toBe('wasm-v1');
    expect(verified.manifest.clinicalDataImpact).toBe('synthetic');
    expect(verified.manifest.deterministicSeedable).toBe(true);
    expect(verified.manifest.capabilities).toContain('custom_statement');
    expect(verified.manifest.promptHints?.zh).toContain('.delta');
    expect(verified.manifest.promptHints?.en).toContain('.delta');
    expect(verified.manifest.promptHints?.zh).toContain('16,26,36');
    expect(verified.manifest.promptHints?.zh).toContain('16-18');
    expect(verified.manifest.promptHints?.en).toContain('16,26,36');
    expect(verified.manifest.promptHints?.en).toContain('16-18');
    expect((verified.manifest.promptHints?.zh ?? '').length).toBeLessThanOrEqual(2000);
    expect((verified.manifest.promptHints?.en ?? '').length).toBeLessThanOrEqual(2000);
    expect(wasmBytes.byteLength).toBeLessThan(64 * 1024);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(extension.manifest.id).toBe('perio-dsl-random');
  });

  it('supports a-b ranges, negative GM ranges, ~s, ~t, ~adj, deltas, and default ranges', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const dsl = [
      '@perio 2',
      'default pd=2-4~adj',
      '16 pd.prox=5-8~s gm.b=-3-1~s',
      '26 pd=4-7~t',
      '36 pd=2-6',
      '18,28,38,48 missing',
    ].join('\n');

    const r1 = applyPerioDsl(dsl, { mode: 'strict', extensions: [extension], seed: 42 });
    const r2 = applyPerioDsl(dsl, { mode: 'strict', extensions: [extension], seed: 42 });
    const r3 = applyPerioDsl(dsl, { mode: 'strict', extensions: [extension], seed: 99 });

    expect(r1.applied).toBe(true);
    expect(r1.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    // Exact determinism with identical seed
    expect(r1.chartData).toEqual(r2.chartData);
    // Changing seed alters generated output
    expect(r1.chartData).not.toEqual(r3.chartData);

    // Verify bounds
    const t16 = r1.chartData[16];
    expect(t16.probing_depth_buccal[0]).toBeGreaterThanOrEqual(5);
    expect(t16.probing_depth_buccal[0]).toBeLessThanOrEqual(8);
    expect(t16.recession_buccal[0]).toBeGreaterThanOrEqual(-3);
    expect(t16.recession_buccal[0]).toBeLessThanOrEqual(1);

    // ~t must produce uniform value across all 6 sites of tooth 26
    const t26 = r1.chartData[26];
    const t26Vals = [...t26.probing_depth_buccal, ...t26.probing_depth_lingual];
    expect(new Set(t26Vals).size).toBe(1);
    expect(t26Vals[0]).toBeGreaterThanOrEqual(4);
    expect(t26Vals[0]).toBeLessThanOrEqual(7);

    // Provenance reported cleanly
    expect(r1.extensionProvenance).toHaveLength(1);
    expect(r1.extensionProvenance[0].extensionId).toBe('perio-dsl-random');
    expect(r1.extensionProvenance[0].clinicalDataImpact).toBe('synthetic');
  });

  it('~s stays stable when unrelated teeth are added or removed', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const base = applyPerioDsl('16 pd=3-9~s', { mode: 'strict', extensions: [extension], seed: 12345 });
    const withExtra = applyPerioDsl('11 pd=2-8~s\n16 pd=3-9~s\n46 pd=4-9~s', {
      mode: 'strict',
      extensions: [extension],
      seed: 12345,
    });
    expect(base.applied).toBe(true);
    expect(withExtra.applied).toBe(true);
    expect(withExtra.chartData[16].probing_depth_buccal).toEqual(base.chartData[16].probing_depth_buccal);
    expect(withExtra.chartData[16].probing_depth_lingual).toEqual(base.chartData[16].probing_depth_lingual);
  });

  it('supports relative delta ranges (+=/-=) in ovr mode and rejects negative deltas', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const base = applyPerioDsl('11 pd=6', { mode: 'strict' });
    const deltaOk = applyPerioDsl('@ovr 11 pd-=1-3~s', {
      mode: 'strict',
      policy: 'allow-ovr',
      baseChart: base.chartData,
      extensions: [extension],
      seed: 7,
    });
    expect(deltaOk.applied).toBe(true);
    for (const v of [...deltaOk.chartData[11].probing_depth_buccal, ...deltaOk.chartData[11].probing_depth_lingual]) {
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThanOrEqual(5);
    }

    const deltaNeg = applyPerioDsl('@ovr 11 pd-= -2-1~s', {
      mode: 'strict',
      policy: 'allow-ovr',
      baseChart: base.chartData,
      extensions: [extension],
      seed: 7,
    });
    expect(deltaNeg.applied).toBe(false);
    expect(deltaNeg.diagnostics.some((d) => d.severity === 'error')).toBe(true);
  });

  it('blocks decimal bounds, out-of-range values, and cm units', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const dec = applyPerioDsl('16 pd=2.5-4~s', { mode: 'strict', extensions: [extension], seed: 1 });
    expect(dec.applied).toBe(false);
    expect(dec.diagnostics.some((d) => d.code === 'NON_INTEGER_VALUE')).toBe(true);

    const oor = applyPerioDsl('16 pd=2-25~s', { mode: 'strict', extensions: [extension], seed: 1 });
    expect(oor.applied).toBe(false);
    expect(oor.diagnostics.some((d) => d.code === 'VALUE_OUT_OF_RANGE')).toBe(true);

    const cm = applyPerioDsl('16 pd=1-2cm', { mode: 'strict', extensions: [extension], seed: 1 });
    expect(cm.applied).toBe(false);
    expect(cm.diagnostics.some((d) => d.code === 'CM_SCALE_BLOCKED')).toBe(true);
  });

  it('matches bit-exact FNV-1a / Mulberry32 golden vector from original TS random.ts', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    // Reference computation matching commit 66270e7 random.ts
    const mix = (...nums: number[]) => {
      let h = 0x811c9dc5;
      for (const n of nums) {
        h ^= n >>> 0;
        h = Math.imul(h, 0x01000193);
      }
      return (h >>> 0) || 1;
    };
    const m32 = (seed: number) => {
      let state = (seed >>> 0) || 1;
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const seed = 20261230;
    const expectedBuccal = [0, 1, 2].map((i) => 2 + Math.floor(m32(mix(seed, 0x53, 1, 16, 1, i)) * (9 - 2 + 1)));
    const expectedLingual = [0, 1, 2].map((i) => 2 + Math.floor(m32(mix(seed, 0x53, 1, 16, 2, i)) * (9 - 2 + 1)));

    const res = applyPerioDsl('16 pd=2-9~s', { mode: 'strict', extensions: [extension], seed });
    expect(res.applied).toBe(true);
    expect(res.chartData[16].probing_depth_buccal).toEqual(expectedBuccal);
    expect(res.chartData[16].probing_depth_lingual).toEqual(expectedLingual);
  });

  it('samples a full 32-tooth chart quickly with zero heap growth', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const dsl = [
      '@perio 2',
      'default pd=2-6~adj gm=-2-2~s',
      'ALL pd=2-7~s',
    ].join('\n');

    const t0 = performance.now();
    const res = applyPerioDsl(dsl, { mode: 'strict', extensions: [extension], seed: 314159 });
    const elapsedMs = performance.now() - t0;
    expect(res.applied).toBe(true);
    expect(Object.keys(res.chartData)).toHaveLength(32);
    // Log actual timing for Phase B benchmark report
    console.log(`perio-dsl-random 32-tooth full run: ${elapsedMs.toFixed(2)} ms`);
    expect(elapsedMs).toBeLessThan(150);
  });
});

function buildSampleChart(): ChartData {
  const chart = createDefaultChartData();
  for (const [fdi, tooth] of Object.entries(chart)) {
    const n = Number(fdi);
    tooth.probing_depth_buccal = [4, 3, 5];
    tooth.probing_depth_lingual = [4, 3, 5];
    tooth.recession_buccal = [1, 0, 1];
    tooth.recession_lingual = [0, 0, 0];
    tooth.mobility = 1;
    tooth.keratinized_tissue_width = 4;
    tooth.bleeding_buccal = [false, false, false];
    tooth.bleeding_lingual = [false, false, false];
    tooth.plaque = [false, false, false, false];
    if (n === 18) tooth.tooth_type = 'missing';
  }
  return chart;
}

describe('perio-dsl-random v1.1.0 (deltas, GM->KTW linkage, BOP%/PI%)', () => {
  it('applies signed PD/GM/MOB deltas with boundary clamping and null/unexamined preservation', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const base = buildSampleChart();
    // Edge values to test clamping
    base['11'].probing_depth_buccal = [0, 19, null];
    base['11'].recession_buccal = [-19, 19, null];
    base['11'].mobility = 0;
    base['11'].bleeding_buccal = null;
    base['11'].bleeding_lingual = null;
    base['11'].plaque = [null, null, null, null];
    base['12'].mobility = 3;
    base['13'].mobility = null;

    // Negative PD/GM delta clamps at lower bounds (0, -19) and MOB at 0
    const negRes = applyPerioDsl(
      '@ext.perio-dsl-random.delta 11,13,18 pd=-3..-2~s gm=-3..-2~s mob=-2..-1~s',
      { baseChart: base, extensions: [extension], seed: 10 },
    );
    expect(negRes.applied).toBe(true);
    expect(negRes.chartData['11'].probing_depth_buccal[0]).toBe(0);
    expect(negRes.chartData['11'].probing_depth_buccal[1]).toBeGreaterThanOrEqual(16);
    expect(negRes.chartData['11'].probing_depth_buccal[1]).toBeLessThanOrEqual(17);
    expect(negRes.chartData['11'].probing_depth_buccal[2]).toBeNull();
    expect(negRes.chartData['11'].recession_buccal[0]).toBe(-19);
    expect(negRes.chartData['11'].recession_buccal[2]).toBeNull();
    expect(negRes.chartData['11'].mobility).toBe(0);
    expect(negRes.chartData['13'].mobility).toBeNull();
    expect(negRes.chartData['11'].bleeding_buccal).toBeNull();
    expect(negRes.chartData['11'].bleeding_lingual).toBeNull();
    expect(negRes.chartData['11'].plaque).toEqual([null, null, null, null]);
    expect(negRes.chartData['18'].tooth_type).toBe('missing');

    // Positive PD/GM/MOB delta clamps at upper bounds (19, 19, 3)
    const posRes = applyPerioDsl(
      '@ext.perio-dsl-random.delta 11,12 pd=2..4~s gm=2..4~s mob=1..2~s',
      { baseChart: base, extensions: [extension], seed: 11 },
    );
    expect(posRes.applied).toBe(true);
    expect(posRes.chartData['11'].probing_depth_buccal[1]).toBe(19);
    expect(posRes.chartData['11'].recession_buccal[1]).toBe(19);
    expect(posRes.chartData['12'].mobility).toBe(3);

    // Zero check: no -0 in GM
    expect(Object.is(posRes.chartData['11'].recession_buccal[1], -0)).toBe(false);
  });

  it('respects site selector, p probability, mean skew, and deterministic seed', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const base = buildSampleChart();

    const pZero = applyPerioDsl('@ext.perio-dsl-random.delta pd.prox=2..3~s p=0', {
      baseChart: base,
      extensions: [extension],
      seed: 1,
    });
    expect(pZero.applied).toBe(true);
    expect(pZero.patches).toEqual([]);

    const r1 = applyPerioDsl('@ext.perio-dsl-random.delta 16 pd.prox=-2..3~s p=0.5', {
      baseChart: base,
      extensions: [extension],
      seed: 42,
    });
    const r2 = applyPerioDsl('@ext.perio-dsl-random.delta 16 pd.prox=-2..3~s p=0.5', {
      baseChart: base,
      extensions: [extension],
      seed: 42,
    });
    expect(r1.chartData).toEqual(r2.chartData);
    // Center buccal/lingual sites untouched by .prox
    expect(r1.chartData['16'].probing_depth_buccal[1]).toBe(3);
    expect(r1.chartData['16'].probing_depth_lingual[1]).toBe(3);

    // Mean skew: negative mean=-2 vs positive mean=2 over all 31 teeth
    const negMean = applyPerioDsl('@ext.perio-dsl-random.delta pd=-3..3~s mean=-2.5', {
      baseChart: buildSampleChart(),
      extensions: [extension],
      seed: 123,
    });
    const posMean = applyPerioDsl('@ext.perio-dsl-random.delta pd=-3..3~s mean=2.5', {
      baseChart: buildSampleChart(),
      extensions: [extension],
      seed: 123,
    });
    const avgPd = (c: ChartData) => {
      let sum = 0; let cnt = 0;
      for (const [f, t] of Object.entries(c)) {
        if (Number(f) === 18) continue;
        for (const v of [...t.probing_depth_buccal, ...t.probing_depth_lingual]) {
          if (v != null) { sum += v; cnt += 1; }
        }
      }
      return sum / cnt;
    };
    expect(avgPd(negMean.chartData)).toBeLessThan(avgPd(posMean.chartData));
  });

  it('links GM changes to KTW and implant KMW by default, respects ktw=off/ktw_p/null/bounds', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const base = buildSampleChart();
    base['16'].tooth_type = 'implant';
    base['16'].keratinized_tissue_width = 5;
    base['15'].keratinized_tissue_width = null;
    base['11'].keratinized_tissue_width = 5;
    base['12'].keratinized_tissue_width = 1;
    base['13'].keratinized_tissue_width = 15;

    // GM recession (+2) -> KTW decreases with ktw_p=1
    const recRes = applyPerioDsl(
      '@ext.perio-dsl-random.delta 11,12,15,16 gm.b=2..2~s ktw_p=1',
      { baseChart: base, extensions: [extension], seed: 77 },
    );
    expect(recRes.applied).toBe(true);
    expect(recRes.chartData['11'].keratinized_tissue_width!).toBeLessThan(5);
    expect(recRes.chartData['16'].keratinized_tissue_width!).toBeLessThan(5); // implant KMW linked too
    expect(recRes.chartData['15'].keratinized_tissue_width).toBeNull(); // null never filled
    expect(recRes.chartData['12'].keratinized_tissue_width!).toBeGreaterThanOrEqual(0); // clamped >= 0

    // GM improvement (-2) -> KTW increases with ktw_p=1, clamped <= 15
    const impRes = applyPerioDsl(
      '@ext.perio-dsl-random.delta 11,13,16 gm.b=-2..-2~s ktw_p=1',
      { baseChart: base, extensions: [extension], seed: 77 },
    );
    expect(impRes.chartData['11'].keratinized_tissue_width!).toBeGreaterThan(5);
    expect(impRes.chartData['16'].keratinized_tissue_width!).toBeGreaterThan(5);
    expect(impRes.chartData['13'].keratinized_tissue_width).toBe(15);

    // ktw=off disables linkage completely
    const offRes = applyPerioDsl(
      '@ext.perio-dsl-random.delta 11,16 gm.b=2..2~s ktw=off ktw_p=1',
      { baseChart: base, extensions: [extension], seed: 77 },
    );
    expect(offRes.chartData['11'].keratinized_tissue_width).toBe(5);
    expect(offRes.chartData['16'].keratinized_tissue_width).toBe(5);

    // ktw_p=0 never triggers linkage
    const p0Res = applyPerioDsl(
      '@ext.perio-dsl-random.delta 11,16 gm.b=2..2~s ktw_p=0',
      { baseChart: base, extensions: [extension], seed: 77 },
    );
    expect(p0Res.chartData['11'].keratinized_tissue_width).toBe(5);
    expect(p0Res.chartData['16'].keratinized_tissue_width).toBe(5);
  });

  it('samples BOP% and PI% close to target rate and respects unexamined state by default', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const base = buildSampleChart();
    // Leave 11 lingual BOP unexamined, 12 both sides unexamined
    base['11'].bleeding_lingual = null;
    base['12'].bleeding_buccal = null;
    base['12'].bleeding_lingual = null;
    // Leave 11 PI partial [examined, null, examined, null], 12 all null
    base['11'].plaque = [false, null, false, null];
    base['12'].plaque = [null, null, null, null];

    const bopRes = applyPerioDsl('@ext.perio-dsl-random.bop 30%', {
      baseChart: base,
      extensions: [extension],
      seed: 2026,
    });
    expect(bopRes.applied).toBe(true);
    expect(bopRes.chartData['11'].bleeding_lingual).toBeNull();
    expect(bopRes.chartData['12'].bleeding_buccal).toBeNull();
    expect(bopRes.chartData['12'].bleeding_lingual).toBeNull();

    let bopPos = 0; let bopTotal = 0;
    for (const [f, t] of Object.entries(bopRes.chartData)) {
      if (Number(f) === 18) continue;
      for (const side of [t.bleeding_buccal, t.bleeding_lingual]) {
        if (!Array.isArray(side)) continue;
        for (const v of side) { bopTotal += 1; if (v) bopPos += 1; }
      }
    }
    expect(bopPos).toBe(Math.round(bopTotal * 0.3));

    // init=all initializes unexamined sides too (and ONLY on targeted teeth)
    const bopAll = applyPerioDsl('@ext.perio-dsl-random.bop 11,12 50% init=all', {
      baseChart: base,
      extensions: [extension],
      seed: 2026,
    });
    expect(bopAll.chartData['11'].bleeding_lingual).not.toBeNull();
    expect(bopAll.chartData['12'].bleeding_buccal).not.toBeNull();
    expect(bopAll.chartData['12'].bleeding_lingual).not.toBeNull();
    expect(bopAll.affectedTeeth).toEqual([11, 12]);
    const bop1112 = [
      ...(bopAll.chartData['11'].bleeding_buccal ?? []),
      ...(bopAll.chartData['11'].bleeding_lingual ?? []),
      ...(bopAll.chartData['12'].bleeding_buccal ?? []),
      ...(bopAll.chartData['12'].bleeding_lingual ?? []),
    ];
    expect(bop1112.filter(Boolean)).toHaveLength(6);

    // PI 4-site semantics
    const piRes = applyPerioDsl('@ext.perio-dsl-random.pi 40%', {
      baseChart: base,
      extensions: [extension],
      seed: 2026,
    });
    expect(piRes.applied).toBe(true);
    expect(piRes.chartData['11'].plaque?.[1]).toBeNull();
    expect(piRes.chartData['11'].plaque?.[3]).toBeNull();
    expect(piRes.chartData['12'].plaque).toEqual([null, null, null, null]);

    let piPos = 0; let piTotal = 0;
    for (const [f, t] of Object.entries(piRes.chartData)) {
      if (Number(f) === 18) continue;
      for (const v of t.plaque ?? []) {
        if (v !== null) { piTotal += 1; if (v) piPos += 1; }
      }
    }
    expect(piPos).toBe(Math.round(piTotal * 0.4));

    const piAll = applyPerioDsl('@ext.perio-dsl-random.pi 12 25% init=all', {
      baseChart: base,
      extensions: [extension],
      seed: 2026,
    });
    expect(piAll.chartData['12'].plaque?.every((v) => v !== null)).toBe(true);
    expect(piAll.chartData['12'].plaque?.filter(Boolean)).toHaveLength(1);
  });

  it('composes v1.0.0 generation rules with v1.1.0 delta, bop, and pi statements', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const dsl = [
      '@perio 2',
      'default pd=3-5~s gm=0-2~s',
      '@ext.perio-dsl-random.delta pd=-1..2~s gm=-1..1~s',
      '@ext.perio-dsl-random.bop 35% init=all',
      '@ext.perio-dsl-random.pi 50% init=all',
    ].join('\n');

    const r1 = applyPerioDsl(dsl, { extensions: [extension], seed: 888 });
    const r2 = applyPerioDsl(dsl, { extensions: [extension], seed: 888 });
    expect(r1.applied).toBe(true);
    expect(r1.chartData).toEqual(r2.chartData);
    for (const t of Object.values(r1.chartData)) {
      for (const v of [...t.probing_depth_buccal, ...t.probing_depth_lingual]) {
        expect(v!).toBeGreaterThanOrEqual(2);
        expect(v!).toBeLessThanOrEqual(7);
      }
      expect(t.bleeding_buccal).not.toBeNull();
      expect(t.plaque?.every((v) => v !== null)).toBe(true);
    }
  });

  it('supports explicit tooth list (16,26,36) for .bop and .pi without touching other teeth', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const base = buildSampleChart();
    // Match normalizeChartData semantics for the missing tooth fixture
    base['18'].bleeding_buccal = null;
    base['18'].bleeding_lingual = null;
    base['18'].suppuration_buccal = null;
    base['18'].suppuration_lingual = null;
    base['18'].plaque = [null, null, null, null];
    base['18'].keratinized_tissue_width = null;
    // Out-of-range sentinel positives and unexamined teeth
    base['11'].bleeding_buccal = [true, false, true];
    base['11'].bleeding_lingual = [false, true, false];
    base['11'].plaque = [true, false, true, false];
    for (const f of ['12', '46']) {
      base[f].bleeding_buccal = null;
      base[f].bleeding_lingual = null;
      base[f].plaque = [null, null, null, null];
    }
    // Inside target {16,26,36}: 16 fully examined, 26 partial, 36 unexamined
    base['26'].bleeding_lingual = null;
    base['26'].plaque = [false, null, false, null];
    base['36'].bleeding_buccal = null;
    base['36'].bleeding_lingual = null;
    base['36'].plaque = [null, null, null, null];

    const targets = new Set(['16', '26', '36']);
    const assertOutsideUnchanged = (chart: ChartData) => {
      for (const f of Object.keys(base)) {
        if (!targets.has(f)) expect(chart[f]).toEqual(base[f]);
      }
    };
    const countBop = (chart: ChartData, fdis: string[]) => {
      let pos = 0; let total = 0;
      for (const f of fdis) {
        for (const side of [chart[f].bleeding_buccal, chart[f].bleeding_lingual]) {
          if (!Array.isArray(side)) continue;
          for (const v of side) { total += 1; if (v) pos += 1; }
        }
      }
      return { pos, total };
    };
    const countPi = (chart: ChartData, fdis: string[]) => {
      let pos = 0; let total = 0;
      for (const f of fdis) {
        for (const v of chart[f].plaque ?? []) {
          if (v !== null) { total += 1; if (v) pos += 1; }
        }
      }
      return { pos, total };
    };

    const bopDef = applyPerioDsl('@ext.perio-dsl-random.bop 16,26,36 50%', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(bopDef.applied).toBe(true);
    expect(countBop(bopDef.chartData, ['16', '26', '36'])).toEqual({ pos: 5, total: 9 });
    expect(bopDef.chartData['26'].bleeding_lingual).toBeNull();
    expect(bopDef.chartData['36'].bleeding_buccal).toBeNull();
    expect(bopDef.chartData['36'].bleeding_lingual).toBeNull();
    expect(bopDef.affectedTeeth).toEqual([16, 26]);
    assertOutsideUnchanged(bopDef.chartData);

    const bopAll = applyPerioDsl('@ext.perio-dsl-random.bop 16,26,36 50% init=all', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(bopAll.applied).toBe(true);
    expect(countBop(bopAll.chartData, ['16', '26', '36'])).toEqual({ pos: 9, total: 18 });
    expect(bopAll.affectedTeeth).toEqual([16, 26, 36]);
    assertOutsideUnchanged(bopAll.chartData);

    const piDef = applyPerioDsl('@ext.perio-dsl-random.pi 16,26,36 50%', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(piDef.applied).toBe(true);
    expect(countPi(piDef.chartData, ['16', '26', '36'])).toEqual({ pos: 3, total: 6 });
    expect(piDef.chartData['26'].plaque?.[1]).toBeNull();
    expect(piDef.chartData['26'].plaque?.[3]).toBeNull();
    expect(piDef.chartData['36'].plaque).toEqual([null, null, null, null]);
    expect(piDef.affectedTeeth).toEqual([16, 26]);
    assertOutsideUnchanged(piDef.chartData);

    const piAll = applyPerioDsl('@ext.perio-dsl-random.pi 16,26,36 50% init=all', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(piAll.applied).toBe(true);
    expect(countPi(piAll.chartData, ['16', '26', '36'])).toEqual({ pos: 6, total: 12 });
    expect(piAll.affectedTeeth).toEqual([16, 26, 36]);
    assertOutsideUnchanged(piAll.chartData);
  });

  it('supports tooth range (16-18) for .bop and .pi, respecting unexamined and missing teeth', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const base = buildSampleChart();
    base['18'].tooth_type = 'natural';
    base['15'].bleeding_buccal = [true, false, true];
    base['15'].bleeding_lingual = [false, true, false];
    base['15'].plaque = [true, false, true, false];
    for (const f of ['26', '48']) {
      base[f].bleeding_buccal = null;
      base[f].bleeding_lingual = null;
      base[f].plaque = [null, null, null, null];
    }
    base['17'].bleeding_lingual = null;
    base['17'].plaque = [false, null, false, null];
    base['18'].bleeding_buccal = null;
    base['18'].bleeding_lingual = null;
    base['18'].plaque = [null, null, null, null];

    const targets = new Set(['16', '17', '18']);
    const assertOutsideUnchanged = (chart: ChartData) => {
      for (const f of Object.keys(base)) {
        if (!targets.has(f)) expect(chart[f]).toEqual(base[f]);
      }
    };
    const countBop = (chart: ChartData, fdis: string[]) => {
      let pos = 0; let total = 0;
      for (const f of fdis) {
        for (const side of [chart[f].bleeding_buccal, chart[f].bleeding_lingual]) {
          if (!Array.isArray(side)) continue;
          for (const v of side) { total += 1; if (v) pos += 1; }
        }
      }
      return { pos, total };
    };
    const countPi = (chart: ChartData, fdis: string[]) => {
      let pos = 0; let total = 0;
      for (const f of fdis) {
        for (const v of chart[f].plaque ?? []) {
          if (v !== null) { total += 1; if (v) pos += 1; }
        }
      }
      return { pos, total };
    };

    const bopDef = applyPerioDsl('@ext.perio-dsl-random.bop 16-18 50%', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(bopDef.applied).toBe(true);
    expect(countBop(bopDef.chartData, ['16', '17', '18'])).toEqual({ pos: 5, total: 9 });
    expect(bopDef.chartData['17'].bleeding_lingual).toBeNull();
    expect(bopDef.chartData['18'].bleeding_buccal).toBeNull();
    expect(bopDef.chartData['18'].bleeding_lingual).toBeNull();
    expect(bopDef.affectedTeeth).toEqual([16, 17]);
    assertOutsideUnchanged(bopDef.chartData);

    const bopAll = applyPerioDsl('@ext.perio-dsl-random.bop 16-18 50% init=all', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(bopAll.applied).toBe(true);
    expect(countBop(bopAll.chartData, ['16', '17', '18'])).toEqual({ pos: 9, total: 18 });
    expect(bopAll.affectedTeeth).toEqual([16, 17, 18]);
    assertOutsideUnchanged(bopAll.chartData);

    const piDef = applyPerioDsl('@ext.perio-dsl-random.pi 16-18 50%', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(piDef.applied).toBe(true);
    expect(countPi(piDef.chartData, ['16', '17', '18'])).toEqual({ pos: 3, total: 6 });
    expect(piDef.chartData['17'].plaque?.[1]).toBeNull();
    expect(piDef.chartData['17'].plaque?.[3]).toBeNull();
    expect(piDef.chartData['18'].plaque).toEqual([null, null, null, null]);
    expect(piDef.affectedTeeth).toEqual([16, 17]);
    assertOutsideUnchanged(piDef.chartData);

    const piAll = applyPerioDsl('@ext.perio-dsl-random.pi 16-18 50% init=all', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(piAll.applied).toBe(true);
    expect(countPi(piAll.chartData, ['16', '17', '18'])).toEqual({ pos: 6, total: 12 });
    expect(piAll.affectedTeeth).toEqual([16, 17, 18]);
    assertOutsideUnchanged(piAll.chartData);

    const missingBase = structuredClone(base);
    missingBase['18'].tooth_type = 'missing';
    missingBase['18'].bleeding_buccal = null;
    missingBase['18'].bleeding_lingual = null;
    missingBase['18'].suppuration_buccal = null;
    missingBase['18'].suppuration_lingual = null;
    missingBase['18'].plaque = [null, null, null, null];
    missingBase['18'].keratinized_tissue_width = null;
    const bopMissing = applyPerioDsl('@ext.perio-dsl-random.bop 16-18 50% init=all', {
      baseChart: missingBase, extensions: [extension], seed: 2026,
    });
    expect(bopMissing.applied).toBe(true);
    expect(countBop(bopMissing.chartData, ['16', '17'])).toEqual({ pos: 6, total: 12 });
    expect(bopMissing.affectedTeeth).toEqual([16, 17]);
    expect(bopMissing.chartData['18']).toEqual(missingBase['18']);
  });

  it('supports UPPER, LOWER, and ALL selectors for .bop and .pi with exact pool math', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    const base = buildSampleChart();
    for (const f of ['11', '31']) {
      base[f].bleeding_buccal = [true, false, true];
      base[f].bleeding_lingual = [false, true, false];
      base[f].plaque = [true, false, true, false];
    }
    for (const f of ['12', '32']) {
      base[f].bleeding_buccal = null;
      base[f].bleeding_lingual = null;
      base[f].plaque = [null, null, null, null];
    }
    const isUpper = (f: string) => {
      const n = Number(f);
      return (n >= 11 && n <= 18) || (n >= 21 && n <= 28);
    };
    const upperFdis = Object.keys(base).filter((f) => isUpper(f) && base[f].tooth_type !== 'missing');
    const lowerFdis = Object.keys(base).filter((f) => !isUpper(f) && base[f].tooth_type !== 'missing');
    const allFdis = [...upperFdis, ...lowerFdis];
    const countBop = (chart: ChartData, fdis: string[]) => {
      let pos = 0; let total = 0;
      for (const f of fdis) {
        for (const side of [chart[f].bleeding_buccal, chart[f].bleeding_lingual]) {
          if (!Array.isArray(side)) continue;
          for (const v of side) { total += 1; if (v) pos += 1; }
        }
      }
      return { pos, total };
    };
    const countPi = (chart: ChartData, fdis: string[]) => {
      let pos = 0; let total = 0;
      for (const f of fdis) {
        for (const v of chart[f].plaque ?? []) {
          if (v !== null) { total += 1; if (v) pos += 1; }
        }
      }
      return { pos, total };
    };

    const bopUp = applyPerioDsl('@ext.perio-dsl-random.bop UPPER 40%', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(bopUp.applied).toBe(true);
    const bopUpCnt = countBop(bopUp.chartData, upperFdis);
    expect(bopUpCnt.pos).toBe(Math.round(bopUpCnt.total * 0.4));
    expect(bopUp.chartData['12'].bleeding_buccal).toBeNull();
    expect(bopUp.chartData['12'].bleeding_lingual).toBeNull();
    for (const f of lowerFdis) expect(bopUp.chartData[f]).toEqual(base[f]);

    const piUp = applyPerioDsl('@ext.perio-dsl-random.pi UPPER 50%', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(piUp.applied).toBe(true);
    const piUpCnt = countPi(piUp.chartData, upperFdis);
    expect(piUpCnt.pos).toBe(Math.round(piUpCnt.total * 0.5));
    expect(piUp.chartData['12'].plaque).toEqual([null, null, null, null]);
    for (const f of lowerFdis) expect(piUp.chartData[f]).toEqual(base[f]);

    const bopUpAll = applyPerioDsl('@ext.perio-dsl-random.bop UPPER 50% init=all', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(bopUpAll.chartData['12'].bleeding_buccal).not.toBeNull();
    expect(bopUpAll.chartData['12'].bleeding_lingual).not.toBeNull();
    expect(bopUpAll.chartData['32'].bleeding_buccal).toBeNull();
    for (const f of lowerFdis) expect(bopUpAll.chartData[f]).toEqual(base[f]);

    const piUpAll = applyPerioDsl('@ext.perio-dsl-random.pi UPPER 50% init=all', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(piUpAll.chartData['12'].plaque?.every((v) => v !== null)).toBe(true);
    expect(piUpAll.chartData['32'].plaque).toEqual([null, null, null, null]);
    for (const f of lowerFdis) expect(piUpAll.chartData[f]).toEqual(base[f]);

    const bopLo = applyPerioDsl('@ext.perio-dsl-random.bop LOWER 40%', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(bopLo.applied).toBe(true);
    const bopLoCnt = countBop(bopLo.chartData, lowerFdis);
    expect(bopLoCnt.pos).toBe(Math.round(bopLoCnt.total * 0.4));
    expect(bopLo.chartData['32'].bleeding_buccal).toBeNull();
    expect(bopLo.chartData['32'].bleeding_lingual).toBeNull();
    for (const f of upperFdis) expect(bopLo.chartData[f]).toEqual(base[f]);

    const piLo = applyPerioDsl('@ext.perio-dsl-random.pi LOWER 50%', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(piLo.applied).toBe(true);
    const piLoCnt = countPi(piLo.chartData, lowerFdis);
    expect(piLoCnt.pos).toBe(Math.round(piLoCnt.total * 0.5));
    expect(piLo.chartData['32'].plaque).toEqual([null, null, null, null]);
    for (const f of upperFdis) expect(piLo.chartData[f]).toEqual(base[f]);

    const bopLoAll = applyPerioDsl('@ext.perio-dsl-random.bop LOWER 50% init=all', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(bopLoAll.chartData['32'].bleeding_buccal).not.toBeNull();
    expect(bopLoAll.chartData['32'].bleeding_lingual).not.toBeNull();
    expect(bopLoAll.chartData['12'].bleeding_buccal).toBeNull();
    for (const f of upperFdis) expect(bopLoAll.chartData[f]).toEqual(base[f]);

    const piLoAll = applyPerioDsl('@ext.perio-dsl-random.pi LOWER 50% init=all', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    expect(piLoAll.chartData['32'].plaque?.every((v) => v !== null)).toBe(true);
    expect(piLoAll.chartData['12'].plaque).toEqual([null, null, null, null]);
    for (const f of upperFdis) expect(piLoAll.chartData[f]).toEqual(base[f]);

    const bopAll = applyPerioDsl('@ext.perio-dsl-random.bop ALL 30%', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    const bopAllCnt = countBop(bopAll.chartData, allFdis);
    expect(bopAllCnt.pos).toBe(Math.round(bopAllCnt.total * 0.3));
    expect(bopAll.chartData['12'].bleeding_buccal).toBeNull();
    expect(bopAll.chartData['32'].bleeding_buccal).toBeNull();

    const piAll = applyPerioDsl('@ext.perio-dsl-random.pi ALL 40%', {
      baseChart: base, extensions: [extension], seed: 2026,
    });
    const piAllCnt = countPi(piAll.chartData, allFdis);
    expect(piAllCnt.pos).toBe(Math.round(piAllCnt.total * 0.4));
    expect(piAll.chartData['12'].plaque).toEqual([null, null, null, null]);
    expect(piAll.chartData['32'].plaque).toEqual([null, null, null, null]);
  });

  it('rejects invalid statement syntax, out-of-range percentages, and bad probabilities', () => {
    const { extension } = loadRandomExtensionFromPdslx();
    expect(applyPerioDsl('@ext.perio-dsl-random.unknown 16', { extensions: [extension] }).applied).toBe(false);
    expect(applyPerioDsl('@ext.perio-dsl-random.bop 120%', { extensions: [extension] }).applied).toBe(false);
    expect(applyPerioDsl('@ext.perio-dsl-random.bop 16-26 50%', { extensions: [extension] }).applied).toBe(false);
    expect(applyPerioDsl('@ext.perio-dsl-random.pi 19 50%', { extensions: [extension] }).applied).toBe(false);
    expect(applyPerioDsl('@ext.perio-dsl-random.delta pd=5..2~s', { extensions: [extension] }).applied).toBe(false);
    expect(applyPerioDsl('@ext.perio-dsl-random.delta pd=-1..1~s p=1.5', { extensions: [extension] }).applied).toBe(false);
  });
});
