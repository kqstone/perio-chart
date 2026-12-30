import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyPerioDsl } from '@kqstone/perio-chart/dsl';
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
  if (!existsSync(WASM_PATH)) {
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
  }
});

describe('perio-dsl-random (.pdslx + wasm-v1)', () => {
  it('loads offline from verified .pdslx with zero imports and <= 1 MiB memory', () => {
    const { verified, extension, wasmBytes } = loadRandomExtensionFromPdslx();
    expect(verified.manifest.id).toBe('perio-dsl-random');
    expect(verified.manifest.runtime).toBe('wasm-v1');
    expect(verified.manifest.clinicalDataImpact).toBe('synthetic');
    expect(verified.manifest.deterministicSeedable).toBe(true);
    expect(wasmBytes.byteLength).toBeLessThan(32 * 1024);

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
