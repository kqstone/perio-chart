import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
} from '../../types';
import type { DslRandomMode } from '../constants';
import type {
  DslDeltaExtValue,
  DslDepthExtValue,
  DslDiagnostic,
  DslExtension,
  IntRange,
} from '../types';
import {
  GM_SIGN_CONTRACT,
  PD_LIMITS,
  normalizeGmValue,
} from '../constants';

export const RANDOM_EXTENSION_ID = 'random';

export const RANDOM_MODE_DOCS: Readonly<Record<DslRandomMode, string>> = {
  s: '~s 按位点稳定哈希（增删其他牙规则不漂移）',
  t: '~t 逐牙一致随机（同牙位点同值）',
  adj: '~adj 邻牙平滑相关（同颌相邻牙位趋势接近）',
};

const ARCH_POS_MAP = new Map<number, { jaw: 0 | 1; pos: number }>();
UPPER_TEETH_LEFT_TO_RIGHT.forEach((fdi, pos) => ARCH_POS_MAP.set(fdi, { jaw: 0, pos }));
LOWER_TEETH_LEFT_TO_RIGHT.forEach((fdi, pos) => ARCH_POS_MAP.set(fdi, { jaw: 1, pos }));

/** Deterministic FNV-1a 32-bit hash returning a positive uint32 seed. */
export function hashStringToSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) || 1;
}

function mixSeed(...nums: number[]): number {
  let h = 0x811c9dc5;
  for (const n of nums) {
    h ^= n >>> 0;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) || 1;
}

function createRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (lo === hi) return lo;
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function hashUnit(seed: number): number {
  return createRng(seed)();
}

interface RandomExecState {
  baseSeed: number;
  legacyRng: () => number;
  sampledCount: number;
}

function extractRandomSuffix(raw: string): { cleaned: string; randomMode?: DslRandomMode } {
  const match = raw.match(/~\s*(adj|s|t)\s*$/i);
  if (!match) return { cleaned: raw.trim() };
  return {
    cleaned: raw.slice(0, match.index).trim(),
    randomMode: match[1].toLowerCase() as DslRandomMode,
  };
}

function validateBound(
  rawToken: string,
  field: 'PD' | 'GM',
  line: number,
  column: number,
  tooth: number | undefined,
  emitDiagnostic: (diag: DslDiagnostic) => void,
): number | null {
  const trimmed = rawToken.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const rawNum = Number(trimmed);
  if (!Number.isFinite(rawNum)) return null;
  const minAllowed = field === 'GM' ? GM_SIGN_CONTRACT.minMm : PD_LIMITS.minMm;
  const maxAllowed = field === 'GM' ? GM_SIGN_CONTRACT.maxMm : PD_LIMITS.maxMm;

  if (trimmed.includes('.')) {
    emitDiagnostic({
      code: 'NON_INTEGER_VALUE',
      severity: 'error',
      line,
      column,
      tooth,
      field,
      expected: '整数边界',
      actual: trimmed,
      message: `${field} 区间边界不接受小数 "${trimmed}"`,
      fixSuggestion: `改用整数 ${Math.round(rawNum)}`,
    });
    return null;
  }

  const val = rawNum === 0 ? 0 : rawNum;
  if (val < minAllowed || val > maxAllowed) {
    emitDiagnostic({
      code: 'VALUE_OUT_OF_RANGE',
      severity: 'error',
      line,
      column,
      tooth,
      field,
      expected: `${minAllowed}..${maxAllowed} 整数`,
      actual: trimmed,
      message: `${field} 数值 "${trimmed}" 超出允许范围 [${minAllowed}, ${maxAllowed}]，已拦截`,
      fixSuggestion: `请输入 ${minAllowed} 至 ${maxAllowed} mm 之间的整数`,
    });
    return null;
  }

  return field === 'GM' ? normalizeGmValue(val) : val;
}

