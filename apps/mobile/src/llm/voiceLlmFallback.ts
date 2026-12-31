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

export const VOICE_LLM_MAX_TOKENS = 256;
export const VOICE_LLM_TOTAL_BUDGET_MS = 8_000;
export const VOICE_LLM_MIN_REPAIR_BUDGET_MS = 2_000;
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

/** Strip accidental Markdown code fences around LLM-emitted PerioDSL text. */
export function stripDslCodeFences(raw: string): string {
  const trimmed = (raw || '').trim();
  const fenced = trimmed.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```$/);
  return (fenced ? fenced[1] : trimmed).trim();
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
  const carriedPreviousRound =
    options.previousRound && hasContinuationCue(sanitizedInput)
      ? options.previousRound
      : undefined;

  const convert = options.convertFn ?? convertTextToPerioDsl;
  const perCallTimeout = Math.max(1_000, Math.min(m3Config.llmTimeoutMs, VOICE_LLM_TOTAL_BUDGET_MS));
  let callsMade = 0;

  const invokeWithTimeout = async (promptText: string, timeoutMs: number): Promise<string> => {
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
        chartDslSnapshot: localSnippet,
        previousRound: carriedPreviousRound,
        maxTokens: VOICE_LLM_MAX_TOKENS,
        voiceCursorContext: cursorJson,
        signal: localAbort.signal,
      });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  };

  const validateStrict = (rawOutput: string) => {
    const stripped = stripDslCodeFences(rawOutput);
    const guarded = guardDefaultCommands(stripped, sanitizedInput, incremental);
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
    return { dslText: guarded.dslText, result };
  };

  let rawDsl: string;
  try {
    rawDsl = await invokeWithTimeout(sanitizedInput, perCallTimeout);
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.message === 'ABORTED')) {
      return { status: 'aborted', message: '已取消 AI 解析', callsMade };
    }
    const isTimeout = err instanceof Error && (err.name === 'AbortError' || /timeout/i.test(err.message));
    const msg = err instanceof Error ? err.message : 'LLM 请求失败';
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

  let validated = validateStrict(rawDsl);
  let repairAttempted = false;
  let repairSucceeded = false;

  const firstErrors = validated.result.diagnostics.filter((d) => d.severity === 'error');
  const remainingBudget = VOICE_LLM_TOTAL_BUDGET_MS - (nowFn() - startedAt);
  if (firstErrors.length > 0 && remainingBudget >= VOICE_LLM_MIN_REPAIR_BUDGET_MS && !options.signal?.aborted) {
    repairAttempted = true;
    const repairPrompt = [
      `原始口述：${sanitizedInput}`,
      '',
      '上次生成的 PerioDSL 2.0 规则：',
      validated.dslText,
      '',
      '严格模式报错诊断（仅修复报错行，只输出纯文本 PerioDSL 2.0）：',
      formatDiagnosticsForRepair(firstErrors),
    ].join('\n');
    try {
      const repairedRaw = await invokeWithTimeout(repairPrompt, remainingBudget);
      const candidate = validateStrict(repairedRaw);
      const repairedErrors = candidate.result.diagnostics.filter((d) => d.severity === 'error');
      if (repairedErrors.length === 0 && candidate.result.applied) {
        validated = candidate;
        repairSucceeded = true;
      }
    } catch (err) {
      if (options.signal?.aborted || (err instanceof Error && err.message === 'ABORTED')) {
        return { status: 'aborted', message: '已取消 AI 解析', callsMade };
      }
      // Keep original failed diagnostic result for clear fallback reporting.
    }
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
    options: Omit<RunVoiceLlmFallbackOptions, 'signal' | 'sessionUsedCount'>,
    onQuotaConsumed?: (callsMade: number) => void,
  ): Promise<{ requestId: number; stale: boolean; outcome: VoiceLlmFallbackOutcome }> {
    // Supersede any existing in-flight request cleanly.
    this.abort();
    const requestId = this.activeRequestId;
    const nowFn = options.nowFn ?? Date.now;
    const key = this.cacheKey(options.calibratedText || options.rawText, options.cursor, options.extensions);
    const cached = this.cache.get(key);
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
