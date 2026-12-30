/**
 * `.pdslx` archive parser & fail-closed Ed25519 verifier.
 *
 * Security invariants enforced BEFORE any payload is trusted or instantiated:
 * - Archive size <= 2 MB; total uncompressed <= 8 MB; single file <= 4 MB;
 *   per-file & total compression ratio <= 20:1; entry count <= 20.
 * - Strict path sanitization: rejects `..`, leading `/`, `\`, null bytes,
 *   duplicates, and UNIX symlink mode bits.
 * - Zero unmanifested files: archive entries minus `manifest.json` &
 *   `signature.sig` must match `Object.keys(manifest.files)` 1:1.
 * - Ed25519 signature over raw `manifest.json` bytes with optional two-tier
 *   root -> subkey certificate chain validation and keyId revocation check.
 */
import { unzipSync, zipSync } from 'fflate';
import type { DslExtensionManifest } from '@kqstone/perio-chart/dsl';
import {
  base64ToBytes,
  decodeEd25519PublicKey,
  sha256Hex,
  utf8Decode,
  utf8Encode,
  verifyEd25519,
} from './crypto';
import {
  REVOKED_EXTENSION_KEY_IDS,
  TRUSTED_EXTENSION_PUBKEYS,
  TRUSTED_EXTENSION_ROOT_PUBKEYS,
  canonicalSubkeyCertMessage,
  type SubkeyCertificate,
  type TrustOptions,
} from './keys';
import { validateManifest } from './version';

export const PDSLX_MIME_TYPE = 'application/vnd.periochart.dsl-extension+zip';

export const PDSLX_LIMITS = {
  maxArchiveBytes: 2 * 1024 * 1024,
  maxTotalUncompressedBytes: 8 * 1024 * 1024,
  maxSingleFileBytes: 4 * 1024 * 1024,
  maxCompressionRatio: 20,
  maxEntries: 20,
} as const;

export interface PdslxSignatureFile {
  readonly keyId: string;
  readonly algorithm: 'Ed25519';
  readonly signatureBase64: string;
  readonly signedAt: string;
  /** Optional two-tier certificate signed by an offline master root key. */
  readonly keyCert?: SubkeyCertificate;
}

export interface VerifiedPdslxPackage {
  readonly manifest: DslExtensionManifest;
  readonly signature: PdslxSignatureFile;
  readonly packageSha256: string;
  readonly trustLevel: 'official' | 'custom';
  readonly keyId: string;
  readonly files: Readonly<Record<string, Uint8Array>>;
}

export class PdslxVerificationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PdslxVerificationError';
    this.code = code;
  }
}

export function assertSafeArchivePath(entryPath: string): string {
  if (!entryPath || entryPath.length > 200) {
    throw new PdslxVerificationError('INVALID_PATH', `Illegal archive path length: "${entryPath}"`);
  }
  if (entryPath.includes('\0') || entryPath.includes('\\') || entryPath.startsWith('/')) {
    throw new PdslxVerificationError('PATH_TRAVERSAL', `Unsafe archive path rejected: "${entryPath}"`);
  }
  const segments = entryPath.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new PdslxVerificationError('PATH_TRAVERSAL', `Path traversal rejected: "${entryPath}"`);
    }
  }
  return entryPath;
}

interface CentralDirEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  externalAttr: number;
}

/**
 * Inspect ZIP Central Directory BEFORE inflating any bytes so ZIP bombs,
 * symlinks, duplicate entries, and path traversals are rejected in O(entries).
 */
