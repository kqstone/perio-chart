import type { ChartData } from '@kqstone/perio-chart';
import {
  applyPerioDsl,
  formatDiagnosticsForRepair,
  isChartEmpty,
  serializeChartToDsl,
  type ApplyDslResult,
  type DslExtension,
  type PerioDslField,
} from '@kqstone/perio-chart/dsl';
import type { LlmConfig } from '../storage/localStore';
import { convertTextToPerioDsl } from './llmClient';
import {
  buildChartStructureSummary,
  getPreviousRound,
  hasContinuationCue,
  setPreviousRound,
  type PreviousRound,
} from './entryContext';

/** Deterministic non-cryptographic FNV-1a 32-bit seed helper (app-level neutral util). */
export function computeDeterministicSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) || 1;
}

export interface AutoFillOptions {
  /** A: unmentioned empty teeth get healthy defaults. Default off. */
  autoFillUnmentionedTeeth: boolean;
  /** B: mentioned teeth get unmentioned empty sites filled. Default on. */
  autoFillMentionedSites: boolean;
}

export interface EntryMode extends AutoFillOptions {
  incremental: boolean;
  resetScopedFields: boolean;
}

export function resolveEntryMode(currentChart: ChartData, autoFill: AutoFillOptions): EntryMode {
  const incremental = !isChartEmpty(currentChart);
  return {
    incremental,
    resetScopedFields: !incremental,
    autoFillUnmentionedTeeth: incremental ? false : autoFill.autoFillUnmentionedTeeth,
    autoFillMentionedSites: autoFill.autoFillMentionedSites,
  };
}

const DEFAULT_CMD_RE = /^\s*(?:@(?:ovr|keep)\s+)?default\b/i;
const PRESET_CMD_RE = /^\s*(?:@(?:ovr|keep)\s+)?preset\s+normal\b/i;
const NORMAL_CUE_RE = /余|健康|正常/;

/**
 * Drop PerioDSL 2.0 `default ...` lines in incremental entry unless the input
 * explicitly mentions 余, and drop `preset normal ...` unless the input
 * explicitly mentions 余/健康/正常.
 */
