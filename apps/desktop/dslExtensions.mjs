/**
 * Desktop (Electron main process) `.pdslx` verifier & package manager.
 *
 * Uses Node built-ins only (`node:crypto`, `node:zlib`, `node:fs`, `node:path`)
 * so Electron requires zero extra npm dependencies.
 *
 * SECURITY:
 * - NO private keys are stored in this repository.
 * - Built-in public key maps are intentionally empty until production Ed25519
 *   public keys are injected.
 * - Fail-closed ZIP bomb, path traversal, symlink, hash chain, revocation,
 *   signature schema, and compatibility checks run BEFORE saving to disk.
 * - Enable/consent state is strictly isolated per `local_user.id`.
 */
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

// Plan B (single CI Secret Ed25519): official release public keys (keyId -> pubkey).
// Multiple keyIds may coexist during rotation transitions.
// TODO: inject production Ed25519 public keys before release.
export const TRUSTED_EXTENSION_PUBKEYS = Object.freeze({
  'release-2026': 'I43ljuZuDkVIOKkISzYVYp1oOKVnYEaX7v5Z78BQDUM=',
});

// Revoked signing key IDs.
export const REVOKED_EXTENSION_KEY_IDS = new Set([]);

const ALLOWED_SIGNATURE_FIELDS = new Set([
  'keyId',
  'algorithm',
  'signatureBase64',
  'signedAt',
]);

export const PDSLX_LIMITS = Object.freeze({
  maxArchiveBytes: 2 * 1024 * 1024,
  maxTotalUncompressedBytes: 8 * 1024 * 1024,
  maxSingleFileBytes: 4 * 1024 * 1024,
  maxCompressionRatio: 20,
  maxEntries: 20,
});

// Signed registry defaults (Decisions 1A, 2B, 3A, 6B).
export const DEFAULT_REGISTRY_SOURCES = Object.freeze([
  Object.freeze({
    name: '国内镜像',
    registryUrl: 'https://periochart.gingiva.top:18443/api/downloads/extensions-registry.json',
    signatureUrl: 'https://periochart.gingiva.top:18443/api/downloads/extensions-registry.sig',
  }),
  Object.freeze({
    name: 'GitHub',
    registryUrl: 'https://github.com/kqstone/perio-chart/releases/download/dsl-ext-registry/extensions-registry.json',
    signatureUrl: 'https://github.com/kqstone/perio-chart/releases/download/dsl-ext-registry/extensions-registry.sig',
  }),
]);

export const REGISTRY_LIMITS = Object.freeze({
  maxRegistryBytes: 512 * 1024,
  maxSignatureBytes: 16 * 1024,
  cacheTtlMs: 5 * 60 * 1000,
  staleWarningMs: 7 * 24 * 3600 * 1000,
});

const RISK_RANK = Object.freeze({ low: 0, medium: 1, high: 2 });
const IMPACT_RANK = Object.freeze({ none: 0, derived: 1, synthetic: 2 });

const CORE_HOST_VERSION = '2.0.0';
const HOST_EXT_API_VERSION = 1;
const EXTENSION_ID_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const KNOWN_CAPABILITIES = new Set([
  'value_expr',
  'delta_expr',
  'default_expr',
  'custom_statement',
  'post_diagnostic',
  'autofill_provider',
]);
// ASN.1 SPKI DER prefix for raw 32-byte Ed25519 public key (RFC 8410).
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function makeErr(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function decodePublicKey(encoded) {
  const s = String(encoded || '').trim();
  const raw = /^[0-9a-fA-F]{64}$/.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  if (raw.length !== 32) {
    throw makeErr('INVALID_KEY', `Ed25519 public key must be 32 bytes, got ${raw.length}`);
  }
  const der = Buffer.concat([ED25519_SPKI_PREFIX, raw]);
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

function assertSafePath(entryPath) {
  if (!entryPath || entryPath.length > 200) {
    throw makeErr('INVALID_PATH', `Illegal archive path length: "${entryPath}"`);
  }
  if (entryPath.includes('\0') || entryPath.includes('\\') || entryPath.startsWith('/')) {
    throw makeErr('PATH_TRAVERSAL', `Unsafe archive path rejected: "${entryPath}"`);
  }
  for (const seg of entryPath.split('/')) {
    if (!seg || seg === '.' || seg === '..') {
      throw makeErr('PATH_TRAVERSAL', `Path traversal rejected: "${entryPath}"`);
    }
  }
}

function parseSemver(v) {
  const m = String(v || '').trim().match(SEMVER_RE);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? null];
}

function cmpSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return String(a).localeCompare(String(b));
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  if (pa[3] === pb[3]) return 0;
  if (pa[3] === null) return 1;
  if (pb[3] === null) return -1;
  return pa[3].localeCompare(pb[3]);
}

function satisfiesSemverRange(version, rangeExpr) {
  if (!parseSemver(version)) return false;
  const expr = String(rangeExpr || '').trim();
  if (!expr || expr === '*') return true;
  for (const tok of expr.split(/\s+/).filter(Boolean)) {
    if (tok.startsWith('>=')) {
      if (cmpSemver(version, tok.slice(2)) < 0) return false;
    } else if (tok.startsWith('<=')) {
      if (cmpSemver(version, tok.slice(2)) > 0) return false;
    } else if (tok.startsWith('>')) {
      if (cmpSemver(version, tok.slice(1)) <= 0) return false;
    } else if (tok.startsWith('<')) {
      if (cmpSemver(version, tok.slice(1)) >= 0) return false;
    } else if (tok.startsWith('=')) {
      if (cmpSemver(version, tok.slice(1)) !== 0) return false;
    } else if (tok.startsWith('^')) {
      const base = parseSemver(tok.slice(1));
      if (!base || cmpSemver(version, tok.slice(1)) < 0) return false;
      const upper =
        base[0] > 0
          ? `${base[0] + 1}.0.0`
          : base[1] > 0
            ? `0.${base[1] + 1}.0`
            : `0.0.${base[2] + 1}`;
      if (cmpSemver(version, upper) >= 0) return false;
    } else if (tok.startsWith('~')) {
      const base = parseSemver(tok.slice(1));
      if (!base || cmpSemver(version, tok.slice(1)) < 0) return false;
      if (cmpSemver(version, `${base[0]}.${base[1] + 1}.0`) >= 0) return false;
    } else if (!parseSemver(tok) || cmpSemver(version, tok) !== 0) {
      return false;
    }
  }
  return true;
}

