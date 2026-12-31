/**
 * Shared LLM-to-PerioDSL 2.0 core pipeline reused by both the interactive AI
 * entry drawer (`applyVoiceEntry.ts` / `AiEntryDrawer.tsx`, standard & voice)
 * and the continuous voice LLM fallback shell (`voiceLlmFallback.ts`, voice only).
 *
 * Centralizes outbound PII redaction, prompt/context assembly, extension
 * passthrough, deterministic seeding, output normalization, default-command
 * guarding, diagnostic repair loop, and compact-to-full context upgrade.
 *
 * Zero voice-only imports so standard flavor builds remain strictly isolated.
 */
import type { ChartData } from '@kqstone/perio-chart';
import {
  applyPerioDsl,
  formatDiagnosticsForRepair,
  isChartEmpty,
  serializeChartToDsl,
  type ApplyDslResult,
  type DslDiagnostic,
  type DslExtension,
  type PerioDslField,
} from '@kqstone/perio-chart/dsl';
import type { LlmConfig } from '../storage/localStore';
import { buildChartStructureSummary, hasContinuationCue, type PreviousRound } from './entryContext';
import { convertTextToPerioDsl } from './llmClient';
import type { ActiveExtensionPromptMeta } from './promptBuilder';

/** Shared output token cap for the compact-first fast path. */
export const LLM_DSL_COMPACT_MAX_TOKENS = 512;
/** Shared output token cap when upgrading to full compact chart context on retry. */
export const LLM_DSL_UPGRADE_MAX_TOKENS = 1024;

export type LlmDslContextMode = 'full' | 'compact-first';
export type LlmDslValidationMode = 'lenient' | 'strict';

/** Deterministic non-cryptographic FNV-1a 32-bit seed helper (app-level neutral util). */
export function computeDeterministicSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) || 1;
}

/** Redact accidental 11-digit phone numbers, 15/18-digit ID numbers, or API keys before leaving device. */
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

const DEFAULT_CMD_RE = /^\s*(?:@(?:ovr|keep)\s+)?default\b/i;
const PRESET_CMD_RE = /^\s*(?:@(?:ovr|keep)\s+)?preset\s+normal\b/i;
const DEFAULT_CUE_RE = /余|剩下|剩余|其余|默认/;
const NORMAL_CUE_RE = /余|剩下|剩余|其余|健康|正常/;

/**
 * Drop PerioDSL 2.0 `default ...` lines in incremental entry unless the input
 * explicitly mentions remainder/default cues (余/剩下/剩余/其余/默认), and drop
 * `preset normal ...` unless the input explicitly mentions remainder/normal cues
 * (余/剩下/剩余/其余/健康/正常).
 */
export function guardDefaultCommands(
  dslText: string,
  inputText: string,
  incremental: boolean,
): { dslText: string; stripped: boolean } {
  if (!incremental) {
    return { dslText, stripped: false };
  }
  const allowDefaults = DEFAULT_CUE_RE.test(inputText);
  const allowNormal = NORMAL_CUE_RE.test(inputText);
  if (allowDefaults && allowNormal) {
    return { dslText, stripped: false };
  }
  const lines = dslText.split('\n');
  const kept = lines.filter((line) => {
    if (!allowDefaults && DEFAULT_CMD_RE.test(line)) return false;
    if (!allowNormal && PRESET_CMD_RE.test(line)) return false;
    return true;
  });
  return { dslText: kept.join('\n'), stripped: kept.length !== lines.length };
}

/** Map runtime DSL extensions into neutral prompt metadata for `promptBuilder`. */
export function toActiveExtensionPromptMeta(
  extensions: readonly DslExtension[],
): ActiveExtensionPromptMeta[] {
  return extensions.map((ext) => ({
    id: ext.manifest.id,
    name: ext.manifest.name.zh,
    promptHints: ext.manifest.promptHints?.zh,
  }));
}

