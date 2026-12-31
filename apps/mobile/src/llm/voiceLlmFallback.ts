/**
 * M3 LLM fallback channel for continuous voice dictation (Android voice app only).
 *
 * Reuses the existing mobile LLM stack (`convertTextToPerioDsl`, `promptBuilder`,
 * `guardDefaultCommands`, `buildChartStructureSummary`, `hasContinuationCue`)
 * and validates output strictly through `@kqstone/perio-chart/dsl` with any
 * verified, enabled & consented DSL extensions passed through (P1A–P4A, P10A).
 */
import type { ChartData, VoiceCursor, VoiceProtocolEvent } from '@kqstone/perio-chart';
import { patchCellKey } from '@kqstone/perio-chart';
import {
  applyPerioDsl,
  formatDiagnosticsForRepair,
  isChartEmpty,
  isToothEmpty,
  serializeChartToDsl,
  type ApplyDslResult,
  type DslExtension,
} from '@kqstone/perio-chart/dsl';
import type { LlmConfig, VoiceM3Config } from '../storage/localStore';
import { computeDeterministicSeed, guardDefaultCommands } from './applyVoiceEntry';
import { buildChartStructureSummary, hasContinuationCue, type PreviousRound } from './entryContext';
import { convertTextToPerioDsl } from './llmClient';

export const VOICE_LLM_MAX_TOKENS = 512;
export const VOICE_LLM_UPGRADE_MAX_TOKENS = 1024;
export const VOICE_LLM_TOTAL_BUDGET_MS = 15_000;
export const VOICE_LLM_MIN_REPAIR_BUDGET_MS = 3_000;
export const VOICE_LLM_CACHE_TTL_MS = 60_000;

export type LlmRouteReason =
  | 'complex_sentence'
  | 'extension_cue'
  | 'unparsed_with_signal'
  | 'dsl_rejected_complex';

export interface LlmRouteDecision {
  shouldRoute: boolean;
  reason?: LlmRouteReason;
}

const COMPLEX_CONDITIONAL_RE =
  /(?:所有|全部|凡是|只要).{0,24}(?:大于|小于|超过|以上|以下|>=|<=|>|<).{0,24}(?:出血|溢脓|菌斑|退缩|松动|根分叉|阳|阴)/;
const COMPLEX_DELTA_RE =
  /(?:加深|减少|增加|降低|加|减)\s*(?:[零〇一二两三四五六七八九十]+|\d+)\s*(?:毫米|mm)/i;
const COMPLEX_WHOLE_MOUTH_RE =
  /(?:其余|余牙|剩下|剩余).{0,12}(?:正常|健康|默认|全正常)/;
const EXTENSION_CUE_RE =
  /(?:\d+\s*(?:到|至|-|~|～)\s*\d+|[一二两三四五六七八九十]+\s*(?:到|至)\s*[一二两三四五六七八九十]+|随机|波动|正负)/;
const BARE_NUMERIC_RE =
  /^[负−-]?(?:\d+|[零〇一二两三四五六七八九十]+)(?:[度毫米mm\s，。,.、])*$/i;
const CONTROL_INTENT_TYPES = new Set([
  'WAKE',
  'PAUSE',
  'RESUME',
  'END_SESSION',
  'AUTO_PAUSE',
  'UNDO',
  'REDO',
  'QUERY',
]);

/** Redact accidental 11-digit phone numbers or 15/18-digit ID numbers before leaving device. */
export function redactOutboundPii(text: string): string {
  if (!text) return '';
  return text
    .replace(/(?<!\d)\d{17}[\dXx](?!\d)/g, '[已脱敏]')
    .replace(/(?<!\d)\d{15}(?!\d)/g, '[已脱敏]')
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[已脱敏]')
    .replace(/sk-[A-Za-z0-9_-]{10,}/g, '[已脱敏]');
}