/** Parse and extract a ZIP buffer safely using node:zlib with strict bounds. */
function extractSafeZip(buf) {
  if (buf.length > PDSLX_LIMITS.maxArchiveBytes) {
    throw makeErr('ARCHIVE_TOO_LARGE', `Package size ${buf.length} exceeds ${PDSLX_LIMITS.maxArchiveBytes} bytes`);
  }
  if (buf.length < 22) {
    throw makeErr('INVALID_ZIP', 'Archive too small to be a valid .pdslx file');
  }
  let eocd = -1;
  const searchStart = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= searchStart; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw makeErr('INVALID_ZIP', 'Missing ZIP EOCD signature');
  }
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (totalEntries > PDSLX_LIMITS.maxEntries) {
    throw makeErr('ZIP_LIMIT_EXCEEDED', `Archive contains ${totalEntries} entries (limit ${PDSLX_LIMITS.maxEntries})`);
  }
  if (cdOffset + cdSize > buf.length) {
    throw makeErr('INVALID_ZIP', 'Corrupted ZIP central directory bounds');
  }

  const files = {};
  const seen = new Set();
  let totalUncompressed = 0;
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw makeErr('INVALID_ZIP', 'Corrupted ZIP central directory header');
    }
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const extAttr = buf.readUInt32LE(pos + 38);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) {
      assertSafePath(name.slice(0, -1));
      continue;
    }
    assertSafePath(name);
    if (seen.has(name)) {
      throw makeErr('DUPLICATE_ENTRY', `Duplicate archive entry: "${name}"`);
    }
    seen.add(name);

    const unixMode = (extAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw makeErr('SYMLINK_FORBIDDEN', `Symlink entry rejected: "${name}"`);
    }
    if (uncompSize > PDSLX_LIMITS.maxSingleFileBytes) {
      throw makeErr('ZIP_BOMB', `Entry "${name}" exceeds 4 MB limit`);
    }
    if (compSize > 0 && uncompSize / compSize > PDSLX_LIMITS.maxCompressionRatio) {
      throw makeErr('ZIP_BOMB', `Entry "${name}" compression ratio exceeds 20:1`);
    }
    if (compSize === 0 && uncompSize > 0) {
      throw makeErr('ZIP_BOMB', `Entry "${name}" has invalid 0-byte compressed size`);
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw makeErr('INVALID_ZIP', `Corrupted local file header for "${name}"`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buf.length) {
      throw makeErr('INVALID_ZIP', `Truncated data for "${name}"`);
    }
    const compData = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) {
      data = Buffer.from(compData);
    } else if (method === 8) {
      data = inflateRawSync(compData, { maxOutputLength: PDSLX_LIMITS.maxSingleFileBytes });
    } else {
      throw makeErr('INVALID_ZIP', `Unsupported ZIP compression method ${method}`);
    }
    if (compSize > 0 && data.length / compSize > PDSLX_LIMITS.maxCompressionRatio) {
      throw makeErr('ZIP_BOMB', `Actual compression ratio of "${name}" exceeds 20:1`);
    }
    totalUncompressed += data.length;
    if (totalUncompressed > PDSLX_LIMITS.maxTotalUncompressedBytes) {
      throw makeErr('ZIP_BOMB', 'Total uncompressed size exceeds 8 MB limit');
    }
    files[name] = data;
  }
  return files;
}

