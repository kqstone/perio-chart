import {
  getPdSeverityLevel,
  isMolar,
  isUpperMolar,
  normalizeBoolTriple,
  normalizePlaque,
  siteDisplayOrder,
  type ChartData,
  type PdSeverityLevel,
  type ToothData,
} from '@kqstone/perio-chart';
import type { VoiceCursor, VoiceMetric, VoiceSide } from '../engine/voice';
import type { VoiceDslSiteWrite } from '../engine/voiceDslBridge';
import type { VoicePendingAction } from '../engine/voiceRisk';
import type { WaveformMode } from './waveform';

export type VoicePauseUiReason = 'manual' | 'auto' | 'bg';
export type VoicePanelConvState = 'off' | 'standby' | 'active' | 'paused';
export type VoicePanelTheme = 'active' | 'tts' | 'paused' | 'standby';

export interface VoiceHistoryItem {
  id: number;
  summary: string;
  text: string;
  status: 'committed' | 'rejected' | 'llm' | 'warning';
}

export interface VoiceCalibrationDiff {
  from: string;
  to: string;
}

export interface VoiceSiteCardModel {
  key: string;
  siteIndex: number;
  label: string;
  shortLabel: string;
  valueText: string;
  status: 'current' | 'draft' | 'committed' | 'empty';
  statusLabel: string;
  severity?: PdSeverityLevel;
  /** Visual semantic class for non-PD values (positive/negative/neutral). */
  tone?: 'positive' | 'negative' | 'neutral';
}

export interface VoiceLastCommitSummary {
  label: string;
  valuesText: string;
}

export interface VoicePanelViewModelInput {
  convState: VoicePanelConvState;
  asrMode: 'cloud' | 'local';
  wakeWatchAvailable: boolean;
  pauseReason?: VoicePauseUiReason;
  ttsSpeaking: boolean;
  ttsText?: string | null;
  elapsedSec: number;
  cursor: VoiceCursor | null;
  committedChart: ChartData;
  previewChart: ChartData | null;
  rawTranscript: string;
  calibratedTranscript: string;
  isPartialTranscript: boolean;
  lastCommitSummary: VoiceLastCommitSummary | null;
  recentCommits: readonly VoiceHistoryItem[];
  canUndo: boolean;
  statusMessage?: string;
  // M3 optional UI model inputs (backward-compatible defaults)
  pendingAction?: VoicePendingAction | null;
  pendingRemainingSec?: number;
  llmBusy?: boolean;
  llmStatusText?: string;
  mediumRiskWarnings?: readonly string[];
  saveStatusLabel?: string;
  saveStatusTone?: 'idle' | 'saving' | 'saved' | 'warn' | 'error';
  readOnly?: boolean;
  readOnlyReason?: string;
  /** Optional desktop/web keyboard shortcut hint when wake word is unavailable. */
  shortcutHint?: string;
}

export interface VoicePanelViewModel {
  theme: VoicePanelTheme;
  waveformMode: WaveformMode;
  stateTitle: string;
  stateSubtitle: string;
  channelLabel: string;
  channelTone: 'cloud' | 'local' | 'offline' | 'standby';
  elapsedText: string;
  showTtsStrip: boolean;
  ttsStripText: string;
  tooth: {
    fdi: number;
    zhName: string;
    sideLabel: string;
    metricCode: string;
    metricName: string;
    directionLabel: string;
    showSide: boolean;
    showDirection: boolean;
    muted: boolean;
  } | null;
  siteCards: VoiceSiteCardModel[];
  lastCommitSummary: VoiceLastCommitSummary | null;
  transcriptText: string;
  isPartialTranscript: boolean;
  calibrationDiffs: VoiceCalibrationDiff[];
  recentCommits: readonly VoiceHistoryItem[];
  primaryAction: 'pause' | 'resume' | 'start';
  primaryActionLabel: string;
  canUndo: boolean;
  showEndButton: boolean;
  standbyHint: string;
  railStatusLabel: string;
  railStatusTone: 'cloud' | 'local' | 'paused' | 'standby';
  // M3 optional derived fields
  pendingAction: VoicePendingAction | null;
  pendingRemainingSec: number;
  pendingTimerPaused: boolean;
  pendingVoiceHint: string;
  llmBusy: boolean;
  llmStatusText: string;
  mediumRiskWarnings: readonly string[];
  saveStatusLabel: string;
  saveStatusTone: 'idle' | 'saving' | 'saved' | 'warn' | 'error';
  readOnly: boolean;
  readOnlyReason: string;
}

