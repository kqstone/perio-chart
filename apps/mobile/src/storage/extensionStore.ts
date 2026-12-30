/**
 * Mobile DSL extension storage and loader (`.pdslx`).
 *
 * Uses pure-JS Ed25519 verification (`@kqstone/dsl-ext-runtime`) so package
 * verification works offline and over plain intranet HTTP.
 *
 * Decisions:
 * - 5B: No `extension_tags` on chart data, no badges or print footers.
 * - 6B: Single-checkbox informed consent appended to `perio_mobile_dsl_ext_consents_v1`;
 *       version changes are surfaced explicitly without forcing re-consent.
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { DslExtension, DslExtensionManifest } from '@kqstone/perio-chart/dsl';
import {
  base64ToBytes,
  bytesToBase64,
  fetchWithFallback,
  verifyAndLoadPdslx,
  verifyPdslxPackage,
  type TrustOptions,
} from '@kqstone/dsl-ext-runtime';

export const MOBILE_EXT_PACKAGES_KEY = 'perio_mobile_dsl_ext_packages_v1';
export const MOBILE_EXT_CONSENTS_KEY = 'perio_mobile_dsl_ext_consents_v1';

export interface MobileInstalledExtensionRecord {
  id: string;
  version: string;
  manifest: DslExtensionManifest;
  packageSha256: string;
  trustLevel: 'official' | 'custom';
  archiveBase64: string;
  enabled: boolean;
  consentedVersion: string | null;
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

function writeJson(key: string, value: unknown): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(key, JSON.stringify(value));
}

export function listMobileExtensions(): MobileInstalledExtensionRecord[] {
  const list = readJson<MobileInstalledExtensionRecord[]>(MOBILE_EXT_PACKAGES_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function listMobileConsents(): MobileConsentLogEntry[] {
  const list = readJson<MobileConsentLogEntry[]>(MOBILE_EXT_CONSENTS_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function installMobileExtensionBytes(
  archiveBytes: Uint8Array,
  trustOptions: TrustOptions = {},
): MobileInstalledExtensionRecord {
  const verified = verifyPdslxPackage(archiveBytes, trustOptions);
  const current = listMobileExtensions();
  const existing = current.find((item) => item.id === verified.manifest.id);
  const record: MobileInstalledExtensionRecord = {
    id: verified.manifest.id,
    version: verified.manifest.version,
    manifest: verified.manifest,
    packageSha256: verified.packageSha256,
    trustLevel: verified.trustLevel,
    archiveBase64: bytesToBase64(archiveBytes),
    // Keep prior consent/enable state per 6B (surface version change instead of forced re-sign).
    enabled: existing?.enabled ?? false,
    consentedVersion: existing?.consentedVersion ?? null,
    installedAt: new Date().toISOString(),
  };
  const next = [...current.filter((item) => item.id !== record.id), record];
  writeJson(MOBILE_EXT_PACKAGES_KEY, next);
  return record;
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

export async function installMobileExtensionFromUrls(
  urls: readonly string[],
  trustOptions: TrustOptions = {},
): Promise<MobileInstalledExtensionRecord> {
  const { bytes } = await fetchWithFallback(urls, {
    timeoutMs: 60000,
    fetchImpl: Capacitor.isNativePlatform()
      ? (nativeFetch as typeof fetch)
      : undefined,
  });
  return installMobileExtensionBytes(bytes, trustOptions);
}

export function enableMobileExtensionWithConsent(
  extId: string,
  consentTextSha256: string,
): MobileInstalledExtensionRecord {
  const current = listMobileExtensions();
  const target = current.find((item) => item.id === extId);
  if (!target) {
    throw new Error(`未找到扩展: ${extId}`);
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
  // Append-only consent log is intentionally preserved.
}

export interface LoadedMobileExtensionsResult {
  extensions: DslExtension[];
  versionChanges: Array<{ id: string; name: string; from: string; to: string }>;
}

export function loadActiveMobileExtensions(
  trustOptions: TrustOptions = {},
): LoadedMobileExtensionsResult {
  const records = listMobileExtensions();
  const extensions: DslExtension[] = [];
  const versionChanges: Array<{ id: string; name: string; from: string; to: string }> = [];

  for (const rec of records) {
    if (!rec.enabled || !rec.consentedVersion) continue;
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
