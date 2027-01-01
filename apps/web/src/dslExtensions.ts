/**
 * Unified Web & Desktop DSL extension loader and metadata types.
 *
 * Security invariants:
 * - Both Web (server-verified) and Desktop (main-process-verified) packages
 *   are re-verified in pure JS (`verifyAndLoadPdslx`) before instantiation so
 *   verification works even over plain intranet HTTP (`crypto.subtle` absent).
 * - Decision 5B: NO chart badges or print footers are created; provenance is
 *   surfaced solely for `dsl_meta` audit logging.
 * - Decision 6B: Version changes are surfaced as explicit notices without
 *   forcing re-consent after initial single-checkbox acceptance.
 */
import type { DslExtension, DslExtensionManifest } from '@kqstone/perio-chart/dsl';
import {
  base64ToBytes,
  verifyAndLoadPdslx,
  type TrustOptions,
} from '@kqstone/dsl-ext-runtime';
import { getToken } from './api/http';

export interface AvailableDslExtensionItem {
  extension_id: string;
  version: string;
  previous_version?: string | null;
  manifest: DslExtensionManifest;
  package_sha256: string;
  trust_level: 'official' | 'custom';
  enabled?: boolean;
  consented: boolean;
  consented_version: string | null;
  version_changed: boolean;
  can_rollback?: boolean;
}

export interface DslExtensionAuditEntry {
  id: string;
  version: string;
  package_sha256?: string;
  impact: 'none' | 'derived' | 'synthetic';
  patch_count: number;
}

export function isDesktopExtHost(): boolean {
  return typeof window !== 'undefined' && typeof window.perioApi?.dslExtList === 'function';
}

export function buildAuditExtensionMeta(
  provenance: ReadonlyArray<{
    extensionId: string;
    extensionVersion: string;
    clinicalDataImpact: 'none' | 'derived' | 'synthetic';
    patchCount: number;
  }>,
  loadedExtensions: readonly DslExtension[],
): { extensions_used: DslExtensionAuditEntry[]; synthetic_data: boolean } | null {
  if (!provenance.length) return null;
  const shaById = new Map<string, string>();
  for (const ext of loadedExtensions) {
    if (ext.packageSha256) shaById.set(ext.manifest.id, ext.packageSha256);
  }
  const entries: DslExtensionAuditEntry[] = provenance.map((p) => {
    const sha = shaById.get(p.extensionId);
    return {
      id: p.extensionId,
      version: p.extensionVersion,
      impact: p.clinicalDataImpact,
      patch_count: p.patchCount,
      ...(sha ? { package_sha256: sha } : {}),
    };
  });
  return {
    extensions_used: entries,
    synthetic_data: entries.some((e) => e.impact === 'synthetic'),
  };
}

export async function listHostExtensions(): Promise<AvailableDslExtensionItem[]> {
  if (isDesktopExtHost()) {
    const rows = await window.perioApi!.dslExtList!();
    return Array.isArray(rows) ? rows : [];
  }
  const token = getToken();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch('/api/dsl-extensions/available', { headers, cache: 'no-store' });
  if (!res.ok) return [];
  const data = (await res.json()) as { items?: AvailableDslExtensionItem[] };
  return Array.isArray(data?.items) ? data.items : [];
}

export async function recordHostExtensionConsent(
  extId: string,
  consentTextSha256: string,
): Promise<void> {
  if (isDesktopExtHost()) {
    await window.perioApi!.dslExtEnable!(extId, {
      consent_accepted: true,
      consent_text_sha256: consentTextSha256,
    });
    return;
  }
  const token = getToken();
  const res = await fetch(`/api/dsl-extensions/${encodeURIComponent(extId)}/consent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      consent_accepted: true,
      consent_text_sha256: consentTextSha256,
    }),
  });
  if (!res.ok) {
    throw new Error(`签署知情同意失败（HTTP ${res.status}）`);
  }
}

export async function fetchHostExtensionArchive(
  extId: string,
  version?: string,
  packageSha256?: string,
): Promise<Uint8Array> {
  if (isDesktopExtHost()) {
    const payload = await window.perioApi!.dslExtReadPackage!(extId);
    return base64ToBytes(payload.base64);
  }
  const token = getToken();
  // Versioned URL: unchanged version+sha hits browser cache (immutable),
  // an upgrade changes the URL so a stale package can never be served.
  const qs = version && packageSha256
    ? `?v=${encodeURIComponent(version)}&sha=${encodeURIComponent(packageSha256)}`
    : '';
  const res = await fetch(`/api/dsl-extensions/${encodeURIComponent(extId)}/package${qs}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(qs ? {} : { cache: 'no-store' as const }),
  });
  if (!res.ok) {
    throw new Error(`下载扩展包失败（HTTP ${res.status}）`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Download and verify a single extension package via pure-JS Ed25519 + SHA-256
 * before instantiating it inside the zero-capability WASM / declarative runtime.
 */
export async function loadVerifiedHostExtension(
  extId: string,
  trustOptions: TrustOptions = {},
  version?: string,
  packageSha256?: string,
): Promise<DslExtension> {
  const bytes = await fetchHostExtensionArchive(extId, version, packageSha256);
  const { extension } = verifyAndLoadPdslx(bytes, trustOptions);
  return extension;
}
