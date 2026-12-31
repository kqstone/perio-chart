export {
  FURC_MAX,
  FURC_MIN,
  GM_MAX,
  GM_MIN,
  KTW_MAX,
  KTW_MIN,
  MOB_MAX,
  MOB_MIN,
  PD_MAX,
  PD_MIN,
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  TOOTH_TYPE_CONFIG,
  UNCERTAIN_THRESHOLD,
  buildChartData,
  calcAttachedGingiva,
  chartHasMeaningfulData,
  createDefaultChartData,
  createDefaultToothData,
  groupUncertainByTooth,
  hasBopData,
  hasKtwData,
  hasPiData,
  hasSupData,
  hasToothBopData,
  hasToothKtwData,
  hasToothPiData,
  hasToothSupData,
  isBlankTooth,
  isMolar,
  isRightSideTooth,
  isUpperMolar,
  siteDisplayOrder,
  mergeChartFillEmpty,
  normalizeBleedingTriple,
  normalizeBoolTriple,
  normalizeKtw,
  normalizePlaque,
  normalizeSuppurationTriple,
  plaqueBuccal,
  plaqueLingual,
} from './types';
export type {
  BoolSiteValue,
  BoolTriple,
  BuildChartDataOptions,
  ChartData,
  PlaqueQuad,
  SiteTriple,
  SiteValue,
  ToothData,
  ToothFieldValue,
  ToothType,
  ToothUncertain,
} from './types';

export { ChartHistoryController, useChartHistory } from './useChartHistory';
export type {
  ChartHistoryOptions,
  ChartHistoryPushOptions,
  ChartHistoryState,
  UseChartHistoryResult,
} from './useChartHistory';
export { PerioChartBoard } from './PerioChartBoard';
export { PERIO_MESSAGES, PerioI18nProvider, getToothTypeLabel, resolvePerioMessages, usePerioI18n } from './i18n';
export type { PerioI18nValue, PerioLocale, PerioMessages } from './i18n';
export {
  ALL_PERIO_ITEMS,
  DEFAULT_PERIO_ITEMS,
  PERIO_ITEM_LABELS,
  autoRevealDataItems,
  isDefaultVisibleItems,
  normalizeVisibleItems,
} from './visibleItems';
export type { PerioItem } from './visibleItems';
export {
  DEFAULT_ENTRY_METRIC_ORDER,
  DEFAULT_ENTRY_ORDER,
  ENTRY_ORDER_PRESETS,
  buildEntryRankMap,
  buildEntrySequence,
  buildQuadrantRuns,
  entryCellKey,
  entryOrderEqual,
  entryScopeFromEl,
  findAdjacentEntry,
  findNextSideEntry,
  findNextToothEntry,
  focusAdjacentEntry,
  getOrderedQuadrantRunsPreview,
  isEntryDisabled,
  isEntryFilled,
  matchEntryOrderPreset,
  normalizeEntryOrder,
  normalizeMetricOrder,
} from './entrySequence';
export type {
  EntryCellKeyParts,
  EntryOrderConfig,
  EntryOrderPreset,
  EntryOrderPresetId,
  EntryQuadrantCode,
  EntryScope,
  EntryScreenDir,
  EntrySide,
  EntrySideFlow,
  EntrySiteOrder,
  EntryToothInternalOrder,
} from './entrySequence';
export { EntryOrderProvider, useEntryOrder } from './EntryOrderContext';
export type { EntryOrderContextValue } from './EntryOrderContext';
export { computeBopStats, computeKtwStats, computePiStats, computeSupStats } from './stats';
export type {
  BoolGroupStats,
  BoolSideStats,
  BopGroupStats,
  BopStats,
  KtwGroupStats,
  KtwStats,
  PiGroupStats,
  PiStats,
  SupGroupStats,
  SupStats,
} from './stats';
export { KTW_CONFLICT_REVIEW_DIFF, mergeBoolSide, mergeKtwValue, mergePlaqueQuad, mergeSupSide } from './mergeRules';
export type { BoolSideMergeOutcome, KtwMergeOutcome, PlaqueMergeOutcome, SupSideMergeOutcome } from './mergeRules';
export { ToothColumn } from './ToothColumn';
export { ToothSvg } from './ToothSvg';
export type { ToothSvgProps } from './ToothSvg';
export {
  TOOTH_SVG_SPECS,
  TOOTH_SVG_VIEWBOX,
  countCubicBeziers,
  getToothSideSvg,
  getToothSvgViewBox,
} from './toothSvgPaths';
export type { ToothSideSvg, ToothSvgSpec } from './toothSvgPaths';
export {
  DEPTH_PX_PER_MM,
  TOOTH_COL_WIDTH,
  TOOTH_SVG_HEIGHT,
  buildQuadrantDepthLines,
  isToothSideRecorded,
  svgYToPixelY,
} from './toothDepthLines';
export type { DepthPoint, FurcationMarker, QuadrantDepthLines, SupDot } from './toothDepthLines';
export {
  getPdSeverity,
  getPdSeverityLevel,
  getPdSeverityStop,
  pdSeverityCellStyle,
} from './pdSeverity';
export type { PdSeverity, PdSeverityLevel } from './pdSeverity';
export { PerioRecognizeCompare } from './PerioRecognizeCompare';
export { PerioChartWorkspace } from './PerioChartWorkspace';
export type {
  PerioRecognitionRecord,
  PerioRecognizeResult,
  PerioSourcePreview,
} from './PerioChartWorkspace';
export {
  QR_PAYLOAD_PREFIX,
  decodeChartQrPayload,
  encodeChartQrPayload,
  summarizeChart,
} from './chartQrCodec';
export type {
  ChartQrMeta,
  DecodedChartQrResult,
  EncodeChartQrOptions,
  EncodeChartQrResult,
} from './chartQrCodec';