/** Strip accidental Markdown code fences (even when surrounded by prose or truncated). */
export function stripDslCodeFences(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';

  // Extract all closed fenced blocks, ignoring surrounding prose.
  const blocks: string[] = [];
  const blockRe = /```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)```/g;
  for (const match of trimmed.matchAll(blockRe)) {
    const inner = match[1].trim();
    if (inner) blocks.push(inner);
  }
  if (blocks.length > 0) {
    return blocks.join('\n').trim();
  }

  // Handle truncated output with an opening fence and no closing fence.
  const openFenceMatch = trimmed.match(/```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*)$/);
  if (openFenceMatch) {
    return openFenceMatch[1].trim();
  }

  return trimmed;
}

const FULLWIDTH_TO_ASCII: Readonly<Record<string, string>> = {
  '：': ':',
  '，': ',',
  '；': ';',
  '＝': '=',
  '＋': '+',
  '－': '-',
  '—': '-',
  '–': '-',
  '／': '/',
  '！': '!',
  '．': '.',
  '（': '(',
  '）': ')',
  '＞': '>',
  '＜': '<',
  '～': '~',
  '　': ' ',
};

const DSL_LINE_START_RE =
  /^(?:@|(?:1[1-8]|2[1-8]|3[1-8]|4[1-8])\b|(?:all|upper|lower|q[1-4]|wisdom|molars|premolars|anterior|posterior|seq|default|preset|skip|bop|sup|pi|mob|ktw|pd|gm|furc)\b)/i;
const LIST_BULLET_RE = /^(?:[-*•]|\d+[.)])\s+/;
const CJK_RE = /[\u4e00-\u9fff]/;

/**
 * Normalize noisy LLM text into clean PerioDSL 2.0 lines without weakening any
 * clinical rule (ranges, tooth validity, `cm` rejection, and `strict` checks remain enforced).
 */
export function normalizeLlmDslOutput(raw: string): string {
  const unfenced = stripDslCodeFences(raw);
  if (!unfenced) return '';

  const outLines: string[] = [];
  for (const rawLine of unfenced.replace(/\r\n?/g, '\n').split('\n')) {
    let ascii = '';
    for (let i = 0; i < rawLine.length; i += 1) {
      const ch = rawLine[i];
      ascii += FULLWIDTH_TO_ASCII[ch] ?? ch;
    }
    let line = ascii.trim();
    if (!line) continue;
    // Drop pure comment lines without executable DSL statements.
    if (line.startsWith('#')) continue;

    // Strip Markdown list bullets only when followed by a valid DSL line start.
    const bulletStripped = line.replace(LIST_BULLET_RE, '').trim();
    if (bulletStripped !== line && DSL_LINE_START_RE.test(bulletStripped)) {
      line = bulletStripped;
    }

    // Separate inline comment to inspect the executable body for prose.
    const hashIdx = line.indexOf('#');
    const body = (hashIdx >= 0 ? line.slice(0, hashIdx) : line).trim();
    const comment = hashIdx >= 0 ? line.slice(hashIdx) : '';
    if (!body) continue;

    // Drop natural-language prose lines (keep @meta directives if any).
    if (CJK_RE.test(body) && !/^@meta\b/i.test(body)) {
      continue;
    }

    // Harmless formatting parity with lenient mode: `where pd==4` -> `where pd=4`.
    let normalizedBody = body;
    while (/\b(where\b[^#\n]*?)==/i.test(normalizedBody)) {
      normalizedBody = normalizedBody.replace(/\b(where\b[^#\n]*?)==/gi, '$1=');
    }
    // Strip trailing `mm` units on numeric values (never touch `cm`).
    normalizedBody = normalizedBody.replace(
      /(=|\+=|-=|>=|<=|!=|>|<)\s*(-?\d+(?:,-?\d+)*)mm\b/gi,
      '$1$2',
    );
    // Drop trailing semicolon to stay tidy.
    normalizedBody = normalizedBody.replace(/;+\s*$/, '').trim();
    if (!normalizedBody) continue;

    outLines.push(comment ? `${normalizedBody} ${comment}` : normalizedBody);
  }

  return outLines.join('\n').trim();
}

const VOICE_DEFAULT_CUE_RE = /余|剩下|剩余|其余|默认/;
const VOICE_NORMAL_CUE_RE = /余|剩下|剩余|其余|健康|正常/;
const DEFAULT_CMD_LINE_RE = /^\s*(?:@(?:ovr|keep)\s+)?default\b/i;
const PRESET_NORMAL_LINE_RE = /^\s*(?:@(?:ovr|keep)\s+)?preset\s+normal\b/i;

/**
 * Voice-fallback wrapper around guardDefaultCommands: accepts colloquial
 * remainder phrases (剩下/剩余/其余/默认) in incremental mode without touching
 * shared applyVoiceEntry.ts (standard package untouched).
 */
function guardVoiceDefaultCommands(
  dslText: string,
  inputText: string,
  incremental: boolean,
): { dslText: string; stripped: boolean } {
  if (!incremental) return { dslText, stripped: false };
  const allowDefaults = VOICE_DEFAULT_CUE_RE.test(inputText);
  const allowNormal = VOICE_NORMAL_CUE_RE.test(inputText);
  if (allowDefaults && allowNormal) return { dslText, stripped: false };

  // Reuse shared guard for base rules when neither extended cue applies.
  if (!allowDefaults && !allowNormal) {
    return guardDefaultCommands(dslText, inputText, incremental);
  }
  const lines = dslText.split('\n');
  const kept = lines.filter((line) => {
    if (!allowDefaults && DEFAULT_CMD_LINE_RE.test(line)) return false;
    if (!allowNormal && PRESET_NORMAL_LINE_RE.test(line)) return false;
    return true;
  });
  return { dslText: kept.join('\n'), stripped: kept.length !== lines.length };
}

/**
 * Decide whether an utterance should route to the optional LLM fallback channel.
 * - Pre-routes complex conditional / relative delta / whole-mouth / extension sentences.
 * - Never routes chitchat, control words, bare out-of-range numbers, or site-count mismatch.
 */
export function shouldRouteToLlmFallback(input: {
  rawText: string;
  calibratedText: string;
  ruleEvent?: VoiceProtocolEvent | null;
  activeExtensions?: readonly DslExtension[];
  preRuleOnly?: boolean;
}): LlmRouteDecision {
  const text = (input.calibratedText || input.rawText || '').trim();
  const compact = text.replace(/[\s，。,.、；;：:！!？?]/g, '');
  if (!compact || compact.length < 4) return { shouldRoute: false };

  const ruleEvent = input.ruleEvent;
  if (ruleEvent) {
    if (ruleEvent.readOnlyBlocked) return { shouldRoute: false };
    if (ruleEvent.intents.some((i) => CONTROL_INTENT_TYPES.has(i.type))) {
      return { shouldRoute: false };
    }
    if (ruleEvent.intents.length > 0 && ruleEvent.intents.every((i) => i.type === 'IGNORE' && i.reason === 'chitchat')) {
      return { shouldRoute: false };
    }
    // P7A: pure digit count mismatch goes straight to suspend (LLM would only guess).
    if (
      ruleEvent.lowConfReason === 'SITE_COUNT_MISMATCH' ||
      ruleEvent.lowConfReason === 'LONG_NUMBER_BURST'
    ) {
      return { shouldRoute: false };
    }
  }

  // Pre-route complex patterns (avoid partial L1 mis-parse).
  if (
    COMPLEX_CONDITIONAL_RE.test(compact) ||
    COMPLEX_DELTA_RE.test(text) ||
    COMPLEX_WHOLE_MOUTH_RE.test(compact)
  ) {
    return { shouldRoute: true, reason: 'complex_sentence' };
  }

  // Extension cues ONLY when verified & consented extensions are active.
  if (input.activeExtensions && input.activeExtensions.length > 0 && EXTENSION_CUE_RE.test(text)) {
    return { shouldRoute: true, reason: 'extension_cue' };
  }

  if (input.preRuleOnly || !ruleEvent) {
    return { shouldRoute: false };
  }

  // S1: Rule parser failed with dental/numeric signal.
  if (ruleEvent.lowConfReason === 'UNPARSED_WITH_SIGNAL') {
    return { shouldRoute: true, reason: 'unparsed_with_signal' };
  }

  // S2: Rule DSL strict rejected, ONLY if complex natural language (not bare number like "25").
  if (
    ruleEvent.commitState === 'ROLLED_BACK' &&
    ruleEvent.dslDiagnostics &&
    ruleEvent.dslDiagnostics.some((d) => d.severity === 'error') &&
    !BARE_NUMERIC_RE.test(compact)
  ) {
    return { shouldRoute: true, reason: 'dsl_rejected_complex' };
  }

  return { shouldRoute: false };
}

/**
 * P10A: Serialize only up to 3 relevant teeth (cursor tooth + up to 2 adjacent
 * non-empty teeth in the same quadrant) instead of dumping the full 32-tooth chart.
 */
export function buildLocalChartSnippet(chart: ChartData, cursorFdi: number): string | null {
  const quad = Math.floor(cursorFdi / 10);
  const digit = cursorFdi % 10;
  if (quad < 1 || quad > 4 || digit < 1 || digit > 8) return null;

  const candidates = [cursorFdi];
  for (const offset of [-1, 1, -2, 2]) {
    const d = digit + offset;
    if (d >= 1 && d <= 8) candidates.push(quad * 10 + d);
  }

  const subset: ChartData = {};
  let count = 0;
  for (const fdi of candidates) {
    const tooth = chart[String(fdi)];
    if (!tooth || (isToothEmpty(tooth) && tooth.tooth_type === 'natural')) continue;
    subset[String(fdi)] = tooth;
    count += 1;
    if (count >= 3) break;
  }
  if (count === 0) return null;
  return serializeChartToDsl(subset, { compact: true, includeHeader: false }).trim() || null;
}

const LOCAL_SNIPPET_CUE_RE = /加深|减少|增加|降低|改|更正|纠正|刚才|这颗|当前|同上|一样/;

/** Check whether LLM output patches collide with cells written by interim rule utterances. */
export function hasCellConflict(
  llmCells: ReadonlySet<string>,
  interimCells: ReadonlySet<string>,
): boolean {
  for (const cell of llmCells) {
    if (interimCells.has(cell)) return true;
  }
  return false;
}

export interface RunVoiceLlmFallbackOptions {
  rawText: string;
  calibratedText: string;
  cursor: VoiceCursor;
  currentChart: ChartData;
  llmConfig: LlmConfig;
  m3Config: Pick<VoiceM3Config, 'llmTimeoutMs' | 'llmDailyLimit' | 'llmSessionLimit'>;
  extensions?: readonly DslExtension[];
  previousRound?: PreviousRound | null;
  sessionUsedCount?: number;
  dailyUsedCount?: number;
  isOnline?: boolean;
  /** Skip P10A compact-first path and send full compact chart snapshot + higher maxTokens immediately. */
  forceFullContext?: boolean;
  signal?: AbortSignal;
  convertFn?: typeof convertTextToPerioDsl;
  nowFn?: () => number;
}

export type VoiceLlmFallbackOutcome =
  | {
      status: 'ok';
      dslText: string;
      result: ApplyDslResult;
      latencyMs: number;
      repairAttempted: boolean;
      repairSucceeded: boolean;
      contextUpgraded?: boolean;
      extensionsUsed: string[];
      touchedCells: Set<string>;
      model: string;
      callsMade: number;
      seed: number;
    }
  | {
      status: 'skipped_no_key' | 'skipped_offline' | 'skipped_quota' | 'aborted';
      message: string;
      callsMade: number;
    }
  | {
      status: 'failed';
      errorCode: string;
      message: string;
      latencyMs: number;
      repairAttempted: boolean;
      callsMade: number;
      dslText?: string;
    };

/** Execute one guarded LLM fallback request with P4A 1x repair and strict validation. */
export async function runVoiceLlmFallback(
  options: RunVoiceLlmFallbackOptions,
): Promise<VoiceLlmFallbackOutcome> {
  const { llmConfig, m3Config } = options;
  const nowFn = options.nowFn ?? Date.now;
  const startedAt = nowFn();

  if (!llmConfig.apiKey.trim() || !llmConfig.baseUrl.trim() || !llmConfig.model.trim()) {
    return { status: 'skipped_no_key', message: '未配置 LLM API Key', callsMade: 0 };
  }
  const online =
    options.isOnline ?? (typeof navigator === 'undefined' ? true : navigator.onLine);
  if (!online) {
    return { status: 'skipped_offline', message: '当前离线，AI 兜底不可用', callsMade: 0 };
  }
  if (
    (options.sessionUsedCount ?? 0) >= m3Config.llmSessionLimit ||
    (options.dailyUsedCount ?? 0) >= m3Config.llmDailyLimit
  ) {
    return { status: 'skipped_quota', message: '已达 AI 兜底调用配额上限', callsMade: 0 };
  }

  const sanitizedInput = redactOutboundPii(options.calibratedText || options.rawText).trim();
  if (!sanitizedInput) {
    return { status: 'failed', errorCode: 'EMPTY_INPUT', message: '空文本', latencyMs: 0, repairAttempted: false, callsMade: 0 };
  }

  const extensions = options.extensions ?? [];
  const extIds = extensions.map((ext) => `${ext.manifest.id}@${ext.manifest.version}`);
  const activeExtPrompts = extensions.map((ext) => ({
    id: ext.manifest.id,
    name: ext.manifest.name.zh,
    promptHints: ext.manifest.promptHints?.zh,
  }));
  const incremental = !isChartEmpty(options.currentChart);
  const seed = computeDeterministicSeed(sanitizedInput);
  const cursorJson = JSON.stringify({
    fdi: options.cursor.fdi,
    side: options.cursor.side,
    siteIndex: options.cursor.siteIndex,
    metric: options.cursor.metric,
    direction: options.cursor.direction === 'mesialToDistal' ? 'm2d' : 'd2m',
  });
  const chartStructureSummary = buildChartStructureSummary(options.currentChart);
  const needsLocalSnippet =
    hasContinuationCue(sanitizedInput) || LOCAL_SNIPPET_CUE_RE.test(sanitizedInput);
  const localSnippet = needsLocalSnippet
    ? buildLocalChartSnippet(options.currentChart, options.cursor.fdi)
    : null;
  const fullCompactSnapshot = incremental
    ? serializeChartToDsl(options.currentChart, { compact: true })
    : null;
  const carriedPreviousRound =
    options.previousRound && hasContinuationCue(sanitizedInput)
      ? options.previousRound
      : undefined;

  const initialSnapshot = options.forceFullContext ? fullCompactSnapshot : localSnippet;
  const initialMaxTokens = options.forceFullContext
    ? VOICE_LLM_UPGRADE_MAX_TOKENS
    : VOICE_LLM_MAX_TOKENS;

  const convert = options.convertFn ?? convertTextToPerioDsl;
  const perCallTimeout = Math.max(1_000, Math.min(m3Config.llmTimeoutMs, VOICE_LLM_TOTAL_BUDGET_MS));
  let callsMade = 0;

  const invokeWithTimeout = async (
    promptText: string,
    timeoutMs: number,
    callOpts: { chartDslSnapshot: string | null; maxTokens: number },
  ): Promise<string> => {
    const localAbort = new AbortController();
    const timer = setTimeout(() => localAbort.abort(new Error('timeout')), timeoutMs);
    const onExternalAbort = () => localAbort.abort(options.signal?.reason ?? new Error('aborted'));
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        throw new Error('ABORTED');
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      callsMade += 1;
      return await convert({
        inputText: promptText,
        config: llmConfig,
        currentChart: options.currentChart,
        incremental,
        activeExtensions: activeExtPrompts,
        serializeFormat: 'compact',
        chartStructureSummary,
        chartDslSnapshot: callOpts.chartDslSnapshot,
        previousRound: carriedPreviousRound,
        maxTokens: callOpts.maxTokens,
        voiceCursorContext: cursorJson,
        signal: localAbort.signal,
      });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  };

  type StrictValidation = {
    dslText: string;
    emptyDsl: boolean;
    result: ApplyDslResult | null;
  };

  const validateStrict = (rawOutput: string): StrictValidation => {
    const normalized = normalizeLlmDslOutput(rawOutput);
    const guarded = guardVoiceDefaultCommands(normalized, sanitizedInput, incremental);
    if (!guarded.dslText.trim()) {
      return { dslText: '', emptyDsl: true, result: null };
    }
    const result = applyPerioDsl(guarded.dslText, {
      baseChart: options.currentChart,
      mode: 'strict',
      policy: 'allow-ovr',
      atomic: true,
      extensions,
      seed,
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
    });
    const emptyDsl = result.ast.statements.length === 0;
    return { dslText: guarded.dslText, emptyDsl, result };
  };

  let rawDsl = '';
  let firstEmptyResponse = false;
  try {
    rawDsl = await invokeWithTimeout(sanitizedInput, perCallTimeout, {
      chartDslSnapshot: initialSnapshot,
      maxTokens: initialMaxTokens,
    });
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.message === 'ABORTED')) {
      return { status: 'aborted', message: '已取消 AI 解析', callsMade };
    }
    const msg = err instanceof Error ? err.message : 'LLM 请求失败';
    if (msg.includes('未返回有效规则文本')) {
      // Reasoning/empty content error: eligible for 1x upgraded retry below.
      firstEmptyResponse = true;
    } else {
      const isTimeout = err instanceof Error && (err.name === 'AbortError' || /timeout/i.test(err.message));
      const statusCodeMatch = msg.match(/\((\d{3})\)/);
      return {
        status: 'failed',
        errorCode: isTimeout ? 'TIMEOUT' : statusCodeMatch ? `HTTP_${statusCodeMatch[1]}` : 'NETWORK_OR_API',
        message: isTimeout ? 'AI 解析超时，已降级挂起' : msg,
        latencyMs: Math.max(0, nowFn() - startedAt),
        repairAttempted: false,
        callsMade,
      };
    }
  }

  let validated: StrictValidation = firstEmptyResponse
    ? { dslText: '', emptyDsl: true, result: null }
    : validateStrict(rawDsl);
  let repairAttempted = false;
  let repairSucceeded = false;
  let contextUpgraded = false;

  const firstErrors = validated.result
    ? validated.result.diagnostics.filter((d) => d.severity === 'error')
    : [];
  const shouldRetryUpgrade =
    firstEmptyResponse || validated.emptyDsl || firstErrors.length > 0;
  const remainingBudget = VOICE_LLM_TOTAL_BUDGET_MS - (nowFn() - startedAt);
  if (
    shouldRetryUpgrade &&
    remainingBudget >= VOICE_LLM_MIN_REPAIR_BUDGET_MS &&
    !options.signal?.aborted
  ) {
    repairAttempted = true;
    const upgradedSnapshot = fullCompactSnapshot;
    const upgradedMaxTokens = VOICE_LLM_UPGRADE_MAX_TOKENS;
    const didUpgrade =
      upgradedSnapshot !== initialSnapshot || upgradedMaxTokens > initialMaxTokens;
    const repairPrompt =
      firstErrors.length > 0
        ? [
            `原始口述：${sanitizedInput}`,
            '',
            '上次生成的 PerioDSL 2.0 规则：',
            validated.dslText,
            '',
            '严格模式报错诊断（请结合完整检查表状态仅修复报错行，只输出纯文本 PerioDSL 2.0）：',
            formatDiagnosticsForRepair(firstErrors),
          ].join('\n')
        : [
            `原始口述：${sanitizedInput}`,
            '',
            '上次未生成有效 PerioDSL 2.0 语句，请结合完整检查表状态直接输出纯文本 PerioDSL 2.0 语句，不要输出解释文字或空白。',
          ].join('\n');
    try {
      const repairedRaw = await invokeWithTimeout(repairPrompt, remainingBudget, {
        chartDslSnapshot: upgradedSnapshot,
        maxTokens: upgradedMaxTokens,
      });
      const candidate = validateStrict(repairedRaw);
      const repairedErrors = candidate.result
        ? candidate.result.diagnostics.filter((d) => d.severity === 'error')
        : [];
      if (
        !candidate.emptyDsl &&
        candidate.result &&
        repairedErrors.length === 0 &&
        candidate.result.applied
      ) {
        validated = candidate;
        repairSucceeded = true;
        contextUpgraded = didUpgrade;
      } else if (!candidate.emptyDsl && candidate.result) {
        // Prefer more informative diagnostic output when both attempts fail.
        validated = candidate;
      }
    } catch (err) {
      if (options.signal?.aborted || (err instanceof Error && err.message === 'ABORTED')) {
        return { status: 'aborted', message: '已取消 AI 解析', callsMade };
      }
      // Keep original failed diagnostic result for clear fallback reporting.
    }
  }

  if (validated.emptyDsl || !validated.result) {
    return {
      status: 'failed',
      errorCode: 'EMPTY_DSL',
      message: 'LLM 未生成有效 DSL，可点击重试或进入 AI 面板',
      latencyMs: Math.max(0, nowFn() - startedAt),
      repairAttempted,
      callsMade,
      dslText: validated.dslText || undefined,
    };
  }

  if (!validated.result.applied || validated.result.diagnostics.some((d) => d.severity === 'error')) {
    const firstErr = validated.result.diagnostics.find((d) => d.severity === 'error');
    return {
      status: 'failed',
      errorCode: firstErr?.code ?? 'STRICT_REJECTED',
      message: firstErr?.message ?? 'AI 返回规则未通过严格校验',
      latencyMs: Math.max(0, nowFn() - startedAt),
      repairAttempted,
      callsMade,
      dslText: validated.dslText,
    };
  }

  const touchedCells = new Set(validated.result.patches.map((p) => patchCellKey(p)));
  return {
    status: 'ok',
    dslText: validated.dslText,
    result: validated.result,
    latencyMs: Math.max(0, nowFn() - startedAt),
    repairAttempted,
    repairSucceeded,
    contextUpgraded,
    extensionsUsed: extIds,
    touchedCells,
    model: llmConfig.model.trim(),
    callsMade,
    seed,
  };
}

/**
 * Single-slot non-blocking controller (P3A): at most 1 in-flight LLM request;
 * new requests or pause/lock/cancel abort the previous one cleanly.
 */
export class VoiceLlmFallbackController {
  private abortController: AbortController | null = null;
  private activeRequestId = 0;
  private sessionCalls = 0;
  private cache = new Map<string, { dslText: string; at: number }>();

  get isBusy(): boolean {
    return this.abortController !== null;
  }

  get sessionCallCount(): number {
    return this.sessionCalls;
  }

  resetSession(): void {
    this.abort();
    this.sessionCalls = 0;
    this.cache.clear();
  }

  abort(): void {
    this.activeRequestId += 1;
    if (this.abortController) {
      this.abortController.abort(new Error('aborted'));
      this.abortController = null;
    }
  }

  private cacheKey(text: string, cursor: VoiceCursor, extensions: readonly DslExtension[] = []): string {
    const extKey = extensions.map((e) => `${e.manifest.id}@${e.manifest.version}`).sort().join(',');
    const cursorKey = `${cursor.fdi}:${cursor.side}:${cursor.siteIndex}:${cursor.metric}`;
    return `${cursorKey}::${extKey}::${text.replace(/[\s，。,.、；;：:！!？?]/g, '')}`;
  }

  async run(
    options: Omit<RunVoiceLlmFallbackOptions, 'signal' | 'sessionUsedCount'> & {
      bypassCache?: boolean;
    },
    onQuotaConsumed?: (callsMade: number) => void,
  ): Promise<{ requestId: number; stale: boolean; outcome: VoiceLlmFallbackOutcome }> {
    // Supersede any existing in-flight request cleanly.
    this.abort();
    const requestId = this.activeRequestId;
    const nowFn = options.nowFn ?? Date.now;
    const key = this.cacheKey(options.calibratedText || options.rawText, options.cursor, options.extensions);
    const cached = options.bypassCache ? undefined : this.cache.get(key);
    if (cached && nowFn() - cached.at <= VOICE_LLM_CACHE_TTL_MS) {
      const extensions = options.extensions ?? [];
      const res = applyPerioDsl(cached.dslText, {
        baseChart: options.currentChart,
        mode: 'strict',
        policy: 'allow-ovr',
        atomic: true,
        extensions,
        seed: computeDeterministicSeed(options.calibratedText || options.rawText),
        autoFillUnmentionedTeeth: false,
        autoFillMentionedSites: false,
      });
      if (res.applied) {
        return {
          requestId,
          stale: false,
          outcome: {
            status: 'ok',
            dslText: cached.dslText,
            result: res,
            latencyMs: 0,
            repairAttempted: false,
            repairSucceeded: false,
            extensionsUsed: extensions.map((e) => `${e.manifest.id}@${e.manifest.version}`),
            touchedCells: new Set(res.patches.map((p) => patchCellKey(p))),
            model: options.llmConfig.model.trim(),
            callsMade: 0,
            seed: computeDeterministicSeed(options.calibratedText || options.rawText),
          },
        };
      }
      this.cache.delete(key);
    }

    const ac = new AbortController();
    this.abortController = ac;
    try {
      const outcome = await runVoiceLlmFallback({
        ...options,
        signal: ac.signal,
        sessionUsedCount: this.sessionCalls,
      });
      if (outcome.callsMade > 0) {
        this.sessionCalls += outcome.callsMade;
        onQuotaConsumed?.(outcome.callsMade);
      }
      if (outcome.status === 'ok') {
        this.cache.set(key, { dslText: outcome.dslText, at: nowFn() });
      }
      const stale = requestId !== this.activeRequestId;
      return { requestId, stale, outcome };
    } finally {
      if (this.abortController === ac) {
        this.abortController = null;
      }
    }
  }
}
