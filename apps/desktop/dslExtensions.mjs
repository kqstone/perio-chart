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
 *   certificate validity, and compatibility checks run BEFORE saving to disk.
 * - Enable/consent state is strictly isolated per `local_user.id`.
 */
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

// TODO: inject production Ed25519 master root public key before release.
export const TRUSTED_EXTENSION_ROOT_PUBKEYS = Object.freeze({});

// TODO: inject production Ed25519 release subkey public keys before release.
export const TRUSTED_EXTENSION_PUBKEYS = Object.freeze({});

// Revoked root or subkey IDs.
export const REVOKED_EXTENSION_KEY_IDS = new Set([]);

export const PDSLX_LIMITS = Object.freeze({
  maxArchiveBytes: 2 * 1024 * 1024,
  maxTotalUncompressedBytes: 8 * 1024 * 1024,
  maxSingleFileBytes: 4 * 1024 * 1024,
  maxCompressionRatio: 20,
  maxEntries: 20,
});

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

function canonicalCertMessage(cert) {
  return Buffer.from(
    [
      'PERIO-DSL-EXT-CERT-V1',
      `keyId=${cert.keyId}`,
      `rootKeyId=${cert.rootKeyId}`,
      `algorithm=${cert.algorithm}`,
      `publicKey=${cert.publicKey}`,
      `notBefore=${cert.notBefore}`,
      `notAfter=${cert.notAfter}`,
    ].join('\n'),
    'utf8'
  );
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
    trustedRootPubkeys = {},
    extraTrustedPubkeys = {},
    revokedKeyIds = REVOKED_EXTENSION_KEY_IDS,
    now = new Date(),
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
  if (!sig || typeof sig !== 'object' || sig.algorithm !== 'Ed25519' || typeof sig.keyId !== 'string') {
    throw makeErr('INVALID_SIGNATURE', 'Invalid signature envelope');
  }
  if (revokedKeyIds.has(sig.keyId)) {
    throw makeErr('KEY_REVOKED', `Signing key "${sig.keyId}" has been revoked`);
  }

  const allRoots = { ...TRUSTED_EXTENSION_ROOT_PUBKEYS, ...trustedRootPubkeys };
  const allOfficial = { ...TRUSTED_EXTENSION_PUBKEYS, ...trustedPubkeys };
  let pubKey;
  let trustLevel = 'official';
  if (sig.keyCert) {
    const cert = sig.keyCert;
    if (cert.schemaVersion !== 1 || cert.algorithm !== 'Ed25519' || cert.keyId !== sig.keyId) {
      throw makeErr('INVALID_CERT', 'Invalid subkey certificate');
    }
    if (revokedKeyIds.has(cert.rootKeyId)) {
      throw makeErr('KEY_REVOKED', 'Certificate root key has been revoked');
    }
    const nb = Date.parse(cert.notBefore);
    const na = Date.parse(cert.notAfter);
    if (!Number.isFinite(nb) || !Number.isFinite(na) || now.getTime() < nb || now.getTime() > na) {
      throw makeErr('CERT_EXPIRED', 'Subkey certificate expired or not yet valid');
    }
    const rootEncoded = allRoots[cert.rootKeyId];
    if (!rootEncoded) {
      throw makeErr('UNTRUSTED_KEY', `Unknown master root keyId "${cert.rootKeyId}"`);
    }
    const rootPub = decodePublicKey(rootEncoded);
    const certSig = Buffer.from(String(cert.rootSignatureBase64 || ''), 'base64');
    if (!edVerify(null, canonicalCertMessage(cert), rootPub, certSig)) {
      throw makeErr('INVALID_SIGNATURE', 'Subkey certificate root signature verification failed');
    }
    pubKey = decodePublicKey(cert.publicKey);
    trustLevel = 'official';
  } else if (Object.prototype.hasOwnProperty.call(allOfficial, sig.keyId)) {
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

/** Create Desktop main-process DSL extension manager backed by SQLite + local disk. */
export function createDesktopDslExtensionManager(store, { trustOptions = {}, fetchImpl = globalThis.fetch } = {}) {
  const pkgRoot = join(store.dataDir, 'dsl-extensions', 'packages');

  const pkgPath = (extId, version) => join(pkgRoot, extId, `${version}.pdslx`);

  function persist(extId, version, buf) {
    const dest = pkgPath(extId, version);
    mkdirSync(join(pkgRoot, extId), { recursive: true });
    writeFileSync(dest, buf);
    return dest;
  }

  function installVerified(ownerId, buf) {
    const verified = verifyPdslxBuffer(buf, trustOptions);
    const extId = verified.manifest.id;
    const version = verified.manifest.version;
    persist(extId, version, buf);
    store.dslExtDb.upsertPackage({
      extension_id: extId,
      version,
      manifest: verified.manifest,
      package_sha256: verified.packageSha256,
      trust_level: verified.trustLevel,
      signing_key_id: verified.signingKeyId,
    });
    return listForOwner(ownerId).find((item) => item.extension_id === extId);
  }

  function listForOwner(ownerId) {
    return store.dslExtDb.listPackages().map((pkg) => {
      const state = store.dslExtDb.getUserState(ownerId, pkg.extension_id);
      return {
        ...pkg,
        enabled: state.enabled,
        consented: Boolean(state.consented_version),
        consented_version: state.consented_version,
        version_changed: Boolean(state.consented_version && state.consented_version !== pkg.version),
        can_rollback: Boolean(pkg.previous_version && existsSync(pkgPath(pkg.extension_id, pkg.previous_version))),
      };
    });
  }

  return {
    listForOwner,
    importFromFile(ownerId, filePath) {
      const raw = readFileSync(String(filePath));
      if (raw.length > PDSLX_LIMITS.maxArchiveBytes) {
        throw makeErr('ARCHIVE_TOO_LARGE', '扩展包超过 2 MB 上限');
      }
      return installVerified(ownerId, raw);
    },
    importFromBase64(ownerId, base64) {
      const raw = Buffer.from(String(base64 || ''), 'base64');
      return installVerified(ownerId, raw);
    },
    async installFromUrl(ownerId, url) {
      const target = String(url || '').trim();
      if (!target.startsWith('https://') && !target.startsWith('http://')) {
        throw makeErr('INVALID_URL', '下载地址必须为 http:// 或 https://');
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      try {
        const res = await fetchImpl(target, { signal: controller.signal });
        if (!res.ok) {
          throw makeErr('DOWNLOAD_FAILED', `下载失败（HTTP ${res.status}）`);
        }
        const cl = res.headers?.get?.('content-length');
        if (cl && Number(cl) > PDSLX_LIMITS.maxArchiveBytes) {
          throw makeErr('ARCHIVE_TOO_LARGE', '远程扩展包超过 2 MB 上限');
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > PDSLX_LIMITS.maxArchiveBytes) {
          throw makeErr('ARCHIVE_TOO_LARGE', '扩展包超过 2 MB 上限');
        }
        return installVerified(ownerId, buf);
      } finally {
        clearTimeout(timer);
      }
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
      store.dslExtDb.appendConsent({
        owner_id: ownerId,
        extension_id: pkg.extension_id,
        extension_version: pkg.version,
        package_sha256: pkg.package_sha256,
        consent_version: Number(pkg.manifest?.consentVersion || 1),
        consent_text_sha256,
      });
      store.dslExtDb.setUserEnabled(ownerId, pkg.extension_id, true, pkg.version);
      return { ok: true, enabled: true, extension_id: pkg.extension_id, version: pkg.version };
    },
    disableForOwner(ownerId, extId) {
      store.dslExtDb.setUserEnabled(ownerId, extId, false);
      return { ok: true, enabled: false, extension_id: extId };
    },
    rollback(extId) {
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
      return { ok: true, extension_id: extId, version: verified.manifest.version };
    },
    uninstall(extId) {
      if (!EXTENSION_ID_RE.test(String(extId))) {
        throw makeErr('INVALID_ID', '扩展 ID 不合法');
      }
      rmSync(join(pkgRoot, String(extId)), { recursive: true, force: true });
      store.dslExtDb.deletePackage(extId);
      return { ok: true, extension_id: extId };
    },
    readPackageBase64(ownerId, extId) {
      const pkg = store.dslExtDb.getPackage(extId);
      if (!pkg) throw makeErr('NOT_FOUND', '扩展不存在');
      const state = store.dslExtDb.getUserState(ownerId, extId);
      if (!state.enabled) throw makeErr('EXTENSION_DISABLED', '当前账号未启用此扩展');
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
