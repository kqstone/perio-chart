import { deflateSync, inflateSync } from 'fflate';
import {
  KTW_MAX,
  KTW_MIN,
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  buildChartData,
  createDefaultToothData,
  hasToothKtwData,
  hasToothSupData,
  isMolar,
  isUpperMolar,
  normalizeKtw,
  normalizePlaque,
  type ChartData,
  type ToothData,
  type ToothType,
} from './types';

export const QR_PAYLOAD_PREFIX = 'PC1:';
// v3: always emitted by the encoder; extends v2 with optional KTW (buccal,
// 1 bit presence + 4 bits 0..15) and SUP (6-site buccal/lingual presence + bits).
// Decoder stays compatible with v1 (legacy 0 = blank), v2, and v3.
const FORMAT_VERSION = 3;

const FLAG_HAS_META = 0x01;
const FLAG_HAS_KTW = 0x02;
const FLAG_HAS_SUP = 0x04;
const FLAG_SUP_ALL_NEGATIVE = 0x08;

const TOOTH_TYPES: readonly ToothType[] = [
  'natural',
  'implant',
  'crown',
  'bridge',
  'removable',
  'missing',
];

const CANONICAL_TEETH: readonly number[] = [
  ...UPPER_TEETH_LEFT_TO_RIGHT,
  ...LOWER_TEETH_LEFT_TO_RIGHT,
];

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export interface ChartQrMeta {
  patient_name: string;
  chart_date: string;
  notes: string;
}

export interface EncodeChartQrOptions {
  chartData: ChartData;
  meta?: ChartQrMeta;
  includeMeta?: boolean;
}

export interface EncodeChartQrResult {
  payload: string;
  rawJsonBytes: number;
  binaryBytes: number;
  compressedBytes: number;
  qrCharLength: number;
}

export interface DecodedChartQrResult {
  version: number;
  hasMeta: boolean;
  meta?: ChartQrMeta;
  chartData: ChartData;
  summary: {
    recordedTeeth: number;
    missingTeeth: number;
    pd4PlusSites: number;
    bopSites: number;
    ktwRecordedTeeth?: number;
    ktwLt2Teeth?: number;
    supExamined?: boolean;
    supPositiveSites?: number;
  };
}

class BitWriter {
  private bytes: number[] = [];
  private currentByte = 0;
  private bitCount = 0;

  writeByte(byte: number): void {
    this.flushPartialByte();
    this.bytes.push(byte & 0xff);
  }

  writeBytes(data: Uint8Array): void {
    this.flushPartialByte();
    for (let i = 0; i < data.length; i += 1) {
      this.bytes.push(data[i]);
    }
  }

  writeUint16BE(value: number): void {
    this.writeByte((value >>> 8) & 0xff);
    this.writeByte(value & 0xff);
  }

  writeBits(value: number, width: number): void {
    for (let i = width - 1; i >= 0; i -= 1) {
      const bit = (value >>> i) & 1;
      this.currentByte = (this.currentByte << 1) | bit;
      this.bitCount += 1;
      if (this.bitCount === 8) {
        this.bytes.push(this.currentByte);
        this.currentByte = 0;
        this.bitCount = 0;
      }
    }
  }

  private flushPartialByte(): void {
    if (this.bitCount > 0) {
      this.bytes.push(this.currentByte << (8 - this.bitCount));
      this.currentByte = 0;
      this.bitCount = 0;
    }
  }

  toUint8Array(): Uint8Array {
    this.flushPartialByte();
    return new Uint8Array(this.bytes);
  }
}

class BitReader {
  private byteOffset = 0;
  private bitOffset = 0;
  private readonly data: Uint8Array;

  constructor(data: Uint8Array) {
    this.data = data;
  }

  get remainingBits(): number {
    return (this.data.length - this.byteOffset) * 8 - this.bitOffset;
  }

  readByte(): number {
    this.alignToByte();
    if (this.byteOffset >= this.data.length) {
      throw new Error('二维码数据不完整');
    }
    const byte = this.data[this.byteOffset];
    this.byteOffset += 1;
    return byte;
  }

