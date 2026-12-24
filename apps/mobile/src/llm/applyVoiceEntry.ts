import type { ChartData } from '@kqstone/perio-chart';
import type { LlmConfig } from '../storage/localStore';
import { convertTextToPerioDsl } from './llmClient';
import {
  buildChartStructureSummary,
  getPreviousRound,
  hasContinuationCue,
  setPreviousRound,
  type PreviousRound,
} from './entryContext';
import {
  applyPerioRuleDsl,
  formatDiagnosticsForRepair,
  hashStringToSeed,
  isChartEmpty,
  type ApplyDslResult,
  type PerioDslField,
} from './perioRuleDsl';

/**
 * Entry semantics shared by the main screen (hold-to-talk, release to fill
 * directly) and the voice/text panel:
 * - Empty chart: first fill, full generation (reset, then auto-fills).
 * - Non-empty chart: incremental entry on the same chart. Rules default to
 *   @KEEP (fill blanks only, never overwrite existing non-null records unless
 *   explicitly prefixed with @OVR); no reset, unmentioned-teeth fill (A) is
 *   forced off while mentioned-sites fill (B) still applies, and a PD_DEFAULT
 *   rule is honoured only when the dictation explicitly mentions the remaining
 *   teeth/sites （余牙/余位点）.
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
  const kept = lines.filter((line) => !/^\s*(?:@(?:OVR|KEEP)\s+)?PD_DEFAULT\s*:/i.test(line));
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
  /** Optional override for the stored previous round (useful for tests). */
  previousRound?: PreviousRound | null;
  /** Injectable for tests; defaults to the real LLM call. */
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

/** LLM-generate compact rules from dictation/text and apply them to the chart. */
export async function generateAndApplyEntry(
  options: GenerateAndApplyOptions,
): Promise<GenerateAndApplyResult> {
  const mode = resolveEntryMode(options.currentChart, options);
  const convert = options.convertFn ?? convertTextToPerioDsl;
  const stableSeed = hashStringToSeed(options.inputText);
  const candidatePreviousRound =
    options.previousRound !== undefined ? options.previousRound : getPreviousRound();
  const carriedOver = Boolean(candidatePreviousRound) && hasContinuationCue(options.inputText);
  const carriedPreviousRound = carriedOver ? candidatePreviousRound : undefined;
  const chartStructureSummary = buildChartStructureSummary(options.currentChart);

  const rawDsl = await convert({
    inputText: options.inputText,
    config: options.config,
    uiScopeTeeth: options.uiScopeTeeth,
    uiScopeFields: options.uiScopeFields,
    currentChart: options.currentChart,
    incremental: mode.incremental,
    previousRound: carriedPreviousRound ?? undefined,
    chartStructureSummary,
  });

  const applyWithGuard = (candidateRaw: string) => {
    const guarded = guardPdDefault(candidateRaw, options.inputText, mode.incremental);
    const applied = applyPerioRuleDsl(guarded.dslText, {
      baseChart: options.currentChart,
      autoFillUnmentionedTeeth: mode.autoFillUnmentionedTeeth,
      autoFillMentionedSites: mode.autoFillMentionedSites,
      resetScopedFields: mode.resetScopedFields,
      uiScopeTeeth: options.uiScopeTeeth,
      uiScopeFields: options.uiScopeFields,
      seed: stableSeed,
    });
    return { dslText: guarded.dslText, stripped: guarded.stripped, result: applied };
  };

  let best = applyWithGuard(rawDsl);
  let repairAttempted = false;
  let repairSucceeded = false;

  const firstErrors = (best.result.diagnostics ?? []).filter((d) => d.severity === 'error');
  if (firstErrors.length > 0) {
    repairAttempted = true;
    const repairPrompt = [
      `原始口述：${options.inputText}`,
      '',
      '上次生成的规则：',
      best.dslText,
      '',
      '解析器报错诊断（请仅修复报错行，保留其余正确行，只输出纯文本 DSL）：',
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
        previousRound: carriedPreviousRound ?? undefined,
        chartStructureSummary,
      });
      const candidate = applyWithGuard(repairedRaw);
      const repairedErrors = (candidate.result.diagnostics ?? []).filter((d) => d.severity === 'error');
      if (repairedErrors.length < firstErrors.length) {
        best = candidate;
        repairSucceeded = repairedErrors.length === 0;
      }
    } catch {
      // Repair failure degrades gracefully to skip-bad-line result without losing valid parsed lines.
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
