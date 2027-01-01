import { buildChartData, type ChartData } from '../types';
import { applyPerioDsl } from '../dsl/executor';
import { serializeChartToDsl } from '../dsl/serializer';
import type { ChartMeta, SerializeDslOptions } from '../dsl/types';
import {
  PiiDecryptError,
  createPiiEncryptionHeader,
  decryptPiiValue,
  deriveAesGcmKey,
  encodeUtf8,
  encryptPiiValue,
  formatPiiEncHeaderLine,
  isEncryptedPiiToken,
  parsePiiEncHeaderLine,
  sha256HexText,
} from './crypto';
import { decodePerioInputBytes, gzipPerioText } from './gzip';
import {
  DEFAULT_KDF_ITERATIONS,
  DEFAULT_PERIO_PACKAGE_LIMITS,
  type DecodePerioPackageOptions,
  type DecodePerioPackageResult,
  type DecodeSingleChartPerioResult,
  type EncodePerioPackageOptions,
  type EncodePerioPackageResult,
  type PerioPackageChart,
  type PerioPackageDiagnostic,
  type PerioPackageGender,
  type PerioPackageHeaderInfo,
  type PerioPackageLimits,
  type PerioPackageMergeStrategy,
  type PerioPackageMergedView,
  type PerioPackagePatient,
  type PerioPatientExportPackage,
  type PiiEncryptedField,
  type PiiEncryptionHeader,
  type SniffPerioFormatResult,
} from './types';

const EXPORT_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const MERGE_STRATEGIES = new Set<string>(['worst', 'latest', 'earliest']);
const ALLOWED_PATIENT_KEYS = new Set<string>([
  'record_no',
  'name',
  'gender',
  'birth_date',
  'phone',
  'id_card',
]);
const ALLOWED_MERGED_VIEW_KEYS = new Set<string>(['display_date', 'strategy', 'sources']);
const FORBIDDEN_OBJ_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

const MAX_RECORD_NO_LEN = 64;
const MAX_NAME_LEN = 128;
const MAX_BIRTH_DATE_LEN = 32;
const MAX_PHONE_LEN = 32;
const MAX_ID_CARD_LEN = 32;

function stripBomAndNormalizeLf(text: string): string {
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return withoutBom.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function isValidIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function resolveLimits(override?: Partial<PerioPackageLimits>): PerioPackageLimits {
  return { ...DEFAULT_PERIO_PACKAGE_LIMITS, ...(override ?? {}) };
}

function pushDiag(
  diags: PerioPackageDiagnostic[],
  fileName: string | undefined,
  severity: PerioPackageDiagnostic['severity'],
  code: string,
  fileLine: number,
  message: string,
  extra?: Partial<
    Pick<
      PerioPackageDiagnostic,
      'column' | 'patientRecordNo' | 'chartExportId' | 'chartLocalLine' | 'dslCode' | 'fixSuggestion'
    >
  >,
): void {
  diags.push({
    ...(fileName ? { fileName } : {}),
    severity,
    code,
    fileLine,
    message,
    ...(extra ?? {}),
  });
}

/**
 * Parse space-separated `key=value` tokens where `value` may be an RFC 8259
 * JSON double-quoted string or an unquoted non-whitespace token.
 * Uses a clean single-pass linear scanner (zero regex backtracking).
 */
function parseKeyValueTokens(
  raw: string,
): { pairs: Array<{ key: string; value: string; quoted: boolean; col: number }>; error?: string } {
  const pairs: Array<{ key: string; value: string; quoted: boolean; col: number }> = [];
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && (raw[i] === ' ' || raw[i] === '\t')) i += 1;
    if (i >= len) break;
    const keyStart = i;
    while (i < len && raw[i] !== '=' && raw[i] !== ' ' && raw[i] !== '\t') i += 1;
    if (i >= len || raw[i] !== '=') {
      return { pairs: [], error: `属性须为 key=value 格式（位置 ${keyStart + 1}）` };
    }
    const key = raw.slice(keyStart, i);
    if (!key || FORBIDDEN_OBJ_KEYS.has(key)) {
      return { pairs: [], error: `非法属性键 "${key}"` };
    }
    i += 1; // skip '='
    if (i >= len) {
      return { pairs: [], error: `属性 "${key}" 缺少值` };
    }
    let value: string;
    let quoted = false;
    if (raw[i] === '"') {
      quoted = true;
      const start = i;
      i += 1;
      let closed = false;
      while (i < len) {
        const ch = raw[i];
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === '"') {
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return { pairs: [], error: `属性 "${key}" 的双引号字符串未闭合` };
      }
      const literal = raw.slice(start, i);
      try {
        const parsed: unknown = JSON.parse(literal);
        if (typeof parsed !== 'string') {
          return { pairs: [], error: `属性 "${key}" 的值须为字符串` };
        }
        value = parsed;
      } catch {
        return { pairs: [], error: `属性 "${key}" 的 JSON 字符串转义无效` };
      }
      if (i < len && raw[i] !== ' ' && raw[i] !== '\t') {
        return { pairs: [], error: `属性 "${key}" 的双引号后缺少空格分隔` };
      }
    } else {
      const valStart = i;
      while (i < len && raw[i] !== ' ' && raw[i] !== '\t') i += 1;
      value = raw.slice(valStart, i);
      if (value.includes('"')) {
        return { pairs: [], error: `属性 "${key}" 含未转义引号` };
      }
    }
    pairs.push({ key, value, quoted, col: keyStart + 1 });
  }
  return { pairs };
}

function formatQuotedAttr(value: string): string {
  return JSON.stringify(value);
}