  readUint16BE(): number {
    const high = this.readByte();
    const low = this.readByte();
    return (high << 8) | low;
  }

  readBytes(length: number): Uint8Array {
    this.alignToByte();
    if (this.byteOffset + length > this.data.length) {
      throw new Error('二维码数据长度异常');
    }
    const slice = this.data.subarray(this.byteOffset, this.byteOffset + length);
    this.byteOffset += length;
    return slice;
  }

  readBits(width: number): number {
    if (this.remainingBits < width) {
      throw new Error('二维码位流截断，无法完整解析');
    }
    let result = 0;
    for (let i = 0; i < width; i += 1) {
      const byte = this.data[this.byteOffset];
      const bit = (byte >>> (7 - this.bitOffset)) & 1;
      result = (result << 1) | bit;
      this.bitOffset += 1;
      if (this.bitOffset === 8) {
        this.bitOffset = 0;
        this.byteOffset += 1;
      }
    }
    return result;
  }

  private alignToByte(): void {
    if (this.bitOffset > 0) {
      this.bitOffset = 0;
      this.byteOffset += 1;
    }
  }
}

function clampInt(value: number | null | undefined, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function encodeNullableGrade(value: number | null | undefined): number {
  if (value == null) return 0;
  return clampInt(value, 0, 4) + 1;
}

function decodeNullableGrade(encoded: number): number | null {
  if (encoded === 0) return null;
  if (encoded >= 1 && encoded <= 5) return encoded - 1;
  throw new Error('二维码包含无效的等级值');
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function fromBase64(base64: string): Uint8Array {
  const normalized = base64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function compressDeflateRaw(input: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'undefined') {
    try {
      const copy = new Uint8Array(input.byteLength);
      copy.set(input);
      const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      const buffer = await new Response(stream).arrayBuffer();
      return new Uint8Array(buffer);
    } catch {
      // Fallback to pure-JS raw deflate for older Android WebViews
    }
  }
  return deflateSync(input, { level: 9 });
}

export async function decompressDeflateRaw(input: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const copy = new Uint8Array(input.byteLength);
      copy.set(input);
      const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const buffer = await new Response(stream).arrayBuffer();
      return new Uint8Array(buffer);
    } catch {
      // Fallback to pure-JS raw inflate
    }
  }
  return inflateSync(input);
}

function writeLengthPrefixedString(writer: BitWriter, text: string, twoByteLength = true): void {
  const encoded = textEncoder.encode(text);
  if (twoByteLength) {
    const clamped = encoded.subarray(0, 65535);
    writer.writeUint16BE(clamped.length);
    writer.writeBytes(clamped);
  } else {
    const clamped = encoded.subarray(0, 255);
    writer.writeByte(clamped.length);
    writer.writeBytes(clamped);
  }
}

function readLengthPrefixedString(reader: BitReader, twoByteLength = true): string {
  const len = twoByteLength ? reader.readUint16BE() : reader.readByte();
  const bytes = reader.readBytes(len);
  return textDecoder.decode(bytes);
}

function hasAnyFurcation(tooth: ToothData, fdi: number): boolean {
  if (!isMolar(fdi)) return false;
  const buccal = tooth.furcation_buccal?.[0];
  const lingual0 = tooth.furcation_lingual?.[0];
  const lingual1 = isUpperMolar(fdi) ? tooth.furcation_lingual?.[1] : null;
  // Explicit 0 is a recorded grade; only blank (null) entrances are absent.
  return buccal != null || lingual0 != null || lingual1 != null;
}

function hasCoreToothDetails(tooth: ToothData, fdi: number): boolean {
  const plaque = normalizePlaque(tooth.plaque);
  return (
    tooth.mobility != null ||
    tooth.probing_depth_buccal.some((v) => v != null) ||
    tooth.probing_depth_lingual.some((v) => v != null) ||
    tooth.recession_buccal.some((v) => v != null) ||
    tooth.recession_lingual.some((v) => v != null) ||
    tooth.bleeding_buccal.some(Boolean) ||
    tooth.bleeding_lingual.some(Boolean) ||
    plaque.some(Boolean) ||
    hasAnyFurcation(tooth, fdi)
  );
}

