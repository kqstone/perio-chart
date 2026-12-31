/**
 * Mobile DSL extension storage, signed registry cache, and loader (`.pdslx`).
 *
 * Uses pure-JS Ed25519 verification (`@kqstone/dsl-ext-runtime`) so package
 * and registry verification works offline and over plain intranet HTTP.
 *
 * Decisions:
 * - 2B: Default source order is domestic NAS mirror first, GitHub Release fallback.
 * - 3A: Auto-load registry when opening the extension UI (5-min TTL cache + manual refresh).
 * - 4A: Notify updates only; manual click to download/update.
 * - 5A/5B: Uninstall keeps `MOBILE_EXT_CONSENTS_KEY`; no `extension_tags`/badges/print footers.
 * - 6B: Regular updates keep enablement and show version-change notice;
 *       consentVersion bump or riskLevel/clinicalDataImpact escalation pauses & requires re-consent.
 * - 7A: Storage remains `localStorage` with friendly `QuotaExceededError` handling.
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { DslExtension, DslExtensionManifest } from '@kqstone/perio-chart/dsl';
import {
  DEFAULT_REGISTRY_SOURCES,
  REGISTRY_LIMITS,
  REVOKED_EXTENSION_KEY_IDS,
  RegistryFetchError,
  base64ToBytes,
  bytesToBase64,
  compareSemver,
  fetchSignedRegistryWithFallback,
  fetchWithFallback,
  findRevocationMatch,
  isEntryCompatible,
  prioritizePackageUrls,
  requiresReconsentOnUpgrade,
  sha256Hex,
  verifyAndLoadPdslx,
  verifyPdslxPackage,
  verifySignedRegistry,
  type ExtensionRegistry,
  type ExtensionRegistryEntry,
  type PdslxSignatureFile,
  type RegistrySource,
  type TrustOptions,
  type VerifiedRegistry,
} from '@kqstone/dsl-ext-runtime';

export const MOBILE_EXT_PACKAGES_KEY = 'perio_mobile_dsl_ext_packages_v1';
export const MOBILE_EXT_CONSENTS_KEY = 'perio_mobile_dsl_ext_consents_v1';
export const MOBILE_EXT_REGISTRY_CACHE_KEY = 'perio_mobile_dsl_ext_registry_cache_v1';

export interface MobileInstalledExtensionRecord {
  id: string;
  version: string;
  manifest: DslExtensionManifest;
  packageSha256: string;
  trustLevel: 'official' | 'custom';
  signingKeyId?: string;
  archiveBase64: string;
  enabled: boolean;
  consentedVersion: string | null;
  reconsentRequired?: boolean;
  installedAt: string;
}

export interface MobileConsentLogEntry {
  extensionId: string;
  extensionVersion: string;
  packageSha256: string;
  consentVersion: number;
  consentTextSha256: string;
  acceptedAt: string;
}

interface MobileRegistryCacheEnvelope {
  registryBase64: string;
  signature: PdslxSignatureFile;
  fetchedAt: string;
  sourceUrl: string;
  sourceName: string;
}

export interface CachedMobileRegistry {
  verified: VerifiedRegistry;
  fetchedAt: string;
  sourceUrl: string;
  sourceName: string;
  ageMs: number;
  stale: boolean;
}

export interface MobileRegistryFetchResult {
  registry: ExtensionRegistry | null;
  sourceUrl: string | null;
  sourceName: string | null;
  fetchedAt: string | null;
  fromCache: boolean;
  stale: boolean;
  verificationFailed: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

function writeJson(key: string, value: unknown): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new Error('QUOTA_EXCEEDED: 本地存储空间不足，请先卸载不需要的扩展包或清理空间后重试', { cause: err });
    }
    throw err;
  }
}

export function listMobileExtensions(): MobileInstalledExtensionRecord[] {
  const list = readJson<MobileInstalledExtensionRecord[]>(MOBILE_EXT_PACKAGES_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function listMobileConsents(): MobileConsentLogEntry[] {
  const list = readJson<MobileConsentLogEntry[]>(MOBILE_EXT_CONSENTS_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function loadCachedMobileRegistry(
  trustOptions: TrustOptions = {},
): CachedMobileRegistry | null {
  const raw = readJson<MobileRegistryCacheEnvelope | null>(MOBILE_EXT_REGISTRY_CACHE_KEY, null);
  if (!raw || !raw.registryBase64 || !raw.signature) return null;
  try {
    const regBytes = base64ToBytes(raw.registryBase64);
    const verified = verifySignedRegistry(regBytes, raw.signature, trustOptions);
    const fetchedAt = String(raw.fetchedAt || '');
    const fetchedMs = Date.parse(fetchedAt);
    const ageMs = Number.isFinite(fetchedMs)
      ? Math.max(0, Date.now() - fetchedMs)
      : REGISTRY_LIMITS.staleWarningMs + 1;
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

/**
 * Native download bypassing WebView CORS: GitHub Release assets redirect
 * to a CDN without CORS headers, so plain fetch fails inside the APK
 * while the same URL works in a browser. CapacitorHttp goes through the
 * native stack (no CORS) and returns arraybuffer payloads as base64.
 */
