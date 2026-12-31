export {
  REVOKED_EXTENSION_KEY_IDS,
  TRUSTED_EXTENSION_PUBKEYS,
  type TrustOptions,
} from './keys';

export {
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  decodeEd25519PublicKey,
  generateEd25519Keypair,
  hexToBytes,
  sha256Bytes,
  sha256Hex,
  signEd25519,
  utf8Decode,
  utf8Encode,
  verifyEd25519,
} from './crypto';

export {
  CORE_HOST_VERSION,
  EXTENSION_ID_RE,
  SEMVER_RE,
  compareSemver,
  parseSemver,
  satisfiesSemverRange,
  validateManifest,
  type ParsedSemver,
} from './version';

export {
  PDSLX_LIMITS,
  PDSLX_MIME_TYPE,
  PdslxVerificationError,
  assertSafeArchivePath,
  buildPdslxArchive,
  resolveTrustedSigningKey,
  verifyPdslxPackage,
  verifySignatureEnvelope,
  type PdslxSignatureFile,
  type VerifiedPdslxPackage,
} from './pdslx';

export {
  WASM_DEFAULT_TIMEOUT_MS,
  WASM_MAX_CALLS_PER_RUN,
  WASM_MAX_MEMORY_PAGES,
  WASM_MAX_OUTPUT_BYTES,
  WASM_PAGE_BYTES,
  WasmExtOp,
  callWasmJsonAbi,
  compileZeroCapabilityWasm,
  inspectWasmMemoryLimits,
  instantiateWasmAbi,
  createWasmDslExtension,
  type WasmAbiExports,
  type WasmMemoryLimits,
} from './wasmSandbox';

export {
  createDeclarativeDslExtension,
  loadVerifiedExtension,
  type DeclarativePostRule,
  type DeclarativeRulesFile,
  type DeclarativeStatementRule,
} from './declarativeRuntime';

export {
  REGISTRY_LIMITS,
  RegistryFetchError,
  deriveSignatureUrl,
  fetchSignedRegistryWithFallback,
  fetchWithFallback,
  prioritizePackageUrls,
  verifySignedRegistry,
  type ExtensionRegistry,
  type ExtensionRegistryEntry,
  type FetchFallbackOptions,
  type FetchedSignedRegistry,
  type RegistrySource,
  type RevokedExtensionRecord,
  type VerifiedRegistry,
} from './registry';

export {
  DEFAULT_REGISTRY_SOURCES,
  buildExtensionCatalog,
  findRevocationMatch,
  isEntryCompatible,
  requiresReconsentOnUpgrade,
  type ExtensionCatalogItem,
  type ExtensionCatalogStatus,
  type ExtensionUpdateStatus,
  type InstalledExtensionSnapshot,
} from './catalog';

export {
  buildExtensionConsentCopy,
  computeConsentTextSha256,
  type ExtensionConsentCopy,
} from './consent';

import type { DslExtension } from '@kqstone/perio-chart/dsl';
import { createDeclarativeDslExtension } from './declarativeRuntime';
import { verifyPdslxPackage, type VerifiedPdslxPackage } from './pdslx';
import type { TrustOptions } from './keys';
import { createWasmDslExtension } from './wasmSandbox';

/** Instantiate a verified `.pdslx` package according to its manifest runtime. */
export function instantiateVerifiedPdslx(pkg: VerifiedPdslxPackage): DslExtension {
  if (pkg.manifest.runtime === 'declarative-v1') {
    return createDeclarativeDslExtension(pkg);
  }
  return createWasmDslExtension(pkg);
}

/** Convenience helper: verify `.pdslx` archive bytes then instantiate. */
export function verifyAndLoadPdslx(
  archiveBytes: Uint8Array,
  options: TrustOptions & { coreVersion?: string; extApiVersion?: number } = {},
): { verified: VerifiedPdslxPackage; extension: DslExtension } {
  const verified = verifyPdslxPackage(archiveBytes, options);
  const extension = instantiateVerifiedPdslx(verified);
  return { verified, extension };
}