const QUADRANT_ZH = ['', '右上', '左上', '左下', '右下'] as const;

const METRIC_META: Record<VoiceMetric, { code: string; name: string }> = {
  PD: { code: 'PD', name: '探诊深度' },
  GM: { code: 'GM', name: '牙龈退缩' },
  KTW: { code: 'KTW', name: '角化龈宽度' },
  BOP: { code: 'BOP', name: '探诊出血' },
  SUP: { code: 'SUP', name: '溢脓' },
  PI: { code: 'PI', name: '菌斑' },
  FURC: { code: 'FURC', name: '根分叉' },
  MOB: { code: 'MOB', name: '松动度' },
};

const SITE_LABELS_BUCCAL: Record<number, { label: string; shortLabel: string }> = {
  0: { label: '近中 MB', shortLabel: '近中' },
  1: { label: '正中 B', shortLabel: '正中' },
  2: { label: '远中 DB', shortLabel: '远中' },
};

const SITE_LABELS_LINGUAL_UPPER: Record<number, { label: string; shortLabel: string }> = {
  0: { label: '近中 MP', shortLabel: '近中' },
  1: { label: '正中 P', shortLabel: '正中' },
  2: { label: '远中 DP', shortLabel: '远中' },
};

const SITE_LABELS_LINGUAL_LOWER: Record<number, { label: string; shortLabel: string }> = {
  0: { label: '近中 ML', shortLabel: '近中' },
  1: { label: '正中 L', shortLabel: '正中' },
  2: { label: '远中 DL', shortLabel: '远中' },
};

const FURC_ROMAN: Record<number, string> = { 0: '0', 1: 'I', 2: 'II', 3: 'III', 4: 'IV' };

export function formatToothZhName(fdi: number): string {
  const q = Math.floor(fdi / 10);
  const d = fdi % 10;
  if (q < 1 || q > 4 || d < 1 || d > 8) return String(fdi);
  return `${QUADRANT_ZH[q]} ${d}`;
}

export function formatSideZhName(fdi: number, side: VoiceSide): string {
  if (side === 'buccal') return '颊侧';
  return fdi < 30 ? '腭侧' : '舌侧';
}

export function formatMetricMeta(metric: VoiceMetric): { code: string; name: string } {
  return METRIC_META[metric];
}

