// Engine core
export * from './engine/voice';
export * from './engine/voiceDslBridge';
export * from './engine/voiceRisk';
export * from './engine/voiceTts';
export * from './engine/voiceCursor';
export * from './engine/idleAutoPause';

// LLM pipeline (includes voice-only fallback controller)
// Note: VOICE_HOMOPHONES / normalizeVoiceText are exported from `./engine/voice`
// at the root entry; standard callers import the slim copies from `@kqstone/perio-voice/llm`.
export {
  DEFAULT_LLM_CONFIG,
  DEFAULT_VOICE_M3_CONFIG,
  LEADING_CONTINUATION_CUES,
  LLM_DSL_COMPACT_MAX_TOKENS,
  LLM_DSL_UPGRADE_MAX_TOKENS,
  LLM_PRESETS,
  MAX_CHART_SUMMARY_CHARS,
  buildChartStructureSummary,
  buildPerioLlmSystemPrompt,
  buildUserMessage,
  clearPreviousRound,
  compressTeethRanges,
  computeDeterministicSeed,
  convertTextToPerioDsl,
  generateAndApplyEntry,
  getPreviousRound,
  guardDefaultCommands,
  guardPdDefault,
  hasContinuationCue,
  normalizeAsrText,
  normalizeLlmDslOutput,
  redactOutboundPii,
  resolveEntryMode,
  resolveLlmFallbackEnabled,
  runLlmDslCore,
  setPreviousRound,
  stripDslCodeFences,
  testLlmConnection,
} from './llm/index';
export type {
  ActiveExtensionPromptMeta,
  AutoFillOptions,
  BuildPerioPromptOptions,
  ConvertTextToDslOptions,
  EntryMode,
  GenerateAndApplyOptions,
  GenerateAndApplyResult,
  LlmConfig,
  LlmDslContextMode,
  LlmDslValidationMode,
  LlmPreset,
  PreviousRound,
  RunLlmDslCoreOptions,
  RunLlmDslCoreResult,
  VoiceM3Config,
} from './llm/index';
export * from './llm/voiceLlmFallback';

// Audit store
export * from './audit/voiceAuditStore';

// Platform ports
export * from './ports/index';

// Headless controller & React hook
export * from './controller/voiceSessionController';
export * from './controller/useVoiceSessionController';

// Web standard adapters (shared by Web and Electron renderer)
export * from './web/dashscopeProtocol';
export * from './web/webAudioCapture';
export * from './web/webSpeechTts';
export * from './web/compositeBrowserAsrRuntime';

// Shared React UI components & models
export * from './ui/waveform';
export * from './ui/voicePanelModel';
export * from './ui/VoiceWaveform';
export * from './ui/VoicePanel';
export * from './ui/VoiceAuditDrawer';