function parseRandomRange(
  raw: string,
  field: 'PD' | 'GM',
  line: number,
  column: number,
  tooth: number | undefined,
  emitDiagnostic: (diag: DslDiagnostic) => void,
): { matched: false } | { matched: true; range: IntRange | null } {
  const { cleaned: withoutSuffix, randomMode } = extractRandomSuffix(raw);
  const cleaned = withoutSuffix.replace(/mm$/i, '').trim();
  const { cleaned: innerCleaned, randomMode: innerMode } = extractRandomSuffix(cleaned);
  const finalMode = randomMode ?? innerMode;

  const rangeMatch = innerCleaned.match(/^(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)$/);
  if (rangeMatch) {
    if (/(?:cm|厘米|公分)/i.test(raw)) {
      emitDiagnostic({
        code: 'CM_SCALE_BLOCKED',
        severity: 'error',
        line,
        column,
        tooth,
        field,
        expected: '毫米整数',
        actual: raw.trim(),
        message: `${field} 检测到厘米单位 "${raw.trim()}"，已拦截`,
        fixSuggestion: '牙周检查单位为毫米（mm），请确认是否误写为厘米',
      });
      return { matched: true, range: null };
    }
    const a = validateBound(rangeMatch[1], field, line, column, tooth, emitDiagnostic);
    const b = validateBound(rangeMatch[2], field, line, column, tooth, emitDiagnostic);
    if (a == null || b == null) return { matched: true, range: null };
    return {
      matched: true,
      range: finalMode
        ? { min: Math.min(a, b), max: Math.max(a, b), randomMode: finalMode }
        : { min: Math.min(a, b), max: Math.max(a, b) },
    };
  }

  if (finalMode && /^-?\d+(?:\.\d+)?$/.test(innerCleaned)) {
    const v = validateBound(innerCleaned, field, line, column, tooth, emitDiagnostic);
    if (v == null) return { matched: true, range: null };
    return { matched: true, range: { min: v, max: v, randomMode: finalMode } };
  }

  return { matched: false };
}

function sampleRangeValue(
  range: IntRange,
  state: RandomExecState,
  fdi: number,
  side: 'buccal' | 'lingual',
  siteIndex: 0 | 1 | 2,
  fieldTag: number,
): number {
  const lo = Math.min(range.min, range.max);
  const hi = Math.max(range.min, range.max);
  if (lo === hi) return lo;
  state.sampledCount += 1;

  const mode = range.randomMode;
  if (!mode) {
    return randInt(state.legacyRng, lo, hi);
  }

  const sideTag = side === 'buccal' ? 1 : 2;
  if (mode === 's') {
    const s = mixSeed(state.baseSeed, 0x53, fieldTag, fdi, sideTag, siteIndex);
    return randInt(createRng(s), lo, hi);
  }
  if (mode === 't') {
    const s = mixSeed(state.baseSeed, 0x54, fieldTag, fdi);
    return randInt(createRng(s), lo, hi);
  }

  const arch = ARCH_POS_MAP.get(fdi);
  if (!arch) {
    const s = mixSeed(state.baseSeed, 0x41, fieldTag, fdi);
    return randInt(createRng(s), lo, hi);
  }
  const stride = 2;
  const leftAnchorPos = Math.floor(arch.pos / stride) * stride;
  const rightAnchorPos = Math.min(15, leftAnchorPos + stride);
  const uLeft = hashUnit(mixSeed(state.baseSeed, 0x41444a, fieldTag, arch.jaw, leftAnchorPos));
  const uRight = hashUnit(mixSeed(state.baseSeed, 0x41444a, fieldTag, arch.jaw, rightAnchorPos));
  const t =
    rightAnchorPos === leftAnchorPos ? 0 : (arch.pos - leftAnchorPos) / (rightAnchorPos - leftAnchorPos);
  const baseUnit = uLeft + (uRight - uLeft) * t;
  const anchorVal = lo + Math.round(baseUnit * (hi - lo));
  return Math.min(hi, Math.max(lo, anchorVal));
}