function formatPatientHeaderLine(fields: {
  record_no: string;
  name: string;
  gender: PerioPackageGender;
  birth_date: string;
  phone: string;
  id_card: string;
}): string {
  const parts = [
    `record_no=${formatQuotedAttr(fields.record_no)}`,
    `name=${formatQuotedAttr(fields.name)}`,
  ];
  if (fields.gender === 'male' || fields.gender === 'female') {
    parts.push(`gender=${fields.gender}`);
  }
  if (fields.birth_date) {
    const needsQuote = isEncryptedPiiToken(fields.birth_date) || /[\s"\\]/.test(fields.birth_date);
    parts.push(`birth_date=${needsQuote ? formatQuotedAttr(fields.birth_date) : fields.birth_date}`);
  }
  if (fields.phone) {
    parts.push(`phone=${formatQuotedAttr(fields.phone)}`);
  }
  if (fields.id_card) {
    parts.push(`id_card=${formatQuotedAttr(fields.id_card)}`);
  }
  return `=== patient ${parts.join(' ')}`;
}

/** Format sniffing by gzip magic bytes + leading non-empty/non-comment line. */
export function sniffPerioFormat(
  input: string | Uint8Array,
  limits?: Partial<PerioPackageLimits>,
): SniffPerioFormatResult {
  const resolved = resolveLimits(limits);
  const decoded = decodePerioInputBytes(input, resolved);
  if (decoded.error) {
    return { format: 'unknown', compressed: decoded.compressed, error: decoded.error.message };
  }
  const text = stripBomAndNormalizeLf(decoded.text);
  const lines = text.split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const pkgMatch = /^@perio-pkg\s+(\d+)\b/.exec(line);
    if (pkgMatch) {
      return {
        format: 'perio-pkg-v1',
        majorVersion: Number(pkgMatch[1]),
        compressed: decoded.compressed,
      };
    }
    const dslMatch = /^@perio\s+(\d+)\b/.exec(line);
    if (dslMatch) {
      return {
        format: 'perio-dsl-v2',
        majorVersion: Number(dslMatch[1]),
        compressed: decoded.compressed,
      };
    }
    if (line.startsWith('{')) {
      return { format: 'json', compressed: decoded.compressed };
    }
    break;
  }
  return { format: 'unknown', compressed: decoded.compressed };
}

function validateEncodePackage(pkg: PerioPatientExportPackage, limits: PerioPackageLimits): void {
  if (!pkg || pkg.format !== 'perio-chart-patient-export' || !Array.isArray(pkg.patients)) {
    throw new Error('无效的患者导出包对象');
  }
  if (pkg.patients.length < 1 || pkg.patients.length > limits.maxPatients) {
    throw new Error(`患者数量须在 1..${limits.maxPatients} 之间`);
  }
  for (const patient of pkg.patients) {
    if (!patient.record_no || !patient.record_no.trim()) {
      throw new Error('患者缺少病历号（record_no）');
    }
    if (!patient.name || !patient.name.trim()) {
      throw new Error(`患者 ${patient.record_no} 缺少姓名（name）`);
    }
    const charts = patient.charts ?? [];
    if (charts.length > limits.maxChartsPerPatient) {
      throw new Error(`患者 ${patient.record_no} 检查表数量超过上限 ${limits.maxChartsPerPatient}`);
    }
    const seenIds = new Set<string>();
    for (let i = 0; i < charts.length; i += 1) {
      const c = charts[i];
      if (!isValidIsoDate(c.chart_date)) {
        throw new Error(`患者 ${patient.record_no} 第 ${i + 1} 张检查表日期无效：${c.chart_date}`);
      }
      const eid = c.export_id && c.export_id.trim() ? c.export_id.trim() : `c${i}`;
      if (!EXPORT_ID_RE.test(eid)) {
        throw new Error(`检查表 export_id 非法：${eid}`);
      }
      if (seenIds.has(eid)) {
        throw new Error(`患者 ${patient.record_no} 存在重复的 export_id：${eid}`);
      }
      seenIds.add(eid);
    }
    const views = patient.merged_views ?? [];
    if (views.length > limits.maxMergedViewsPerPatient) {
      throw new Error(`患者 ${patient.record_no} 合并视图数量超过上限 ${limits.maxMergedViewsPerPatient}`);
    }
    const claimed = new Set<string>();
    for (const view of views) {
      const refs = [...new Set(view.source_refs ?? [])];
      if (refs.length < 2) {
        throw new Error(`患者 ${patient.record_no} 合并视图源检查少于 2 张`);
      }
      for (const ref of refs) {
        if (!seenIds.has(ref)) {
          throw new Error(`患者 ${patient.record_no} 合并视图引用了不存在的检查表：${ref}`);
        }
        if (claimed.has(ref)) {
          throw new Error(`患者 ${patient.record_no} 合并视图存在同源占用冲突：${ref}`);
        }
        claimed.add(ref);
      }
      if (!MERGE_STRATEGIES.has(view.strategy)) {
        throw new Error(`患者 ${patient.record_no} 合并策略无效：${view.strategy}`);
      }
      if (!isValidIsoDate(view.display_date)) {
        throw new Error(`患者 ${patient.record_no} 合并视图展示日期无效：${view.display_date}`);
      }
      for (const targetRef of Object.values(view.resolutions ?? {})) {
        if (!refs.includes(targetRef)) {
          throw new Error(`患者 ${patient.record_no} 合并裁决引用了源之外的检查表：${targetRef}`);
        }
      }
    }
  }
}

/**
 * Encode a `PatientExportPackage` into a canonical UTF-8 LF `.perio` envelope.
 * - Clinical content (PerioDSL 2.0, `gender`, chart blocks, merged_view rules) is always plaintext.
 * - When `passphrase` is provided, only the 5 PII keys (`record_no`, `name`, `birth_date`,
 *   `phone`, `id_card`) are encrypted with PBKDF2-SHA256 + AES-256-GCM bound by per-patient/field AAD.
 * - Appends `@end sha256:<hex>` covering every byte from `@perio-pkg 1\n` through the `\n` before `@end`.
 */
