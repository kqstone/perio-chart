/**
 * Signed extension registry verification and multi-source fallback downloader.
 * Priority (Decision 2B): domestic NAS mirror -> GitHub Release -> offline import.
 */
import { utf8Decode } from './crypto';
import type { TrustOptions } from './keys';
import {
  PDSLX_LIMITS,
  PdslxVerificationError,
  verifySignatureEnvelope,
  type PdslxSignatureFile,
} from './pdslx';

export const REGISTRY_LIMITS = {
  maxRegistryBytes: 512 * 1024,
  maxSignatureBytes: 16 * 1024,
  defaultCacheTtlMs: 5 * 60 * 1000,
  staleWarningMs: 7 * 24 * 60 * 60 * 1000,
} as const;

export interface RevokedExtensionRecord {
  readonly id: string;
  /** Omitted = all versions of the extension are revoked. */
  readonly version?: string;
  /** Optional exact archive SHA-256 hex match. */
  readonly sha256?: string;
  readonly reason: { readonly zh: string; readonly en?: string };
  readonly revokedAt: string;
}

export interface ExtensionRegistryEntry {
  readonly id: string;
  readonly version: string;
  readonly extApiVersion: number;
  readonly coreVersionRange: string;
  readonly name: { readonly zh: string; readonly en: string };
  readonly description: { readonly zh: string; readonly en: string };
  readonly riskLevel: 'low' | 'medium' | 'high';
  readonly clinicalDataImpact: 'none' | 'derived' | 'synthetic';
  readonly sizeBytes: number;
  readonly sha256: string;
  /** Download URLs ordered by priority (Decision 2B: domestic NAS mirror first, GitHub Release fallback). */
  readonly urls: readonly string[];
  // Optional v1-compatible metadata fields
  readonly consentVersion?: number;
  readonly releasedAt?: string;
  readonly releaseNotes?: { readonly zh: string; readonly en?: string };
  readonly homepage?: string;
}

export interface ExtensionRegistry {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly extensions: readonly ExtensionRegistryEntry[];
  readonly revokedExtensions?: readonly RevokedExtensionRecord[];
}

export interface RegistrySource {
  readonly name: string;
  readonly registryUrl: string;
  readonly signatureUrl: string;
}

export interface VerifiedRegistry {
  readonly registry: ExtensionRegistry;
  readonly signature: PdslxSignatureFile;
  readonly trustLevel: 'official' | 'custom';
}

export interface FetchedSignedRegistry extends VerifiedRegistry {
  readonly registryBytes: Uint8Array;
  readonly sourceUrl: string;
  readonly sourceName: string;
}

export class RegistryFetchError extends Error {
  readonly code: string;
  readonly hadVerificationFailure: boolean;
  readonly lastVerificationCode?: string;

  constructor(
    code: string,
    message: string,
    options: { hadVerificationFailure?: boolean; lastVerificationCode?: string } = {},
  ) {
    super(message);
    this.name = 'RegistryFetchError';
    this.code = code;
    this.hadVerificationFailure = Boolean(options.hadVerificationFailure);
    this.lastVerificationCode = options.lastVerificationCode;
  }
}

export function deriveSignatureUrl(registryUrl: string): string {
  const trimmed = registryUrl.trim();
  const qIdx = trimmed.indexOf('?');
  const base = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
  const query = qIdx >= 0 ? trimmed.slice(qIdx) : '';
  if (base.endsWith('.json')) {
    return `${base.slice(0, -5)}.sig${query}`;
  }
  return `${base}.sig${query}`;
}

export function verifySignedRegistry(
  registryBytes: Uint8Array,
  signatureJson: unknown,
  trust: TrustOptions = {},
): VerifiedRegistry {
  const { signature, trustLevel } = verifySignatureEnvelope(registryBytes, signatureJson, trust);
  let parsed: ExtensionRegistry;
  try {
    parsed = JSON.parse(utf8Decode(registryBytes)) as ExtensionRegistry;
  } catch {
    throw new PdslxVerificationError('INVALID_REGISTRY', 'extensions-registry.json is not valid UTF-8 JSON');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.schemaVersion !== 1 ||
    typeof parsed.generatedAt !== 'string' ||
    !parsed.generatedAt.trim() ||
    !Array.isArray(parsed.extensions)
  ) {
    throw new PdslxVerificationError('INVALID_REGISTRY', 'malformed extensions-registry.json');
  }
  if (parsed.revokedExtensions !== undefined) {
    if (!Array.isArray(parsed.revokedExtensions)) {
      throw new PdslxVerificationError('INVALID_REGISTRY', 'revokedExtensions must be an array');
    }
    for (const rec of parsed.revokedExtensions) {
      if (
        !rec ||
        typeof rec !== 'object' ||
        typeof rec.id !== 'string' ||
        !rec.id.trim() ||
        !rec.reason ||
        typeof rec.reason.zh !== 'string' ||
        typeof rec.revokedAt !== 'string'
      ) {
        throw new PdslxVerificationError('INVALID_REGISTRY', 'malformed revokedExtensions entry');
      }
    }
  }
  return { registry: parsed, signature, trustLevel };
}