export function verifyPdslxBuffer(
  archiveInput,
  {
    trustedPubkeys = {},
    extraTrustedPubkeys = {},
    revokedKeyIds = REVOKED_EXTENSION_KEY_IDS,
  } = {}
) {
  const buf = Buffer.isBuffer(archiveInput) ? archiveInput : Buffer.from(archiveInput);
  const packageSha256 = sha256Hex(buf);
  const files = extractSafeZip(buf);

  const manifestBytes = files['manifest.json'];
  const sigBytes = files['signature.sig'];
  if (!manifestBytes || !sigBytes) {
    throw makeErr('MISSING_REQUIRED_FILE', 'Archive must contain manifest.json and signature.sig');
  }

  let sig;
  try {
    sig = JSON.parse(sigBytes.toString('utf8'));
  } catch {
    throw makeErr('INVALID_SIGNATURE', 'signature.sig is not valid UTF-8 JSON');
  }
  if (!sig || typeof sig !== 'object' || Array.isArray(sig)) {
    throw makeErr('INVALID_SIGNATURE', 'Invalid signature envelope');
  }
  const unknownKeys = Object.keys(sig).filter((k) => !ALLOWED_SIGNATURE_FIELDS.has(k)).sort();
  if (unknownKeys.length > 0) {
    throw makeErr('INVALID_SIGNATURE', `Unexpected field(s) in signature.sig: ${unknownKeys.join(', ')}`);
  }
  if (sig.algorithm !== 'Ed25519' || typeof sig.keyId !== 'string' || !sig.keyId.trim()) {
    throw makeErr('INVALID_SIGNATURE', 'Invalid signature algorithm or keyId');
  }
  if (typeof sig.signatureBase64 !== 'string' || !sig.signatureBase64.trim()) {
    throw makeErr('INVALID_SIGNATURE', 'Missing signatureBase64');
  }
  if (typeof sig.signedAt !== 'string' || !sig.signedAt.trim()) {
    throw makeErr('INVALID_SIGNATURE', 'Missing signedAt');
  }
  if (revokedKeyIds.has(sig.keyId)) {
    throw makeErr('KEY_REVOKED', `Signing key "${sig.keyId}" has been revoked`);
  }

  const allOfficial = { ...TRUSTED_EXTENSION_PUBKEYS, ...trustedPubkeys };
  let pubKey;
  let trustLevel = 'official';
  if (Object.prototype.hasOwnProperty.call(allOfficial, sig.keyId)) {
    pubKey = decodePublicKey(allOfficial[sig.keyId]);
    trustLevel = 'official';
  } else if (Object.prototype.hasOwnProperty.call(extraTrustedPubkeys, sig.keyId)) {
    pubKey = decodePublicKey(extraTrustedPubkeys[sig.keyId]);
    trustLevel = 'custom';
  } else {
    throw makeErr('UNTRUSTED_KEY', `Unknown or untrusted signing keyId "${sig.keyId}"`);
  }

  const rawSig = Buffer.from(String(sig.signatureBase64 || ''), 'base64');
  if (rawSig.length !== 64 || !edVerify(null, manifestBytes, pubKey, rawSig)) {
    throw makeErr('INVALID_SIGNATURE', 'Ed25519 signature verification failed');
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch {
    throw makeErr('INVALID_MANIFEST', 'manifest.json is not valid UTF-8 JSON');
  }
  if (!manifest || manifest.schemaVersion !== 1) {
    throw makeErr('INVALID_MANIFEST', 'Unsupported manifest schemaVersion');
  }
  if (typeof manifest.id !== 'string' || !EXTENSION_ID_RE.test(manifest.id)) {
    throw makeErr('INVALID_MANIFEST', `Invalid extension id "${String(manifest.id)}"`);
  }
  if (typeof manifest.version !== 'string' || !parseSemver(manifest.version)) {
    throw makeErr('INVALID_MANIFEST', `Invalid SemVer version "${String(manifest.version)}"`);
  }
  if (manifest.extApiVersion !== HOST_EXT_API_VERSION) {
    throw makeErr('EXTENSION_INCOMPATIBLE', `Unsupported extApiVersion ${String(manifest.extApiVersion)}`);
  }
  if (!satisfiesSemverRange(CORE_HOST_VERSION, manifest.coreVersionRange)) {
    throw makeErr('EXTENSION_INCOMPATIBLE', `core v${CORE_HOST_VERSION} does not satisfy "${manifest.coreVersionRange}"`);
  }
  if (manifest.runtime !== 'wasm-v1' && manifest.runtime !== 'declarative-v1') {
    throw makeErr('INVALID_MANIFEST', `Unsupported runtime "${String(manifest.runtime)}"`);
  }
  if (!Array.isArray(manifest.capabilities) || manifest.capabilities.length === 0) {
    throw makeErr('INVALID_MANIFEST', 'capabilities must be non-empty');
  }
  for (const cap of manifest.capabilities) {
    if (!KNOWN_CAPABILITIES.has(cap)) {
      throw makeErr('EXTENSION_INCOMPATIBLE', `Unknown capability "${String(cap)}"`);
    }
  }
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    throw makeErr('INVALID_MANIFEST', 'manifest.files must be an object');
  }

  const expected = Object.keys(manifest.files).sort();
  for (const rel of expected) {
    assertSafePath(rel);
    if (rel === 'manifest.json' || rel === 'signature.sig') {
      throw makeErr('INVALID_MANIFEST', `manifest.files must not include "${rel}"`);
    }
    if (!SHA256_HEX_RE.test(manifest.files[rel])) {
      throw makeErr('INVALID_MANIFEST', `Invalid SHA-256 hex for "${rel}"`);
    }
  }
  const actualPayload = Object.keys(files)
    .filter((k) => k !== 'manifest.json' && k !== 'signature.sig')
    .sort();
  const expectedSet = new Set(expected);
  for (const rel of actualPayload) {
    if (!expectedSet.has(rel)) {
      throw makeErr('UNMANIFESTED_FILE', `Unregistered extra file in archive: "${rel}"`);
    }
  }
  for (const rel of expected) {
    if (!files[rel]) {
      throw makeErr('MISSING_REQUIRED_FILE', `Missing manifest file: "${rel}"`);
    }
    if (sha256Hex(files[rel]) !== manifest.files[rel]) {
      throw makeErr('HASH_MISMATCH', `SHA-256 mismatch for "${rel}"`);
    }
  }
  if (!files.LICENSE) {
    throw makeErr('MISSING_REQUIRED_FILE', 'Archive must include LICENSE');
  }
  if (manifest.runtime === 'wasm-v1' && !files['payload/module.wasm']) {
    throw makeErr('MISSING_REQUIRED_FILE', 'wasm-v1 package missing payload/module.wasm');
  }
  if (manifest.runtime === 'declarative-v1' && !files['payload/rules.json']) {
    throw makeErr('MISSING_REQUIRED_FILE', 'declarative-v1 package missing payload/rules.json');
  }

  return {
    manifest,
    packageSha256,
    trustLevel,
    signingKeyId: sig.keyId,
  };
}

/** Decision 6B: pause & require re-consent only on consentVersion bump or risk/impact escalation. */
export function requiresReconsentOnUpgrade(prevManifest, nextManifest) {
  if (!prevManifest || !nextManifest) return false;
  const prevCv = Number(prevManifest.consentVersion ?? 1);
  const nextCv = Number(nextManifest.consentVersion ?? 1);
  if (nextCv > prevCv) return true;
  if ((RISK_RANK[nextManifest.riskLevel] ?? 0) > (RISK_RANK[prevManifest.riskLevel] ?? 0)) return true;
  if ((IMPACT_RANK[nextManifest.clinicalDataImpact] ?? 0) > (IMPACT_RANK[prevManifest.clinicalDataImpact] ?? 0)) return true;
  return false;
}

