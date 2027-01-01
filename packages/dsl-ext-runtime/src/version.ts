import {
  DSL_EXTENSION_API_VERSION,
  KNOWN_DSL_EXTENSION_CAPABILITIES,
  type DslExtensionCapability,
  type DslExtensionManifest,
} from '@kqstone/perio-chart/dsl';

export const CORE_HOST_VERSION = '2.0.0';
export const EXTENSION_ID_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
export const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const KNOWN_CAPS = new Set<string>(KNOWN_DSL_EXTENSION_CAPABILITIES);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string | null;
}

export function parseSemver(ver: string): ParsedSemver | null {
  const m = ver.trim().match(SEMVER_RE);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ?? null,
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;
  return pa.prerelease.localeCompare(pb.prerelease);
}

/**
 * Evaluate a space-separated conjunction of SemVer comparators such as
 * `">=2.0.0 <3.0.0"`, `"^2.0.0"`, `"~2.1.0"`, or `"2.0.0"`.
 */
export function satisfiesSemverRange(version: string, range: string): boolean {
  const parsed = parseSemver(version);
  if (!parsed) return false;
  const trimmed = range.trim();
  if (!trimmed || trimmed === '*') return true;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    if (tok.startsWith('>=')) {
      if (compareSemver(version, tok.slice(2)) < 0) return false;
    } else if (tok.startsWith('<=')) {
      if (compareSemver(version, tok.slice(2)) > 0) return false;
    } else if (tok.startsWith('>')) {
      if (compareSemver(version, tok.slice(1)) <= 0) return false;
    } else if (tok.startsWith('<')) {
      if (compareSemver(version, tok.slice(1)) >= 0) return false;
    } else if (tok.startsWith('=')) {
      if (compareSemver(version, tok.slice(1)) !== 0) return false;
    } else if (tok.startsWith('^')) {
      const base = parseSemver(tok.slice(1));
      if (!base) return false;
      if (compareSemver(version, tok.slice(1)) < 0) return false;
      const upper =
        base.major > 0
          ? `${base.major + 1}.0.0`
          : base.minor > 0
            ? `0.${base.minor + 1}.0`
            : `0.0.${base.patch + 1}`;
      if (compareSemver(version, upper) >= 0) return false;
    } else if (tok.startsWith('~')) {
      const base = parseSemver(tok.slice(1));
      if (!base) return false;
      if (compareSemver(version, tok.slice(1)) < 0) return false;
      if (compareSemver(version, `${base.major}.${base.minor + 1}.0`) >= 0) return false;
    } else {
      if (!parseSemver(tok)) return false;
      if (compareSemver(version, tok) !== 0) return false;
    }
  }
  return true;
}