async function nativeFetch(url: string): Promise<Response> {
  const res = await CapacitorHttp.get({ url, responseType: 'arraybuffer' });
  const bytes =
    typeof res.data === 'string'
      ? base64ToBytes(res.data)
      : new Uint8Array(res.data as ArrayBuffer);
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    headers: { get: () => null },
    body: null,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as Response;
}

function defaultFetchImpl(fetchImpl?: typeof fetch): typeof fetch | undefined {
  if (fetchImpl) return fetchImpl;
  return Capacitor.isNativePlatform() ? (nativeFetch as typeof fetch) : undefined;
}

export async function fetchMobileExtensionRegistry(
  options: {
    forceRefresh?: boolean;
    sources?: readonly RegistrySource[];
    trustOptions?: TrustOptions;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<MobileRegistryFetchResult> {
  const trustOptions = options.trustOptions ?? {};
  const cached = loadCachedMobileRegistry(trustOptions);
  if (
    !options.forceRefresh &&
    cached &&
    cached.ageMs < REGISTRY_LIMITS.defaultCacheTtlMs
  ) {
    return {
      registry: cached.verified.registry,
      sourceUrl: cached.sourceUrl,
      sourceName: cached.sourceName,
      fetchedAt: cached.fetchedAt,
      fromCache: true,
      stale: cached.stale,
      verificationFailed: false,
      errorCode: null,
      errorMessage: null,
    };
  }

  try {
    const fetched = await fetchSignedRegistryWithFallback(
      options.sources ?? DEFAULT_REGISTRY_SOURCES,
      {
        ...trustOptions,
        timeoutMs: options.timeoutMs ?? 15000,
        fetchImpl: defaultFetchImpl(options.fetchImpl),
        minGeneratedAt: cached?.verified.registry.generatedAt,
      },
    );
    const fetchedAt = new Date().toISOString();
    const env: MobileRegistryCacheEnvelope = {
      registryBase64: bytesToBase64(fetched.registryBytes),
      signature: fetched.signature,
      fetchedAt,
      sourceUrl: fetched.sourceUrl,
      sourceName: fetched.sourceName,
    };
    writeJson(MOBILE_EXT_REGISTRY_CACHE_KEY, env);
    return {
      registry: fetched.registry,
      sourceUrl: fetched.sourceUrl,
      sourceName: fetched.sourceName,
      fetchedAt,
      fromCache: false,
      stale: false,
      verificationFailed: false,
      errorCode: null,
      errorMessage: null,
    };
  } catch (err) {
    const isRegErr = err instanceof RegistryFetchError;
    const verificationFailed = isRegErr ? err.hadVerificationFailure : false;
    const errorCode = isRegErr ? err.code : 'REGISTRY_OFFLINE';
    const errorMessage = err instanceof Error ? err.message : String(err);
    return {
      registry: cached?.verified.registry ?? null,
      sourceUrl: cached?.sourceUrl ?? null,
      sourceName: cached?.sourceName ?? null,
      fetchedAt: cached?.fetchedAt ?? null,
      fromCache: Boolean(cached),
      stale: Boolean(cached?.stale),
      verificationFailed,
      errorCode,
      errorMessage,
    };
  }
}

export interface InstallMobileExtensionOptions {
  expectedSha256?: string;
  expectedId?: string;
  expectedVersion?: string;
  allowDowngrade?: boolean;
}

export function installMobileExtensionBytes(
  archiveBytes: Uint8Array,
  trustOptions: TrustOptions = {},
  options: InstallMobileExtensionOptions = {},
): MobileInstalledExtensionRecord {
  if (options.expectedSha256) {
    const gotSha = sha256Hex(archiveBytes);
    if (gotSha !== options.expectedSha256.toLowerCase()) {
      throw new Error(`HASH_MISMATCH: 扩展包 SHA-256 与签名目录不一致（got ${gotSha}）`);
    }
  }
  const verified = verifyPdslxPackage(archiveBytes, trustOptions);
  if (options.expectedId && verified.manifest.id !== options.expectedId) {
    throw new Error(`MANIFEST_MISMATCH: 包内扩展 ID (${verified.manifest.id}) 与目录 (${options.expectedId}) 不一致`);
  }
  if (options.expectedVersion && verified.manifest.version !== options.expectedVersion) {
    throw new Error(`MANIFEST_MISMATCH: 包内版本 (${verified.manifest.version}) 与目录 (${options.expectedVersion}) 不一致`);
  }

  const current = listMobileExtensions();
  const existing = current.find((item) => item.id === verified.manifest.id);

  if (existing && !options.allowDowngrade && compareSemver(verified.manifest.version, existing.version) < 0) {
    throw new Error(
      `DOWNGRADE_REJECTED: 已安装更高版本 v${existing.version}，禁止降级安装 v${verified.manifest.version}；请先卸载后再安装旧版`,
    );
  }

  // Decision 6B: regular updates keep enablement; consentVersion/risk/impact escalation pauses & requires re-consent.
  const reconsentNeeded = Boolean(
    existing && requiresReconsentOnUpgrade(existing.manifest, verified.manifest),
  );
  const record: MobileInstalledExtensionRecord = {
    id: verified.manifest.id,
    version: verified.manifest.version,
    manifest: verified.manifest,
    packageSha256: verified.packageSha256,
    trustLevel: verified.trustLevel,
    signingKeyId: verified.keyId,
    archiveBase64: bytesToBase64(archiveBytes),
    enabled: reconsentNeeded ? false : (existing?.enabled ?? false),
    consentedVersion: existing?.consentedVersion ?? null,
    reconsentRequired: reconsentNeeded ? true : (existing?.reconsentRequired ?? false),
    installedAt: new Date().toISOString(),
  };
  const next = [...current.filter((item) => item.id !== record.id), record];
  writeJson(MOBILE_EXT_PACKAGES_KEY, next);
  return record;
}

export async function installMobileExtensionFromUrls(
  urls: readonly string[],
  trustOptions: TrustOptions = {},
  options: InstallMobileExtensionOptions = {},
  fetchImpl?: typeof fetch,
): Promise<MobileInstalledExtensionRecord> {
  const { bytes } = await fetchWithFallback(prioritizePackageUrls(urls), {
    timeoutMs: 60000,
    fetchImpl: defaultFetchImpl(fetchImpl),
  });
  return installMobileExtensionBytes(bytes, trustOptions, options);
}

export async function installMobileExtensionFromRegistry(
  entry: ExtensionRegistryEntry,
  options: {
    trustOptions?: TrustOptions;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<MobileInstalledExtensionRecord> {
  const trustOptions = options.trustOptions ?? {};
  const cached = loadCachedMobileRegistry(trustOptions);
  const hit = findRevocationMatch(cached?.verified.registry.revokedExtensions, {
    id: entry.id,
    version: entry.version,
    sha256: entry.sha256,
  });
  if (hit) {
    throw new Error(`EXTENSION_REVOKED: ${hit.reason.zh || '该扩展版本已被吊销，禁止安装'}`);
  }
  const compat = isEntryCompatible(entry);
  if (!compat.compatible) {
    throw new Error(`EXTENSION_INCOMPATIBLE: ${compat.reason || '扩展与当前核心版本不兼容'}`);
  }
  return installMobileExtensionFromUrls(
    entry.urls,
    trustOptions,
    {
      expectedSha256: entry.sha256,
      expectedId: entry.id,
      expectedVersion: entry.version,
    },
    options.fetchImpl,
  );
}

export function enableMobileExtensionWithConsent(
  extId: string,
  consentTextSha256: string,
  trustOptions: TrustOptions = {},
): MobileInstalledExtensionRecord {
  const current = listMobileExtensions();
  const target = current.find((item) => item.id === extId);
  if (!target) {
    throw new Error(`未找到扩展: ${extId}`);
  }
  const revokedKeys = trustOptions.revokedKeyIds ?? REVOKED_EXTENSION_KEY_IDS;
  if (target.signingKeyId && revokedKeys.has(target.signingKeyId)) {
    throw new Error(`EXTENSION_REVOKED: 签名密钥 "${target.signingKeyId}" 已被吊销，请卸载该扩展`);
  }
  const cached = loadCachedMobileRegistry(trustOptions);
  const hit = findRevocationMatch(cached?.verified.registry.revokedExtensions, {
    id: target.id,
    version: target.version,
    sha256: target.packageSha256,
  });
  if (hit) {
    throw new Error(`EXTENSION_REVOKED: ${hit.reason.zh || '该扩展版本已被吊销'}`);
  }

  const consents = listMobileConsents();
  consents.push({
    extensionId: target.id,
    extensionVersion: target.version,
    packageSha256: target.packageSha256,
    consentVersion: target.manifest.consentVersion,
    consentTextSha256: consentTextSha256.toLowerCase(),
    acceptedAt: new Date().toISOString(),
  });
  writeJson(MOBILE_EXT_CONSENTS_KEY, consents);

  const updated: MobileInstalledExtensionRecord = {
    ...target,
    enabled: true,
    consentedVersion: target.version,
    reconsentRequired: false,
  };
  writeJson(
    MOBILE_EXT_PACKAGES_KEY,
    current.map((item) => (item.id === extId ? updated : item)),
  );
  return updated;
}

export function disableMobileExtension(extId: string): void {
  const current = listMobileExtensions();
  writeJson(
    MOBILE_EXT_PACKAGES_KEY,
    current.map((item) => (item.id === extId ? { ...item, enabled: false } : item)),
  );
}

export function uninstallMobileExtension(extId: string): void {
  const current = listMobileExtensions();
  writeJson(
    MOBILE_EXT_PACKAGES_KEY,
    current.filter((item) => item.id !== extId),
  );
  // Append-only consent log is intentionally preserved (Decision 5A).
}

export interface LoadedMobileExtensionsResult {
  extensions: DslExtension[];
  versionChanges: Array<{ id: string; name: string; from: string; to: string }>;
}

export function loadActiveMobileExtensions(
  trustOptions: TrustOptions = {},
): LoadedMobileExtensionsResult {
  const records = listMobileExtensions();
  const cached = loadCachedMobileRegistry(trustOptions);
  const revokedList = cached?.verified.registry.revokedExtensions ?? [];
  const revokedKeys = trustOptions.revokedKeyIds ?? REVOKED_EXTENSION_KEY_IDS;

  const extensions: DslExtension[] = [];
  const versionChanges: Array<{ id: string; name: string; from: string; to: string }> = [];

  for (const rec of records) {
    if (!rec.enabled || !rec.consentedVersion || rec.reconsentRequired) continue;
    if (rec.signingKeyId && revokedKeys.has(rec.signingKeyId)) continue;
    if (
      findRevocationMatch(revokedList, {
        id: rec.id,
        version: rec.version,
        sha256: rec.packageSha256,
      })
    ) {
      continue;
    }
    try {
      const { extension } = verifyAndLoadPdslx(base64ToBytes(rec.archiveBase64), trustOptions);
      extensions.push(extension);
      if (rec.consentedVersion !== rec.version) {
        versionChanges.push({
          id: rec.id,
          name: rec.manifest.name.zh,
          from: rec.consentedVersion,
          to: rec.version,
        });
      }
    } catch {
      // Skip packages that fail verification (fail closed).
    }
  }
  return { extensions, versionChanges };
}
