import type { ChartData } from '../../../../src/types';
import type { LlmConfig } from '../storage/localStore';
import { convertTextToPerioDsl } from './llmClient';
import {
  applyPerioRuleDsl,
  isChartEmpty,
  type ApplyDslResult,
  type PerioDslField,
} from './perioRuleDsl';

/**
 * Entry semantics shared by the main screen (hold-to-talk, release to fill
 * directly) and the voice/text panel:
 * - Empty chart: first fill, full generation (reset, then auto-fills).
 * - Non-empty chart: incremental entry on the same chart. Only mentioned
 *   teeth/indices change; no reset, unmentioned-teeth fill (A) is forced
 *   off while mentioned-sites fill (B) still applies, and a PD_DEFAULT rule is
 *   honoured only when the dictation explicitly mentions the remaining
 *   teeth/sites （余牙/余位点）, so an LLM-invented default cannot overwrite
 *   existing records.
 */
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
    // Incremental entry never fills teeth the dictation did not mention.
    autoFillUnmentionedTeeth: incremental ? false : autoFill.autoFillUnmentionedTeeth,
    autoFillMentionedSites: autoFill.autoFillMentionedSites,
  };
}

/** Drop PD_DEFAULT lines unless the input explicitly mentions 余牙/余位点. */
export function guardPdDefault(
  dslText: string,
  inputText: string,
  incremental: boolean,
): { dslText: string; stripped: boolean } {
  if (!incremental || inputText.includes('余')) {
    return { dslText, stripped: false };
  }
  const lines = dslText.split('\n');
  const kept = lines.filter((line) => !/^\s*PD_DEFAULT\s*:/i.test(line));
  return { dslText: kept.join('\n'), stripped: kept.length !== lines.length };
}

export interface GenerateAndApplyOptions {
  inputText: string;
  config: LlmConfig;
  currentChart: ChartData;
  autoFillUnmentionedTeeth: boolean;
  autoFillMentionedSites: boolean;
  uiScopeTeeth?: number[] | null;
  uiScopeFields?: PerioDslField[] | null;
  /** Injectable for tests; defaults to the real LLM call. */
  convertFn?: typeof convertTextToPerioDsl;
}

export interface GenerateAndApplyResult {
  result: ApplyDslResult;
  dslText: string;
  incremental: boolean;
  pdDefaultStripped: boolean;
  summaryText: string;
}

/** LLM-generate compact rules from dictation/text and apply them to the chart. */
export async function generateAndApplyEntry(
  options: GenerateAndApplyOptions,
): Promise<GenerateAndApplyResult> {
  const mode = resolveEntryMode(options.currentChart, options);
  const convert = options.convertFn ?? convertTextToPerioDsl;
  const rawDsl = await convert({
    inputText: options.inputText,
    config: options.config,
    uiScopeTeeth: options.uiScopeTeeth,
    uiScopeFields: options.uiScopeFields,
  });
  const { dslText, stripped } = guardPdDefault(rawDsl, options.inputText, mode.incremental);
  const result = applyPerioRuleDsl(dslText, {
    baseChart: options.currentChart,
    autoFillUnmentionedTeeth: mode.autoFillUnmentionedTeeth,
    autoFillMentionedSites: mode.autoFillMentionedSites,
    resetScopedFields: mode.resetScopedFields,
    uiScopeTeeth: options.uiScopeTeeth,
    uiScopeFields: options.uiScopeFields,
    seed: Date.now() % 100000,
  });
  const summaryText =
    result.summaryLines.join('；') || `已更新 ${result.affectedTeeth.length} 颗牙`;
  return { result, dslText, incremental: mode.incremental, pdDefaultStripped: stripped, summaryText };
}