function hasToothDetails(tooth: ToothData, fdi: number): boolean {
  return (
    hasCoreToothDetails(tooth, fdi)
    || hasToothKtwData(tooth)
    || hasToothSupData(tooth)
  );
}

export function summarizeChart(chartData: ChartData): DecodedChartQrResult['summary'] {
  let recordedTeeth = 0;
  let missingTeeth = 0;
  let pd4PlusSites = 0;
  let bopSites = 0;
  let ktwRecordedTeeth = 0;
  let ktwLt2Teeth = 0;
  let supExamined = false;
  let supPositiveSites = 0;

  for (const fdi of CANONICAL_TEETH) {
    const tooth = chartData[String(fdi)];
    if (!tooth) continue;
    if (tooth.tooth_type === 'missing') {
      missingTeeth += 1;
      continue;
    }
    if (hasToothDetails(tooth, fdi) || tooth.tooth_type !== 'natural') {
      recordedTeeth += 1;
    }
    for (const v of tooth.probing_depth_buccal) {
      if (v != null && v >= 4) pd4PlusSites += 1;
    }
    for (const v of tooth.probing_depth_lingual) {
      if (v != null && v >= 4) pd4PlusSites += 1;
    }
    for (const b of tooth.bleeding_buccal) {
      if (b) bopSites += 1;
    }
    for (const b of tooth.bleeding_lingual) {
      if (b) bopSites += 1;
    }
    const ktw = normalizeKtw(tooth.keratinized_tissue_width);
    if (ktw != null) {
      ktwRecordedTeeth += 1;
      if (ktw < 2) ktwLt2Teeth += 1;
    }
    if (Array.isArray(tooth.suppuration_buccal)) {
      supExamined = true;
      for (const s of tooth.suppuration_buccal) if (s) supPositiveSites += 1;
    }
    if (Array.isArray(tooth.suppuration_lingual)) {
      supExamined = true;
      for (const s of tooth.suppuration_lingual) if (s) supPositiveSites += 1;
    }
  }

  return {
    recordedTeeth,
    missingTeeth,
    pd4PlusSites,
    bopSites,
    ktwRecordedTeeth,
    ktwLt2Teeth,
    supExamined,
    supPositiveSites,
  };
}

