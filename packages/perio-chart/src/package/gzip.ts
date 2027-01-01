import { Gunzip, gzipSync } from 'fflate';
import { decodeUtf8Strict, encodeUtf8 } from './crypto';
import type { PerioPackageLimits } from './types';

const CHUNK_SIZE = 16 * 1024;

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function gzipPerioText(text: string): Uint8Array {
  return gzipSync(encodeUtf8(text), { level: 6 });
}

export class GzipSecurityError extends Error {
  readonly code: 'GZIP_LIMIT_EXCEEDED' | 'GZIP_BOMB_DETECTED' | 'GZIP_NESTED_FORBIDDEN' | 'GZIP_CORRUPT';
  constructor(
    code: 'GZIP_LIMIT_EXCEEDED' | 'GZIP_BOMB_DETECTED' | 'GZIP_NESTED_FORBIDDEN' | 'GZIP_CORRUPT',
    message: string,
  ) {
    super(message);
    this.name = 'GzipSecurityError';
    this.code = code;
  }
}

export function gunzipPerioBytes(
  bytes: Uint8Array,
  limits: Pick<PerioPackageLimits, 'maxGzipBytes' | 'maxDecompressedBytes' | 'maxCompressionRatio'>,
): Uint8Array {
  if (bytes.byteLength > limits.maxGzipBytes) {
    throw new GzipSecurityError(
      'GZIP_LIMIT_EXCEEDED',
      `压缩包体积（${bytes.byteLength} B）超过上限（${limits.maxGzipBytes} B）`,
    );
  }
  const maxByRatio = Math.max(bytes.byteLength * limits.maxCompressionRatio, 1024);

  const chunks: Uint8Array[] = [];
  let total = 0;
  let failure: GzipSecurityError | null = null;

  const gunzip = new Gunzip((chunk) => {
    if (failure) return;
    total += chunk.byteLength;
    if (total > limits.maxDecompressedBytes) {
      failure = new GzipSecurityError(
        'GZIP_BOMB_DETECTED',
        `解压后体积超过上限（${limits.maxDecompressedBytes} B），已中止`,
      );
      return;
    }
    if (total > maxByRatio) {
      failure = new GzipSecurityError(
        'GZIP_BOMB_DETECTED',
        `压缩比超过安全上限（${limits.maxCompressionRatio}×），已中止`,
      );
      return;
    }
    // Copy chunk in case fflate reuses internal buffer.
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    chunks.push(copy);
  });

  try {
    for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
      const end = Math.min(offset + CHUNK_SIZE, bytes.byteLength);
      gunzip.push(bytes.subarray(offset, end), end >= bytes.byteLength);
      if (failure) throw failure;
    }
  } catch (err) {
    if (err instanceof GzipSecurityError) throw err;
    throw new GzipSecurityError(
      'GZIP_CORRUPT',
      `gzip 解压失败：${err instanceof Error ? err.message : '数据损坏'}`,
    );
  }
  if (failure) throw failure;

  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  if (isGzipBytes(out)) {
    throw new GzipSecurityError('GZIP_NESTED_FORBIDDEN', '禁止嵌套多层 gzip 压缩包');
  }
  return out;
}

export function decodePerioInputBytes(
  input: string | Uint8Array,
  limits: Pick<
    PerioPackageLimits,
    'maxTextBytes' | 'maxGzipBytes' | 'maxDecompressedBytes' | 'maxCompressionRatio'
  >,
): { text: string; compressed: boolean; error?: { code: string; message: string } } {
  if (typeof input === 'string') {
    const byteLen = encodeUtf8(input).byteLength;
    if (byteLen > limits.maxTextBytes) {
      return {
        text: '',
        compressed: false,
        error: {
          code: 'INPUT_LIMIT_EXCEEDED',
          message: `文件体积（${byteLen} B）超过上限（${limits.maxTextBytes} B）`,
        },
      };
    }
    return { text: input, compressed: false };
  }

  let compressed = false;
  let textBytes = input;
  if (isGzipBytes(input)) {
    compressed = true;
    try {
      textBytes = gunzipPerioBytes(input, limits);
    } catch (err) {
      if (err instanceof GzipSecurityError) {
        return { text: '', compressed: true, error: { code: err.code, message: err.message } };
      }
      return {
        text: '',
        compressed: true,
        error: { code: 'GZIP_CORRUPT', message: err instanceof Error ? err.message : '解压失败' },
      };
    }
  } else if (input.byteLength > limits.maxTextBytes) {
    return {
      text: '',
      compressed: false,
      error: {
        code: 'INPUT_LIMIT_EXCEEDED',
        message: `文件体积（${input.byteLength} B）超过上限（${limits.maxTextBytes} B）`,
      },
    };
  }

  try {
    return { text: decodeUtf8Strict(textBytes), compressed };
  } catch {
    return {
      text: '',
      compressed,
      error: { code: 'INVALID_UTF8', message: '文件不是有效的 UTF-8 文本编码' },
    };
  }
}
