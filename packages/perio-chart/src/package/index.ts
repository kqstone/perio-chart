/**
 * Shared `.perio` archive package codec (`@kqstone/perio-chart/package`).
 * Kept strictly separate from `@kqstone/perio-chart/dsl` so the clinical DSL
 * core never includes envelope parsing, gzip, or encryption code.
 */
export {
  DEFAULT_KDF_ITERATIONS,
  DEFAULT_PERIO_PACKAGE_LIMITS,
  MAX_KDF_ITERATIONS,
  MIN_KDF_ITERATIONS,
  PII_ENCRYPTED_FIELDS,
} from './types';
export type {
  AuditDslPatchResult,
  DecodePerioPackageOptions,
  DecodePerioPackageResult,
  DecodeSingleChartPerioResult,
  EncodePerioPackageOptions,
  EncodePerioPackageResult,
  PerioPackageChart,
  PerioPackageDiagnostic,
  PerioPackageDiagnosticSeverity,
  PerioPackageGender,
  PerioPackageHeaderInfo,
  PerioPackageLimits,
  PerioPackageMergeStrategy,
  PerioPackageMergedView,
  PerioPackagePatient,
  PerioPackageSmoking,
  PerioPackageSystemic,
  PerioPatientExportPackage,
  PiiEncryptedField,
  PiiEncryptionHeader,
  SniffPerioFormatResult,
  SniffedPerioFormat,
} from './types';

export {
  ENC_VALUE_PREFIX,
  PiiDecryptError,
  sha256HexBytes,
  sha256HexText,
} from './crypto';

export {
  GzipSecurityError,
  gunzipPerioBytes,
  gzipPerioText,
  isGzipBytes,
} from './gzip';

export {
  decodePerioPackage,
  decodeSingleChartPerio,
  encodePerioPackage,
  encodeSingleChartPerio,
  sniffPerioFormat,
} from './codec';

export {
  generateAuditDslPatch,
  generateAuditDslPatchAsync,
  replayAuditDslPatches,
} from './auditPatch';