export interface FetchFallbackOptions {
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Download a binary resource from an ordered list of URLs with per-source
 * timeout and streaming byte cap (stops immediately when exceeding maxBytes).
 */
export async function fetchWithFallback(
  urls: readonly string[],
  options: FetchFallbackOptions = {},
): Promise<{ bytes: Uint8Array; sourceUrl: string }> {
  const timeoutMs = options.timeoutMs ?? 10000;
  const maxBytes = options.maxBytes ?? PDSLX_LIMITS.maxArchiveBytes;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (!urls.length) {
    throw new Error('NO_SOURCE_URL: 未配置扩展下载源');
  }

  const errors: string[] = [];
  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, { signal: controller.signal });
      if (!res.ok) {
        errors.push(`${url}: HTTP ${res.status}`);
        continue;
      }
      const contentLenHeader = res.headers?.get?.('content-length');
      if (contentLenHeader) {
        const declared = Number(contentLenHeader);
        if (Number.isFinite(declared) && declared > maxBytes) {
          errors.push(`${url}: size ${declared} exceeds limit ${maxBytes}`);
          controller.abort();
          continue;
        }
      }
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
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
          chunks.push(value);
        }
        if (overflow) {
          errors.push(`${url}: streamed response exceeded ${maxBytes} bytes`);
          continue;
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return { bytes: merged, sourceUrl: url };
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > maxBytes) {
        errors.push(`${url}: response size ${buf.byteLength} exceeds ${maxBytes}`);
        continue;
      }
      return { bytes: buf, sourceUrl: url };
    } catch (err) {
      errors.push(`${url}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`ALL_SOURCES_FAILED: 所有扩展源下载失败（${errors.join('；')}）`);
}

function isNasMirrorUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname.includes('periochart.gingiva.top') || parsed.pathname.startsWith('/api/downloads/');
  } catch {
    return url.includes('periochart.gingiva.top') || url.includes('/api/downloads/');
  }
}

function isGitHubUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'github.com' || parsed.hostname.endsWith('.github.com') || parsed.hostname.endsWith('.githubusercontent.com');
  } catch {
    return url.includes('github.com');
  }
}

/**
 * Reorder package download URLs according to Decision 2B:
 * domestic NAS mirror first, GitHub Release fallback, then any other URLs.
 */
export function prioritizePackageUrls(urls: readonly string[]): string[] {
  const nas: string[] = [];
  const github: string[] = [];
  const other: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    const u = String(raw || '').trim();
    if (!u || seen.has(u)) continue;
    seen.add(u);
    if (isNasMirrorUrl(u)) nas.push(u);
    else if (isGitHubUrl(u)) github.push(u);
    else other.push(u);
  }
  return [...nas, ...github, ...other];
}

/**
 * Fetch and verify `extensions-registry.json` + `.sig` as a strict pair from
 * the same source (never mixing JSON and signature across different sources).
 * Tracks whether any source failed verification vs network unreachability so
 * callers can surface high-severity security warnings separately from offline notices.
 */
export async function fetchSignedRegistryWithFallback(
  sources: readonly RegistrySource[],
  options: FetchFallbackOptions & TrustOptions & { readonly minGeneratedAt?: string } = {},
): Promise<FetchedSignedRegistry> {
  const timeoutMs = options.timeoutMs ?? 10000;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (!sources.length) {
    throw new RegistryFetchError('NO_REGISTRY_SOURCE', '未配置扩展目录源');
  }

  const minMs = options.minGeneratedAt ? Date.parse(options.minGeneratedAt) : Number.NaN;
  const errors: string[] = [];
  let hadVerificationFailure = false;
  let lastVerificationCode: string | undefined;

  for (const source of sources) {
    try {
      const regRes = await fetchWithFallback([source.registryUrl], {
        timeoutMs,
        maxBytes: REGISTRY_LIMITS.maxRegistryBytes,
        fetchImpl: fetchFn,
      });
      const sigRes = await fetchWithFallback([source.signatureUrl], {
        timeoutMs,
        maxBytes: REGISTRY_LIMITS.maxSignatureBytes,
        fetchImpl: fetchFn,
      });

      let sigObj: unknown;
      try {
        sigObj = JSON.parse(utf8Decode(sigRes.bytes));
      } catch {
        hadVerificationFailure = true;
        lastVerificationCode = 'INVALID_SIGNATURE';
        errors.push(`${source.name}: INVALID_SIGNATURE (signature JSON parse failed)`);
        continue;
      }

      let verified: VerifiedRegistry;
      try {
        verified = verifySignedRegistry(regRes.bytes, sigObj, options);
      } catch (err) {
        hadVerificationFailure = true;
        const code =
          err instanceof PdslxVerificationError
            ? err.code
            : 'INVALID_SIGNATURE';
        lastVerificationCode = code;
        errors.push(`${source.name}: ${code} (${err instanceof Error ? err.message : String(err)})`);
        continue;
      }

      if (Number.isFinite(minMs)) {
        const nextMs = Date.parse(verified.registry.generatedAt);
        if (!Number.isFinite(nextMs) || nextMs < minMs) {
          hadVerificationFailure = true;
          lastVerificationCode = 'REGISTRY_ROLLBACK_REJECTED';
          errors.push(
            `${source.name}: REGISTRY_ROLLBACK_REJECTED (${verified.registry.generatedAt} < ${options.minGeneratedAt})`,
          );
          continue;
        }
      }

      return {
        ...verified,
        registryBytes: regRes.bytes,
        sourceUrl: source.registryUrl,
        sourceName: source.name,
      };
    } catch (err) {
      errors.push(`${source.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new RegistryFetchError(
    hadVerificationFailure ? (lastVerificationCode ?? 'INVALID_SIGNATURE') : 'REGISTRY_OFFLINE',
    hadVerificationFailure
      ? `远端扩展目录签名校验失败（${errors.join('；')}）`
      : `无法连接扩展目录源（${errors.join('；')}）`,
    { hadVerificationFailure, lastVerificationCode },
  );
}