function inspectZipCentralDirectory(archive: Uint8Array): CentralDirEntry[] {
  if (archive.byteLength < 22) {
    throw new PdslxVerificationError('INVALID_ZIP', 'Archive too small to be a valid ZIP/.pdslx file');
  }
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from tail.
  let eocdOffset = -1;
  const searchStart = Math.max(0, archive.byteLength - 65557);
  for (let i = archive.byteLength - 22; i >= searchStart; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new PdslxVerificationError('INVALID_ZIP', 'Missing ZIP EOCD signature');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (totalEntries > PDSLX_LIMITS.maxEntries) {
    throw new PdslxVerificationError(
      'ZIP_LIMIT_EXCEEDED',
      `Archive contains ${totalEntries} entries (limit ${PDSLX_LIMITS.maxEntries})`,
    );
  }
  if (cdOffset + cdSize > archive.byteLength) {
    throw new PdslxVerificationError('INVALID_ZIP', 'Corrupted ZIP central directory bounds');
  }

  const entries: CentralDirEntry[] = [];
  const seen = new Set<string>();
  let totalUncompressed = 0;
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > archive.byteLength || view.getUint32(pos, true) !== 0x02014b50) {
      throw new PdslxVerificationError('INVALID_ZIP', 'Corrupted ZIP central directory header');
    }
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const externalAttr = view.getUint32(pos + 38, true);
    if (pos + 46 + nameLen > archive.byteLength) {
      throw new PdslxVerificationError('INVALID_ZIP', 'Truncated ZIP entry filename');
    }
    const rawName = utf8Decode(archive.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    // Skip pure directory markers after basic traversal check.
    if (rawName.endsWith('/')) {
      assertSafeArchivePath(rawName.slice(0, -1));
      continue;
    }

    assertSafeArchivePath(rawName);
    if (seen.has(rawName)) {
      throw new PdslxVerificationError('DUPLICATE_ENTRY', `Duplicate archive entry: "${rawName}"`);
    }
    seen.add(rawName);

    // Reject UNIX symlinks (file type 0120000 in upper 16 bits of external attributes).
    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new PdslxVerificationError('SYMLINK_FORBIDDEN', `Symlink entry rejected: "${rawName}"`);
    }

    if (uncompressedSize > PDSLX_LIMITS.maxSingleFileBytes) {
      throw new PdslxVerificationError(
        'ZIP_BOMB',
        `Entry "${rawName}" declared size ${uncompressedSize} exceeds ${PDSLX_LIMITS.maxSingleFileBytes} bytes`,
      );
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > PDSLX_LIMITS.maxCompressionRatio) {
      throw new PdslxVerificationError(
        'ZIP_BOMB',
        `Entry "${rawName}" compression ratio exceeds ${PDSLX_LIMITS.maxCompressionRatio}:1`,
      );
    }
    if (compressedSize === 0 && uncompressedSize > 0) {
      throw new PdslxVerificationError('ZIP_BOMB', `Entry "${rawName}" has suspicious 0-byte compressed size`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > PDSLX_LIMITS.maxTotalUncompressedBytes) {
      throw new PdslxVerificationError(
        'ZIP_BOMB',
        `Total declared uncompressed size exceeds ${PDSLX_LIMITS.maxTotalUncompressedBytes} bytes`,
      );
    }

    entries.push({ name: rawName, compressedSize, uncompressedSize, externalAttr });
  }

  return entries;
}