/** Encode periodontal chart data into a compressed PC1: v3 QR payload string. */
export async function encodeChartQrPayload({
  chartData,
  meta,
  includeMeta = true,
}: EncodeChartQrOptions): Promise<EncodeChartQrResult> {
  const normalized = buildChartData(chartData);
  const withMeta = Boolean(includeMeta && meta);

  const nonMissingTeeth = CANONICAL_TEETH.filter(
    (fdi) => (normalized[String(fdi)] ?? createDefaultToothData()).tooth_type !== 'missing',
  );
  const hasKtwSection = nonMissingTeeth.some((fdi) => hasToothKtwData(normalized[String(fdi)]));
  const hasSupSection = nonMissingTeeth.some((fdi) => hasToothSupData(normalized[String(fdi)]));
  const supAllNegative =
    hasSupSection
    && nonMissingTeeth.every((fdi) => {
      const t = normalized[String(fdi)];
      return (
        Array.isArray(t?.suppuration_buccal)
        && Array.isArray(t?.suppuration_lingual)
        && t.suppuration_buccal.every((v) => !v)
        && t.suppuration_lingual.every((v) => !v)
      );
    });

  let flags = 0;
  if (withMeta) flags |= FLAG_HAS_META;
  if (hasKtwSection) flags |= FLAG_HAS_KTW;
  if (hasSupSection) flags |= FLAG_HAS_SUP;
  if (supAllNegative) flags |= FLAG_SUP_ALL_NEGATIVE;

  const rawJson = JSON.stringify(
    withMeta
      ? {
          patient_name: meta?.patient_name ?? '',
          chart_date: meta?.chart_date ?? '',
          notes: meta?.notes ?? '',
          data: normalized,
        }
      : normalized,
  );
  const rawJsonBytes = textEncoder.encode(rawJson).length;

  const writer = new BitWriter();
  writer.writeByte(FORMAT_VERSION);
  writer.writeByte(flags);

  if (withMeta && meta) {
    writeLengthPrefixedString(writer, meta.patient_name ?? '', true);
    writeLengthPrefixedString(writer, meta.chart_date ?? '', false);
    writeLengthPrefixedString(writer, meta.notes ?? '', true);
  }

  for (const fdi of CANONICAL_TEETH) {
    const tooth = normalized[String(fdi)] ?? createDefaultToothData();
    const typeIdx = Math.max(0, TOOTH_TYPES.indexOf(tooth.tooth_type));
    const details = hasCoreToothDetails(tooth, fdi);

    writer.writeBits(typeIdx, 3);
    writer.writeBits(details ? 1 : 0, 1);

    if (!details) continue;

    writer.writeBits(encodeNullableGrade(tooth.mobility), 3);
    const hasRecession =
      tooth.recession_buccal.some((v) => v != null) ||
      tooth.recession_lingual.some((v) => v != null);
    writer.writeBits(hasRecession ? 1 : 0, 1);

    const encodePd = (v: number | null) => (v == null ? 0 : clampInt(v, 0, 20) + 1);
    const encodeGm = (v: number | null) => (v == null ? 0 : clampInt(v, -19, 20) + 20);
    for (let i = 0; i < 3; i += 1) {
      writer.writeBits(encodePd(tooth.probing_depth_buccal[i]), 5);
    }
    for (let i = 0; i < 3; i += 1) {
      writer.writeBits(encodePd(tooth.probing_depth_lingual[i]), 5);
    }

    if (hasRecession) {
      for (let i = 0; i < 3; i += 1) {
        writer.writeBits(encodeGm(tooth.recession_buccal[i]), 6);
      }
      for (let i = 0; i < 3; i += 1) {
        writer.writeBits(encodeGm(tooth.recession_lingual[i]), 6);
      }
    }

    for (let i = 0; i < 3; i += 1) {
      writer.writeBits(tooth.bleeding_buccal[i] ? 1 : 0, 1);
    }
    for (let i = 0; i < 3; i += 1) {
      writer.writeBits(tooth.bleeding_lingual[i] ? 1 : 0, 1);
    }

    const plaque = normalizePlaque(tooth.plaque);
    for (let i = 0; i < 4; i += 1) {
      writer.writeBits(plaque[i] ? 1 : 0, 1);
    }

    if (isMolar(fdi)) {
      const hasFurc = hasAnyFurcation(tooth, fdi);
      writer.writeBits(hasFurc ? 1 : 0, 1);
      if (hasFurc) {
        writer.writeBits(encodeNullableGrade(tooth.furcation_buccal?.[0]), 3);
        const lingualCount = isUpperMolar(fdi) ? 2 : 1;
        for (let i = 0; i < lingualCount; i += 1) {
          writer.writeBits(encodeNullableGrade(tooth.furcation_lingual?.[i]), 3);
        }
      }
    }
  }

  // v3 extension: KTW (presence bitmap + 4-bit value 0..15)
  if (hasKtwSection) {
    for (const fdi of nonMissingTeeth) {
      const ktw = normalizeKtw(normalized[String(fdi)]?.keratinized_tissue_width);
      writer.writeBits(ktw != null ? 1 : 0, 1);
      if (ktw != null) {
        writer.writeBits(clampInt(ktw, KTW_MIN, KTW_MAX), 4);
      }
    }
  }

  // v3 extension: SUP (all-negative compact flag OR per-side presence + 3 bits)
  if (hasSupSection && !supAllNegative) {
    for (const fdi of nonMissingTeeth) {
      const tooth = normalized[String(fdi)];
      const hasB = Array.isArray(tooth?.suppuration_buccal);
      writer.writeBits(hasB ? 1 : 0, 1);
      if (hasB && tooth?.suppuration_buccal) {
        for (let i = 0; i < 3; i += 1) {
          writer.writeBits(tooth.suppuration_buccal[i] ? 1 : 0, 1);
        }
      }
      const hasL = Array.isArray(tooth?.suppuration_lingual);
      writer.writeBits(hasL ? 1 : 0, 1);
      if (hasL && tooth?.suppuration_lingual) {
        for (let i = 0; i < 3; i += 1) {
          writer.writeBits(tooth.suppuration_lingual[i] ? 1 : 0, 1);
        }
      }
    }
  }

  const binary = writer.toUint8Array();
  const compressed = await compressDeflateRaw(binary);
  const payload = `${QR_PAYLOAD_PREFIX}${toBase64(compressed)}`;

  return {
    payload,
    rawJsonBytes,
    binaryBytes: binary.length,
    compressedBytes: compressed.length,
    qrCharLength: payload.length,
  };
}

