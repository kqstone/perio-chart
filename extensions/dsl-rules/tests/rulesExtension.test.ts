import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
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
const RANDOM_EXT_DIR = resolve(EXT_DIR, '..', 'dsl-random');

function compileRulesWasm() {
  mkdirSync(join(EXT_DIR, 'build'), { recursive: true });
  const ascArgs = [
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
  ];
  const localAsc = join(EXT_DIR, 'node_modules', '.bin', 'asc');
  const siblingAsc = join(RANDOM_EXT_DIR, 'node_modules', '.bin', 'asc');
  if (existsSync(localAsc)) {
    execFileSync(localAsc, ascArgs, { cwd: EXT_DIR });
  } else {
    execFileSync(siblingAsc, ascArgs, { cwd: EXT_DIR });
  }
}

function loadExtensionFromDir(extDir: string, keyId: string) {
  const wasmBytes = new Uint8Array(readFileSync(join(extDir, 'build', 'module.wasm')));
  const manifestTemplate = JSON.parse(readFileSync(join(extDir, 'manifest.template.json'), 'utf8'));
  const kp = generateEd25519Keypair();
  const archive = signAndBuildPdslx({
    manifestTemplate,
    payloadFiles: {
      'payload/module.wasm': wasmBytes,
      'docs/zh-CN.md': new Uint8Array(readFileSync(join(extDir, 'docs', 'zh-CN.md'))),
      'docs/en-US.md': new Uint8Array(readFileSync(join(extDir, 'docs', 'en-US.md'))),
      LICENSE: new Uint8Array(readFileSync(join(extDir, 'LICENSE'))),
    },
    keyId,
    privateKey: kp.privateKey,
  });
  const { verified, extension } = verifyAndLoadPdslx(archive, {
    trustedPubkeys: { [keyId]: bytesToBase64(kp.publicKey) },
  });
  return { verified, extension, wasmBytes };
}

beforeAll(() => {
  compileRulesWasm();
});

function baseChart(): ChartData {
  return createDefaultChartData();
}

