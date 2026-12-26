import type { ChartData } from '@kqstone/perio-chart';
import {
  applyPerioRuleDsl,
  formatDiagnosticsForRepair,
  isChartEmpty,
  type ApplyDslResult,
  type DslExtension,
  type PerioDslField,
} from '@kqstone/perio-chart/dsl';
import { createRandomDslExtension, hashStringToSeed } from '@kqstone/perio-chart/dsl-random';
import type { LlmConfig } from '../storage/localStore';
import { convertTextToPerioDsl } from './llmClient';
import {
  buildChartStructureSummary,
  getPreviousRound,
  hasContinuationCue,
  setPreviousRound,
  type PreviousRound,
} from './entryContext';

/**
 * Entry semantics shared by the main screen (hold-to-talk, release to fill
 * directly) and the voice/text panel:
 * - Empty chart: first fill, full generation (reset, then auto-fills).
 * - Non-empty chart: incremental entry on the same chart. Rules default to
 *   @KEEP (fill blanks only, never overwrite existing non-null records unless
 *   explicitly prefixed with @OVR); no reset, unmentioned-teeth fill (A) is
 *   forced off while mentioned-sites fill (B) follows config/extension, and
 *   *_DEFAULT lines are honoured only when the dictation explicitly mentions 余.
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
    autoFillUnmentionedTeeth: incremental ? false : autoFill.autoFillUnmentionedTeeth,
    autoFillMentionedSites: autoFill.autoFillMentionedSites,
  };
}

const DEFAULT_CMD_RE =
  /^\s*(?:@(?:OVR|KEEP)\s+)?(?:PD|GM|REC|BOP|SUP|PI|PLQ|MOB|TM|FURC|FI|KTW)_DEFAULT\s*:/i;

const HEALTH_CMD_RE =
  /^\s*(?:@(?:OVR|KEEP)\s+)?(?:HEALTH(?:\s*:|$)|(?:PD|GM|REC|BOP|SUP|PI|PLQ|MOB|TM|FURC|FI)_HEALTH(?:\s*:|$))/i;

const HEALTH_CUE_RE = /余|健康|正常/;

/**
 * Drop `*_DEFAULT:` lines in incremental entry unless the input explicitly mentions 余,
 * and drop `HEALTH` / `*_HEALTH` lines unless the input explicitly mentions 余/健康/正常.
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
  const allowHealth = HEALTH_CUE_RE.test(inputText);
  if (allowDefaults && allowHealth) {
    return { dslText, stripped: false };
  }
  const lines = dslText.split('\n');
  const kept = lines.filter((line) => {
    if (!allowDefaults && DEFAULT_CMD_RE.test(line)) return false;
    if (!allowHealth && HEALTH_CMD_RE.test(line)) return false;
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
  /** Deterministic clinical PD value used for A/B auto-fill when random extension is off. */
  defaultPdValue?: number;
  /** Enable `@kqstone/perio-chart/dsl-random` extension (ranges & ~s/~t/~adj). Default false. */
  enableRandom?: boolean;
  /** Explicit override for DSL extensions. */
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

/** LLM-generate compact DSL rules from dictation/text and apply them via @kqstone/perio-chart/dsl. */
export async function generateAndApplyEntry(
  options: GenerateAndApplyOptions,
): Promise<GenerateAndApplyResult> {
  const mode = resolveEntryMode(options.currentChart, options);
  const enableRandom = options.enableRandom === true;
  const extensions = options.extensions ?? (enableRandom ? [createRandomDslExtension()] : []);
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
    enableRandom,
    previousRound: carriedPreviousRound ?? undefined,
    chartStructureSummary,
  });

  const applyWithGuard = (candidateRaw: string) => {
    const guarded = guardDefaultCommands(candidateRaw, options.inputText, mode.incremental);
    const applied = applyPerioRuleDsl(guarded.dslText, {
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
        enableRandom,
        previousRound: carriedPreviousRound ?? undefined,
        chartStructureSummary,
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
