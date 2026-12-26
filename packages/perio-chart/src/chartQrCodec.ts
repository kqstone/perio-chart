import { deflateSync, inflateSync } from 'fflate';
import {
  GM_MAX,
  GM_MIN,
  KTW_MAX,
  KTW_MIN,
  PD_MAX,
  PD_MIN,
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  buildChartData,
  createDefaultToothData,
  hasToothBopData,
  hasToothKtwData,
  hasToothPiData,
  hasToothSupData,
  isMolar,
  isUpperMolar,
  normalizeBoolTriple,
  normalizeKtw,
  normalizePlaque,
  type ChartData,
  type PlaqueQuad,
  type ToothData,
  type ToothType,
} from './types';

export const QR_PAYLOAD_PREFIX = 'PC1:';
// v4: always emitted by the encoder; extends v3 with explicit unexamined state
// for BOP (single-side presence + 3 bits) and PI (per-site 2-bit trits [M,B,D,L]).
// Decoder stays compatible with v1, v2, v3, and v4.
const FORMAT_VERSION = 4;

const FLAG_HAS_META = 0x01;
const FLAG_HAS_KTW = 0x02;
const FLAG_HAS_SUP = 0x04;
const FLAG_SUP_ALL_NEGATIVE = 0x08;
const FLAG_HAS_BOP = 0x10;
const FLAG_BOP_ALL_NEGATIVE = 0x20;
const FLAG_HAS_PI = 0x40;
const FLAG_PI_ALL_NEGATIVE = 0x80;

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
    bopExamined?: boolean;
    piExamined?: boolean;
    piPositiveSites?: number;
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

function encodePlaqueTrit(value: boolean | null): number {
  if (value === null) return 0;
  return value ? 2 : 1;
}

function decodePlaqueTrit(encoded: number): boolean | null {
  if (encoded === 0) return null;
  if (encoded === 1) return false;
  if (encoded === 2) return true;
  throw new Error('二维码包含无效的菌斑位点值');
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

function hasCoreToothDetailsV4(tooth: ToothData, fdi: number): boolean {
  return (
    tooth.mobility != null ||
    tooth.probing_depth_buccal.some((v) => v != null) ||
    tooth.probing_depth_lingual.some((v) => v != null) ||
    tooth.recession_buccal.some((v) => v != null) ||
    tooth.recession_lingual.some((v) => v != null) ||
    hasAnyFurcation(tooth, fdi)
  );
}

function hasToothDetails(tooth: ToothData, fdi: number): boolean {
  return (
    hasCoreToothDetailsV4(tooth, fdi)
    || hasToothBopData(tooth)
    || hasToothPiData(tooth)
    || hasToothKtwData(tooth)
    || hasToothSupData(tooth)
  );
}

function writeBoolTripleSection(
  writer: BitWriter,
  nonMissingTeeth: readonly number[],
  normalized: ChartData,
  buccalField: 'bleeding_buccal' | 'suppuration_buccal',
  lingualField: 'bleeding_lingual' | 'suppuration_lingual',
): void {
  for (const fdi of nonMissingTeeth) {
    const tooth = normalized[String(fdi)];
    const bArr = normalizeBoolTriple(tooth?.[buccalField]);
    writer.writeBits(bArr !== null ? 1 : 0, 1);
    if (bArr !== null) {
      for (let i = 0; i < 3; i += 1) {
        writer.writeBits(bArr[i] ? 1 : 0, 1);
      }
    }
    const lArr = normalizeBoolTriple(tooth?.[lingualField]);
    writer.writeBits(lArr !== null ? 1 : 0, 1);
    if (lArr !== null) {
      for (let i = 0; i < 3; i += 1) {
        writer.writeBits(lArr[i] ? 1 : 0, 1);
      }
    }
  }
}

function readBoolTripleSection(
  reader: BitReader,
  nonMissingTeeth: readonly number[],
  rawChart: ChartData,
  buccalField: 'bleeding_buccal' | 'suppuration_buccal',
  lingualField: 'bleeding_lingual' | 'suppuration_lingual',
): void {
  for (const fdi of nonMissingTeeth) {
    const hasB = reader.readBits(1) === 1;
    rawChart[String(fdi)][buccalField] = hasB
      ? [reader.readBits(1) === 1, reader.readBits(1) === 1, reader.readBits(1) === 1]
      : null;
    const hasL = reader.readBits(1) === 1;
    rawChart[String(fdi)][lingualField] = hasL
      ? [reader.readBits(1) === 1, reader.readBits(1) === 1, reader.readBits(1) === 1]
      : null;
  }
}

export function summarizeChart(chartData: ChartData): DecodedChartQrResult['summary'] {
  let recordedTeeth = 0;
  let missingTeeth = 0;
  let pd4PlusSites = 0;
  let bopSites = 0;
  let bopExamined = false;
  let piExamined = false;
  let piPositiveSites = 0;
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
    const bopB = normalizeBoolTriple(tooth.bleeding_buccal);
    if (bopB !== null) {
      bopExamined = true;
      for (const b of bopB) if (b) bopSites += 1;
    }
    const bopL = normalizeBoolTriple(tooth.bleeding_lingual);
    if (bopL !== null) {
      bopExamined = true;
      for (const b of bopL) if (b) bopSites += 1;
    }
    const plq = normalizePlaque(tooth.plaque);
    for (const p of plq) {
      if (p !== null) {
        piExamined = true;
        if (p) piPositiveSites += 1;
      }
    }
    const ktw = normalizeKtw(tooth.keratinized_tissue_width);
    if (ktw != null) {
      ktwRecordedTeeth += 1;
      if (ktw < 2) ktwLt2Teeth += 1;
    }
    const supB = normalizeBoolTriple(tooth.suppuration_buccal);
    if (supB !== null) {
      supExamined = true;
      for (const s of supB) if (s) supPositiveSites += 1;
    }
    const supL = normalizeBoolTriple(tooth.suppuration_lingual);
    if (supL !== null) {
      supExamined = true;
      for (const s of supL) if (s) supPositiveSites += 1;
    }
  }

  return {
    recordedTeeth,
    missingTeeth,
    pd4PlusSites,
    bopSites,
    bopExamined,
    piExamined,
    piPositiveSites,
    ktwRecordedTeeth,
    ktwLt2Teeth,
    supExamined,
    supPositiveSites,
  };
}