describe('perio-dsl-rules (.pdslx + wasm-v1)', () => {
  it('loads offline from verified .pdslx with zero imports, <= 1 MiB memory, and promptHints', () => {
    const { verified, extension, wasmBytes } = loadExtensionFromDir(EXT_DIR, 'test-rules-key');
    expect(verified.manifest.id).toBe('perio-dsl-rules');
    expect(verified.manifest.version).toBe('1.0.0');
    expect(verified.manifest.runtime).toBe('wasm-v1');
    expect(verified.manifest.clinicalDataImpact).toBe('derived');
    expect(verified.manifest.riskLevel).toBe('medium');
    expect(verified.manifest.capabilities).toEqual(['custom_statement']);
    expect(verified.manifest.promptHints?.zh).toContain('=>');
    expect(verified.manifest.promptHints?.en).toContain('=>');
    expect(verified.manifest.promptHints?.zh).toContain('M→MB+ML');
    expect(verified.manifest.promptHints?.zh).toContain('L→LC');
    expect(verified.manifest.promptHints?.en).toContain('M->MB+ML');
    expect(verified.manifest.promptHints?.en).toContain('L->LC');
    expect((verified.manifest.promptHints?.zh ?? '').length).toBeLessThanOrEqual(2000);
    expect((verified.manifest.promptHints?.en ?? '').length).toBeLessThanOrEqual(2000);
    expect(wasmBytes.byteLength).toBeLessThan(64 * 1024);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(extension.manifest.id).toBe('perio-dsl-rules');
  });

  it('Rule 1: PD threshold marks BOP+ / BOP- with tooth/site scope and single-side initialization', () => {
    const { extension } = loadExtensionFromDir(EXT_DIR, 'test-rules-key');
    const base = baseChart();
    base['16'].probing_depth_buccal = [5, 3, 2];
    base['16'].probing_depth_lingual = [3, 3, 3];
    base['16'].bleeding_buccal = null;
    base['16'].bleeding_lingual = null;
    base['26'].probing_depth_buccal = [6, 6, 4];
    base['26'].bleeding_buccal = null;
    base['11'].probing_depth_buccal = [null, 7, null];
    base['11'].bleeding_buccal = null;

    // Limit to 16,11; only buccal side on 16 triggers (>4), so lingual stays null
    const res = applyPerioDsl('@ext.perio-dsl-rules.apply 16,11 pd>4 => bop+', {
      baseChart: base,
      extensions: [extension],
    });
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, false, false]);
    expect(res.chartData['16'].bleeding_lingual).toBeNull();
    expect(res.chartData['11'].bleeding_buccal).toEqual([false, true, false]);
    expect(res.chartData['26'].bleeding_buccal).toBeNull(); // outside tooth target

    // Comparison operators: >=, <, <=, and site selector .prox
    const res2 = applyPerioDsl(
      [
        '@ext.perio-dsl-rules.apply 26 pd.prox>=6 => bop+',
        '@ext.perio-dsl-rules.apply 16 pd<=2 => bop-',
      ].join('\n'),
      { baseChart: base, extensions: [extension] },
    );
    expect(res2.applied).toBe(true);
    expect(res2.chartData['26'].bleeding_buccal).toEqual([true, false, false]);
    expect(res2.chartData['16'].bleeding_buccal).toEqual([false, false, false]);
  });

  it('Rule 2: PI 4-site maps to BOP 6-site (M->MB+ML, B->BC, D->DB+DL, L->LC), skips null PI, and initializes only triggered side(s)', () => {
    const { extension } = loadExtensionFromDir(EXT_DIR, 'test-rules-key');
    const base = baseChart();
    base['11'].plaque = [true, null, null, null];     // M only -> MB + ML
    base['12'].plaque = [null, true, null, null];     // B only -> BC (buccal only)
    base['13'].plaque = [null, null, true, null];     // D only -> DB + DL
    base['14'].plaque = [null, null, null, true];     // L only -> LC (lingual only)
    base['15'].plaque = [null, null, null, null];     // all unexamined -> never triggers
    base['16'].plaque = [false, false, false, false]; // all negative -> never triggers pi+
    base['17'].plaque = [true, true, true, true];     // all positive (used with site filters below)

    const res = applyPerioDsl('@ext.perio-dsl-rules.apply 11-16 pi+ => bop+', {
      baseChart: base,
      extensions: [extension],
    });
    expect(res.applied).toBe(true);
    expect(res.chartData['11'].bleeding_buccal).toEqual([true, false, false]);
    expect(res.chartData['11'].bleeding_lingual).toEqual([true, false, false]);
    expect(res.chartData['12'].bleeding_buccal).toEqual([false, true, false]);
    expect(res.chartData['12'].bleeding_lingual).toBeNull();
    expect(res.chartData['13'].bleeding_buccal).toEqual([false, false, true]);
    expect(res.chartData['13'].bleeding_lingual).toEqual([false, false, true]);
    expect(res.chartData['14'].bleeding_buccal).toBeNull();
    expect(res.chartData['14'].bleeding_lingual).toEqual([false, true, false]);
    expect(res.chartData['15'].bleeding_buccal).toBeNull();
    expect(res.chartData['15'].bleeding_lingual).toBeNull();
    expect(res.chartData['16'].bleeding_buccal).toBeNull();
    expect(res.chartData['16'].bleeding_lingual).toBeNull();

    // Site-filtered PI rules verify parseSingleRule masks and single-side initialization
    const resFiltered = applyPerioDsl(
      [
        '@ext.perio-dsl-rules.apply 11 .b pi.m+ => bop+',
        '@ext.perio-dsl-rules.apply 14 pi.l+ => bop+',
        '@ext.perio-dsl-rules.apply 17 .l pi+ => bop+',
      ].join('\n'),
      { baseChart: base, extensions: [extension] },
    );
    expect(resFiltered.applied).toBe(true);
    expect(resFiltered.chartData['11'].bleeding_buccal).toEqual([true, false, false]);
    expect(resFiltered.chartData['11'].bleeding_lingual).toBeNull();
    expect(resFiltered.chartData['14'].bleeding_buccal).toBeNull();
    expect(resFiltered.chartData['14'].bleeding_lingual).toEqual([false, true, false]);
    expect(resFiltered.chartData['17'].bleeding_buccal).toBeNull();
    expect(resFiltered.chartData['17'].bleeding_lingual).toEqual([true, true, true]);
  });

  it('Rule 3: CAL = PD + GM threshold sets MOB; null PD or GM never triggers', () => {
    const { extension } = loadExtensionFromDir(EXT_DIR, 'test-rules-key');
    const base = baseChart();
    // 11: PD=6, GM=-2 => CAL=4 (does NOT trigger >=5)
    base['11'].probing_depth_buccal = [6, 3, 3];
    base['11'].recession_buccal = [-2, 0, 0];
    // 12: PD=4, GM=2 => CAL=6 (triggers >=5)
    base['12'].probing_depth_buccal = [4, 3, 3];
    base['12'].recession_buccal = [2, 0, 0];
    // 13: PD=7, GM=null => CAL=null (must NOT trigger)
    base['13'].probing_depth_buccal = [7, null, null];
    base['13'].recession_buccal = [null, null, null];
    // 14: PD=null, GM=5 => CAL=null (must NOT trigger)
    base['14'].probing_depth_buccal = [null, null, null];
    base['14'].recession_buccal = [5, null, null];

    const res = applyPerioDsl('@ext.perio-dsl-rules.apply cal>=5 => mob=2', {
      baseChart: base,
      extensions: [extension],
    });
    expect(res.applied).toBe(true);
    expect(res.chartData['11'].mobility).toBeNull();
    expect(res.chartData['12'].mobility).toBe(2);
    expect(res.chartData['13'].mobility).toBeNull();
    expect(res.chartData['14'].mobility).toBeNull();
  });

  it('Rule 4: CAL threshold sets FURC only on multi-rooted non-implant molars', () => {
    const { extension } = loadExtensionFromDir(EXT_DIR, 'test-rules-key');
    const base = baseChart();
    // Upper molar (natural): triggers, lingual has 2 entrances [ML, DL]
    base['16'].probing_depth_buccal = [6, 3, 3]; base['16'].recession_buccal = [0, 0, 0];
    // Lower molar (crown): triggers, lingual has 1 entrance [L]
    base['36'].tooth_type = 'crown';
    base['36'].probing_depth_buccal = [5, 3, 3]; base['36'].recession_buccal = [1, 0, 0];
    // Implant molar: MUST skip
    base['26'].tooth_type = 'implant';
    base['26'].probing_depth_buccal = [7, 7, 7]; base['26'].recession_buccal = [0, 0, 0];
    // Single-rooted premolar & incisor: MUST skip
    base['14'].probing_depth_buccal = [7, 7, 7]; base['14'].recession_buccal = [0, 0, 0];
    base['11'].probing_depth_buccal = [7, 7, 7]; base['11'].recession_buccal = [0, 0, 0];
    // Missing molar: MUST skip
    base['46'].tooth_type = 'missing';
    // Lower molar with null GM: CAL null, MUST skip
    base['37'].probing_depth_buccal = [8, 8, 8];

    const res = applyPerioDsl('@ext.perio-dsl-rules.apply cal>=5 => furc=2', {
      baseChart: base,
      extensions: [extension],
    });
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].furcation_buccal).toEqual([2]);
    expect(res.chartData['16'].furcation_lingual).toEqual([2, 2]);
    expect(res.chartData['36'].furcation_buccal).toEqual([2]);
    expect(res.chartData['36'].furcation_lingual).toEqual([2]);
    expect(res.chartData['26'].furcation_buccal).toBeNull();
    expect(res.chartData['14'].furcation_buccal).toBeNull();
    expect(res.chartData['11'].furcation_buccal).toBeNull();
    expect(res.chartData['46'].furcation_buccal).toBeNull();
    expect(res.chartData['37'].furcation_buccal).toBeNull();

    // Entrance-specific furc.ml skips lower molar 36
    const resMl = applyPerioDsl('@ext.perio-dsl-rules.apply cal>=5 => furc.ml=3', {
      baseChart: base,
      extensions: [extension],
    });
    expect(resMl.applied).toBe(true);
    expect(resMl.chartData['16'].furcation_lingual).toEqual([3, null]);
    expect(resMl.chartData['36'].furcation_lingual).toBeNull();
  });

  it('executes multiple rules sequentially with later-rule override', () => {
    const { extension } = loadExtensionFromDir(EXT_DIR, 'test-rules-key');
    const base = baseChart();
    base['16'].probing_depth_buccal = [6, 5, 3];
    base['16'].recession_buccal = [1, -1, 0]; // CAL: [7, 4, 3]
    base['16'].mobility = 0;

    // Rule 1: cal>=4 -> mob=1; Rule 2: cal>=6 -> mob=3 (overrides); Rule 3: pd>4 -> bop+; Rule 4: 16 pd.mb>4 -> bop- (overrides mb)
    const res = applyPerioDsl(
      [
        '@ext.perio-dsl-rules.apply cal>=4 => mob=1; cal>=6 => mob=3',
        '@ext.perio-dsl-rules.apply pd>4 => bop+',
        '@ext.perio-dsl-rules.apply 16 pd.mb>4 => bop-',
      ].join('\n'),
      { baseChart: base, extensions: [extension] },
    );
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].mobility).toBe(3);
    expect(res.chartData['16'].bleeding_buccal).toEqual([false, true, false]);
  });

  it('composes cleanly with perio-dsl-random in a single DSL script', () => {
    const rules = loadExtensionFromDir(EXT_DIR, 'test-rules-key').extension;
    const randWasm = join(RANDOM_EXT_DIR, 'build', 'module.wasm');
    if (!existsSync(randWasm)) return;
    const random = loadExtensionFromDir(RANDOM_EXT_DIR, 'test-rand-key').extension;

    const dsl = [
      '@perio 2',
      'default pd=3-6~s gm=-1-2~s',
      '@ext.perio-dsl-rules.apply pd>4 => bop+; cal>=6 => mob=2; cal>=6 => furc=1',
    ].join('\n');

    const res = applyPerioDsl(dsl, { extensions: [random, rules], seed: 2026 });
    expect(res.applied).toBe(true);
    expect(res.extensionProvenance.map((p) => p.extensionId).sort()).toEqual([
      'perio-dsl-random',
      'perio-dsl-rules',
    ]);
    // Every PD>4 buccal site must be BOP+
    for (const [fdi, t] of Object.entries(res.chartData)) {
      if (t.bleeding_buccal) {
        t.probing_depth_buccal.forEach((pd, i) => {
          if (pd != null && pd > 4) expect(t.bleeding_buccal![i], `tooth ${fdi}[${i}]`).toBe(true);
        });
      }
    }
  });

  it('emits structured errors for invalid syntax, unknown verbs, and out-of-range values', () => {
    const { extension } = loadExtensionFromDir(EXT_DIR, 'test-rules-key');
    expect(applyPerioDsl('@ext.perio-dsl-rules.bogus pd>4 => bop+', { extensions: [extension] }).applied).toBe(false);
    expect(applyPerioDsl('@ext.perio-dsl-rules.apply pd>4', { extensions: [extension] }).applied).toBe(false);
    const badMob = applyPerioDsl('@ext.perio-dsl-rules.apply cal>=5 => mob=5', { extensions: [extension] });
    expect(badMob.applied).toBe(false);
    expect(badMob.diagnostics.some((d) => d.code === 'VALUE_OUT_OF_RANGE')).toBe(true);
    const badFurc = applyPerioDsl('@ext.perio-dsl-rules.apply cal>=5 => furc=9', { extensions: [extension] });
    expect(badFurc.applied).toBe(false);
    expect(badFurc.diagnostics.some((d) => d.code === 'VALUE_OUT_OF_RANGE')).toBe(true);
  });
});
