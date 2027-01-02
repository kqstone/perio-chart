/**
 * Standard-safe LLM-to-PerioDSL 2.0 entry point (`@kqstone/perio-voice/llm`).
 * Intentionally excludes `voiceLlmFallback` and any voice-engine/UI imports
 * so non-voice builds (e.g. Android `standard`) stay strictly isolated.
 */
export {
  DEFAULT_LLM_CONFIG,
  DEFAULT_VOICE_M3_CONFIG,
  resolveLlmFallbackEnabled,
} from './types';
export type { LlmConfig, VoiceM3Config } from './types';

export { VOICE_HOMOPHONES, normalizeVoiceText } from './voiceNormalize';

export {
  LEADING_CONTINUATION_CUES,
  MAX_CHART_SUMMARY_CHARS,
  buildChartStructureSummary,
  clearPreviousRound,
  compressTeethRanges,
  getPreviousRound,
  hasContinuationCue,
  setPreviousRound,
} from './entryContext';
export type { PreviousRound } from './entryContext';

export {
  buildPerioLlmSystemPrompt,
  normalizeAsrText,
} from './promptBuilder';
export type {
  ActiveExtensionPromptMeta,
  BuildPerioPromptOptions,
} from './promptBuilder';

export {
  LLM_PRESETS,
  buildUserMessage,
  convertTextToPerioDsl,
  testLlmConnection,
} from './llmClient';
export type { ConvertTextToDslOptions, LlmPreset } from './llmClient';

export {
  LLM_DSL_COMPACT_MAX_TOKENS,
  LLM_DSL_UPGRADE_MAX_TOKENS,
  computeDeterministicSeed,
  guardDefaultCommands,
  normalizeLlmDslOutput,
  redactOutboundPii,
  runLlmDslCore,
  stripDslCodeFences,
} from './llmDslCore';
export type {
  LlmDslContextMode,
  LlmDslValidationMode,
  RunLlmDslCoreOptions,
  RunLlmDslCoreResult,
} from './llmDslCore';

export {
  generateAndApplyEntry,
  guardPdDefault,
  resolveEntryMode,
} from './applyVoiceEntry';
export type {
  AutoFillOptions,
  EntryMode,
  GenerateAndApplyOptions,
  GenerateAndApplyResult,
} from './applyVoiceEntry';
