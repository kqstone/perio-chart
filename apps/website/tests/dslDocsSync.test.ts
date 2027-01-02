import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALL_PERIO_DSL_FIELDS,
  DSL_MAJOR_VERSION,
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  KTW_LIMITS,
  MOB_LIMITS,
  NORMAL_DEFAULTS,
  PD_LIMITS,
  applyPerioDsl,
} from '@kqstone/perio-chart/dsl';
import { DSL_PAGE_EXAMPLES } from '../src/dslExamples';

const WEBSITE_DIR = resolve(import.meta.dirname, '..');
const PKG_JSON_PATH = resolve(WEBSITE_DIR, '../../packages/perio-chart/package.json');

describe('website /dsl docs anti-drift and compliance checks', () => {
  it('executes every documented example cleanly under strict mode', () => {
    expect(DSL_PAGE_EXAMPLES.length).toBeGreaterThanOrEqual(5);
    for (const ex of DSL_PAGE_EXAMPLES) {
      const baseChart = ex.baseDsl
        ? applyPerioDsl(ex.baseDsl, { mode: 'strict', policy: 'allow-ovr' }).chartData
        : undefined;
      const res = applyPerioDsl(ex.dsl, {
        mode: 'strict',
        policy: 'allow-ovr',
        baseChart,
      });
      const errors = res.diagnostics.filter((d) => d.severity === 'error');
      expect(errors, `Example "${ex.id}" produced errors: ${JSON.stringify(errors)}`).toEqual([]);
      expect(res.applied, `Example "${ex.id}" did not apply`).toBe(true);
      expect(res.patches.length, `Example "${ex.id}" produced 0 patches`).toBeGreaterThan(0);
    }
  });

  it('keeps core DSL constants synchronized with Dsl.tsx imports', () => {
    expect(DSL_MAJOR_VERSION).toBe(2);
    expect(NORMAL_DEFAULTS.pd).toEqual([2, 1, 2]);
    expect(NORMAL_DEFAULTS.gm).toEqual([-2, -1, -2]);
    expect(PD_LIMITS).toEqual({ minMm: 0, maxMm: 19 });
    expect(GM_SIGN_CONTRACT.minMm).toBe(-19);
    expect(GM_SIGN_CONTRACT.maxMm).toBe(19);
    expect(MOB_LIMITS).toEqual({ min: 0, max: 3 });
    expect(FURC_LIMITS).toEqual({ min: 0, max: 4 });
    expect(KTW_LIMITS).toEqual({ minMm: 0, maxMm: 15 });
    expect(ALL_PERIO_DSL_FIELDS).toHaveLength(9);

    const dslSrc = readFileSync(resolve(WEBSITE_DIR, 'src/Dsl.tsx'), 'utf8');
    for (const sym of [
      'DSL_MAJOR_VERSION',
      'PD_LIMITS',
      'GM_SIGN_CONTRACT',
      'MOB_LIMITS',
      'FURC_LIMITS',
      'KTW_LIMITS',
      'NORMAL_DEFAULTS',
      'ALL_PERIO_DSL_FIELDS',
      'LEGACY_FIELD_ALIASES',
      'DEFAULT_DSL_LIMITS',
    ]) {
      expect(dslSrc, `Dsl.tsx must reference live constant ${sym}`).toContain(sym);
    }
  });

  it('passes full-site wording, compliance and unmerged-voice forbidden-term scan', () => {
    const files = [
      'index.html',
      'src/index.css',
      'src/App.tsx',
      'src/Dsl.tsx',
      'src/dslExamples.ts',
      'src/Plugin.tsx',
      'src/Faq.tsx',
      'src/Legal.tsx',
      'src/Docs.tsx',
      'src/docs/CodeBlock.tsx',
      'src/docs/DocsTable.tsx',
      'src/docs/overview.tsx',
      'src/docs/npm.tsx',
      'src/docs/dsl.tsx',
      'src/docs/plugin.tsx',
      'src/docs/sync.tsx',
      'src/docs/deploy.tsx',
      'src/demoSummary.ts',
      'src/components/SiteHeader.tsx',
      'src/components/SiteFooter.tsx',
      'src/components/LightboxImage.tsx',
    ];
    const forbidden = [
      /医院/,
      /叫号/,
      /分诊/,
      /hospital/i,
      /PRA\s*风险评估/,
      /(?<!不能)替代临床/,
      /用于诊断/,
      /医疗器械认证通过/,
      /保证治愈/,
      /疗效/,
      /智能补全真实病历/,
      /dsl-random/i,
      /createRandomDslExtension/,
      /百炼/,
      /小周/,
      /唤醒词/,
      /云端\s*ASR/i,
    ];
    for (const rel of files) {
      const content = readFileSync(resolve(WEBSITE_DIR, rel), 'utf8');
      for (const pattern of forbidden) {
        expect(pattern.test(content), `${rel} matched forbidden pattern ${pattern}`).toBe(false);
      }
    }
    // /docs/extensions intentionally documents optional non-clinical .pdslx examples,
    // while still strictly enforcing all clinical/compliance/unmerged-voice forbidden terms.
    const extDocSrc = readFileSync(resolve(WEBSITE_DIR, 'src/docs/extensions.tsx'), 'utf8');
    const extForbidden = forbidden.filter(
      (p) => p.source !== 'dsl-random' && p.source !== 'createRandomDslExtension',
    );
    for (const pattern of extForbidden) {
      expect(pattern.test(extDocSrc), `src/docs/extensions.tsx matched forbidden pattern ${pattern}`).toBe(false);
    }
    expect(extDocSrc).toContain('非临床强风险提示');

    const docsDslSrc = readFileSync(resolve(WEBSITE_DIR, 'src/docs/dsl.tsx'), 'utf8');
    expect(docsDslSrc).toContain('PD_LIMITS');
    expect(docsDslSrc).toContain('GM_SIGN_CONTRACT');
    expect(docsDslSrc).toContain('NORMAL_DEFAULTS');
    expect(docsDslSrc).toContain('DEFAULT_DSL_LIMITS');

    const pluginSrc = readFileSync(resolve(WEBSITE_DIR, 'src/Plugin.tsx'), 'utf8');
    expect(pluginSrc).toContain('插件');
  });

  it('keeps npm version references, Plugin download kind compat, and CSS custom properties valid', () => {
    const pkg = JSON.parse(readFileSync(PKG_JSON_PATH, 'utf8')) as { version: string };
    const faqSrc = readFileSync(resolve(WEBSITE_DIR, 'src/Faq.tsx'), 'utf8');
    const appSrc = readFileSync(resolve(WEBSITE_DIR, 'src/App.tsx'), 'utf8');
    const docsNpmSrc = readFileSync(resolve(WEBSITE_DIR, 'src/docs/npm.tsx'), 'utf8');
    expect(faqSrc).toContain(`v${pkg.version}`);
    expect(faqSrc).not.toContain('v0.8.0');
    expect(appSrc).toContain(`@kqstone/perio-chart@${pkg.version}`);
    expect(docsNpmSrc).toContain(`v${pkg.version}`);

    const pluginSrc = readFileSync(resolve(WEBSITE_DIR, 'src/Plugin.tsx'), 'utf8');
    expect(pluginSrc).toContain('downloads.client');

    const css = readFileSync(resolve(WEBSITE_DIR, 'src/index.css'), 'utf8');
    const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    const definedVars = new Set(Array.from(rootBlock.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g), (m) => m[1]));
    const usedVars = new Set(Array.from(css.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*\)/g), (m) => m[1]));
    const missing = [...usedVars].filter((v) => !definedVars.has(v));
    expect(missing, `Undefined CSS custom properties in index.css: ${missing.join(', ')}`).toEqual([]);
  });
});
