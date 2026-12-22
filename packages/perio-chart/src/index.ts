export {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  TOOTH_TYPE_CONFIG,
  UNCERTAIN_THRESHOLD,
  buildChartData,
  chartHasMeaningfulData,
  createDefaultChartData,
  createDefaultToothData,
  groupUncertainByTooth,
  isBlankTooth,
  isMolar,
  isUpperMolar,
  mergeChartFillEmpty,
  normalizePlaque,
  plaqueBuccal,
  plaqueLingual,
} from './types';
export type {
  BuildChartDataOptions,
  ChartData,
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
export { ALL_PERIO_ITEMS, PERIO_ITEM_LABELS, normalizeVisibleItems } from './visibleItems';
export type { PerioItem } from './visibleItems';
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
export type { DepthPoint, FurcationMarker, QuadrantDepthLines } from './toothDepthLines';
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
  VOICE_HOMOPHONES,
  VOICE_HOTWORDS,
  VOICE_ROUTE,
  VoicePreviewAligner,
  VoiceSessionEngine,
  capPreviewText,
  extractVoiceNumbers,
  normalizeVoiceText,
  parseToothRef,
  parseVoiceUtterance,
} from './voice';
export type {
  VoiceCommitState,
  VoiceCursor,
  VoiceDirection,
  VoiceIntent,
  VoiceMetric,
  VoiceProtocolEvent,
  VoiceSessionState,
  VoiceSide,
} from './voice';
