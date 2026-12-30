/**
 * Signed extension registry verification and multi-source fallback downloader.
 * Priority: domestic mirror -> GitHub Release -> self-hosted same-origin / offline import.
 */
import { utf8Decode } from './crypto';
import type { TrustOptions } from './keys';
import { PDSLX_LIMITS, verifySignatureEnvelope, type PdslxSignatureFile } from './pdslx';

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
  /** Download URLs ordered by priority (e.g. domestic mirror first, GitHub Release fallback). */
  readonly urls: readonly string[];
}

export interface ExtensionRegistry {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly extensions: readonly ExtensionRegistryEntry[];
}

export interface VerifiedRegistry {
  readonly registry: ExtensionRegistry;
  readonly signature: PdslxSignatureFile;
  readonly trustLevel: 'official' | 'custom';
}

export function verifySignedRegistry(
  registryBytes: Uint8Array,
  signatureJson: unknown,
  trust: TrustOptions = {},
): VerifiedRegistry {
  const { signature, trustLevel } = verifySignatureEnvelope(registryBytes, signatureJson, trust);
  const parsed = JSON.parse(utf8Decode(registryBytes)) as ExtensionRegistry;
  if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.extensions)) {
    throw new Error('INVALID_REGISTRY: malformed extensions-registry.json');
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
 * timeout and streaming byte cap (stops immediately when exceeding 2 MiB).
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
