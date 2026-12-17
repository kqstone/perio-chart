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
 * - Empty chart: first fill, full generation (reset + auto-fill default PD).
 * - Non-empty chart: incremental entry on the same chart. Only mentioned
 *   teeth/indices change; no reset, no auto-fill, and a PD_DEFAULT rule is
 *   honoured only when the dictation explicitly mentions the remaining
 *   teeth/sites （余牙/余位点）, so an LLM-invented default cannot overwrite
 *   existing records.
 */
export interface EntryMode {
  incremental: boolean;
  resetScopedFields: boolean;
  autoFillDefaultPd: boolean;
}

export function resolveEntryMode(currentChart: ChartData, autoFillDefaultPd: boolean): EntryMode {
  const incremental = !isChartEmpty(currentChart);
  return {
    incremental,
    resetScopedFields: !incremental,
    autoFillDefaultPd: incremental ? false : autoFillDefaultPd,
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
  autoFillDefaultPd: boolean;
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
  const mode = resolveEntryMode(options.currentChart, options.autoFillDefaultPd);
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
    autoFillDefaultPd: mode.autoFillDefaultPd,
    resetScopedFields: mode.resetScopedFields,
    uiScopeTeeth: options.uiScopeTeeth,
    uiScopeFields: options.uiScopeFields,
    seed: Date.now() % 100000,
  });
  const summaryText =
    result.summaryLines.join('；') || `已更新 ${result.affectedTeeth.length} 颗牙`;
  return { result, dslText, incremental: mode.incremental, pdDefaultStripped: stripped, summaryText };
}