export interface RandomDslExtensionOptions {
  /** Optional fallback range for A/B auto-fill when default pd is omitted. Default: 1-3mm. */
  defaultAutoFillRange?: IntRange;
}

/**
 * Create the opt-in random/range DSL extension (`a-b`, `~s`, `~t`, `~adj`).
 * Intentionally shipped via `@kqstone/perio-chart/dsl-random` so clinical
 * bundles never pull in RNG code unless explicitly imported.
 */
export function createRandomDslExtension(options: RandomDslExtensionOptions = {}): DslExtension {
  const autoFillFallback = options.defaultAutoFillRange ?? { min: 1, max: 3 };
  return {
    id: RANDOM_EXTENSION_ID,
    createExecutionState(ctx) {
      const baseSeed =
        ctx.seed != null && Number.isFinite(ctx.seed)
          ? ctx.seed >>> 0 || 1
          : hashStringToSeed(ctx.rawText);
      const state: RandomExecState = {
        baseSeed,
        legacyRng: createRng(baseSeed),
        sampledCount: 0,
      };
      return state;
    },
    parseDepthValue({ raw, field, line, column = 1, tooth, emitDiagnostic }) {
      const parsed = parseRandomRange(raw, field, line, column, tooth, emitDiagnostic);
      if (!parsed.matched) return { handled: false };
      if (!parsed.range) return { handled: true, value: null };
      const node: DslDepthExtValue = {
        kind: 'ext',
        extensionId: RANDOM_EXTENSION_ID,
        payload: parsed.range,
      };
      return { handled: true, value: node };
    },
    parseDeltaValue({ raw, sign, field, line, column = 1, tooth, emitDiagnostic }) {
      const parsed = parseRandomRange(raw, field, line, column, tooth, emitDiagnostic);
      if (!parsed.matched) return { handled: false };
      if (!parsed.range) return { handled: true, value: null };
      if (parsed.range.min < 0) {
        emitDiagnostic({
          code: 'INVALID_VALUE',
          severity: 'error',
          line,
          column,
          tooth,
          field,
          expected: '非负区间（如 1-4~s）',
          actual: raw.trim(),
          message: `相对增减量不能为负数 "${raw.trim()}"，方向由 += / -= 决定`,
          fixSuggestion: '示例: @ovr 11 pd-=1-4~s',
        });
        return { handled: true, value: null };
      }
      const node: DslDeltaExtValue = {
        kind: 'ext_delta',
        extensionId: RANDOM_EXTENSION_ID,
        sign,
        payload: parsed.range,
      };
      return { handled: true, value: node };
    },
    parseDefaultRange({ raw, field, line, column = 1, emitDiagnostic }) {
      const parsed = parseRandomRange(raw, field, line, column, undefined, emitDiagnostic);
      if (!parsed.matched) return { handled: false };
      if (!parsed.range) return { handled: true, value: null };
      const node: DslDepthExtValue = {
        kind: 'ext',
        extensionId: RANDOM_EXTENSION_ID,
        payload: parsed.range,
      };
      return { handled: true, value: node };
    },
    resolveDepthValue({ value, state, fdi, field, side, siteIndex, purpose }) {
      const execState = state as RandomExecState;
      const range = (value.payload as IntRange | undefined) ?? autoFillFallback;
      const fieldTag = purpose === 'default' ? (field === 'GM' ? 4 : 3) : field === 'GM' ? 2 : 1;
      return sampleRangeValue(range, execState, fdi, side, siteIndex, fieldTag);
    },
    resolveDeltaMagnitude({ value, state, fdi, field, side, siteIndex }) {
      const execState = state as RandomExecState;
      const range = value.payload as IntRange;
      const fieldTag = field === 'GM' ? 2 : 1;
      return sampleRangeValue(range, execState, fdi, side, siteIndex, fieldTag);
    },
    formatSummary(state) {
      const execState = state as RandomExecState | undefined;
      if (!execState || execState.sampledCount === 0) return [];
      return [`扩展(random)采样生成：${execState.sampledCount} 个随机位点`];
    },
  };
}