export function guardDefaultCommands(
  dslText: string,
  inputText: string,
  incremental: boolean,
): { dslText: string; stripped: boolean } {
  if (!incremental) {
    return { dslText, stripped: false };
  }
  const allowDefaults = inputText.includes('余');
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

/** Backward-compatible alias for guardDefaultCommands. */
export const guardPdDefault = guardDefaultCommands;

export interface GenerateAndApplyOptions {
  inputText: string;
  config: LlmConfig;
  currentChart: ChartData;
  autoFillUnmentionedTeeth: boolean;
  autoFillMentionedSites: boolean;
  /** Deterministic clinical PD value used for A/B auto-fill in core mode. */
  defaultPdValue?: number;
  /** Serialization format for chart read context. Default 'compact' (Decision 7A). */
  serializeFormat?: 'compact' | 'flat';
  /** Verified, enabled & consented DSL extensions supplied by the host runtime. */
  extensions?: readonly DslExtension[];
  uiScopeTeeth?: number[] | null;
  uiScopeFields?: PerioDslField[] | null;
  previousRound?: PreviousRound | null;
  convertFn?: typeof convertTextToPerioDsl;
}

export interface GenerateAndApplyResult {
  result: ApplyDslResult;
  dslText: string;
  incremental: boolean;
  pdDefaultStripped: boolean;
  summaryText: string;
  carriedOver: boolean;
  repairAttempted?: boolean;
  repairSucceeded?: boolean;
}

/** LLM-generate PerioDSL 2.0 rules from dictation/text and apply via `@kqstone/perio-chart/dsl`. */
export async function generateAndApplyEntry(
  options: GenerateAndApplyOptions,
): Promise<GenerateAndApplyResult> {
  const mode = resolveEntryMode(options.currentChart, options);
  const serializeFormat = options.serializeFormat ?? 'compact';
  const extensions = options.extensions ?? [];
  const activeExtensions = extensions.map((ext) => ({
    id: ext.manifest.id,
    name: ext.manifest.name.zh,
    promptHints: ext.manifest.promptHints?.zh,
  }));
  const convert = options.convertFn ?? convertTextToPerioDsl;
  const stableSeed = computeDeterministicSeed(options.inputText);
  const candidatePreviousRound =
    options.previousRound !== undefined ? options.previousRound : getPreviousRound();
  const carriedOver = Boolean(candidatePreviousRound) && hasContinuationCue(options.inputText);
  const carriedPreviousRound = carriedOver ? candidatePreviousRound : undefined;
  const chartStructureSummary = buildChartStructureSummary(options.currentChart);
  const chartDslSnapshot = isChartEmpty(options.currentChart)
    ? null
    : serializeChartToDsl(options.currentChart, { compact: serializeFormat !== 'flat' });

  const rawDsl = await convert({
    inputText: options.inputText,
    config: options.config,
    uiScopeTeeth: options.uiScopeTeeth,
    uiScopeFields: options.uiScopeFields,
    currentChart: options.currentChart,
    incremental: mode.incremental,
    activeExtensions,
    serializeFormat,
    previousRound: carriedPreviousRound ?? undefined,
    chartStructureSummary,
    chartDslSnapshot,
  });

  const applyWithGuard = (candidateRaw: string) => {
    const guarded = guardDefaultCommands(candidateRaw, options.inputText, mode.incremental);
    const applied = applyPerioDsl(guarded.dslText, {
      mode: 'lenient',
      atomic: true,
      policy: 'allow-ovr',
      baseChart: options.currentChart,
      autoFillUnmentionedTeeth: mode.autoFillUnmentionedTeeth,
      autoFillMentionedSites: mode.autoFillMentionedSites,
      defaultPdValue: options.defaultPdValue,
      resetScopedFields: mode.resetScopedFields,
      uiScopeTeeth: options.uiScopeTeeth,
      uiScopeFields: options.uiScopeFields,
      extensions,
      seed: stableSeed,
    });
    return { dslText: guarded.dslText, stripped: guarded.stripped, result: applied };
  };

  let best = applyWithGuard(rawDsl);
  let repairAttempted = false;
  let repairSucceeded = false;

  const firstErrors = best.result.diagnostics.filter((d) => d.severity === 'error');
  if (firstErrors.length > 0) {
    repairAttempted = true;
    const repairPrompt = [
      `原始口述：${options.inputText}`,
      '',
      '上次生成的 PerioDSL 2.0 规则：',
      best.dslText,
      '',
      '解析器报错诊断（请仅修复报错行，保留其余正确行，只输出纯文本 PerioDSL 2.0）：',
      formatDiagnosticsForRepair(firstErrors),
    ].join('\n');

    try {
      const repairedRaw = await convert({
        inputText: repairPrompt,
        config: options.config,
        uiScopeTeeth: options.uiScopeTeeth,
        uiScopeFields: options.uiScopeFields,
        currentChart: options.currentChart,
        incremental: mode.incremental,
        activeExtensions,
        serializeFormat,
        previousRound: carriedPreviousRound ?? undefined,
        chartStructureSummary,
        chartDslSnapshot,
      });
      const candidate = applyWithGuard(repairedRaw);
      const repairedErrors = candidate.result.diagnostics.filter((d) => d.severity === 'error');
      if (repairedErrors.length < firstErrors.length) {
        best = candidate;
        repairSucceeded = repairedErrors.length === 0;
      }
    } catch {
      // Repair failure degrades gracefully without losing valid parsed lines.
    }
  }

  setPreviousRound({
    inputText: options.inputText,
    dslText: best.dslText,
  });

  const summaryText =
    best.result.summaryLines.join('；') || `已更新 ${best.result.affectedTeeth.length} 颗牙`;
  return {
    result: best.result,
    dslText: best.dslText,
    incremental: mode.incremental,
    pdDefaultStripped: best.stripped,
    summaryText,
    carriedOver,
    repairAttempted,
    repairSucceeded,
  };
}