export async function encodePerioPackage(
  pkg: PerioPatientExportPackage,
  options: EncodePerioPackageOptions = {},
): Promise<EncodePerioPackageResult> {
  const limits = DEFAULT_PERIO_PACKAGE_LIMITS;
  validateEncodePackage(pkg, limits);

  const compact = options.compact !== false;
  const exportedAt = options.exportedAt ?? pkg.exported_at ?? new Date().toISOString();
  const passphrase = options.passphrase && options.passphrase.length > 0 ? options.passphrase : undefined;

  let piiEncHeader: PiiEncryptionHeader | undefined;
  let cryptoKey: CryptoKey | undefined;
  if (passphrase !== undefined) {
    const { header, saltBytes } = createPiiEncryptionHeader(
      options.kdfIterations ?? DEFAULT_KDF_ITERATIONS,
    );
    piiEncHeader = header;
    cryptoKey = await deriveAesGcmKey(passphrase, saltBytes, header.iter);
  }

  const lines: string[] = [
    '@perio-pkg 1',
    `@exported_at ${exportedAt}`,
  ];
  if (options.source && options.source.trim()) {
    lines.push(`@source ${options.source.trim().replace(/[\r\n]+/g, ' ')}`);
  }
  lines.push(`@compact ${compact ? 'true' : 'false'}`);
  if (piiEncHeader) {
    lines.push(formatPiiEncHeaderLine(piiEncHeader));
  }
  lines.push('');

  for (let pIdx = 0; pIdx < pkg.patients.length; pIdx += 1) {
    const p = pkg.patients[pIdx];
    const rawPii: Record<PiiEncryptedField, string> = {
      record_no: p.record_no.trim(),
      name: p.name.trim(),
      birth_date: (p.birth_date ?? '').trim(),
      phone: (p.phone ?? '').trim(),
      id_card: (p.id_card ?? '').trim(),
    };

    const outPii: Record<PiiEncryptedField, string> = { ...rawPii };
    if (cryptoKey) {
      outPii.record_no = await encryptPiiValue(cryptoKey, rawPii.record_no, pIdx, 'record_no');
      outPii.name = await encryptPiiValue(cryptoKey, rawPii.name, pIdx, 'name');
      if (rawPii.birth_date) {
        outPii.birth_date = await encryptPiiValue(cryptoKey, rawPii.birth_date, pIdx, 'birth_date');
      }
      if (rawPii.phone) {
        outPii.phone = await encryptPiiValue(cryptoKey, rawPii.phone, pIdx, 'phone');
      }
      if (rawPii.id_card) {
        outPii.id_card = await encryptPiiValue(cryptoKey, rawPii.id_card, pIdx, 'id_card');
      }
    }

    lines.push(
      formatPatientHeaderLine({
        record_no: outPii.record_no,
        name: outPii.name,
        gender: p.gender === 'male' || p.gender === 'female' ? p.gender : '',
        birth_date: outPii.birth_date,
        phone: outPii.phone,
        id_card: outPii.id_card,
      }),
    );

    const charts = p.charts ?? [];
    const exportIds: string[] = [];
    for (let cIdx = 0; cIdx < charts.length; cIdx += 1) {
      const c = charts[cIdx];
      const exportId = c.export_id && c.export_id.trim() ? c.export_id.trim() : `c${cIdx}`;
      exportIds.push(exportId);
      const meta: ChartMeta = {
        date: c.chart_date,
        bl: c.bone_loss_percent ?? null,
        smoking: c.smoking || undefined,
        cigs: c.smoking_cigs_per_day ?? undefined,
        systemic: c.systemic || undefined,
        hba1c: c.hba1c ?? undefined,
        items: c.visible_items ?? undefined,
      };
      const dsl = serializeChartToDsl(c.data ?? {}, { compact, meta, includeHeader: true });
      lines.push(`--- chart id=${exportId}`);
      lines.push(dsl);
    }

    const views = p.merged_views ?? [];
    for (const view of views) {
      const refs = [...new Set(view.source_refs)];
      lines.push(
        `--- merged_view display_date=${view.display_date} strategy=${view.strategy} sources=${refs.join(',')}`,
      );
      const resKeys = Object.keys(view.resolutions ?? {}).sort();
      for (const k of resKeys) {
        lines.push(`resolve ${k}=${view.resolutions[k]}`);
      }
    }
    lines.push('');
  }

  const bodyBeforeEnd = `${lines.join('\n')}\n`;
  const sha256 = await sha256HexText(bodyBeforeEnd);
  const fullText = `${bodyBeforeEnd}@end sha256:${sha256}\n`;
  const compressed = options.compress === true;
  const bytes = compressed ? gzipPerioText(fullText) : encodeUtf8(fullText);

  return {
    text: fullText,
    bytes,
    sha256,
    encrypted: Boolean(piiEncHeader),
    compressed,
  };
}

interface RawPatientBlock {
  headerLine: number;
  patientIndex: number;
  attrs: Record<string, string>;
  charts: Array<{
    headerLine: number;
    bodyStartLine: number;
    exportId: string;
    bodyLines: string[];
  }>;
  mergedViews: Array<{
    headerLine: number;
    displayDate: string;
    strategy: string;
    sourceRefs: string[];
    resolutions: Array<{ line: number; key: string; value: string }>;
  }>;
}

/**
 * Decode and atomically validate a `.perio` or `.perio.gz` archive package.
 * Never returns partial patient/chart data on checksum mismatch, missing/wrong
 * passphrase, broken merged-view reference, or clinical DSL hard error.
 */
