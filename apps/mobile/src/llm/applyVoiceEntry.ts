import type { ChartData } from '@kqstone/perio-chart';
import {
  isChartEmpty,
  type ApplyDslResult,
  type DslExtension,
  type PerioDslField,
} from '@kqstone/perio-chart/dsl';
import type { LlmConfig } from '../storage/localStore';
import { convertTextToPerioDsl } from './llmClient';
import { getPreviousRound, setPreviousRound, type PreviousRound } from './entryContext';
import {
  computeDeterministicSeed,
  guardDefaultCommands,
  runLlmDslCore,
} from './llmDslCore';

export { computeDeterministicSeed, guardDefaultCommands };
/** Backward-compatible alias for guardDefaultCommands. */
export const guardPdDefault = guardDefaultCommands;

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

/**
 * Interactive AI-panel shell over `runLlmDslCore`:
 * - Uses full chart snapshot, `lenient` validation, no `maxTokens` cap,
 *   no quota circuit breaker, and persists `previousRound` on completion.
 */
export async function generateAndApplyEntry(
  options: GenerateAndApplyOptions,
): Promise<GenerateAndApplyResult> {
  const mode = resolveEntryMode(options.currentChart, options);
  const candidatePreviousRound =
    options.previousRound !== undefined ? options.previousRound : getPreviousRound();

  const core = await runLlmDslCore({
    inputText: options.inputText,
    config: options.config,
    currentChart: options.currentChart,
    extensions: options.extensions,
    uiScopeTeeth: options.uiScopeTeeth,
    uiScopeFields: options.uiScopeFields,
    serializeFormat: options.serializeFormat ?? 'compact',
    previousRound: candidatePreviousRound,
    incremental: mode.incremental,
    validationMode: 'lenient',
    contextMode: 'full',
    autoFillUnmentionedTeeth: mode.autoFillUnmentionedTeeth,
    autoFillMentionedSites: mode.autoFillMentionedSites,
    defaultPdValue: options.defaultPdValue,
    resetScopedFields: mode.resetScopedFields,
    maxRepairRetries: 1,
    retryOnEmptyDsl: true,
    convertFn: options.convertFn,
  });

  if (core.status === 'error') {
    throw core.error instanceof Error ? core.error : new Error(core.message);
  }
  if (core.status === 'aborted') {
    throw new Error(core.message);
  }
  if (core.emptyDsl && core.emptyReasonError) {
    throw core.emptyReasonError instanceof Error
      ? core.emptyReasonError
      : new Error('LLM 未返回有效规则文本');
  }

  if (!core.emptyDsl) {
    setPreviousRound({
      inputText: core.sanitizedInput,
      dslText: core.dslText,
    });
  }

  const summaryText =
    core.result.summaryLines.join('；') || `已更新 ${core.result.affectedTeeth.length} 颗牙`;
  return {
    result: core.result,
    dslText: core.dslText,
    incremental: core.incremental,
    pdDefaultStripped: core.defaultCommandsStripped,
    summaryText,
    carriedOver: core.carriedOver,
    repairAttempted: core.repairAttempted,
    repairSucceeded: core.repairSucceeded,
  };
}