export function formatSessionElapsed(totalSec: number): string {
  const safe = Number.isFinite(totalSec) ? Math.max(0, Math.min(35_999, Math.floor(totalSec))) : 0;
  const min = Math.floor(safe / 60);
  const sec = safe % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/**
 * Extract genuine homophone/calibration replacements between raw ASR text
 * and normalizeVoiceTranscript() output. Returns [] when identical so UI
 * never fabricates calibration hints.
 */
export function extractCalibrationDiff(
  rawText: string,
  calibratedText: string,
): VoiceCalibrationDiff[] {
  const raw = (rawText || '').trim();
  const cal = (calibratedText || '').trim();
  if (!raw || !cal || raw === cal) return [];

  // Narrow common prefix and suffix to locate changed span(s).
  let prefix = 0;
  const minLen = Math.min(raw.length, cal.length);
  while (prefix < minLen && raw[prefix] === cal[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    raw[raw.length - 1 - suffix] === cal[cal.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const from = raw.slice(prefix, raw.length - suffix).trim();
  const to = cal.slice(prefix, cal.length - suffix).trim();
  if (!from || !to || from === to) return [];
  // Ignore long divergent segments (e.g. unrelated partial vs final)
  if (from.length > 16 || to.length > 16) return [];
  return [{ from, to }];
}

function getTooth(chart: ChartData | null | undefined, fdi: number): ToothData | undefined {
  return chart?.[String(fdi)];
}

function siteLabelFor(fdi: number, side: VoiceSide, siteIndex: number) {
  if (side === 'buccal') {
    return SITE_LABELS_BUCCAL[siteIndex] ?? { label: `位点 ${siteIndex + 1}`, shortLabel: `${siteIndex + 1}` };
  }
  const map = fdi < 30 ? SITE_LABELS_LINGUAL_UPPER : SITE_LABELS_LINGUAL_LOWER;
  return map[siteIndex] ?? { label: `位点 ${siteIndex + 1}`, shortLabel: `${siteIndex + 1}` };
}

function boolText(v: boolean | null): { text: string; tone: 'positive' | 'negative' | 'neutral' } {
  if (v === true) return { text: '+', tone: 'positive' };
  if (v === false) return { text: '−', tone: 'negative' };
  return { text: '—', tone: 'neutral' };
}

function formatNumValue(v: number | null): string {
  return v == null ? '—' : String(v);
}

function formatFurcValue(v: number | null): string {
  if (v == null) return '—';
  return FURC_ROMAN[v] ?? String(v);
}

function resolveStatus(
  isCurrent: boolean,
  hasValue: boolean,
  isDraft: boolean,
): { status: VoiceSiteCardModel['status']; statusLabel: string } {
  if (isCurrent) return { status: 'current', statusLabel: '当前' };
  if (!hasValue) return { status: 'empty', statusLabel: '待录' };
  if (isDraft) return { status: 'draft', statusLabel: '预填' };
  return { status: 'committed', statusLabel: '已定稿' };
}

/**
 * Derive site preview cards for the voice panel.
 * Strictly honors "empty !== 0 / negative": null values render as '—'.
 */
export function deriveVoiceSiteCards(
  cursor: VoiceCursor,
  committedChart: ChartData,
  previewChart: ChartData | null,
): VoiceSiteCardModel[] {
  const cTooth = getTooth(committedChart, cursor.fdi);
  const pTooth = getTooth(previewChart, cursor.fdi) ?? cTooth;
  if (!cTooth || !pTooth) return [];

  if (cursor.metric === 'MOB') {
    const cVal = cTooth.mobility ?? null;
    const pVal = pTooth.mobility ?? null;
    const isDraft = previewChart != null && pVal !== cVal;
    const st = resolveStatus(true, pVal != null, isDraft);
    return [{
      key: 'mob-0',
      siteIndex: 0,
      label: '松动度',
      shortLabel: '松动',
      valueText: formatFurcValue(pVal),
      status: st.status,
      statusLabel: pVal != null ? (isDraft ? '预填' : '当前') : st.statusLabel,
      tone: pVal != null && pVal > 0 ? 'positive' : 'neutral',
    }];
  }

  if (cursor.metric === 'KTW') {
    const cVal = cTooth.keratinized_tissue_width ?? null;
    const pVal = pTooth.keratinized_tissue_width ?? null;
    const isDraft = previewChart != null && pVal !== cVal;
    const st = resolveStatus(true, pVal != null, isDraft);
    return [{
      key: 'ktw-0',
      siteIndex: 0,
      label: '颊侧 KTW (mm)',
      shortLabel: 'KTW',
      valueText: pVal == null ? '—' : `${pVal}`,
      status: st.status,
      statusLabel: pVal != null ? (isDraft ? '预填' : '当前') : st.statusLabel,
      tone: pVal === 0 ? 'positive' : 'neutral',
    }];
  }

  if (cursor.metric === 'FURC') {
    if (!isMolar(cursor.fdi) || cTooth.tooth_type === 'implant') {
      return [{
        key: 'furc-na',
        siteIndex: 0,
        label: '根分叉',
        shortLabel: '根分叉',
        valueText: '—',
        status: 'empty',
        statusLabel: '不适用',
        tone: 'neutral',
      }];
    }
    const field = cursor.side === 'buccal' ? 'furcation_buccal' : 'furcation_lingual';
    const isTwo = cursor.side === 'lingual' && isUpperMolar(cursor.fdi);
    const cArr = cTooth[field] ?? (isTwo ? [null, null] : [null]);
    const pArr = pTooth[field] ?? (isTwo ? [null, null] : [null]);
    const indices = isTwo ? siteDisplayOrder(cursor.fdi).filter((i) => i < 2) : [0];
    return indices.map((si) => {
      const cv = cArr[si] ?? null;
      const pv = pArr[si] ?? null;
      const isDraft = previewChart != null && pv !== cv;
      const st = resolveStatus(cursor.siteIndex === si, pv != null, isDraft);
      const lbl = isTwo ? (si === 0 ? '近中腭' : '远中腭') : formatSideZhName(cursor.fdi, cursor.side);
      return {
        key: `furc-${si}`,
        siteIndex: si,
        label: lbl,
        shortLabel: isTwo ? (si === 0 ? '近中' : '远中') : lbl,
        valueText: formatFurcValue(pv),
        status: st.status,
        statusLabel: st.statusLabel,
        tone: pv != null && pv > 0 ? 'positive' : 'neutral',
      };
    });
  }

  if (cursor.metric === 'PI' && cursor.side === 'lingual') {
    const cVal = normalizePlaque(cTooth.plaque)[3];
    const pVal = normalizePlaque(pTooth.plaque)[3];
    const isDraft = previewChart != null && pVal !== cVal;
    const bt = boolText(pVal);
    const st = resolveStatus(true, pVal !== null, isDraft);
    return [{
      key: 'pi-lingual-0',
      siteIndex: 0,
      label: `${formatSideZhName(cursor.fdi, 'lingual')} PI`,
      shortLabel: formatSideZhName(cursor.fdi, 'lingual'),
      valueText: bt.text,
      status: st.status,
      statusLabel: st.statusLabel,
      tone: bt.tone,
    }];
  }

  const order = siteDisplayOrder(cursor.fdi);

  if (cursor.metric === 'PD' || cursor.metric === 'GM') {
    const field =
      cursor.metric === 'PD'
        ? cursor.side === 'buccal'
          ? 'probing_depth_buccal'
          : 'probing_depth_lingual'
        : cursor.side === 'buccal'
          ? 'recession_buccal'
          : 'recession_lingual';
    const bopField = cursor.side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual';
    const cArr = cTooth[field];
    const pArr = pTooth[field];
    const bopArr = pTooth[bopField];

    return order.map((si) => {
      const cv = cArr[si] ?? null;
      const pv = pArr[si] ?? null;
      const isDraft = previewChart != null && pv !== cv;
      const st = resolveStatus(cursor.siteIndex === si, pv != null, isDraft);
      const { label, shortLabel } = siteLabelFor(cursor.fdi, cursor.side, si);
      const severity =
        cursor.metric === 'PD' && pv != null
          ? getPdSeverityLevel(pv, bopArr?.[si] ?? false)
          : undefined;
      return {
        key: `${cursor.metric}-${si}`,
        siteIndex: si,
        label,
        shortLabel,
        valueText: formatNumValue(pv),
        status: st.status,
        statusLabel: st.statusLabel,
        ...(severity ? { severity } : {}),
      };
    });
  }

  // BOP, SUP, or buccal PI
  if (cursor.metric === 'PI') {
    const cPlq = normalizePlaque(cTooth.plaque);
    const pPlq = normalizePlaque(pTooth.plaque);
    return order.map((si) => {
      const cv = cPlq[si];
      const pv = pPlq[si];
      const isDraft = previewChart != null && pv !== cv;
      const bt = boolText(pv);
      const st = resolveStatus(cursor.siteIndex === si, pv !== null, isDraft);
      const { label, shortLabel } = siteLabelFor(cursor.fdi, 'buccal', si);
      return {
        key: `PI-${si}`,
        siteIndex: si,
        label,
        shortLabel,
        valueText: bt.text,
        status: st.status,
        statusLabel: st.statusLabel,
        tone: bt.tone,
      };
    });
  }

  const boolField =
    cursor.metric === 'BOP'
      ? cursor.side === 'buccal'
        ? 'bleeding_buccal'
        : 'bleeding_lingual'
      : cursor.side === 'buccal'
        ? 'suppuration_buccal'
        : 'suppuration_lingual';
  const cBool = normalizeBoolTriple(cTooth[boolField]);
  const pBool = normalizeBoolTriple(pTooth[boolField]);
  return order.map((si) => {
    const cv = cBool ? cBool[si] : null;
    const pv = pBool ? pBool[si] : null;
    const isDraft = previewChart != null && pv !== cv;
    const bt = boolText(pv);
    const st = resolveStatus(cursor.siteIndex === si, pv !== null, isDraft);
    const { label, shortLabel } = siteLabelFor(cursor.fdi, cursor.side, si);
    return {
      key: `${cursor.metric}-${si}`,
      siteIndex: si,
      label,
      shortLabel,
      valueText: bt.text,
      status: st.status,
      statusLabel: st.statusLabel,
      tone: bt.tone,
    };
  });
}

/**
 * Derive a one-line "刚定稿" summary from the engine's actual last committed
 * writes and the committed chart. Returns null if nothing has been written yet.
 */
export function formatLastCommitSummary(
  writes: readonly VoiceDslSiteWrite[],
  chart: ChartData,
): VoiceLastCommitSummary | null {
  if (!writes.length) return null;
  const last = writes[writes.length - 1];
  const tooth = getTooth(chart, last.fdi);
  if (!tooth) return null;

  const sideText =
    last.metric === 'MOB' || last.metric === 'KTW'
      ? ''
      : ` ${formatSideZhName(last.fdi, last.side)}`;
  const label = `${last.fdi}${sideText} ${last.metric}`;

  if (last.metric === 'MOB') {
    return { label, valuesText: `${formatFurcValue(tooth.mobility ?? null)} 度` };
  }
  if (last.metric === 'KTW') {
    const v = tooth.keratinized_tissue_width ?? null;
    return { label, valuesText: v == null ? '—' : `${v} mm` };
  }
  if (last.metric === 'FURC') {
    const arr = last.side === 'buccal' ? tooth.furcation_buccal : tooth.furcation_lingual;
    if (last.side === 'lingual' && isUpperMolar(last.fdi)) {
      const order = siteDisplayOrder(last.fdi).filter((i) => i < 2);
      const values = order.map((si) => formatFurcValue(arr?.[si] ?? null));
      return { label, valuesText: values.join(' · ') };
    }
    const values = (arr ?? []).map((x) => formatFurcValue(x ?? null));
    return { label, valuesText: values.length ? values.join(' · ') : '—' };
  }
  if (last.metric === 'PI' && last.side === 'lingual') {
    return { label, valuesText: boolText(normalizePlaque(tooth.plaque)[3]).text };
  }

  const order = siteDisplayOrder(last.fdi);
  if (last.metric === 'PD' || last.metric === 'GM') {
    const field =
      last.metric === 'PD'
        ? last.side === 'buccal'
          ? 'probing_depth_buccal'
          : 'probing_depth_lingual'
        : last.side === 'buccal'
          ? 'recession_buccal'
          : 'recession_lingual';
    const arr = tooth[field];
    return { label, valuesText: order.map((si) => formatNumValue(arr[si] ?? null)).join(' · ') };
  }
  if (last.metric === 'PI') {
    const plq = normalizePlaque(tooth.plaque);
    return { label, valuesText: order.map((si) => boolText(plq[si]).text).join(' · ') };
  }
  const boolField =
    last.metric === 'BOP'
      ? last.side === 'buccal'
        ? 'bleeding_buccal'
        : 'bleeding_lingual'
      : last.side === 'buccal'
        ? 'suppuration_buccal'
        : 'suppuration_lingual';
  const bArr = normalizeBoolTriple(tooth[boolField]);
  return {
    label,
    valuesText: order.map((si) => boolText(bArr ? bArr[si] : null).text).join(' · '),
  };
}

export function deriveVoicePanelViewModel(
  input: VoicePanelViewModelInput,
): VoicePanelViewModel {
  const { convState, asrMode, wakeWatchAvailable, pauseReason, ttsSpeaking, ttsText } = input;

  let theme: VoicePanelTheme = 'standby';
  let waveformMode: WaveformMode = 'standby';
  let stateTitle = '待机';
  let stateSubtitle = wakeWatchAvailable ? '本地唤醒监听中' : '唤醒词不可用，请点按钮';
  let channelLabel = '云端未连';
  let channelTone: VoicePanelViewModel['channelTone'] = 'standby';
  let primaryAction: VoicePanelViewModel['primaryAction'] = 'start';
  let primaryActionLabel = '开始语音录入';
  let railStatusLabel = wakeWatchAvailable ? '待机监听\n喊「小周」' : '待机\n点按钮';
  let railStatusTone: VoicePanelViewModel['railStatusTone'] = 'standby';

  if (convState === 'active') {
    theme = ttsSpeaking ? 'tts' : 'active';
    waveformMode = ttsSpeaking ? 'tts' : 'active';
    stateTitle = '录入中';
    stateSubtitle = asrMode === 'cloud' ? '正在收音 · 直接报数' : '离线 SenseVoice 识别中';
    channelLabel = asrMode === 'cloud' ? '云端' : '本地';
    channelTone = asrMode === 'cloud' ? 'cloud' : 'local';
    primaryAction = 'pause';
    primaryActionLabel = '暂停';
    railStatusLabel = asrMode === 'cloud' ? '云端\n已连' : '本地\n识别';
    railStatusTone = asrMode === 'cloud' ? 'cloud' : 'local';
  } else if (convState === 'paused') {
    theme = 'paused';
    waveformMode = 'paused';
    if (pauseReason === 'auto') {
      stateTitle = '已自动暂停';
      stateSubtitle = wakeWatchAvailable
        ? '30秒无录入，云端已断；说「小周继续」或点恢复'
        : '30秒无录入，云端已断；点按钮恢复';
      channelLabel = '云端已断';
    } else if (pauseReason === 'bg') {
      stateTitle = '已暂停（切后台）';
      stateSubtitle = wakeWatchAvailable
        ? '云端已断开；说「小周继续」或点按钮恢复'
        : '云端已断开；点按钮恢复';
      channelLabel = wakeWatchAvailable ? '云端已断 · 本地监听' : '云端已断';
    } else {
      stateTitle = '已暂停';
      stateSubtitle = wakeWatchAvailable
        ? '云端已断（不耗额度）；说「小周继续」或点恢复'
        : '云端已断；点按钮恢复';
      channelLabel = wakeWatchAvailable ? '云端已断 · 本地监听' : '云端已断';
    }
    channelTone = 'offline';
    primaryAction = 'resume';
    primaryActionLabel = '恢复录入（连云端）';
    railStatusLabel = pauseReason === 'auto' ? '自动\n暂停' : '已暂停\n云已断';
    railStatusTone = 'paused';
  }

  const cursor = input.cursor;
  const tooth = cursor
    ? (() => {
        const meta = formatMetricMeta(cursor.metric);
        const showSide = cursor.metric !== 'MOB' && cursor.metric !== 'KTW';
        const showDirection =
          cursor.metric !== 'MOB' && cursor.metric !== 'KTW' && cursor.metric !== 'FURC';
        return {
          fdi: cursor.fdi,
          zhName: formatToothZhName(cursor.fdi),
          sideLabel: formatSideZhName(cursor.fdi, cursor.side),
          metricCode: meta.code,
          metricName: meta.name,
          directionLabel: cursor.direction === 'mesialToDistal' ? '近→远' : '远→近',
          showSide,
          showDirection,
          muted: convState !== 'active',
        };
      })()
    : null;

  const siteCards =
    cursor && (convState === 'active' || convState === 'paused')
      ? deriveVoiceSiteCards(cursor, input.committedChart, input.previewChart)
      : [];

  const transcriptText =
    input.calibratedTranscript.trim() ||
    (convState === 'active' ? '请直接报数，例如「3 2 3」或「切到腭侧」' : input.statusMessage || '');

  const calibrationDiffs = input.calibratedTranscript
    ? extractCalibrationDiff(input.rawTranscript, input.calibratedTranscript)
    : [];

  const standbyHint = wakeWatchAvailable
    ? '喊「小周小周」或点击蓝色麦克风开始录入'
    : input.shortcutHint
      ? `唤醒词不可用，点击开始按钮或按 ${input.shortcutHint} 录入`
      : '本地模型未下载，唤醒词不可用，请点击开始按钮录入';

  const pendingAction = input.pendingAction ?? null;
  const pendingTimerPaused = Boolean(pendingAction && (pendingAction.timerPaused || ttsSpeaking));
  let pendingVoiceHint = '';
  if (pendingAction) {
    if (pendingTimerPaused) {
      if (pendingAction.kind === 'high_risk') {
        pendingVoiceHint = '播报中暂不收音，播报结束后请说「确认执行」，或直接点击下方按钮';
      } else if (pendingAction.kind === 'llm_conflict') {
        pendingVoiceHint = '播报中暂不收音，播报结束后请说「确认」，或直接点击下方按钮';
      } else if (pendingAction.kind === 'low_confidence' && pendingAction.canConfirm) {
        pendingVoiceHint = '播报中暂不收音，播报结束后请说「确认」或重报，也可直接点击按钮';
      } else {
        pendingVoiceHint = '播报中暂不收音，播报结束后可重报，或直接点击下方按钮';
      }
    } else if (pendingAction.kind === 'high_risk') {
      pendingVoiceHint = '请说「确认执行」或「取消」，也可直接点击下方按钮';
    } else if (pendingAction.kind === 'llm_conflict') {
      pendingVoiceHint = '请说「确认」或「取消」，也可直接点击下方按钮';
    } else if (pendingAction.kind === 'low_confidence' && pendingAction.canConfirm) {
      pendingVoiceHint = '可直接重报、说「确认」或点击下方按钮';
    } else if (pendingAction.source === 'voice_llm' && !pendingAction.canConfirm) {
      pendingVoiceHint = '可点击「重试 AI」或「进 AI 面板重试」带原文生成，也可直接重报';
    } else {
      pendingVoiceHint = '可直接重报，或点击「AI 面板」处理';
    }
  }

  return {
    theme,
    waveformMode,
    stateTitle,
    stateSubtitle,
    channelLabel,
    channelTone,
    elapsedText: formatSessionElapsed(input.elapsedSec),
    showTtsStrip: Boolean(ttsSpeaking && ttsText && ttsText.trim()),
    ttsStripText: (ttsText ?? '').trim(),
    tooth,
    siteCards,
    lastCommitSummary: input.lastCommitSummary,
    transcriptText,
    isPartialTranscript: input.isPartialTranscript,
    calibrationDiffs,
    recentCommits: input.recentCommits.slice(0, 2),
    primaryAction,
    primaryActionLabel,
    canUndo: input.canUndo,
    showEndButton: convState === 'paused',
    standbyHint,
    railStatusLabel,
    railStatusTone,
    pendingAction,
    pendingRemainingSec: Math.max(0, Math.ceil(input.pendingRemainingSec ?? 0)),
    pendingTimerPaused,
    pendingVoiceHint,
    llmBusy: Boolean(input.llmBusy),
    llmStatusText: input.llmStatusText ?? 'AI 解析中…',
    mediumRiskWarnings: input.mediumRiskWarnings ?? [],
    saveStatusLabel: input.saveStatusLabel ?? '',
    saveStatusTone: input.saveStatusTone ?? 'idle',
    readOnly: Boolean(input.readOnly),
    readOnlyReason: input.readOnlyReason ?? '',
  };
}