/** Decode a PC1: periodontal chart QR payload string (v1 / v2 / v3) back into ChartData and summary. */
export async function decodeChartQrPayload(rawPayload: string): Promise<DecodedChartQrResult> {
  const trimmed = rawPayload.trim();
  if (!trimmed.startsWith(QR_PAYLOAD_PREFIX)) {
    throw new Error('不是有效的牙周检查表二维码（缺少 PC1: 前缀）');
  }

  const base64Body = trimmed.slice(QR_PAYLOAD_PREFIX.length).trim();
  if (!base64Body) {
    throw new Error('二维码内容为空');
  }

  let compressed: Uint8Array;
  try {
    compressed = fromBase64(base64Body);
  } catch {
    throw new Error('二维码 Base64 数据损坏，无法解码');
  }

  let binary: Uint8Array;
  try {
    binary = await decompressDeflateRaw(compressed);
  } catch {
    throw new Error('二维码解压失败，数据可能已损坏');
  }

  const reader = new BitReader(binary);
  const version = reader.readByte();
  if (version !== 1 && version !== 2 && version !== FORMAT_VERSION) {
    throw new Error(`不支持的检查表二维码版本: v${version}（请升级客户端以解码新指标）`);
  }

  const flags = reader.readByte();
  const hasMeta = (flags & FLAG_HAS_META) !== 0;
  const hasKtwSection = version >= 3 && (flags & FLAG_HAS_KTW) !== 0;
  const hasSupSection = version >= 3 && (flags & FLAG_HAS_SUP) !== 0;
  const supAllNegative = version >= 3 && (flags & FLAG_SUP_ALL_NEGATIVE) !== 0;

  let meta: ChartQrMeta | undefined;
  if (hasMeta) {
    meta = {
      patient_name: readLengthPrefixedString(reader, true),
      chart_date: readLengthPrefixedString(reader, false),
      notes: readLengthPrefixedString(reader, true),
    };
  }

  const rawChart: ChartData = {};

  for (const fdi of CANONICAL_TEETH) {
    const typeIdx = reader.readBits(3);
    if (typeIdx >= TOOTH_TYPES.length) {
      throw new Error('二维码包含无效的牙齿类型');
    }
    const details = reader.readBits(1) === 1;
    const tooth = createDefaultToothData();
    tooth.tooth_type = TOOTH_TYPES[typeIdx];

    if (details) {
      tooth.mobility = decodeNullableGrade(reader.readBits(3));
      const hasRecession = reader.readBits(1) === 1;

      const decodePd = (encoded: number): number | null => {
        if (version === 1) return encoded === 0 ? null : encoded;
        return encoded === 0 ? null : encoded - 1;
      };
      const pdBuccal = [reader.readBits(5), reader.readBits(5), reader.readBits(5)].map(decodePd);
      const pdLingual = [reader.readBits(5), reader.readBits(5), reader.readBits(5)].map(decodePd);
      if (
        pdBuccal.some((v) => v != null && v > 20) ||
        pdLingual.some((v) => v != null && v > 20)
      ) {
        throw new Error('二维码包含超出范围的探诊深度');
      }
      tooth.probing_depth_buccal = pdBuccal as typeof tooth.probing_depth_buccal;
      tooth.probing_depth_lingual = pdLingual as typeof tooth.probing_depth_lingual;

      if (hasRecession) {
        const gmBits = version === 1 ? 5 : 6;
        const decodeGm = (encoded: number): number | null => {
          if (version === 1) return encoded - 10;
          return encoded === 0 ? null : encoded - 20;
        };
        const recBuccal = [reader.readBits(gmBits), reader.readBits(gmBits), reader.readBits(gmBits)].map(decodeGm);
        const recLingual = [reader.readBits(gmBits), reader.readBits(gmBits), reader.readBits(gmBits)].map(decodeGm);
        if (
          recBuccal.some((v) => v != null && (v < -19 || v > 20)) ||
          recLingual.some((v) => v != null && (v < -19 || v > 20))
        ) {
          throw new Error('二维码包含超出范围的牙龈退缩值');
        }
        tooth.recession_buccal = recBuccal as typeof tooth.recession_buccal;
        tooth.recession_lingual = recLingual as typeof tooth.recession_lingual;
      }

      tooth.bleeding_buccal = [
        reader.readBits(1) === 1,
        reader.readBits(1) === 1,
        reader.readBits(1) === 1,
      ];
      tooth.bleeding_lingual = [
        reader.readBits(1) === 1,
        reader.readBits(1) === 1,
        reader.readBits(1) === 1,
      ];
      tooth.plaque = [
        reader.readBits(1) === 1,
        reader.readBits(1) === 1,
        reader.readBits(1) === 1,
        reader.readBits(1) === 1,
      ];

      if (isMolar(fdi)) {
        const hasFurc = reader.readBits(1) === 1;
        if (hasFurc) {
          const furcBuccal = decodeNullableGrade(reader.readBits(3));
          tooth.furcation_buccal = furcBuccal == null ? null : [furcBuccal];
          const lingualCount = isUpperMolar(fdi) ? 2 : 1;
          const lingualValues: Array<number | null> = [];
          let hasNonNullLingual = false;
          for (let i = 0; i < lingualCount; i += 1) {
            const val = decodeNullableGrade(reader.readBits(3));
            if (val != null) hasNonNullLingual = true;
            lingualValues.push(val);
          }
          tooth.furcation_lingual = hasNonNullLingual ? lingualValues : null;
        }
      }
    }

    rawChart[String(fdi)] = tooth;
  }

  const nonMissingTeeth = CANONICAL_TEETH.filter(
    (fdi) => rawChart[String(fdi)].tooth_type !== 'missing',
  );

  if (hasKtwSection) {
    for (const fdi of nonMissingTeeth) {
      const present = reader.readBits(1) === 1;
      if (present) {
        const ktw = reader.readBits(4);
        if (ktw < KTW_MIN || ktw > KTW_MAX) {
          throw new Error('二维码包含超出范围的角化组织宽度');
        }
        rawChart[String(fdi)].keratinized_tissue_width = ktw;
      }
    }
  }

  if (hasSupSection) {
    if (supAllNegative) {
      for (const fdi of nonMissingTeeth) {
        rawChart[String(fdi)].suppuration_buccal = [false, false, false];
        rawChart[String(fdi)].suppuration_lingual = [false, false, false];
      }
    } else {
      for (const fdi of nonMissingTeeth) {
        const hasB = reader.readBits(1) === 1;
        if (hasB) {
          rawChart[String(fdi)].suppuration_buccal = [
            reader.readBits(1) === 1,
            reader.readBits(1) === 1,
            reader.readBits(1) === 1,
          ];
        }
        const hasL = reader.readBits(1) === 1;
        if (hasL) {
          rawChart[String(fdi)].suppuration_lingual = [
            reader.readBits(1) === 1,
            reader.readBits(1) === 1,
            reader.readBits(1) === 1,
          ];
        }
      }
    }
  }

  if (reader.remainingBits >= 8) {
    throw new Error('二维码末尾存在多余数据');
  }

  // v2/v3 decode blanks explicitly as null and zeros as measured 0, so bypass
  // legacy auto-detection (which would migrate a fully-recorded chart's 0s).
  // v1 keeps the existing default behavior unchanged.
  const chartData = buildChartData(rawChart, version >= 2 ? { legacyZeroBlank: false } : undefined);
  return {
    version,
    hasMeta,
    meta,
    chartData,
    summary: summarizeChart(chartData),
  };
}