/** Assemble the shared diagnostic/empty-output repair prompt for retry attempts. */
export function buildRepairPrompt(params: {
  sanitizedInput: string;
  previousDsl: string;
  diagnostics: readonly DslDiagnostic[];
  validationMode: LlmDslValidationMode;
  upgradedContext: boolean;
}): string {
  const { sanitizedInput, previousDsl, diagnostics, validationMode, upgradedContext } = params;
  if (diagnostics.length > 0) {
    const modeLabel = validationMode === 'strict' ? '严格模式报错诊断' : '解析器报错诊断';
    const scopeHint = upgradedContext
      ? '请结合完整检查表状态仅修复报错行，保留其余正确行，只输出纯文本 PerioDSL 2.0'
      : '请仅修复报错行，保留其余正确行，只输出纯文本 PerioDSL 2.0';
    return [
      `原始口述：${sanitizedInput}`,
      '',
      '上次生成的 PerioDSL 2.0 规则：',
      previousDsl,
      '',
      `${modeLabel}（${scopeHint}）：`,
      formatDiagnosticsForRepair(diagnostics),
    ].join('\n');
  }
  return [
    `原始口述：${sanitizedInput}`,
    '',
    '上次未生成有效 PerioDSL 2.0 语句，请结合完整检查表状态直接输出纯文本 PerioDSL 2.0 语句，不要输出解释文字或空白。',
  ].join('\n');
}

export interface RunLlmDslCoreOptions {
  inputText: string;
  currentChart: ChartData;
  config: LlmConfig;
  extensions?: readonly DslExtension[];
  uiScopeTeeth?: number[] | null;
  uiScopeFields?: PerioDslField[] | null;
  serializeFormat?: 'compact' | 'flat';
  previousRound?: PreviousRound | null;
  incremental?: boolean;
  validationMode: LlmDslValidationMode;
  contextMode?: LlmDslContextMode;
  localChartSnippet?: string | null;
  voiceCursorContext?: string;
  autoFillUnmentionedTeeth?: boolean;
  autoFillMentionedSites?: boolean;
  defaultPdValue?: number;
  resetScopedFields?: boolean;
  seed?: number;
  initialMaxTokens?: number;
  upgradeMaxTokens?: number;
  maxRepairRetries?: number;
  upgradeOnRetry?: boolean;
  retryOnEmptyDsl?: boolean;
  perCallTimeoutMs?: number;
  totalBudgetMs?: number;
  minRepairBudgetMs?: number;
  signal?: AbortSignal;
  convertFn?: typeof convertTextToPerioDsl;
  nowFn?: () => number;
}

export type RunLlmDslCoreResult =
  | {
      status: 'ok';
      dslText: string;
      result: ApplyDslResult;
      emptyDsl: boolean;
      emptyReasonError?: unknown;
      incremental: boolean;
      defaultCommandsStripped: boolean;
      carriedOver: boolean;
      repairAttempted: boolean;
      repairSucceeded: boolean;
      contextUpgraded: boolean;
      callsMade: number;
      latencyMs: number;
      seed: number;
      sanitizedInput: string;
      extensionsUsed: string[];
    }
  | {
      status: 'aborted';
      callsMade: number;
      latencyMs: number;
      message: string;
    }
  | {
      status: 'error';
      errorCode: string;
      message: string;
      error: unknown;
      callsMade: number;
      latencyMs: number;
      repairAttempted: boolean;
    };

/**
 * Execute the unified LLM -> normalize -> guard -> validate -> (1x repair/upgrade)
 * pipeline for PerioDSL 2.0 generation.
 */