export function resolveTrustedSigningKey(
  sig: PdslxSignatureFile,
  trust: TrustOptions = {},
): { publicKey: Uint8Array; trustLevel: 'official' | 'custom' } {
  const revoked = trust.revokedKeyIds ?? REVOKED_EXTENSION_KEY_IDS;
  if (revoked.has(sig.keyId)) {
    throw new PdslxVerificationError('KEY_REVOKED', `Signing key "${sig.keyId}" has been revoked`);
  }

  const officialRoots = { ...TRUSTED_EXTENSION_ROOT_PUBKEYS, ...(trust.trustedRootPubkeys ?? {}) };
  const officialKeys = { ...TRUSTED_EXTENSION_PUBKEYS, ...(trust.trustedPubkeys ?? {}) };
  const customKeys = trust.extraTrustedPubkeys ?? {};
  const now = trust.now ?? new Date();

  // Case 1: two-tier subkey certificate signed by a trusted master root key.
  if (sig.keyCert) {
    const cert = sig.keyCert;
    if (cert.schemaVersion !== 1 || cert.algorithm !== 'Ed25519') {
      throw new PdslxVerificationError('INVALID_CERT', 'Unsupported subkey certificate format');
    }
    if (cert.keyId !== sig.keyId) {
      throw new PdslxVerificationError('INVALID_CERT', 'Subkey certificate keyId mismatch');
    }
    if (revoked.has(cert.rootKeyId) || revoked.has(cert.keyId)) {
      throw new PdslxVerificationError('KEY_REVOKED', 'Certificate key or root key has been revoked');
    }
    const notBefore = Date.parse(cert.notBefore);
    const notAfter = Date.parse(cert.notAfter);
    if (!Number.isFinite(notBefore) || !Number.isFinite(notAfter)) {
      throw new PdslxVerificationError('INVALID_CERT', 'Invalid certificate validity timestamps');
    }
    if (now.getTime() < notBefore || now.getTime() > notAfter) {
      throw new PdslxVerificationError('CERT_EXPIRED', `Subkey certificate "${cert.keyId}" is expired or not yet valid`);
    }
    const rootEncoded = officialRoots[cert.rootKeyId];
    if (!rootEncoded) {
      throw new PdslxVerificationError('UNTRUSTED_KEY', `Unknown master root keyId "${cert.rootKeyId}"`);
    }
    const rootPub = decodeEd25519PublicKey(rootEncoded);
    const certMsg = utf8Encode(canonicalSubkeyCertMessage({
      schemaVersion: cert.schemaVersion,
      keyId: cert.keyId,
      rootKeyId: cert.rootKeyId,
      algorithm: cert.algorithm,
      publicKey: cert.publicKey,
      notBefore: cert.notBefore,
      notAfter: cert.notAfter,
    }));
    const certSig = base64ToBytes(cert.rootSignatureBase64);
    if (!verifyEd25519(certMsg, certSig, rootPub)) {
      throw new PdslxVerificationError('INVALID_SIGNATURE', 'Subkey certificate root signature verification failed');
    }
    return { publicKey: decodeEd25519PublicKey(cert.publicKey), trustLevel: 'official' };
  }

  // Case 2: direct trusted official subkey or self-hosted custom key.
  if (Object.prototype.hasOwnProperty.call(officialKeys, sig.keyId)) {
    return { publicKey: decodeEd25519PublicKey(officialKeys[sig.keyId]), trustLevel: 'official' };
  }
  if (Object.prototype.hasOwnProperty.call(customKeys, sig.keyId)) {
    return { publicKey: decodeEd25519PublicKey(customKeys[sig.keyId]), trustLevel: 'custom' };
  }
  throw new PdslxVerificationError('UNTRUSTED_KEY', `Unknown or untrusted signing keyId "${sig.keyId}"`);
}

export function verifySignatureEnvelope(
  messageBytes: Uint8Array,
  sigRaw: unknown,
  trust: TrustOptions = {},
): { signature: PdslxSignatureFile; trustLevel: 'official' | 'custom' } {
  if (!sigRaw || typeof sigRaw !== 'object' || Array.isArray(sigRaw)) {
    throw new PdslxVerificationError('INVALID_SIGNATURE', 'signature.sig must be a JSON object');
  }
  const s = sigRaw as PdslxSignatureFile;
  if (s.algorithm !== 'Ed25519' || typeof s.keyId !== 'string' || !s.keyId.trim()) {
    throw new PdslxVerificationError('INVALID_SIGNATURE', 'Invalid signature algorithm or keyId');
  }
  if (typeof s.signatureBase64 !== 'string' || !s.signatureBase64.trim()) {
    throw new PdslxVerificationError('INVALID_SIGNATURE', 'Missing signatureBase64');
  }
  const { publicKey, trustLevel } = resolveTrustedSigningKey(s, trust);
  let sigBytes: Uint8Array;
  try {
    sigBytes = base64ToBytes(s.signatureBase64);
  } catch {
    throw new PdslxVerificationError('INVALID_SIGNATURE', 'signatureBase64 is not valid base64');
  }
  if (!verifyEd25519(messageBytes, sigBytes, publicKey)) {
    throw new PdslxVerificationError('INVALID_SIGNATURE', 'Ed25519 signature verification failed (package may be tampered)');
  }
  return { signature: s, trustLevel };
}