export function findRevocationMatch(revokedList, { id, version, sha256 }) {
  if (!Array.isArray(revokedList) || !revokedList.length) return null;
  const shaNorm = sha256 ? String(sha256).toLowerCase() : null;
  for (const rec of revokedList) {
    if (!rec || rec.id !== id) continue;
    if (rec.sha256) {
      if (shaNorm && String(rec.sha256).toLowerCase() === shaNorm) return rec;
      continue;
    }
    if (rec.version) {
      if (version && String(rec.version) === String(version)) return rec;
      continue;
    }
    return rec;
  }
  return null;
}

export function prioritizePackageUrls(urls) {
  const nas = [];
  const github = [];
  const other = [];
  const seen = new Set();
  for (const raw of urls || []) {
    const u = String(raw || '').trim();
    if (!u || seen.has(u)) continue;
    seen.add(u);
    let isNas = false;
    let isGh = false;
    try {
      const parsed = new URL(u);
      isNas = parsed.hostname.includes('periochart.gingiva.top') || parsed.pathname.startsWith('/api/downloads/');
      isGh = parsed.hostname === 'github.com' || parsed.hostname.endsWith('.github.com') || parsed.hostname.endsWith('.githubusercontent.com');
    } catch {
      isNas = u.includes('periochart.gingiva.top') || u.includes('/api/downloads/');
      isGh = u.includes('github.com');
    }
    if (isNas) nas.push(u);
    else if (isGh) github.push(u);
    else other.push(u);
  }
  return [...nas, ...github, ...other];
}

function isEntryCompatible(entry) {
  if (entry.extApiVersion !== HOST_EXT_API_VERSION) {
    return {
      compatible: false,
      reason: `需要扩展接口 v${String(entry.extApiVersion)}（当前宿主为 v${HOST_EXT_API_VERSION}）`,
    };
  }
  if (!satisfiesSemverRange(CORE_HOST_VERSION, entry.coreVersionRange)) {
    return {
      compatible: false,
      reason: `需要 PerioDSL 核心 ${String(entry.coreVersionRange)}（当前为 v${CORE_HOST_VERSION}）`,
    };
  }
  return { compatible: true };
}

function resolveKeyFromEnvelope(sig, { trustedPubkeys = {}, extraTrustedPubkeys = {}, revokedKeyIds = REVOKED_EXTENSION_KEY_IDS } = {}) {
  if (!sig || typeof sig !== 'object' || Array.isArray(sig)) {
    throw makeErr('INVALID_SIGNATURE', 'Invalid signature envelope');
  }
  const unknownKeys = Object.keys(sig).filter((k) => !ALLOWED_SIGNATURE_FIELDS.has(k)).sort();
  if (unknownKeys.length > 0) {
    throw makeErr('INVALID_SIGNATURE', `Unexpected field(s) in signature.sig: ${unknownKeys.join(', ')}`);
  }
  if (sig.algorithm !== 'Ed25519' || typeof sig.keyId !== 'string' || !sig.keyId.trim()) {
    throw makeErr('INVALID_SIGNATURE', 'Invalid signature algorithm or keyId');
  }
  if (typeof sig.signatureBase64 !== 'string' || !sig.signatureBase64.trim()) {
    throw makeErr('INVALID_SIGNATURE', 'Missing signatureBase64');
  }
  if (typeof sig.signedAt !== 'string' || !sig.signedAt.trim()) {
    throw makeErr('INVALID_SIGNATURE', 'Missing signedAt');
  }
  if (revokedKeyIds.has(sig.keyId)) {
    throw makeErr('KEY_REVOKED', `Signing key "${sig.keyId}" has been revoked`);
  }
  const allOfficial = { ...TRUSTED_EXTENSION_PUBKEYS, ...trustedPubkeys };
  if (Object.prototype.hasOwnProperty.call(allOfficial, sig.keyId)) {
    return { pubKey: decodePublicKey(allOfficial[sig.keyId]), trustLevel: 'official' };
  }
  if (Object.prototype.hasOwnProperty.call(extraTrustedPubkeys, sig.keyId)) {
    return { pubKey: decodePublicKey(extraTrustedPubkeys[sig.keyId]), trustLevel: 'custom' };
  }
  throw makeErr('UNTRUSTED_KEY', `Unknown or untrusted signing keyId "${sig.keyId}"`);
}

export function verifySignedRegistryBuffer(registryInput, sigObj, trustOptions = {}) {
  const buf = Buffer.isBuffer(registryInput) ? registryInput : Buffer.from(registryInput);
  const { pubKey, trustLevel } = resolveKeyFromEnvelope(sigObj, trustOptions);
  const rawSig = Buffer.from(String(sigObj.signatureBase64 || ''), 'base64');
  if (rawSig.length !== 64 || !edVerify(null, buf, pubKey, rawSig)) {
    throw makeErr('INVALID_SIGNATURE', 'Registry Ed25519 signature verification failed');
  }
  let parsed;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch {
    throw makeErr('INVALID_REGISTRY', 'extensions-registry.json is not valid UTF-8 JSON');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.schemaVersion !== 1 ||
    typeof parsed.generatedAt !== 'string' ||
    !parsed.generatedAt.trim() ||
    !Array.isArray(parsed.extensions)
  ) {
    throw makeErr('INVALID_REGISTRY', 'Malformed extensions-registry.json');
  }
  if (parsed.revokedExtensions !== undefined) {
    if (!Array.isArray(parsed.revokedExtensions)) {
      throw makeErr('INVALID_REGISTRY', 'revokedExtensions must be an array');
    }
    for (const rec of parsed.revokedExtensions) {
      if (!rec || typeof rec !== 'object' || typeof rec.id !== 'string' || !rec.reason || typeof rec.reason.zh !== 'string' || typeof rec.revokedAt !== 'string') {
        throw makeErr('INVALID_REGISTRY', 'Malformed revokedExtensions entry');
      }
    }
  }
  return { registry: parsed, signature: sigObj, trustLevel, signingKeyId: sigObj.keyId };
}

