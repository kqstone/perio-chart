import {
  DEFAULT_KDF_ITERATIONS,
  MAX_KDF_ITERATIONS,
  MIN_KDF_ITERATIONS,
  type PiiEncryptedField,
  type PiiEncryptionHeader,
} from './types';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

export const ENC_VALUE_PREFIX = 'enc:v1:aes-256-gcm:';
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const KDF_NAME = 'pbkdf2-sha256';
const CIPHER_ALG = 'aes-256-gcm';

function getCryptoSubtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error('当前运行环境不支持 Web Crypto API');
  }
  return c.subtle;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function randomBytes(length: number): Uint8Array {
  const c = globalThis.crypto;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error('当前运行环境不支持安全随机数生成');
  }
  const out = new Uint8Array(length);
  c.getRandomValues(out);
  return out;
}

export function encodeUtf8(text: string): Uint8Array {
  return TEXT_ENCODER.encode(text);
}

export function decodeUtf8Strict(bytes: Uint8Array): string {
  return TEXT_DECODER.decode(bytes);
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function sha256HexBytes(data: Uint8Array): Promise<string> {
  const subtle = getCryptoSubtle();
  const digest = await subtle.digest('SHA-256', toArrayBuffer(data));
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256HexText(text: string): Promise<string> {
  return sha256HexBytes(encodeUtf8(text));
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(input: string): Uint8Array {
  if (!input || !BASE64URL_RE.test(input)) {
    throw new Error('Base64URL 格式无效');
  }
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const rem = padded.length % 4;
  if (rem === 1) throw new Error('Base64URL 长度无效');
  const b64 = rem === 0 ? padded : `${padded}${'='.repeat(4 - rem)}`;
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function buildPiiAad(patientIndex: number, field: PiiEncryptedField): Uint8Array {
  return encodeUtf8(`perio-pkg:v1:p${patientIndex}:${field}`);
}

export function validateKdfIterations(iter: number): number {
  if (!Number.isInteger(iter) || iter < MIN_KDF_ITERATIONS || iter > MAX_KDF_ITERATIONS) {
    throw new Error(
      `KDF 迭代次数须为 ${MIN_KDF_ITERATIONS}..${MAX_KDF_ITERATIONS} 的整数`,
    );
  }
  return iter;
}

export function createPiiEncryptionHeader(
  iterations: number = DEFAULT_KDF_ITERATIONS,
): { header: PiiEncryptionHeader; saltBytes: Uint8Array } {
  const iter = validateKdfIterations(iterations);
  const saltBytes = randomBytes(16);
  return {
    header: {
      version: 'v1',
      kdf: KDF_NAME,
      iter,
      salt: bytesToBase64Url(saltBytes),
      alg: CIPHER_ALG,
    },
    saltBytes,
  };
}

export function formatPiiEncHeaderLine(header: PiiEncryptionHeader): string {
  return `@pii-enc ${header.version} kdf=${header.kdf} iter=${header.iter} salt=${header.salt} alg=${header.alg}`;
}

export function parsePiiEncHeaderLine(args: string): {
  header?: PiiEncryptionHeader;
  saltBytes?: Uint8Array;
  error?: string;
} {
  const parts = args.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 5) {
    return { error: '@pii-enc 指令参数不完整' };
  }
  const version = parts[0];
  if (version !== 'v1') {
    return { error: `不支持的隐私加密版本：${version}（仅支持 v1）` };
  }
  const kv = new Map<string, string>();
  for (let i = 1; i < parts.length; i += 1) {
    const eq = parts[i].indexOf('=');
    if (eq <= 0) return { error: `@pii-enc 参数格式无效：${parts[i]}` };
    const k = parts[i].slice(0, eq);
    const v = parts[i].slice(eq + 1);
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
      return { error: `@pii-enc 含非法键：${k}` };
    }
    kv.set(k, v);
  }
  const kdf = kv.get('kdf');
  const iterStr = kv.get('iter');
  const salt = kv.get('salt');
  const alg = kv.get('alg');

  if (kdf !== KDF_NAME) return { error: `不支持的 KDF 算法：${String(kdf)}` };
  if (alg !== CIPHER_ALG) return { error: `不支持的加密算法：${String(alg)}` };
  if (!iterStr || !/^\d+$/.test(iterStr)) return { error: '@pii-enc iter 参数无效' };
  const iter = Number(iterStr);
  if (!Number.isSafeInteger(iter) || iter < MIN_KDF_ITERATIONS || iter > MAX_KDF_ITERATIONS) {
    return { error: `@pii-enc iter 超出允许范围 ${MIN_KDF_ITERATIONS}..${MAX_KDF_ITERATIONS}` };
  }
  if (!salt) return { error: '@pii-enc 缺少 salt 参数' };
  let saltBytes: Uint8Array;
  try {
    saltBytes = base64UrlToBytes(salt);
  } catch {
    return { error: '@pii-enc salt 不是合法 Base64URL' };
  }
  if (saltBytes.byteLength < 16 || saltBytes.byteLength > 64) {
    return { error: '@pii-enc salt 长度须为 16..64 字节' };
  }
  return {
    header: {
      version: 'v1',
      kdf: KDF_NAME,
      iter,
      salt,
      alg: CIPHER_ALG,
    },
    saltBytes,
  };
}

export async function deriveAesGcmKey(
  passphrase: string,
  saltBytes: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const subtle = getCryptoSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    toArrayBuffer(encodeUtf8(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(saltBytes),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptPiiValue(
  key: CryptoKey,
  plaintext: string,
  patientIndex: number,
  field: PiiEncryptedField,
): Promise<string> {
  const subtle = getCryptoSubtle();
  const iv = randomBytes(12);
  const aad = buildPiiAad(patientIndex, field);
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
    key,
    toArrayBuffer(encodeUtf8(plaintext)),
  );
  return `${ENC_VALUE_PREFIX}${bytesToBase64Url(iv)}:${bytesToBase64Url(new Uint8Array(ct))}`;
}

export class PiiDecryptError extends Error {
  readonly code = 'PII_DECRYPT_FAILED';
  constructor(message = '隐私解密口令错误或密文已损坏') {
    super(message);
    this.name = 'PiiDecryptError';
  }
}

export async function decryptPiiValue(
  key: CryptoKey,
  encoded: string,
  patientIndex: number,
  field: PiiEncryptedField,
): Promise<string> {
  if (!encoded.startsWith(ENC_VALUE_PREFIX)) {
    throw new PiiDecryptError('隐私字段密文格式无效');
  }
  const rest = encoded.slice(ENC_VALUE_PREFIX.length);
  const sep = rest.indexOf(':');
  if (sep <= 0 || sep === rest.length - 1 || rest.indexOf(':', sep + 1) !== -1) {
    throw new PiiDecryptError('隐私字段密文格式无效');
  }
  let iv: Uint8Array;
  let ct: Uint8Array;
  try {
    iv = base64UrlToBytes(rest.slice(0, sep));
    ct = base64UrlToBytes(rest.slice(sep + 1));
  } catch {
    throw new PiiDecryptError('隐私字段密文编码无效');
  }
  if (iv.byteLength !== 12 || ct.byteLength < 16) {
    throw new PiiDecryptError('隐私字段密文长度无效');
  }
  const subtle = getCryptoSubtle();
  const aad = buildPiiAad(patientIndex, field);
  try {
    const plain = await subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
      key,
      toArrayBuffer(ct),
    );
    return decodeUtf8Strict(new Uint8Array(plain));
  } catch {
    throw new PiiDecryptError('隐私解密口令错误或密文已损坏');
  }
}

export function isEncryptedPiiToken(value: string): boolean {
  return value.startsWith('enc:');
}