export async function runLlmDslCore(
  options: RunLlmDslCoreOptions,
): Promise<RunLlmDslCoreResult> {
  const nowFn = options.nowFn ?? Date.now;
  const startedAt = nowFn();

  const sanitizedInput = redactOutboundPii(options.inputText).trim();
  if (!sanitizedInput) {
    const err = new Error('请先输入或口述牙周检查内容');
    return {
      status: 'error',
      errorCode: 'EMPTY_INPUT',
      message: err.message,
      error: err,
      callsMade: 0,
      latencyMs: 0,
      repairAttempted: false,
    };
  }

  const serializeFormat = options.serializeFormat ?? 'compact';
  const chartIsEmpty = isChartEmpty(options.currentChart);
  const incremental = options.incremental ?? !chartIsEmpty;
  const extensions = options.extensions ?? [];
  const extensionsUsed = extensions.map((ext) => `${ext.manifest.id}@${ext.manifest.version}`);
  const activeExtensions = toActiveExtensionPromptMeta(extensions);
  const seed = options.seed ?? computeDeterministicSeed(sanitizedInput);
  const carriedOver = Boolean(options.previousRound) && hasContinuationCue(sanitizedInput);
  const carriedPreviousRound: PreviousRound | undefined =
    carriedOver && options.previousRound
      ? {
          inputText: redactOutboundPii(options.previousRound.inputText),
          dslText: redactOutboundPii(options.previousRound.dslText),
        }
      : undefined;
  const chartStructureSummary = buildChartStructureSummary(options.currentChart);
  const fullSnapshot = chartIsEmpty
    ? null
    : serializeChartToDsl(options.currentChart, { compact: serializeFormat !== 'flat' });
  const contextMode = options.contextMode ?? 'full';
  const initialSnapshot =
    contextMode === 'compact-first' ? (options.localChartSnippet ?? null) : fullSnapshot;
  const initialMaxTokens = options.initialMaxTokens;
  const upgradeMaxTokens = options.upgradeMaxTokens ?? initialMaxTokens;

  const convert = options.convertFn ?? convertTextToPerioDsl;
  const maxRepairRetries = Math.max(0, options.maxRepairRetries ?? 1);
  const upgradeOnRetry = options.upgradeOnRetry ?? true;
  const retryOnEmptyDsl = options.retryOnEmptyDsl ?? true;
  const minRepairBudgetMs = options.minRepairBudgetMs ?? 0;

  let callsMade = 0;

  const invokeConvert = async (
    promptText: string,
    callOpts: { chartDslSnapshot: string | null; maxTokens?: number; timeoutMs?: number },
  ): Promise<string> => {
    const needsAbortWiring = callOpts.timeoutMs !== undefined || options.signal !== undefined;
    if (!needsAbortWiring) {
      callsMade += 1;
      return await convert({
        inputText: promptText,
        config: options.config,
        uiScopeTeeth: options.uiScopeTeeth,
        uiScopeFields: options.uiScopeFields,
        currentChart: options.currentChart,
        incremental,
        activeExtensions,
        serializeFormat,
        previousRound: carriedPreviousRound,
        chartStructureSummary,
        chartDslSnapshot: callOpts.chartDslSnapshot,
        maxTokens: callOpts.maxTokens,
        voiceCursorContext: options.voiceCursorContext,
        signal: undefined,
      });
    }

    const localAbort = new AbortController();
    const timer =
      callOpts.timeoutMs !== undefined
        ? setTimeout(() => localAbort.abort(new Error('timeout')), callOpts.timeoutMs)
        : undefined;
    const onExternalAbort = () => localAbort.abort(options.signal?.reason ?? new Error('aborted'));
    if (options.signal) {
      if (options.signal.aborted) {
        if (timer !== undefined) clearTimeout(timer);
        throw new Error('ABORTED');
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      callsMade += 1;
      return await convert({
        inputText: promptText,
        config: options.config,
        uiScopeTeeth: options.uiScopeTeeth,
        uiScopeFields: options.uiScopeFields,
        currentChart: options.currentChart,
        incremental,
        activeExtensions,
        serializeFormat,
        previousRound: carriedPreviousRound,
        chartStructureSummary,
        chartDslSnapshot: callOpts.chartDslSnapshot,
        maxTokens: callOpts.maxTokens,
        voiceCursorContext: options.voiceCursorContext,
        signal: localAbort.signal,
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onExternalAbort);
    }
  };

  type CandidateEval = {
    dslText: string;
    stripped: boolean;
    emptyDsl: boolean;
    result: ApplyDslResult;
  };

  const evaluateCandidate = (rawOutput: string): CandidateEval => {
    const normalized = normalizeLlmDslOutput(rawOutput);
    const guarded = guardDefaultCommands(normalized, sanitizedInput, incremental);
    const result = applyPerioDsl(guarded.dslText, {
      mode: options.validationMode,
      atomic: true,
      policy: 'allow-ovr',
      baseChart: options.currentChart,
      autoFillUnmentionedTeeth: options.autoFillUnmentionedTeeth ?? false,
      autoFillMentionedSites: options.autoFillMentionedSites ?? false,
      defaultPdValue: options.defaultPdValue,
      resetScopedFields: options.resetScopedFields ?? false,
      uiScopeTeeth: options.uiScopeTeeth,
      uiScopeFields: options.uiScopeFields,
      extensions,
      seed,
    });
    const emptyDsl = !guarded.dslText.trim() || result.ast.statements.length === 0;
    return {
      dslText: guarded.dslText,
      stripped: guarded.stripped,
      emptyDsl,
      result,
    };
  };

  let rawDsl = '';
  let firstEmptyResponse = false;
  let emptyReasonError: unknown;

  try {
    rawDsl = await invokeConvert(sanitizedInput, {
      chartDslSnapshot: initialSnapshot,
      maxTokens: initialMaxTokens,
      timeoutMs: options.perCallTimeoutMs,
    });
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.message === 'ABORTED')) {
      return {
        status: 'aborted',
        callsMade,
        latencyMs: Math.max(0, nowFn() - startedAt),
        message: '已取消 AI 解析',
      };
    }
    const msg = err instanceof Error ? err.message : 'LLM 请求失败';
    if (msg.includes('未返回有效规则文本') && retryOnEmptyDsl && maxRepairRetries > 0) {
      firstEmptyResponse = true;
      emptyReasonError = err;
    } else {
      const isTimeout =
        err instanceof Error && (err.name === 'AbortError' || /timeout/i.test(err.message));
      const statusCodeMatch = msg.match(/\((\d{3})\)/);
      return {
        status: 'error',
        errorCode: isTimeout
          ? 'TIMEOUT'
          : statusCodeMatch
            ? `HTTP_${statusCodeMatch[1]}`
            : 'NETWORK_OR_API',
        message: isTimeout ? 'AI 解析超时，已降级挂起' : msg,
        error: err,
        callsMade,
        latencyMs: Math.max(0, nowFn() - startedAt),
        repairAttempted: false,
      };
    }
  }

  let best: CandidateEval = firstEmptyResponse
    ? { ...evaluateCandidate(''), dslText: '', stripped: false, emptyDsl: true }
    : evaluateCandidate(rawDsl);
  let repairAttempted = false;
  let repairSucceeded = false;
  let contextUpgraded = false;

  const firstErrors = best.result.diagnostics.filter((d) => d.severity === 'error');
  const needsRetry =
    firstErrors.length > 0 || (retryOnEmptyDsl && (firstEmptyResponse || best.emptyDsl));
  const remainingBudget =
    options.totalBudgetMs !== undefined
      ? options.totalBudgetMs - (nowFn() - startedAt)
      : undefined;
  const hasBudget = remainingBudget === undefined || remainingBudget >= minRepairBudgetMs;

  if (needsRetry && maxRepairRetries > 0 && hasBudget && !options.signal?.aborted) {
    repairAttempted = true;
    const nextSnapshot = upgradeOnRetry ? fullSnapshot : initialSnapshot;
    const nextMaxTokens = upgradeOnRetry ? upgradeMaxTokens : initialMaxTokens;
    const didUpgrade =
      nextSnapshot !== initialSnapshot ||
      (nextMaxTokens !== undefined &&
        (initialMaxTokens === undefined || nextMaxTokens > initialMaxTokens));
    const repairPrompt = buildRepairPrompt({
      sanitizedInput,
      previousDsl: best.dslText,
      diagnostics: firstErrors,
      validationMode: options.validationMode,
      upgradedContext: didUpgrade || contextMode === 'full',
    });

    try {
      const repairedRaw = await invokeConvert(repairPrompt, {
        chartDslSnapshot: nextSnapshot,
        maxTokens: nextMaxTokens,
        timeoutMs: remainingBudget ?? options.perCallTimeoutMs,
      });
      const candidate = evaluateCandidate(repairedRaw);
      const repairedErrors = candidate.result.diagnostics.filter((d) => d.severity === 'error');
      if (!candidate.emptyDsl && repairedErrors.length === 0 && candidate.result.applied) {
        best = candidate;
        repairSucceeded = true;
        contextUpgraded = didUpgrade;
        emptyReasonError = undefined;
      } else if (
        !candidate.emptyDsl &&
        (firstEmptyResponse ||
          best.emptyDsl ||
          repairedErrors.length < firstErrors.length ||
          (options.validationMode === 'strict' &&
            !best.result.applied &&
            repairedErrors.length <= firstErrors.length))
      ) {
        best = candidate;
        emptyReasonError = undefined;
      }
    } catch (err) {
      if (options.signal?.aborted || (err instanceof Error && err.message === 'ABORTED')) {
        return {
          status: 'aborted',
          callsMade,
          latencyMs: Math.max(0, nowFn() - startedAt),
          message: '已取消 AI 解析',
        };
      }
      if (firstEmptyResponse) {
        emptyReasonError = err;
      }
      // Otherwise degrade gracefully without losing attempt 1 diagnostics/lines.
    }
  }

  return {
    status: 'ok',
    dslText: best.dslText,
    result: best.result,
    emptyDsl: best.emptyDsl,
    emptyReasonError,
    incremental,
    defaultCommandsStripped: best.stripped,
    carriedOver,
    repairAttempted,
    repairSucceeded,
    contextUpgraded,
    callsMade,
    latencyMs: Math.max(0, nowFn() - startedAt),
    seed,
    sanitizedInput,
    extensionsUsed,
  };
}