/**
 * Fully verify and unpack a `.pdslx` archive. Throws `PdslxVerificationError`
 * on ANY integrity, zip-bomb, path, signature, revocation, or version failure.
 */
export function verifyPdslxPackage(
  archiveBytes: Uint8Array,
  options: TrustOptions & { coreVersion?: string; extApiVersion?: number } = {},
): VerifiedPdslxPackage {
  if (archiveBytes.byteLength > PDSLX_LIMITS.maxArchiveBytes) {
    throw new PdslxVerificationError(
      'ARCHIVE_TOO_LARGE',
      `Package size ${archiveBytes.byteLength} exceeds ${PDSLX_LIMITS.maxArchiveBytes} bytes limit`,
    );
  }

  const packageSha256 = sha256Hex(archiveBytes);
  const cdEntries = inspectZipCentralDirectory(archiveBytes);
  const cdMap = new Map(cdEntries.map((e) => [e.name, e]));

  let totalActualBytes = 0;
  let filesMap: Record<string, Uint8Array>;
  try {
    filesMap = unzipSync(archiveBytes, {
      filter(file) {
        if (file.name.endsWith('/')) return false;
        const meta = cdMap.get(file.name);
        if (!meta) return false;
        if (file.originalSize > PDSLX_LIMITS.maxSingleFileBytes) {
          throw new PdslxVerificationError('ZIP_BOMB', `Inflated entry "${file.name}" exceeds single file limit`);
        }
        if (file.size > 0 && file.originalSize / file.size > PDSLX_LIMITS.maxCompressionRatio) {
          throw new PdslxVerificationError('ZIP_BOMB', `Inflated entry "${file.name}" exceeds compression ratio limit`);
        }
        totalActualBytes += file.originalSize;
        if (totalActualBytes > PDSLX_LIMITS.maxTotalUncompressedBytes) {
          throw new PdslxVerificationError('ZIP_BOMB', 'Total inflated size exceeds 8 MB limit');
        }
        return true;
      },
    });
  } catch (err) {
    if (err instanceof PdslxVerificationError) throw err;
    throw new PdslxVerificationError('INVALID_ZIP', `Failed to extract archive: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Re-check actual inflated sizes against spoofed central-directory headers.
  let actualSum = 0;
  const archiveNames = Object.keys(filesMap);
  if (archiveNames.length !== cdEntries.length) {
    throw new PdslxVerificationError('INVALID_ZIP', 'Archive entries mismatch central directory');
  }
  for (const [name, bytes] of Object.entries(filesMap)) {
    assertSafeArchivePath(name);
    if (bytes.byteLength > PDSLX_LIMITS.maxSingleFileBytes) {
      throw new PdslxVerificationError('ZIP_BOMB', `Actual size of "${name}" exceeds 4 MB limit`);
    }
    const declared = cdMap.get(name);
    if (declared && declared.compressedSize > 0 && bytes.byteLength / declared.compressedSize > PDSLX_LIMITS.maxCompressionRatio) {
      throw new PdslxVerificationError('ZIP_BOMB', `Actual compression ratio of "${name}" exceeds 20:1`);
    }
    actualSum += bytes.byteLength;
    if (actualSum > PDSLX_LIMITS.maxTotalUncompressedBytes) {
      throw new PdslxVerificationError('ZIP_BOMB', 'Actual uncompressed total exceeds 8 MB limit');
    }
  }

  const manifestBytes = filesMap['manifest.json'];
  const sigBytes = filesMap['signature.sig'];
  if (!manifestBytes || !sigBytes) {
    throw new PdslxVerificationError('MISSING_REQUIRED_FILE', 'Archive must contain manifest.json and signature.sig');
  }

  // 1. Parse and verify signature over exact raw bytes of manifest.json
  let sigObj: unknown;
  try {
    sigObj = JSON.parse(utf8Decode(sigBytes));
  } catch {
    throw new PdslxVerificationError('INVALID_SIGNATURE', 'signature.sig is not valid UTF-8 JSON');
  }
  const { signature, trustLevel } = verifySignatureEnvelope(manifestBytes, sigObj, options);

  // 2. Parse & validate manifest.json (schema, extApiVersion, coreVersionRange, capabilities)
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(utf8Decode(manifestBytes));
  } catch {
    throw new PdslxVerificationError('INVALID_MANIFEST', 'manifest.json is not valid UTF-8 JSON');
  }
  let manifest: DslExtensionManifest;
  try {
    manifest = validateManifest(rawManifest, {
      coreVersion: options.coreVersion,
      extApiVersion: options.extApiVersion,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const code = msg.includes(':') ? msg.slice(0, msg.indexOf(':')) : 'INVALID_MANIFEST';
    throw new PdslxVerificationError(code, msg);
  }

  // 3. Enforce 1:1 file list (no missing files, no unmanifested extra files)
  const expectedFiles = Object.keys(manifest.files).sort();
  for (const rel of expectedFiles) {
    assertSafeArchivePath(rel);
    if (rel === 'manifest.json' || rel === 'signature.sig') {
      throw new PdslxVerificationError(
        'INVALID_MANIFEST',
        `manifest.files must not list metadata file "${rel}"`,
      );
    }
  }
  const actualPayloadFiles = archiveNames
    .filter((name) => name !== 'manifest.json' && name !== 'signature.sig')
    .sort();

  const expectedSet = new Set(expectedFiles);
  for (const extra of actualPayloadFiles) {
    if (!expectedSet.has(extra)) {
      throw new PdslxVerificationError('UNMANIFESTED_FILE', `Unregistered extra file in archive: "${extra}"`);
    }
  }
  for (const req of expectedFiles) {
    const fileData = filesMap[req];
    if (!fileData) {
      throw new PdslxVerificationError('MISSING_REQUIRED_FILE', `Manifest file missing from archive: "${req}"`);
    }
    const actualHash = sha256Hex(fileData);
    if (actualHash !== manifest.files[req]) {
      throw new PdslxVerificationError(
        'HASH_MISMATCH',
        `SHA-256 mismatch for "${req}" (expected ${manifest.files[req]}, got ${actualHash})`,
      );
    }
  }

  if (!filesMap['LICENSE']) {
    throw new PdslxVerificationError('MISSING_REQUIRED_FILE', 'Archive must include LICENSE file');
  }
  if (manifest.runtime === 'wasm-v1' && !filesMap['payload/module.wasm']) {
    throw new PdslxVerificationError('MISSING_REQUIRED_FILE', 'wasm-v1 package must include payload/module.wasm');
  }
  if (manifest.runtime === 'declarative-v1' && !filesMap['payload/rules.json']) {
    throw new PdslxVerificationError('MISSING_REQUIRED_FILE', 'declarative-v1 package must include payload/rules.json');
  }

  return {
    manifest,
    signature,
    packageSha256,
    trustLevel,
    keyId: signature.keyId,
    files: filesMap,
  };
}

/** Utility helper to construct a `.pdslx` ZIP archive from verified files map. */
export function buildPdslxArchive(entries: Readonly<Record<string, Uint8Array>>): Uint8Array {
  const safe: Record<string, Uint8Array> = {};
  for (const [path, data] of Object.entries(entries)) {
    assertSafeArchivePath(path);
    safe[path] = data;
  }
  return zipSync(safe, { level: 6 });
}
