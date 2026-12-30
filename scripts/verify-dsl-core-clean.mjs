#!/usr/bin/env node
/**
 * CI & local gate ensuring `@kqstone/perio-chart/dsl` core and clinical app
 * bundles remain completely free of extension-specific code, legacy random
 * subpaths, and dynamic code execution (`eval` / `new Function`).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(import.meta.dirname, '..');

const FORBIDDEN_LITERALS = [
  { name: 'dsl-random', re: /dsl-random/i },
  { name: 'createRandomDslExtension', re: /createRandomDslExtension/ },
  { name: 'RANDOM_DISABLED_IN_CLINICAL', re: /RANDOM_DISABLED_IN_CLINICAL/ },
  { name: 'DslRandomMode', re: /DslRandomMode/ },
  { name: 'RANDOM_MODE_DOCS', re: /RANDOM_MODE_DOCS/ },
  { name: '~adj suffix', re: /~\s*adj\b/ },
  { name: 'legacy random chinese text', re: /随机区间|扩展\(random\)/ },
];

const FORBIDDEN_DYNAMIC_EXEC = {
  name: 'eval / new Function',
  re: /\beval\s*\(|new\s+Function\s*\(/,
};

function walkFiles(dir, predicate, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

const failures = [];

// 1. package.json must not export ./dsl-random
const pkgJsonPath = join(ROOT, 'packages/perio-chart/package.json');
const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
if (pkgJson.exports && Object.prototype.hasOwnProperty.call(pkgJson.exports, './dsl-random')) {
  failures.push('packages/perio-chart/package.json still exports "./dsl-random"');
}

// 2. dist/ must not contain dsl-random* files
const distDir = join(ROOT, 'packages/perio-chart/dist');
if (!existsSync(distDir)) {
  failures.push('packages/perio-chart/dist does not exist (run build first)');
} else {
  for (const entry of readdirSync(distDir)) {
    if (entry.startsWith('dsl-random')) {
      failures.push(`Unexpected artifact in packages/perio-chart/dist: ${entry}`);
    }
  }
}

// 3. Scan source & build artifacts
const coreSourceFiles = walkFiles(
  join(ROOT, 'packages/perio-chart/src/dsl'),
  (p) => /\.(ts|tsx|js|mjs|cjs)$/.test(p),
);
const coreDistFiles = [
  join(ROOT, 'packages/perio-chart/dist/dsl.js'),
  join(ROOT, 'packages/perio-chart/dist/dsl.d.ts'),
].filter((p) => existsSync(p));

const webAssetFiles = walkFiles(join(ROOT, 'apps/web/dist/assets'), (p) => /\.js$/.test(p));
const mobileAssetFiles = walkFiles(join(ROOT, 'apps/mobile/dist/assets'), (p) => /\.js$/.test(p));

if (coreDistFiles.length === 0) failures.push('Missing packages/perio-chart/dist/dsl.js / dsl.d.ts');
if (webAssetFiles.length === 0) failures.push('Missing apps/web/dist/assets/*.js (run build:web first)');
if (mobileAssetFiles.length === 0) failures.push('Missing apps/mobile/dist/assets/*.js (run mobile build first)');

function scanGroup(files, checkDynamicExec, label) {
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    const rel = relative(ROOT, file);
    for (const rule of FORBIDDEN_LITERALS) {
      if (rule.re.test(content)) {
        failures.push(`[${label}] ${rel} matched forbidden pattern: ${rule.name}`);
      }
    }
    if (checkDynamicExec && FORBIDDEN_DYNAMIC_EXEC.re.test(content)) {
      failures.push(`[${label}] ${rel} matched forbidden dynamic execution: ${FORBIDDEN_DYNAMIC_EXEC.name}`);
    }
  }
}

scanGroup(coreSourceFiles, true, 'core-src');
scanGroup(coreDistFiles, true, 'core-dist');
scanGroup(webAssetFiles, true, 'web-dist');
scanGroup(mobileAssetFiles, true, 'mobile-dist');

// 4. Print size metrics for core dsl.js
const dslJsPath = join(ROOT, 'packages/perio-chart/dist/dsl.js');
if (existsSync(dslJsPath)) {
  const buf = readFileSync(dslJsPath);
  const gz = gzipSync(buf);
  console.log(`Core dist/dsl.js: ${buf.byteLength} bytes raw, ${gz.byteLength} bytes gzip`);
}

if (failures.length > 0) {
  console.error('DSL core cleanliness check FAILED:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(
  `DSL core cleanliness check PASSED (scanned ${coreSourceFiles.length} src, ${coreDistFiles.length} core dist, ${webAssetFiles.length} web assets, ${mobileAssetFiles.length} mobile assets).`,
);