export { PerioTemplatesPage } from './templates/PerioTemplatesPage';
export { PerioTemplateEditor } from './templates/PerioTemplateEditor';
export {
  DRAG_THRESHOLD,
  ROW_H_MAX,
  ROW_H_MIN,
  asBox,
  clamp01,
  clampRowH,
  clampRoiAngle,
  columnBounds,
  defaultDetect,
  ensureRoi,
  interpolateAxis,
  mapLayout,
  normalizeLayout,
  pinColumn,
  pinRow,
  resizeRowFromTop,
  rowAppliesToFdi,
  rowCellSkipped,
  rowColor,
  rowDetect,
  setRoiBox,
  setRowDetect,
  setRowHeight,
  unlockRoi,
  unpinAll,
} from './templates/perioTemplateLayout';
export { CHART_TYPE_LABEL, CHART_TYPE_OPTIONS } from './templates/templateTypes';
export type {
  PerioChartLayout,
  PerioChartTemplate,
  PerioLayoutColumn,
  PerioLayoutRow,
  PerioNormBox,
  PerioRoi,
  PerioRoiMode,
  PerioRoiSource,
  PerioTemplateApi,
  PerioTemplateChartType,
  PerioTryRecognizeResult,
} from './templates/templateTypes';
export {
  findCursorElement,
  findCursorRowFallback,
  isSameCursorTarget,
  resolveCursorTargetFromElement,
} from './cursorHighlight';
export type {
  CursorTarget,
  PerioCursorPosition,
  PerioCursorRowKind,
} from './cursorHighlight';
export {
  VOICE_ACTIVITY_RMS_THRESHOLD,
  VOICE_AUTO_PAUSE_MS,
  VOICE_HOMOPHONES,
  VOICE_HOTWORDS,
  VOICE_ROUTE,
  VoicePreviewAligner,
  VoiceSessionEngine,
  capPreviewText,
  extractVoiceNumbers,
  isResumeWord,
  isWakeWord,
  normalizeVoiceText,
  normalizeVoiceTranscript,
  parseToothRef,
  parseVoiceUtterance,
} from './voice';
export type {
  ExtractVoiceNumbersOptions,
  SetVoiceCursorInput,
  VoiceCommitState,
  VoiceConnectionAction,
  VoiceCursor,
  VoiceDirection,
  VoiceIntent,
  VoiceMetric,
  VoicePauseReason,
  VoicePreviewResult,
  VoiceProtocolEvent,
  VoiceSessionState,
  VoiceSide,
} from './voice';
export {
  boardCursorToVoiceCursorPatch,
  resolveDisplayedVoiceCursor,
  voiceCursorToBoardCursor,
} from './voiceCursor';
export {
  applyVoiceOpsViaDsl,
  compileVoiceOpsToDsl,
  compressVoiceTeethExpr,
} from './voiceDslBridge';
export type {
  VoiceBridgeDirection,
  VoiceBridgeMetric,
  VoiceBridgeSide,
  VoiceDslApplyResult,
  VoiceDslAuditEntry,
  VoiceDslCompileResult,
  VoiceDslSiteWrite,
  VoiceDslWriteOp,
} from './voiceDslBridge';
export {
  DEFAULT_VOICE_TTS_CONFIG,
  VoiceEchoGate,
  VoiceTtsDegradeNotice,
  VoiceTtsScheduler,
  buildVoiceTtsAnnouncement,
  buildVoiceTtsSystemAlert,
  formatCursorTts,
  formatMetricTts,
  formatNumberTts,
  formatQueryAnswerTts,
  formatSideTts,
  formatSiteTts,
  formatToothTts,
  formatValuesTts,
  normalizeVoiceTtsConfig,
} from './voiceTts';
export type {
  BuildVoiceTtsInput,
  VoiceTtsAnnouncement,
  VoiceTtsCategory,
  VoiceTtsConfig,
  VoiceTtsPriority,
  VoiceTtsScheduleDecision,
  VoiceTtsTargetRef,
  VoiceTtsToothStyle,
} from './voiceTts';
export {
  VOICE_BULK_OVERWRITE_CELLS_THRESHOLD,
  VOICE_BULK_OVERWRITE_TEETH_THRESHOLD,
  VOICE_CONFIRM_MAX_PAUSE_MS,
  VOICE_CONFIRM_TIMEOUT_MS,
  VOICE_LONG_NUMBER_BURST_THRESHOLD,
  VOICE_REPEATED_EDIT_WINDOW_MS,
  assessVoiceWriteRisk,
  detectLowConfidenceSignal,
  getNonNullToothDslFields,
  matchCancelCommand,
  matchConfirmCommand,
  patchCellKey,
} from './voiceRisk';
export type {
  AssessVoiceWriteRiskInput,
  DetectLowConfidenceInput,
  LowConfidenceSignal,
  VoiceConfirmOutcome,
  VoiceLowConfReason,
  VoicePendingAction,
  VoicePendingActionKind,
  VoiceRiskAssessment,
  VoiceRiskCode,
  VoiceRiskFinding,
  VoiceRiskLevel,
} from './voiceRisk';