export function validateManifest(
  raw: unknown,
  options: { coreVersion?: string; extApiVersion?: number } = {},
): DslExtensionManifest {
  const coreVersion = options.coreVersion ?? CORE_HOST_VERSION;
  const hostExtApi = options.extApiVersion ?? DSL_EXTENSION_API_VERSION;

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('INVALID_MANIFEST: manifest.json must be a JSON object');
  }
  const m = raw as Record<string, unknown>;
  if (m.schemaVersion !== 1) {
    throw new Error(`INVALID_MANIFEST: unsupported schemaVersion "${String(m.schemaVersion)}"`);
  }
  if (typeof m.id !== 'string' || !EXTENSION_ID_RE.test(m.id)) {
    throw new Error(`INVALID_MANIFEST: invalid extension id "${String(m.id)}"`);
  }
  if (typeof m.version !== 'string' || !parseSemver(m.version)) {
    throw new Error(`INVALID_MANIFEST: invalid SemVer version "${String(m.version)}"`);
  }
  if (m.extApiVersion !== hostExtApi) {
    throw new Error(
      `EXTENSION_INCOMPATIBLE: manifest extApiVersion=${String(m.extApiVersion)} does not match host v${hostExtApi}`,
    );
  }
  if (typeof m.coreVersionRange !== 'string' || !satisfiesSemverRange(coreVersion, m.coreVersionRange)) {
    throw new Error(
      `EXTENSION_INCOMPATIBLE: core v${coreVersion} does not satisfy "${String(m.coreVersionRange)}"`,
    );
  }
  if (m.runtime !== 'wasm-v1' && m.runtime !== 'declarative-v1') {
    throw new Error(`INVALID_MANIFEST: unsupported runtime "${String(m.runtime)}"`);
  }
  if (!Array.isArray(m.capabilities) || m.capabilities.length === 0) {
    throw new Error('INVALID_MANIFEST: capabilities must be a non-empty array');
  }
  for (const cap of m.capabilities) {
    if (typeof cap !== 'string' || !KNOWN_CAPS.has(cap)) {
      throw new Error(`EXTENSION_INCOMPATIBLE: unknown capability "${String(cap)}"`);
    }
  }
  if (m.riskLevel !== 'low' && m.riskLevel !== 'medium' && m.riskLevel !== 'high') {
    throw new Error(`INVALID_MANIFEST: invalid riskLevel "${String(m.riskLevel)}"`);
  }
  if (m.clinicalDataImpact !== 'none' && m.clinicalDataImpact !== 'derived' && m.clinicalDataImpact !== 'synthetic') {
    throw new Error(`INVALID_MANIFEST: invalid clinicalDataImpact "${String(m.clinicalDataImpact)}"`);
  }
  if (typeof m.consentVersion !== 'number' || !Number.isInteger(m.consentVersion) || m.consentVersion < 1) {
    throw new Error('INVALID_MANIFEST: consentVersion must be a positive integer');
  }
  if (!m.name || typeof m.name !== 'object' || typeof (m.name as { zh?: unknown }).zh !== 'string') {
    throw new Error('INVALID_MANIFEST: name.zh is required');
  }
  if (!m.description || typeof m.description !== 'object' || typeof (m.description as { zh?: unknown }).zh !== 'string') {
    throw new Error('INVALID_MANIFEST: description.zh is required');
  }
  if (!m.riskSummary || typeof m.riskSummary !== 'object' || typeof (m.riskSummary as { zh?: unknown }).zh !== 'string') {
    throw new Error('INVALID_MANIFEST: riskSummary.zh is required');
  }
  if (typeof m.author !== 'string' || !m.author.trim()) {
    throw new Error('INVALID_MANIFEST: author is required');
  }
  if (typeof m.license !== 'string' || !m.license.trim()) {
    throw new Error('INVALID_MANIFEST: license is required');
  }
  if (m.promptHints !== undefined) {
    if (!m.promptHints || typeof m.promptHints !== 'object') {
      throw new Error('INVALID_MANIFEST: promptHints must be an object');
    }
    const ph = m.promptHints as { zh?: unknown; en?: unknown };
    if (typeof ph.zh === 'string' && ph.zh.length > 2000) {
      throw new Error('INVALID_MANIFEST: promptHints.zh exceeds 2000 chars');
    }
    if (typeof ph.en === 'string' && ph.en.length > 2000) {
      throw new Error('INVALID_MANIFEST: promptHints.en exceeds 2000 chars');
    }
  }
  if (m.cheatSheet !== undefined) {
    if (!m.cheatSheet || typeof m.cheatSheet !== 'object') {
      throw new Error('INVALID_MANIFEST: cheatSheet must be an object');
    }
    const cs = m.cheatSheet as { zh?: unknown; en?: unknown };
    if (typeof cs.zh === 'string' && cs.zh.length > 600) {
      throw new Error('INVALID_MANIFEST: cheatSheet.zh exceeds 600 chars');
    }
    if (typeof cs.en === 'string' && cs.en.length > 600) {
      throw new Error('INVALID_MANIFEST: cheatSheet.en exceeds 600 chars');
    }
  }
  if (m.alias !== undefined) {
    if (typeof m.alias !== 'string' || !/^[a-z][a-z0-9-]{2,23}$/.test(m.alias)) {
      throw new Error('INVALID_MANIFEST: alias must match /^[a-z][a-z0-9-]{2,23}$/');
    }
  }
  if (!m.files || typeof m.files !== 'object' || Array.isArray(m.files)) {
    throw new Error('INVALID_MANIFEST: files map is required');
  }
  const files = m.files as Record<string, unknown>;
  for (const [relPath, digest] of Object.entries(files)) {
    if (typeof digest !== 'string' || !SHA256_HEX_RE.test(digest)) {
      throw new Error(`INVALID_MANIFEST: invalid SHA-256 hex for "${relPath}"`);
    }
  }
  return {
    ...(raw as DslExtensionManifest),
    capabilities: [...(m.capabilities as DslExtensionCapability[])],
  };
}