export async function decodePerioPackage(
  input: string | Uint8Array,
  options: DecodePerioPackageOptions = {},
): Promise<DecodePerioPackageResult> {
  const limits = resolveLimits(options.limits);
  const fileName = options.fileName;
  const diagnostics: PerioPackageDiagnostic[] = [];
  const headerInfo: PerioPackageHeaderInfo = {};

  const fail = (
    overrides: Partial<
      Pick<DecodePerioPackageResult, 'requiresPassphrase' | 'encrypted' | 'compressed' | 'sha256'>
    > = {},
  ): DecodePerioPackageResult => ({
    ok: false,
    package: null,
    diagnostics,
    requiresPassphrase: overrides.requiresPassphrase ?? false,
    encrypted: overrides.encrypted ?? Boolean(headerInfo.piiEnc),
    compressed: overrides.compressed ?? false,
    sha256: overrides.sha256 ?? null,
    header: headerInfo,
  });

  const decodedBytes = decodePerioInputBytes(input, limits);
  if (decodedBytes.error) {
    pushDiag(diagnostics, fileName, 'error', decodedBytes.error.code, 1, decodedBytes.error.message);
    return fail({ compressed: decodedBytes.compressed });
  }
  const compressed = decodedBytes.compressed;
  const text = stripBomAndNormalizeLf(decodedBytes.text);
  const lines = text.split('\n');

  // Drop a single trailing empty element produced by ending `\n`.
  const logicalLines =
    lines.length > 0 && lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines;

  if (logicalLines.length === 0) {
    pushDiag(diagnostics, fileName, 'error', 'EMPTY_PACKAGE', 1, '.perio 文件为空');
    return fail({ compressed });
  }

  // Locate and verify trailing `@end sha256:<hex>` before parsing body.
  let endIndex = logicalLines.length - 1;
  while (endIndex >= 0 && logicalLines[endIndex].trim() === '') endIndex -= 1;
  if (endIndex < 0) {
    pushDiag(diagnostics, fileName, 'error', 'EMPTY_PACKAGE', 1, '.perio 文件为空');
    return fail({ compressed });
  }
  const endLineRaw = logicalLines[endIndex].trim();
  const endLineNumber = endIndex + 1;
  const endMatch = /^@end\s+sha256:([0-9a-fA-F]+)$/.exec(endLineRaw);
  if (!endMatch) {
    pushDiag(
      diagnostics,
      fileName,
      'error',
      endLineRaw.startsWith('@end') ? 'CHECKSUM_INVALID' : 'CHECKSUM_MISSING',
      endLineNumber,
      endLineRaw.startsWith('@end')
        ? '@end 校验和行格式无效（期望 @end sha256:<64位小写hex>）'
        : '缺少文件尾 @end sha256:... 完整性校验行',
    );
    return fail({ compressed });
  }
  const expectedSha = endMatch[1];
  if (!SHA256_HEX_RE.test(expectedSha)) {
    pushDiag(
      diagnostics,
      fileName,
      'error',
      'CHECKSUM_INVALID',
      endLineNumber,
      'SHA-256 校验和须为 64 位小写十六进制',
    );
    return fail({ compressed });
  }
  const bodyBeforeEnd = endIndex === 0 ? '' : `${logicalLines.slice(0, endIndex).join('\n')}\n`;
  const actualSha = await sha256HexText(bodyBeforeEnd);
  if (actualSha !== expectedSha) {
    pushDiag(
      diagnostics,
      fileName,
      'error',
      'CHECKSUM_MISMATCH',
      endLineNumber,
      '文件完整性校验失败（SHA-256 不匹配），文件可能被篡改或截断',
    );
    return fail({ compressed, sha256: actualSha });
  }

  // Verify magic header on line 1.
  const firstLine = logicalLines[0].trim();
  const magicMatch = /^@perio-pkg\s+(\d+)\s*$/.exec(firstLine);
  if (!magicMatch) {
    if (/^@perio\s+\d+\b/.test(firstLine)) {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'SINGLE_CHART_FILE',
        1,
        '检测到单表纯 PerioDSL 2.0（@perio 2）文件，非档案封包（@perio-pkg 1）',
      );
    } else {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'INVALID_HEADER',
        1,
        '文件首行须为 @perio-pkg 1',
      );
    }
    return fail({ compressed, sha256: actualSha });
  }
  const majorVersion = Number(magicMatch[1]);
  headerInfo.majorVersion = majorVersion;
  if (majorVersion !== 1) {
    pushDiag(
      diagnostics,
      fileName,
      'error',
      'UNSUPPORTED_PACKAGE_VERSION',
      1,
      `不支持的 .perio 档案包版本：${majorVersion}（当前仅支持版本 1）`,
    );
    return fail({ compressed, sha256: actualSha });
  }

  // Linear state-machine scan over lines [1 .. endIndex - 1].
  let state: 'header' | 'patient' | 'chart' | 'merged_view' = 'header';
  const rawPatients: RawPatientBlock[] = [];
  let currentPatient: RawPatientBlock | null = null;
  let currentChart: RawPatientBlock['charts'][number] | null = null;
  let currentView: RawPatientBlock['mergedViews'][number] | null = null;
  let piiSaltBytes: Uint8Array | undefined;
  let sawAnyEncryptedToken = false;

  for (let idx = 1; idx < endIndex; idx += 1) {
    const rawLine = logicalLines[idx];
    const fileLine = idx + 1;

    if (rawLine.startsWith('=== patient')) {
      const rest = rawLine.slice('=== patient'.length);
      if (rest.length > 0 && rest[0] !== ' ' && rest[0] !== '\t') {
        pushDiag(diagnostics, fileName, 'error', 'SYNTAX_ERROR', fileLine, '=== patient 行格式无效');
        return fail({ compressed, sha256: actualSha });
      }
      if (rawPatients.length >= limits.maxPatients) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'INPUT_LIMIT_EXCEEDED',
          fileLine,
          `患者数量超过上限（${limits.maxPatients}）`,
        );
        return fail({ compressed, sha256: actualSha });
      }
      const kv = parseKeyValueTokens(rest);
      if (kv.error) {
        pushDiag(diagnostics, fileName, 'error', 'SYNTAX_ERROR', fileLine, `患者头解析失败：${kv.error}`);
        return fail({ compressed, sha256: actualSha });
      }
      const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
      for (const pair of kv.pairs) {
        if (!ALLOWED_PATIENT_KEYS.has(pair.key)) {
          pushDiag(
            diagnostics,
            fileName,
            'error',
            'UNKNOWN_PATIENT_KEY',
            fileLine,
            `患者头含未知键 "${pair.key}"`,
            { column: pair.col },
          );
          return fail({ compressed, sha256: actualSha });
        }
        if (isEncryptedPiiToken(pair.value)) sawAnyEncryptedToken = true;
        attrs[pair.key] = pair.value;
      }
      currentPatient = {
        headerLine: fileLine,
        patientIndex: rawPatients.length,
        attrs,
        charts: [],
        mergedViews: [],
      };
      rawPatients.push(currentPatient);
      currentChart = null;
      currentView = null;
      state = 'patient';
      continue;
    }

    if (rawLine.startsWith('--- chart')) {
      if (!currentPatient) {
        pushDiag(diagnostics, fileName, 'error', 'SYNTAX_ERROR', fileLine, '--- chart 必须位于 === patient 块内');
        return fail({ compressed, sha256: actualSha });
      }
      const rest = rawLine.slice('--- chart'.length);
      if (currentPatient.charts.length >= limits.maxChartsPerPatient) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'INPUT_LIMIT_EXCEEDED',
          fileLine,
          `单患者检查表数量超过上限（${limits.maxChartsPerPatient}）`,
        );
        return fail({ compressed, sha256: actualSha });
      }
      const kv = parseKeyValueTokens(rest);
      if (kv.error || kv.pairs.length !== 1 || kv.pairs[0].key !== 'id') {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'SYNTAX_ERROR',
          fileLine,
          '--- chart 行须为 --- chart id=<export_id>',
        );
        return fail({ compressed, sha256: actualSha });
      }
      const exportId = kv.pairs[0].value;
      if (!EXPORT_ID_RE.test(exportId)) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'INVALID_EXPORT_ID',
          fileLine,
          `检查表 export_id 非法：${exportId}`,
          { chartExportId: exportId },
        );
        return fail({ compressed, sha256: actualSha });
      }
      currentChart = {
        headerLine: fileLine,
        bodyStartLine: fileLine + 1,
        exportId,
        bodyLines: [],
      };
      currentPatient.charts.push(currentChart);
      currentView = null;
      state = 'chart';
      continue;
    }

    if (rawLine.startsWith('--- merged_view')) {
      if (!currentPatient) {
        pushDiag(diagnostics, fileName, 'error', 'SYNTAX_ERROR', fileLine, '--- merged_view 必须位于 === patient 块内');
        return fail({ compressed, sha256: actualSha });
      }
      if (currentPatient.mergedViews.length >= limits.maxMergedViewsPerPatient) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'INPUT_LIMIT_EXCEEDED',
          fileLine,
          `单患者合并视图数量超过上限（${limits.maxMergedViewsPerPatient}）`,
        );
        return fail({ compressed, sha256: actualSha });
      }
      const rest = rawLine.slice('--- merged_view'.length);
      const kv = parseKeyValueTokens(rest);
      if (kv.error) {
        pushDiag(diagnostics, fileName, 'error', 'SYNTAX_ERROR', fileLine, `合并视图头解析失败：${kv.error}`);
        return fail({ compressed, sha256: actualSha });
      }
      const map: Record<string, string> = Object.create(null) as Record<string, string>;
      for (const pair of kv.pairs) {
        if (!ALLOWED_MERGED_VIEW_KEYS.has(pair.key)) {
          pushDiag(
            diagnostics,
            fileName,
            'error',
            'SYNTAX_ERROR',
            fileLine,
            `合并视图头含未知键 "${pair.key}"`,
          );
          return fail({ compressed, sha256: actualSha });
        }
        map[pair.key] = pair.value;
      }
      currentView = {
        headerLine: fileLine,
        displayDate: map.display_date ?? '',
        strategy: map.strategy ?? '',
        sourceRefs: (map.sources ?? '').split(',').map((s) => s.trim()).filter(Boolean),
        resolutions: [],
      };
      currentPatient.mergedViews.push(currentView);
      currentChart = null;
      state = 'merged_view';
      continue;
    }

    if (state === 'header') {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('@exported_at ')) {
        headerInfo.exportedAt = trimmed.slice('@exported_at '.length).trim();
      } else if (trimmed.startsWith('@source ')) {
        headerInfo.source = trimmed.slice('@source '.length).trim();
      } else if (trimmed.startsWith('@compact ')) {
        const val = trimmed.slice('@compact '.length).trim();
        if (val !== 'true' && val !== 'false') {
          pushDiag(diagnostics, fileName, 'error', 'INVALID_HEADER', fileLine, `@compact 值无效：${val}`);
          return fail({ compressed, sha256: actualSha });
        }
        headerInfo.compact = val === 'true';
      } else if (trimmed.startsWith('@pii-enc ')) {
        if (headerInfo.piiEnc) {
          pushDiag(diagnostics, fileName, 'error', 'INVALID_HEADER', fileLine, '重复的 @pii-enc 指令');
          return fail({ compressed, sha256: actualSha });
        }
        const parsedEnc = parsePiiEncHeaderLine(trimmed.slice('@pii-enc '.length));
        if (parsedEnc.error || !parsedEnc.header || !parsedEnc.saltBytes) {
          pushDiag(
            diagnostics,
            fileName,
            'error',
            'INVALID_PII_ENC_HEADER',
            fileLine,
            parsedEnc.error ?? '@pii-enc 指令无效',
          );
          return fail({ compressed, sha256: actualSha });
        }
        headerInfo.piiEnc = parsedEnc.header;
        piiSaltBytes = parsedEnc.saltBytes;
      } else if (/^@x-[a-z0-9_-]+\b/i.test(trimmed)) {
        pushDiag(
          diagnostics,
          fileName,
          'info',
          'UNKNOWN_EXTENSION_HEADER',
          fileLine,
          `忽略未知扩展头指令：${trimmed.split(/\s+/)[0]}`,
        );
      } else {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'UNKNOWN_HEADER_DIRECTIVE',
          fileLine,
          `文件头含未知指令：${trimmed.split(/\s+/)[0]}`,
        );
        return fail({ compressed, sha256: actualSha });
      }
      continue;
    }

    if (state === 'chart' && currentChart) {
      currentChart.bodyLines.push(rawLine);
      continue;
    }

    if (state === 'merged_view' && currentView) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (!trimmed.startsWith('resolve ')) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'SYNTAX_ERROR',
          fileLine,
          `合并视图块内含非法语句：${trimmed}`,
        );
        return fail({ compressed, sha256: actualSha });
      }
      const assign = trimmed.slice('resolve '.length).trim();
      const eq = assign.indexOf('=');
      if (eq <= 0 || eq === assign.length - 1) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'SYNTAX_ERROR',
          fileLine,
          `resolve 语句须为 resolve <conflictKey>=<export_id>`,
        );
        return fail({ compressed, sha256: actualSha });
      }
      const key = assign.slice(0, eq).trim();
      const value = assign.slice(eq + 1).trim();
      if (FORBIDDEN_OBJ_KEYS.has(key)) {
        pushDiag(diagnostics, fileName, 'error', 'SYNTAX_ERROR', fileLine, `resolve 含非法键 "${key}"`);
        return fail({ compressed, sha256: actualSha });
      }
      currentView.resolutions.push({ line: fileLine, key, value });
      continue;
    }

    if (state === 'patient') {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      pushDiag(diagnostics, fileName, 'error', 'SYNTAX_ERROR', fileLine, `患者块内含意外内容：${trimmed}`);
      return fail({ compressed, sha256: actualSha });
    }
  }

  if (!headerInfo.exportedAt) {
    pushDiag(diagnostics, fileName, 'error', 'MISSING_EXPORTED_AT', 1, '文件头缺少必填的 @exported_at 指令');
    return fail({ compressed, sha256: actualSha });
  }
  if (rawPatients.length === 0) {
    pushDiag(diagnostics, fileName, 'error', 'EMPTY_PACKAGE', 1, '.perio 档案包不包含任何患者记录');
    return fail({ compressed, sha256: actualSha });
  }

  const encrypted = Boolean(headerInfo.piiEnc) || sawAnyEncryptedToken;
  if (sawAnyEncryptedToken && !headerInfo.piiEnc) {
    pushDiag(
      diagnostics,
      fileName,
      'error',
      'INVALID_PII_ENC_HEADER',
      1,
      '检测到加密隐私字段但缺少 @pii-enc 文件头',
    );
    return fail({ encrypted: true, compressed, sha256: actualSha });
  }

  let cryptoKey: CryptoKey | undefined;
  if (headerInfo.piiEnc && piiSaltBytes) {
    if (!options.passphrase || options.passphrase.length === 0) {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'PII_PASSPHRASE_REQUIRED',
        1,
        '此 .perio 文件的隐私字段已加密，请输入口令解密后导入',
      );
      return fail({ requiresPassphrase: true, encrypted: true, compressed, sha256: actualSha });
    }
    try {
      cryptoKey = await deriveAesGcmKey(options.passphrase, piiSaltBytes, headerInfo.piiEnc.iter);
    } catch {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'PII_DECRYPT_FAILED',
        1,
        '隐私解密密钥派生失败',
      );
      return fail({ requiresPassphrase: true, encrypted: true, compressed, sha256: actualSha });
    }
  }

  // Decrypt PII & parse all chart DSL blocks + validate merged views atomically.
  const patients: PerioPackagePatient[] = [];

  for (const rawPatient of rawPatients) {
    const pIdx = rawPatient.patientIndex;
    const resolveField = async (field: PiiEncryptedField): Promise<string> => {
      const rawVal = rawPatient.attrs[field];
      if (rawVal === undefined) return '';
      if (cryptoKey) {
        if (!isEncryptedPiiToken(rawVal)) {
          // Required fields (record_no, name) and any non-empty optional PII field must be encrypted in encrypted mode.
          if (rawVal.length > 0) {
            throw new PiiDecryptError(`加密模式下隐私字段 "${field}" 未加密，已拒绝导入`);
          }
          return '';
        }
        return decryptPiiValue(cryptoKey, rawVal, pIdx, field);
      }
      return rawVal;
    };

    let recordNo: string;
    let name: string;
    let birthDate: string;
    let phone: string;
    let idCard: string;
    try {
      recordNo = (await resolveField('record_no')).trim();
      name = (await resolveField('name')).trim();
      birthDate = (await resolveField('birth_date')).trim();
      phone = (await resolveField('phone')).trim();
      idCard = (await resolveField('id_card')).trim();
    } catch (err) {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'PII_DECRYPT_FAILED',
        rawPatient.headerLine,
        err instanceof PiiDecryptError ? err.message : '隐私解密口令错误或密文已损坏',
      );
      return fail({ requiresPassphrase: true, encrypted: true, compressed, sha256: actualSha });
    }

    if (!recordNo || recordNo.length > MAX_RECORD_NO_LEN) {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'INVALID_PATIENT_FIELD',
        rawPatient.headerLine,
        `患者病历号（record_no）缺失或超过 ${MAX_RECORD_NO_LEN} 字符`,
      );
    }
    if (!name || name.length > MAX_NAME_LEN) {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'INVALID_PATIENT_FIELD',
        rawPatient.headerLine,
        `患者姓名（name）缺失或超过 ${MAX_NAME_LEN} 字符`,
        { patientRecordNo: recordNo || undefined },
      );
    }
    const rawGender = rawPatient.attrs.gender ?? '';
    if (rawGender !== '' && rawGender !== 'male' && rawGender !== 'female') {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'INVALID_PATIENT_FIELD',
        rawPatient.headerLine,
        `患者性别值无效：${rawGender}`,
        { patientRecordNo: recordNo || undefined },
      );
    }
    if (birthDate.length > MAX_BIRTH_DATE_LEN) {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'INVALID_PATIENT_FIELD',
        rawPatient.headerLine,
        `患者出生日期超过 ${MAX_BIRTH_DATE_LEN} 字符`,
        { patientRecordNo: recordNo || undefined },
      );
    }
    if (phone.length > MAX_PHONE_LEN) {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'INVALID_PATIENT_FIELD',
        rawPatient.headerLine,
        `患者电话超过 ${MAX_PHONE_LEN} 字符`,
        { patientRecordNo: recordNo || undefined },
      );
    }
    if (idCard.length > MAX_ID_CARD_LEN) {
      pushDiag(
        diagnostics,
        fileName,
        'error',
        'INVALID_PATIENT_FIELD',
        rawPatient.headerLine,
        `患者身份证号超过 ${MAX_ID_CARD_LEN} 字符`,
        { patientRecordNo: recordNo || undefined },
      );
    }

    const charts: PerioPackageChart[] = [];
    const knownExportIds = new Set<string>();
    for (const rawChart of rawPatient.charts) {
      if (knownExportIds.has(rawChart.exportId)) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'DUPLICATE_EXPORT_ID',
          rawChart.headerLine,
          `患者 ${recordNo} 的导出包中 export_id 重复：${rawChart.exportId}`,
          { patientRecordNo: recordNo, chartExportId: rawChart.exportId },
        );
        continue;
      }
      knownExportIds.add(rawChart.exportId);

      // Trim trailing blank lines inside the chart body (keep leading lines intact for line math).
      const bodyLines = [...rawChart.bodyLines];
      while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].trim() === '') {
        bodyLines.pop();
      }
      const dslText = bodyLines.join('\n');
      const dslRes = applyPerioDsl(dslText, {
        mode: 'strict',
        atomic: true,
        defaultWriteMode: 'ovr',
        extensions: [],
      });
      for (const d of dslRes.diagnostics) {
        if (d.severity === 'info') continue;
        pushDiag(
          diagnostics,
          fileName,
          d.severity,
          d.severity === 'error' ? 'DSL_PARSE_ERROR' : 'DSL_WARNING',
          rawChart.bodyStartLine + d.line - 1,
          d.message,
          {
            column: d.column,
            patientRecordNo: recordNo,
            chartExportId: rawChart.exportId,
            chartLocalLine: d.line,
            dslCode: d.code,
            fixSuggestion: d.fixSuggestion,
          },
        );
      }
      if (!dslRes.applied) {
        if (!dslRes.diagnostics.some((d) => d.severity === 'error')) {
          pushDiag(
            diagnostics,
            fileName,
            'error',
            'DSL_PARSE_ERROR',
            rawChart.headerLine,
            `检查块 ${rawChart.exportId} 解析失败`,
            { patientRecordNo: recordNo, chartExportId: rawChart.exportId },
          );
        }
        continue;
      }
      const chartDate = dslRes.meta.date ?? '';
      if (!chartDate || !isValidIsoDate(chartDate)) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'MISSING_CHART_DATE',
          rawChart.headerLine,
          `检查块 ${rawChart.exportId} 缺少有效的 @meta date=YYYY-MM-DD`,
          { patientRecordNo: recordNo, chartExportId: rawChart.exportId },
        );
        continue;
      }
      charts.push({
        export_id: rawChart.exportId,
        chart_date: chartDate,
        data: buildChartData(dslRes.chartData, { legacyZeroBlank: false }),
        bone_loss_percent: dslRes.meta.bl ?? null,
        smoking: (dslRes.meta.smoking ?? '') as PerioPackageChart['smoking'],
        ...(dslRes.meta.cigs != null ? { smoking_cigs_per_day: dslRes.meta.cigs } : { smoking_cigs_per_day: null }),
        systemic: (dslRes.meta.systemic ?? '') as PerioPackageChart['systemic'],
        ...(dslRes.meta.hba1c != null ? { hba1c: dslRes.meta.hba1c } : { hba1c: null }),
        visible_items: dslRes.meta.items ? [...dslRes.meta.items] : null,
      });
    }

    const mergedViews: PerioPackageMergedView[] = [];
    const claimedRefs = new Set<string>();
    for (const rawView of rawPatient.mergedViews) {
      const uniqueRefs = [...new Set(rawView.sourceRefs)];
      if (uniqueRefs.length < 2) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'BROKEN_MERGED_VIEW_REF',
          rawView.headerLine,
          `患者 ${recordNo} 合并视图源检查少于 2 张`,
          { patientRecordNo: recordNo },
        );
        continue;
      }
      let refOk = true;
      for (const ref of uniqueRefs) {
        if (!knownExportIds.has(ref)) {
          pushDiag(
            diagnostics,
            fileName,
            'error',
            'BROKEN_MERGED_VIEW_REF',
            rawView.headerLine,
            `患者 ${recordNo} 合并视图引用了不存在的检查表：${ref}`,
            { patientRecordNo: recordNo },
          );
          refOk = false;
        } else if (claimedRefs.has(ref)) {
          pushDiag(
            diagnostics,
            fileName,
            'error',
            'BROKEN_MERGED_VIEW_REF',
            rawView.headerLine,
            `患者 ${recordNo} 同一检查表 ${ref} 被多个合并视图占用`,
            { patientRecordNo: recordNo },
          );
          refOk = false;
        }
      }
      if (!MERGE_STRATEGIES.has(rawView.strategy)) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'INVALID_MERGED_VIEW',
          rawView.headerLine,
          `患者 ${recordNo} 合并策略无效：${rawView.strategy}`,
          { patientRecordNo: recordNo },
        );
        refOk = false;
      }
      if (!isValidIsoDate(rawView.displayDate)) {
        pushDiag(
          diagnostics,
          fileName,
          'error',
          'INVALID_MERGED_VIEW',
          rawView.headerLine,
          `患者 ${recordNo} 合并视图展示日期无效：${rawView.displayDate}`,
          { patientRecordNo: recordNo },
        );
        refOk = false;
      }
      const resolutions: Record<string, string> = Object.create(null) as Record<string, string>;
      for (const r of rawView.resolutions) {
        if (!uniqueRefs.includes(r.value)) {
          pushDiag(
            diagnostics,
            fileName,
            'error',
            'BROKEN_MERGED_VIEW_REF',
            r.line,
            `合并裁决 ${r.key}=${r.value} 引用了源之外的检查表`,
            { patientRecordNo: recordNo },
          );
          refOk = false;
        } else {
          resolutions[r.key] = r.value;
        }
      }
      if (!refOk) continue;
      for (const ref of uniqueRefs) claimedRefs.add(ref);
      // Convert null-prototype map to plain JSON-safe object.
      const plainResolutions: Record<string, string> = {};
      for (const k of Object.keys(resolutions).sort()) {
        plainResolutions[k] = resolutions[k];
      }
      mergedViews.push({
        source_refs: uniqueRefs,
        display_date: rawView.displayDate,
        strategy: rawView.strategy as PerioPackageMergeStrategy,
        resolutions: plainResolutions,
      });
    }

    patients.push({
      record_no: recordNo,
      name,
      gender: (rawGender === 'male' || rawGender === 'female' ? rawGender : '') as PerioPackageGender,
      birth_date: birthDate,
      ...(phone ? { phone } : {}),
      ...(idCard ? { id_card: idCard } : {}),
      charts,
      merged_views: mergedViews,
    });
  }

  if (diagnostics.some((d) => d.severity === 'error')) {
    return fail({ encrypted, compressed, sha256: actualSha });
  }

  return {
    ok: true,
    package: {
      format: 'perio-chart-patient-export',
      schema_version: 4,
      exported_at: headerInfo.exportedAt,
      patients,
    },
    diagnostics,
    requiresPassphrase: false,
    encrypted,
    compressed,
    sha256: actualSha,
    header: headerInfo,
  };
}