/** Streaming download with strict byte cap and timeout across ordered URLs. */
export async function fetchBufferWithFallback(
  urls,
  { timeoutMs = 15000, maxBytes = PDSLX_LIMITS.maxArchiveBytes, fetchImpl = globalThis.fetch } = {}
) {
  const list = (urls || []).map((u) => String(u || '').trim()).filter(Boolean);
  if (!list.length) {
    throw makeErr('NO_SOURCE_URL', '未配置下载地址');
  }
  const errors = [];
  for (const url of list) {
    if (!url.startsWith('https://') && !url.startsWith('http://')) {
      errors.push(`${url}: INVALID_URL`);
      continue;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { signal: controller.signal });
      if (!res.ok) {
        errors.push(`${url}: HTTP ${res.status}`);
        continue;
      }
      const cl = res.headers?.get?.('content-length');
      if (cl && Number.isFinite(Number(cl)) && Number(cl) > maxBytes) {
        controller.abort();
        errors.push(`${url}: ARCHIVE_TOO_LARGE (${cl} > ${maxBytes})`);
        continue;
      }
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;
        let overflow = false;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            overflow = true;
            await reader.cancel().catch(() => undefined);
            break;
          }
          chunks.push(Buffer.from(value));
        }
        if (overflow) {
          errors.push(`${url}: ARCHIVE_TOO_LARGE (> ${maxBytes})`);
          continue;
        }
        return { buffer: Buffer.concat(chunks, total), sourceUrl: url };
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > maxBytes) {
        errors.push(`${url}: ARCHIVE_TOO_LARGE (${buf.length} > ${maxBytes})`);
        continue;
      }
      return { buffer: buf, sourceUrl: url };
    } catch (err) {
      errors.push(`${url}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }
  const err = makeErr('ALL_SOURCES_FAILED', `所有扩展源下载失败（${errors.join('；')}）`);
  throw err;
}

/** Create Desktop main-process DSL extension manager backed by SQLite + local disk. */
export function createDesktopDslExtensionManager(
  store,
  { trustOptions = {}, fetchImpl = globalThis.fetch, registrySources = DEFAULT_REGISTRY_SOURCES } = {}
) {
  const baseDir = join(store.dataDir, 'dsl-extensions');
  const pkgRoot = join(baseDir, 'packages');
  const cachePath = join(baseDir, 'registry-cache.json');

  const pkgPath = (extId, version) => join(pkgRoot, extId, `${version}.pdslx`);

  function audit(ownerId, action, summary, metadata = {}) {
    store.dslExtDb.recordLocalExtensionAudit?.(ownerId, action, summary, metadata);
  }

  function persist(extId, version, buf) {
    const dest = pkgPath(extId, version);
    mkdirSync(join(pkgRoot, extId), { recursive: true });
    writeFileSync(dest, buf);
    return dest;
  }

  function saveRegistryCache(regBuf, sigObj, sourceUrl, sourceName) {
    mkdirSync(baseDir, { recursive: true });
    const payload = {
      registryBase64: regBuf.toString('base64'),
      signature: sigObj,
      fetchedAt: new Date().toISOString(),
      sourceUrl,
      sourceName,
    };
    const tmp = `${cachePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    renameSync(tmp, cachePath);
  }

  function loadRegistryCache() {
    if (!existsSync(cachePath)) return null;
    try {
      const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
      const buf = Buffer.from(String(raw.registryBase64 || ''), 'base64');
      const verified = verifySignedRegistryBuffer(buf, raw.signature, trustOptions);
      const fetchedAt = String(raw.fetchedAt || '');
      const fetchedMs = Date.parse(fetchedAt);
      const ageMs = Number.isFinite(fetchedMs) ? Math.max(0, Date.now() - fetchedMs) : REGISTRY_LIMITS.staleWarningMs + 1;
      return {
        verified,
        fetchedAt,
        sourceUrl: String(raw.sourceUrl || ''),
        sourceName: String(raw.sourceName || ''),
        ageMs,
        stale: ageMs > REGISTRY_LIMITS.staleWarningMs,
      };
    } catch {
      return null;
    }
  }

  function getRevocationReasonForPkg(pkg, revokedListOverride) {
    const revokedKeys = trustOptions.revokedKeyIds ?? REVOKED_EXTENSION_KEY_IDS;
    if (pkg.signing_key_id && revokedKeys.has(pkg.signing_key_id)) {
      return `签名密钥 "${pkg.signing_key_id}" 已被吊销，请立即卸载该扩展`;
    }
    const revokedList = revokedListOverride ?? (loadRegistryCache()?.verified?.registry?.revokedExtensions ?? []);
    const hit = findRevocationMatch(revokedList, {
      id: pkg.extension_id,
      version: pkg.version,
      sha256: pkg.package_sha256,
    });
    return hit ? String(hit.reason?.zh || '该扩展版本已被官方吊销') : null;
  }

  function installVerified(
    ownerId,
    buf,
    { expectedSha256 = null, expectedId = null, expectedVersion = null, allowDowngrade = false, source = 'local' } = {}
  ) {
    if (expectedSha256) {
      const got = sha256Hex(buf);
      if (got !== String(expectedSha256).toLowerCase()) {
        throw makeErr('HASH_MISMATCH', '扩展包 SHA-256 与签名目录不一致');
      }
    }
    const verified = verifyPdslxBuffer(buf, trustOptions);
    const extId = verified.manifest.id;
    const version = verified.manifest.version;
    if (expectedId && extId !== expectedId) {
      throw makeErr('MANIFEST_MISMATCH', `包内扩展 ID (${extId}) 与目录 (${expectedId}) 不一致`);
    }
    if (expectedVersion && version !== expectedVersion) {
      throw makeErr('MANIFEST_MISMATCH', `包内版本 (${version}) 与目录 (${expectedVersion}) 不一致`);
    }

    const existing = store.dslExtDb.getPackage(extId);
    if (existing && !allowDowngrade && cmpSemver(version, existing.version) < 0) {
      throw makeErr(
        'DOWNGRADE_REJECTED',
        `已安装更高版本 v${existing.version}，禁止降级安装 v${version}；如需回退请使用「回滚」功能或先卸载后再安装`
      );
    }

    const reconsentRequired = Boolean(existing && requiresReconsentOnUpgrade(existing.manifest, verified.manifest));
    persist(extId, version, buf);
    store.dslExtDb.upsertPackage({
      extension_id: extId,
      version,
      manifest: verified.manifest,
      package_sha256: verified.packageSha256,
      trust_level: verified.trustLevel,
      signing_key_id: verified.signingKeyId,
    });
    // Decision 6B: pause across local accounts when consentVersion/risk/impact escalated.
    if (reconsentRequired) {
      store.dslExtDb.disableAllOwnersForExtension(extId);
    }
    audit(ownerId, 'dsl_ext.install', `安装扩展 ${extId} v${version}`, {
      extension_id: extId,
      extension_version: version,
      package_sha256: verified.packageSha256,
      source,
      paused_for_reconsent: reconsentRequired,
    });
    const item = listForOwner(ownerId).find((x) => x.extension_id === extId);
    return { ...item, reconsent_required: reconsentRequired };
  }

  function listForOwner(ownerId, revokedListOverride = undefined) {
    const revokedList = revokedListOverride ?? (loadRegistryCache()?.verified?.registry?.revokedExtensions ?? []);
    return store.dslExtDb.listPackages().map((pkg) => {
      const state = store.dslExtDb.getUserState(ownerId, pkg.extension_id);
      const revocationReason = getRevocationReasonForPkg(pkg, revokedList);
      return {
        ...pkg,
        enabled: state.enabled,
        consented: Boolean(state.consented_version),
        consented_version: state.consented_version,
        version_changed: Boolean(state.consented_version && state.consented_version !== pkg.version),
        can_rollback: Boolean(pkg.previous_version && existsSync(pkgPath(pkg.extension_id, pkg.previous_version))),
        revoked: Boolean(revocationReason),
        revocation_reason: revocationReason,
      };
    });
  }

  function buildCatalog(ownerId, cacheOrFetched, meta) {
    const reg = cacheOrFetched?.registry ?? null;
    const revokedList = reg?.revokedExtensions ?? [];
    const installedList = listForOwner(ownerId, revokedList);
    const installedById = new Map(installedList.map((x) => [x.extension_id, x]));
    const remoteById = new Map((reg?.extensions ?? []).map((x) => [x.id, x]));
    const allIds = Array.from(new Set([...installedById.keys(), ...remoteById.keys()]));

    const items = [];
    for (const extId of allIds) {
      const local = installedById.get(extId) ?? null;
      const remote = remoteById.get(extId) ?? null;
      let status;
      let revocationReason = null;
      let incompatibilityReason = null;

      if (local) {
        if (local.revoked) {
          status = 'revoked';
          revocationReason = local.revocation_reason;
        } else {
          status = local.enabled ? 'installed_enabled' : 'installed_disabled';
        }
      } else if (remote) {
        const hit = findRevocationMatch(revokedList, {
          id: remote.id,
          version: remote.version,
          sha256: remote.sha256,
        });
        if (hit) {
          status = 'revoked';
          revocationReason = String(hit.reason?.zh || '该扩展已被官方吊销');
        } else {
          const compat = isEntryCompatible(remote);
          if (!compat.compatible) {
            status = 'incompatible';
            incompatibilityReason = compat.reason;
          } else {
            status = 'not_installed';
          }
        }
      } else {
        continue;
      }

      let updateStatus = 'none';
      let availableVersion = null;
      let releaseNotes = null;
      let registryHashMismatch = false;
      let reconsentOnUpdate = false;

      if (local && remote) {
        const cmp = cmpSemver(remote.version, local.version);
        if (cmp > 0) {
          const hit = findRevocationMatch(revokedList, {
            id: remote.id,
            version: remote.version,
            sha256: remote.sha256,
          });
          if (hit) {
            updateStatus = 'revoked';
          } else {
            const compat = isEntryCompatible(remote);
            if (!compat.compatible) {
              updateStatus = 'incompatible';
              availableVersion = remote.version;
              if (!incompatibilityReason) incompatibilityReason = compat.reason;
            } else {
              updateStatus = 'available';
              availableVersion = remote.version;
              releaseNotes = remote.releaseNotes ?? null;
              reconsentOnUpdate = requiresReconsentOnUpgrade(local.manifest, {
                consentVersion: remote.consentVersion ?? local.manifest?.consentVersion ?? 1,
                riskLevel: remote.riskLevel,
                clinicalDataImpact: remote.clinicalDataImpact,
              });
            }
          }
        } else if (cmp === 0 && String(remote.sha256 || '').toLowerCase() !== String(local.package_sha256 || '').toLowerCase()) {
          registryHashMismatch = true;
        }
      }

      items.push({
        extension_id: extId,
        origin: remote ? 'registry' : 'local_only',
        status,
        update_status: updateStatus,
        installed: local,
        remote,
        available_version: availableVersion,
        release_notes: releaseNotes,
        registry_hash_mismatch: registryHashMismatch,
        revocation_reason: revocationReason,
        incompatibility_reason: incompatibilityReason,
        reconsent_on_update: reconsentOnUpdate,
      });
    }

    const order = { revoked: 0, installed_enabled: 1, installed_disabled: 2, not_installed: 3, incompatible: 4 };
    items.sort((a, b) => (order[a.status] - order[b.status]) || a.extension_id.localeCompare(b.extension_id));

    return {
      items,
      ...meta,
      core_version: CORE_HOST_VERSION,
      ext_api_version: HOST_EXT_API_VERSION,
    };
  }

  return {
    listForOwner,
    async fetchRegistry(ownerId, { forceRefresh = false } = {}) {
      const cached = loadRegistryCache();
      if (!forceRefresh && cached && cached.ageMs < REGISTRY_LIMITS.cacheTtlMs) {
        return buildCatalog(ownerId, cached.verified, {
          source_url: cached.sourceUrl,
          source_name: cached.sourceName,
          fetched_at: cached.fetchedAt,
          from_cache: true,
          stale: cached.stale,
          verification_failed: false,
          error_code: null,
          error_message: null,
        });
      }

      const minMs = cached ? Date.parse(cached.verified.registry.generatedAt) : Number.NaN;
      const errors = [];
      let verificationFailed = false;
      let lastVerifyCode = null;

      for (const src of registrySources) {
        try {
          const regRes = await fetchBufferWithFallback([src.registryUrl], {
            timeoutMs: 10000,
            maxBytes: REGISTRY_LIMITS.maxRegistryBytes,
            fetchImpl,
          });
          const sigRes = await fetchBufferWithFallback([src.signatureUrl], {
            timeoutMs: 10000,
            maxBytes: REGISTRY_LIMITS.maxSignatureBytes,
            fetchImpl,
          });
          let sigObj;
          try {
            sigObj = JSON.parse(sigRes.buffer.toString('utf8'));
          } catch {
            verificationFailed = true;
            lastVerifyCode = 'INVALID_SIGNATURE';
            errors.push(`${src.name}: INVALID_SIGNATURE`);
            continue;
          }
          let verified;
          try {
            verified = verifySignedRegistryBuffer(regRes.buffer, sigObj, trustOptions);
          } catch (err) {
            verificationFailed = true;
            lastVerifyCode = err.code || 'INVALID_SIGNATURE';
            errors.push(`${src.name}: ${lastVerifyCode} (${err.message})`);
            continue;
          }
          if (Number.isFinite(minMs)) {
            const nextMs = Date.parse(verified.registry.generatedAt);
            if (!Number.isFinite(nextMs) || nextMs < minMs) {
              verificationFailed = true;
              lastVerifyCode = 'REGISTRY_ROLLBACK_REJECTED';
              errors.push(`${src.name}: REGISTRY_ROLLBACK_REJECTED`);
              continue;
            }
          }
          saveRegistryCache(regRes.buffer, sigObj, src.registryUrl, src.name);
          return buildCatalog(ownerId, verified, {
            source_url: src.registryUrl,
            source_name: src.name,
            fetched_at: new Date().toISOString(),
            from_cache: false,
            stale: false,
            verification_failed: false,
            error_code: null,
            error_message: null,
          });
        } catch (err) {
          errors.push(`${src.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      const errorCode = verificationFailed ? (lastVerifyCode || 'INVALID_SIGNATURE') : 'REGISTRY_OFFLINE';
      const errorMessage = verificationFailed
        ? `远端扩展目录签名校验失败（${errors.join('；')}）`
        : `无法连接扩展目录源（${errors.join('；')}）`;
      return buildCatalog(ownerId, cached?.verified ?? null, {
        source_url: cached?.sourceUrl ?? null,
        source_name: cached?.sourceName ?? null,
        fetched_at: cached?.fetchedAt ?? null,
        from_cache: Boolean(cached),
        stale: Boolean(cached?.stale),
        verification_failed: verificationFailed,
        error_code: errorCode,
        error_message: errorMessage,
      });
    },
    async installFromRegistry(ownerId, extId, { expectedVersion = null } = {}) {
      let cached = loadRegistryCache();
      if (!cached) {
        await this.fetchRegistry(ownerId, { forceRefresh: true });
        cached = loadRegistryCache();
      }
      if (!cached) {
        throw makeErr('REGISTRY_OFFLINE', '无法获取已验签扩展目录');
      }
      const reg = cached.verified.registry;
      const entry = (reg.extensions || []).find((e) => e && e.id === extId);
      if (!entry) {
        throw makeErr('NOT_IN_REGISTRY', '目录中不存在该扩展');
      }
      if (expectedVersion && entry.version !== expectedVersion) {
        throw makeErr('VERSION_CHANGED', `目录版本已变为 v${entry.version}，请刷新列表后重试`);
      }
      const hit = findRevocationMatch(reg.revokedExtensions, {
        id: entry.id,
        version: entry.version,
        sha256: entry.sha256,
      });
      if (hit) {
        throw makeErr('EXTENSION_REVOKED', String(hit.reason?.zh || '该扩展版本已被吊销，禁止安装'));
      }
      const compat = isEntryCompatible(entry);
      if (!compat.compatible) {
        throw makeErr('EXTENSION_INCOMPATIBLE', compat.reason || '扩展与当前核心版本不兼容');
      }
      const existing = store.dslExtDb.getPackage(extId);
      if (existing && cmpSemver(entry.version, existing.version) < 0) {
        throw makeErr('DOWNGRADE_REJECTED', `已安装更高版本 v${existing.version}，禁止降级安装 v${entry.version}`);
      }
      const orderedUrls = prioritizePackageUrls(entry.urls || []);
      const { buffer, sourceUrl } = await fetchBufferWithFallback(orderedUrls, {
        timeoutMs: 30000,
        maxBytes: PDSLX_LIMITS.maxArchiveBytes,
        fetchImpl,
      });
      return installVerified(ownerId, buffer, {
        expectedSha256: entry.sha256,
        expectedId: entry.id,
        expectedVersion: entry.version,
        source: `registry:${sourceUrl}`,
      });
    },
    importFromFile(ownerId, filePath) {
      const raw = readFileSync(String(filePath));
      if (raw.length > PDSLX_LIMITS.maxArchiveBytes) {
        throw makeErr('ARCHIVE_TOO_LARGE', '扩展包超过 2 MB 上限');
      }
      return installVerified(ownerId, raw, { source: 'offline_file' });
    },
    importFromBase64(ownerId, base64) {
      const raw = Buffer.from(String(base64 || ''), 'base64');
      return installVerified(ownerId, raw, { source: 'offline_base64' });
    },
    async installFromUrl(ownerId, url) {
      const target = String(url || '').trim();
      const { buffer, sourceUrl } = await fetchBufferWithFallback([target], {
        timeoutMs: 30000,
        maxBytes: PDSLX_LIMITS.maxArchiveBytes,
        fetchImpl,
      });
      return installVerified(ownerId, buffer, { source: sourceUrl });
    },
    enableForOwner(ownerId, extId, { consent_accepted, consent_text_sha256 }) {
      if (!consent_accepted) {
        throw makeErr('CONSENT_REQUIRED', '须勾选知情同意后方可开启扩展');
      }
      if (typeof consent_text_sha256 !== 'string' || !SHA256_HEX_RE.test(consent_text_sha256.toLowerCase())) {
        throw makeErr('INVALID_CONSENT', 'consent_text_sha256 格式不合法');
      }
      const pkg = store.dslExtDb.getPackage(extId);
      if (!pkg) throw makeErr('NOT_FOUND', '扩展不存在');
      const revocationReason = getRevocationReasonForPkg(pkg);
      if (revocationReason) {
        throw makeErr('EXTENSION_REVOKED', revocationReason);
      }
      store.dslExtDb.appendConsent({
        owner_id: ownerId,
        extension_id: pkg.extension_id,
        extension_version: pkg.version,
        package_sha256: pkg.package_sha256,
        consent_version: Number(pkg.manifest?.consentVersion || 1),
        consent_text_sha256,
      });
      store.dslExtDb.setUserEnabled(ownerId, pkg.extension_id, true, pkg.version);
      audit(ownerId, 'dsl_ext.enable', `开启扩展 ${pkg.extension_id} v${pkg.version}`, {
        extension_id: pkg.extension_id,
        extension_version: pkg.version,
        package_sha256: pkg.package_sha256,
      });
      return { ok: true, enabled: true, extension_id: pkg.extension_id, version: pkg.version };
    },
    disableForOwner(ownerId, extId) {
      store.dslExtDb.setUserEnabled(ownerId, extId, false);
      audit(ownerId, 'dsl_ext.disable', `停用扩展 ${extId}`, { extension_id: extId });
      return { ok: true, enabled: false, extension_id: extId };
    },
    rollback(extId, ownerId = 'local') {
      const pkg = store.dslExtDb.getPackage(extId);
      if (!pkg || !pkg.previous_version) {
        throw makeErr('NO_PREVIOUS_VERSION', '没有可回滚的上一版本');
      }
      const prevPath = pkgPath(extId, pkg.previous_version);
      if (!existsSync(prevPath)) {
        throw makeErr('NO_PREVIOUS_VERSION', '上一版本包文件不存在');
      }
      const verified = verifyPdslxBuffer(readFileSync(prevPath), trustOptions);
      store.dslExtDb.setPackageAfterRollback({
        extension_id: extId,
        version: verified.manifest.version,
        manifest: verified.manifest,
        package_sha256: verified.packageSha256,
        trust_level: verified.trustLevel,
        signing_key_id: verified.signingKeyId,
      });
      audit(ownerId, 'dsl_ext.rollback', `回滚扩展 ${extId} 至 v${verified.manifest.version}`, {
        extension_id: extId,
        to_version: verified.manifest.version,
        package_sha256: verified.packageSha256,
      });
      return { ok: true, extension_id: extId, version: verified.manifest.version };
    },
    uninstall(extId, ownerId = 'local') {
      if (!EXTENSION_ID_RE.test(String(extId))) {
        throw makeErr('INVALID_ID', '扩展 ID 不合法');
      }
      const existing = store.dslExtDb.getPackage(extId);
      rmSync(join(pkgRoot, String(extId)), { recursive: true, force: true });
      store.dslExtDb.deletePackage(extId);
      // Historical consent rows in `dsl_extension_consents` are intentionally kept (Decision 5A).
      audit(ownerId, 'dsl_ext.uninstall', `卸载扩展 ${extId}`, {
        extension_id: extId,
        extension_version: existing?.version ?? null,
        package_sha256: existing?.package_sha256 ?? null,
      });
      return { ok: true, extension_id: extId };
    },
    readPackageBase64(ownerId, extId) {
      const pkg = store.dslExtDb.getPackage(extId);
      if (!pkg) throw makeErr('NOT_FOUND', '扩展不存在');
      const state = store.dslExtDb.getUserState(ownerId, extId);
      if (!state.enabled) throw makeErr('EXTENSION_DISABLED', '当前账号未启用此扩展');
      const revocationReason = getRevocationReasonForPkg(pkg);
      if (revocationReason) throw makeErr('EXTENSION_REVOKED', revocationReason);
      const path = pkgPath(extId, pkg.version);
      if (!existsSync(path)) throw makeErr('NOT_FOUND', '扩展包文件不存在');
      return {
        extension_id: pkg.extension_id,
        version: pkg.version,
        package_sha256: pkg.package_sha256,
        trust_level: pkg.trust_level,
        base64: readFileSync(path).toString('base64'),
      };
    },
  };
}