/** Encode periodontal chart data into a compressed PC1: v4 QR payload string. */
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
  const hasBopSection = nonMissingTeeth.some((fdi) => hasToothBopData(normalized[String(fdi)]));
  const bopAllNegative =
    hasBopSection
    && nonMissingTeeth.every((fdi) => {
      const t = normalized[String(fdi)];
      return (
        Array.isArray(t?.bleeding_buccal)
        && Array.isArray(t?.bleeding_lingual)
        && t.bleeding_buccal.every((v) => !v)
        && t.bleeding_lingual.every((v) => !v)
      );
    });
  const hasPiSection = nonMissingTeeth.some((fdi) => hasToothPiData(normalized[String(fdi)]));
  const piAllNegative =
    hasPiSection
    && nonMissingTeeth.every((fdi) => {
      const plq = normalizePlaque(normalized[String(fdi)]?.plaque);
      return plq.every((v) => v === false);
    });

  let flags = 0;
  if (withMeta) flags |= FLAG_HAS_META;
  if (hasKtwSection) flags |= FLAG_HAS_KTW;
  if (hasSupSection) flags |= FLAG_HAS_SUP;
  if (supAllNegative) flags |= FLAG_SUP_ALL_NEGATIVE;
  if (hasBopSection) flags |= FLAG_HAS_BOP;
  if (bopAllNegative) flags |= FLAG_BOP_ALL_NEGATIVE;
  if (hasPiSection) flags |= FLAG_HAS_PI;
  if (piAllNegative) flags |= FLAG_PI_ALL_NEGATIVE;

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
    const details = hasCoreToothDetailsV4(tooth, fdi);

    writer.writeBits(typeIdx, 3);
    writer.writeBits(details ? 1 : 0, 1);

    if (!details) continue;

    writer.writeBits(encodeNullableGrade(tooth.mobility), 3);
    const hasRecession =
      tooth.recession_buccal.some((v) => v != null) ||
      tooth.recession_lingual.some((v) => v != null);
    writer.writeBits(hasRecession ? 1 : 0, 1);

    const encodePd = (v: number | null) => (v == null ? 0 : clampInt(v, PD_MIN, PD_MAX) + 1);
    const encodeGm = (v: number | null) => (v == null ? 0 : clampInt(v, GM_MIN, GM_MAX) + 20);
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

  // v3+ extension: KTW (presence bitmap + 4-bit value 0..15)
  if (hasKtwSection) {
    for (const fdi of nonMissingTeeth) {
      const ktw = normalizeKtw(normalized[String(fdi)]?.keratinized_tissue_width);
      writer.writeBits(ktw != null ? 1 : 0, 1);
      if (ktw != null) {
        writer.writeBits(clampInt(ktw, KTW_MIN, KTW_MAX), 4);
      }
    }
  }

  // v3+ extension: SUP (all-negative compact flag OR per-side presence + 3 bits)
  if (hasSupSection && !supAllNegative) {
    writeBoolTripleSection(writer, nonMissingTeeth, normalized, 'suppuration_buccal', 'suppuration_lingual');
  }

  // v4 extension: BOP (all-negative compact flag OR per-side presence + 3 bits)
  if (hasBopSection && !bopAllNegative) {
    writeBoolTripleSection(writer, nonMissingTeeth, normalized, 'bleeding_buccal', 'bleeding_lingual');
  }

  // v4 extension: PI (all-negative compact flag OR per-tooth presence + 4 × 2-bit trits)
  if (hasPiSection && !piAllNegative) {
    for (const fdi of nonMissingTeeth) {
      const plq = normalizePlaque(normalized[String(fdi)]?.plaque);
      const present = plq.some((v) => v !== null);
      writer.writeBits(present ? 1 : 0, 1);
      if (present) {
        for (let i = 0; i < 4; i += 1) {
          writer.writeBits(encodePlaqueTrit(plq[i]), 2);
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

/** Decode a PC1: periodontal chart QR payload string (v1 / v2 / v3 / v4) back into ChartData and summary. */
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
  if (version !== 1 && version !== 2 && version !== 3 && version !== FORMAT_VERSION) {
    throw new Error(`不支持的检查表二维码版本: v${version}（请升级客户端以解码新指标）`);
  }

  const flags = reader.readByte();
  const hasMeta = (flags & FLAG_HAS_META) !== 0;
  const hasKtwSection = version >= 3 && (flags & FLAG_HAS_KTW) !== 0;
  const hasSupSection = version >= 3 && (flags & FLAG_HAS_SUP) !== 0;
  const supAllNegative = version >= 3 && (flags & FLAG_SUP_ALL_NEGATIVE) !== 0;
  const hasBopSection = version >= 4 && (flags & FLAG_HAS_BOP) !== 0;
  const bopAllNegative = version >= 4 && (flags & FLAG_BOP_ALL_NEGATIVE) !== 0;
  const hasPiSection = version >= 4 && (flags & FLAG_HAS_PI) !== 0;
  const piAllNegative = version >= 4 && (flags & FLAG_PI_ALL_NEGATIVE) !== 0;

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
    // Legacy v1/v2/v3 did not have unexamined BOP/PI states; keep their
    // boolean false arrays intact so historical negative exams stay examined.
    if (version <= 3) {
      tooth.bleeding_buccal = [false, false, false];
      tooth.bleeding_lingual = [false, false, false];
      tooth.plaque = [false, false, false, false];
    }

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

      if (version <= 3) {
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
      }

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
      readBoolTripleSection(reader, nonMissingTeeth, rawChart, 'suppuration_buccal', 'suppuration_lingual');
    }
  }

  if (hasBopSection) {
    if (bopAllNegative) {
      for (const fdi of nonMissingTeeth) {
        rawChart[String(fdi)].bleeding_buccal = [false, false, false];
        rawChart[String(fdi)].bleeding_lingual = [false, false, false];
      }
    } else {
      readBoolTripleSection(reader, nonMissingTeeth, rawChart, 'bleeding_buccal', 'bleeding_lingual');
    }
  }

  if (hasPiSection) {
    if (piAllNegative) {
      for (const fdi of nonMissingTeeth) {
        rawChart[String(fdi)].plaque = [false, false, false, false];
      }
    } else {
      for (const fdi of nonMissingTeeth) {
        const present = reader.readBits(1) === 1;
        if (present) {
          rawChart[String(fdi)].plaque = [
            decodePlaqueTrit(reader.readBits(2)),
            decodePlaqueTrit(reader.readBits(2)),
            decodePlaqueTrit(reader.readBits(2)),
            decodePlaqueTrit(reader.readBits(2)),
          ] as PlaqueQuad;
        }
      }
    }
  }

  if (reader.remainingBits >= 8) {
    throw new Error('二维码末尾存在多余数据');
  }

  // v2/v3/v4 decode blanks explicitly as null and zeros as measured 0, so bypass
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