/**
 * Encode a single chart as pure PII-free PerioDSL 2.0 text (`@perio 2`).
 * Used by mobile single-chart share/export and web single-chart export.
 */
export function encodeSingleChartPerio(
  chartData: ChartData,
  meta?: ChartMeta,
  options: Omit<SerializeDslOptions, 'meta' | 'includeHeader'> = {},
): string {
  const safeMeta: ChartMeta | undefined = meta
    ? {
        ...(meta.date ? { date: meta.date } : {}),
        ...(meta.bl != null ? { bl: meta.bl } : {}),
        ...(meta.smoking ? { smoking: meta.smoking } : {}),
        ...(meta.cigs != null ? { cigs: meta.cigs } : {}),
        ...(meta.systemic ? { systemic: meta.systemic } : {}),
        ...(meta.hba1c != null ? { hba1c: meta.hba1c } : {}),
        ...(meta.items && meta.items.length > 0 ? { items: meta.items } : {}),
      }
    : undefined;
  return `${serializeChartToDsl(chartData, {
    compact: options.compact !== false,
    meta: safeMeta,
    includeHeader: true,
  })}\n`;
}

/**
 * Decode a single chart pure PerioDSL 2.0 `.perio` text (`@perio 2`).
 * Strictly rejects `@perio-pkg` archives, PII meta keys, extensions, and out-of-bounds values.
 */
export function decodeSingleChartPerio(
  input: string | Uint8Array,
  options: { fileName?: string; baseChart?: ChartData; baseMeta?: ChartMeta; limits?: Partial<PerioPackageLimits> } = {},
): DecodeSingleChartPerioResult {
  const limits = resolveLimits(options.limits);
  const fileName = options.fileName;
  const diagnostics: PerioPackageDiagnostic[] = [];

  const decoded = decodePerioInputBytes(input, limits);
  if (decoded.error) {
    pushDiag(diagnostics, fileName, 'error', decoded.error.code, 1, decoded.error.message);
    return { ok: false, chartData: null, meta: {}, diagnostics };
  }
  const text = stripBomAndNormalizeLf(decoded.text);
  const firstNonEmpty = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith('#'));

  if (!firstNonEmpty) {
    pushDiag(diagnostics, fileName, 'error', 'EMPTY_FILE', 1, '.perio 文件为空');
    return { ok: false, chartData: null, meta: {}, diagnostics };
  }
  if (/^@perio-pkg\b/.test(firstNonEmpty)) {
    pushDiag(
      diagnostics,
      fileName,
      'error',
      'MULTI_PATIENT_PACKAGE',
      1,
      '检测到多患者档案封包（@perio-pkg），单表入口仅支持纯 PerioDSL 2.0（@perio 2）',
    );
    return { ok: false, chartData: null, meta: {}, diagnostics };
  }

  const res = applyPerioDsl(text, {
    mode: 'strict',
    atomic: true,
    defaultWriteMode: 'ovr',
    baseChart: options.baseChart,
    baseMeta: options.baseMeta,
    extensions: [],
  });
  for (const d of res.diagnostics) {
    if (d.severity === 'info') continue;
    pushDiag(
      diagnostics,
      fileName,
      d.severity,
      d.severity === 'error' ? 'DSL_PARSE_ERROR' : 'DSL_WARNING',
      d.line,
      d.message,
      { column: d.column, dslCode: d.code, fixSuggestion: d.fixSuggestion },
    );
  }
  if (!res.applied || diagnostics.some((d) => d.severity === 'error')) {
    return { ok: false, chartData: null, meta: res.meta, diagnostics };
  }
  return {
    ok: true,
    chartData: buildChartData(res.chartData, { legacyZeroBlank: false }),
    meta: res.meta,
    diagnostics,
  };
}
