// Pure voice TTS announcement logic for Android standalone voice package.
// No DOM, Capacitor, ASR, network, or cloud calls — fully unit-testable.
import type {
  VoiceCursor,
  VoiceIntent,
  VoiceMetric,
  VoiceProtocolEvent,
  VoiceSessionState,
  VoiceSide,
} from './voice';

export type VoiceTtsPriority = 'alert' | 'high' | 'normal' | 'low';
export type VoiceTtsCategory =
  | 'wake'
  | 'switch'
  | 'stage_change'
  | 'correction'
  | 'undo_redo'
  | 'query'
  | 'mark_tooth'
  | 'list_default'
  | 'reject'
  | 'error'
  | 'state'
  | 'confirm'
  | 'readonly'
  | 'llm';
export type VoiceTtsToothStyle = 'quadrant' | 'fdi';

export interface VoiceTtsConfig {
  enabled: boolean;
  rate: number;
  volume: number;
  tailGuardMs: number;
  toothStyle: VoiceTtsToothStyle;
}

export const DEFAULT_VOICE_TTS_CONFIG: VoiceTtsConfig = {
  enabled: true,
  rate: 1.25,
  volume: 1.0,
  tailGuardMs: 280,
  toothStyle: 'quadrant',
};

export interface VoiceTtsAnnouncement {
  text: string;
  priority: VoiceTtsPriority;
  category: VoiceTtsCategory;
  interrupt: boolean;
  coalesceKey?: string;
}

export interface VoiceTtsTargetRef {
  fdi: number;
  side: VoiceSide;
  siteIndex: number;
  metric: VoiceMetric;
}

export interface BuildVoiceTtsInput {
  event: VoiceProtocolEvent;
  prevCursor?: VoiceCursor;
  prevState?: VoiceSessionState;
  correctedTarget?: VoiceTtsTargetRef;
  historyApplied?: boolean;
  toothStyle?: VoiceTtsToothStyle;
}

const DIGIT_ZH = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;
const QUADRANT_ZH = ['', '右上', '左上', '左下', '右下'] as const;

const METRIC_ZH: Record<VoiceMetric, string> = {
  PD: '探诊深度',
  GM: '牙龈退缩',
  BOP: '探诊出血',
  PI: '菌斑',
  MOB: '松动度',
  FURC: '根分叉',
  KTW: '角化龈宽度',
  SUP: '溢脓',
};

const PRIORITY_RANK: Record<VoiceTtsPriority, number> = {
  low: 0,
  normal: 1,
  high: 2,
  alert: 3,
};

function isValidPermanentFdi(fdi: number | undefined): fdi is number {
  if (typeof fdi !== 'number' || !Number.isInteger(fdi)) return false;
  const q = Math.floor(fdi / 10);
  const d = fdi % 10;
  return q >= 1 && q <= 4 && d >= 1 && d <= 8;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function normalizeVoiceTtsConfig(raw?: Partial<VoiceTtsConfig> | null): VoiceTtsConfig {
  const rateRaw = typeof raw?.rate === 'number' && Number.isFinite(raw.rate)
    ? raw.rate
    : DEFAULT_VOICE_TTS_CONFIG.rate;
  const volumeRaw = typeof raw?.volume === 'number' && Number.isFinite(raw.volume)
    ? raw.volume
    : DEFAULT_VOICE_TTS_CONFIG.volume;
  const tailRaw = typeof raw?.tailGuardMs === 'number' && Number.isFinite(raw.tailGuardMs)
    ? raw.tailGuardMs
    : DEFAULT_VOICE_TTS_CONFIG.tailGuardMs;
  const toothStyle: VoiceTtsToothStyle = raw?.toothStyle === 'fdi' ? 'fdi' : 'quadrant';

  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_VOICE_TTS_CONFIG.enabled,
    rate: Math.round(clamp(rateRaw, 0.8, 1.6) * 100) / 100,
    volume: Math.round(clamp(volumeRaw, 0, 1) * 100) / 100,
    tailGuardMs: Math.round(clamp(tailRaw, 0, 1500)),
    toothStyle,
  };
}

/** Speakable tooth name: default quadrant short name (右上六), or two-digit FDI (一六). */
export function formatToothTts(fdi: number, style: VoiceTtsToothStyle = 'quadrant'): string {
  if (!isValidPermanentFdi(fdi)) return '';
  const q = Math.floor(fdi / 10);
  const d = fdi % 10;
  if (style === 'fdi') return `${DIGIT_ZH[q]}${DIGIT_ZH[d]}`;
  return `${QUADRANT_ZH[q]}${DIGIT_ZH[d]}`;
}

/** Speakable anatomical side name — never English abbreviations. */
export function formatSideTts(fdi: number | undefined, side: VoiceSide): string {
  if (!isValidPermanentFdi(fdi)) {
    return side === 'buccal' ? '颊侧' : '舌腭侧';
  }
  const q = Math.floor(fdi / 10);
  const d = fdi % 10;
  if (side === 'buccal') {
    return d <= 3 ? '唇侧' : '颊侧';
  }
  return q <= 2 ? '腭侧' : '舌侧';
}

/** Full Chinese anatomical site name matching docs/voice-interaction-plan.md §1.3 (24 sites). */
export function formatSiteTts(fdi: number, side: VoiceSide, siteIndex: number): string {
  const base = formatSideTts(fdi, side);
  if (siteIndex === 0) return `近中${base}`;
  if (siteIndex === 1) return `${base}中央`;
  if (siteIndex === 2) return `远中${base}`;
  return base;
}

/** Speakable Chinese metric name. */
export function formatMetricTts(metric: VoiceMetric): string {
  return METRIC_ZH[metric] ?? '';
}

/** Speakable Chinese integer (supports negatives and 0..19 cleanly). */
export function formatNumberTts(value: number): string {
  if (!Number.isFinite(value)) return '';
  const rounded = Math.round(value);
  if (rounded < 0) return `负${formatNumberTts(-rounded)}`;
  if (rounded <= 9) return DIGIT_ZH[rounded];
  if (rounded === 10) return '十';
  if (rounded < 20) return `十${DIGIT_ZH[rounded - 10]}`;
  if (rounded < 100) {
    const tens = Math.floor(rounded / 10);
    const ones = rounded % 10;
    return ones === 0 ? `${DIGIT_ZH[tens]}十` : `${DIGIT_ZH[tens]}十${DIGIT_ZH[ones]}`;
  }
  return String(rounded);
}

/** Format a value array for correction readback. */
export function formatValuesTts(values: readonly number[], metric: VoiceMetric): string {
  const unit = metric === 'MOB' || metric === 'FURC' ? '度' : '';
  return values.map((v) => `${formatNumberTts(v)}${unit}`).join('、');
}

/** Concise cursor announcement (no English abbreviations, omits side for MOB/KTW). */
export function formatCursorTts(
  cursor: VoiceCursor,
  style: VoiceTtsToothStyle = 'quadrant',
): string {
  const tooth = formatToothTts(cursor.fdi, style);
  const metric = formatMetricTts(cursor.metric);
  if (cursor.metric === 'MOB' || cursor.metric === 'KTW') {
    return tooth ? `${tooth}，${metric}` : metric;
  }
  const side = formatSideTts(cursor.fdi, cursor.side);
  return tooth ? `${tooth}，${metric}，${side}` : `${metric}，${side}`;
}

/** Refine engine query() output for spoken playback without mutating query() itself. */
export function formatQueryAnswerTts(answer: string): string {
  const trimmed = (answer || '').trim();
  if (!trimmed) return '';
  return trimmed
    .split(/[；;]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((segment) => {
      let s = segment;
      if (/^(?:右上|左上)/.test(s)) {
        s = s.replace(/舌腭侧/g, '腭侧');
      } else if (/^(?:右下|左下)/.test(s)) {
        s = s.replace(/舌腭侧/g, '舌侧');
      }
      // Guard against any accidental ASCII metric abbreviation and ASCII minus signs.
      s = s
        .replace(/(?<!\d)-(\d+)/g, '负$1')
        .replace(/\bPD\b/gi, '探诊深度')
        .replace(/\bGM\b/gi, '牙龈退缩')
        .replace(/\bBOP\b/gi, '探诊出血')
        .replace(/\bPI\b/gi, '菌斑')
        .replace(/\bMOB\b/gi, '松动度')
        .replace(/\bFURC\b/gi, '根分叉')
        .replace(/\bKTW\b/gi, '角化龈宽度')
        .replace(/\bSUP\b/gi, '溢脓');
      return s;
    })
    .join('；');
}

function classifyRejectAnnouncement(event: VoiceProtocolEvent): VoiceTtsAnnouncement {
  const joined = (event.dslDiagnostics ?? [])
    .map((d) => `${d.code ?? ''} ${d.message ?? ''}`)
    .join(' ')
    .toLowerCase();
  let text = '录入无效，已退回';
  if (/range|out of|exceed|clamp|界|范围|min|max|超过|小于|大于/.test(joined)) {
    text = '数值超出范围，已退回';
  } else if (/furc|molar|implant|根分叉|磨牙|种植/.test(joined)) {
    text = '该牙不支持根分叉，已退回';
  } else if (/missing|缺牙|缺失/.test(joined)) {
    text = '缺牙位点，已退回';
  }
  return {
    text,
    priority: 'alert',
    category: 'reject',
    interrupt: true,
    coalesceKey: 'reject',
  };
}

function formatToothTypeLabel(toothType: string): string {
  if (toothType === 'missing') return '缺牙';
  if (toothType === 'implant') return '种植体';
  return '正常牙';
}

function isMeaningfulIntent(intent: VoiceIntent): boolean {
  return intent.type !== 'IGNORE';
}

export function buildVoiceTtsSystemAlert(
  kind: 'cloud_fallback' | 'asr_error' | 'save_failed' | 'readonly_locked' | 'lock_lost',
  detail?: string,
): VoiceTtsAnnouncement {
  if (kind === 'cloud_fallback') {
    return {
      text: '云端异常，已切本地识别',
      priority: 'alert',
      category: 'error',
      interrupt: true,
      coalesceKey: 'cloud_fallback',
    };
  }
  if (kind === 'save_failed') {
    return {
      text: '本地保存失败，请检查存储空间',
      priority: 'alert',
      category: 'error',
      interrupt: true,
      coalesceKey: 'save_failed',
    };
  }
  if (kind === 'readonly_locked') {
    return {
      text: detail || '当前检查表已锁定只读，无法语音录入',
      priority: 'alert',
      category: 'readonly',
      interrupt: true,
      coalesceKey: 'readonly',
    };
  }
  if (kind === 'lock_lost') {
    return {
      text: '编辑锁已失效，已停止语音录入',
      priority: 'alert',
      category: 'readonly',
      interrupt: true,
      coalesceKey: 'lock_lost',
    };
  }
  return {
    text: '识别异常，请重试',
    priority: 'alert',
    category: 'error',
    interrupt: true,
    coalesceKey: 'asr_error',
  };
}

/** Decide what (if anything) to speak for a single VoiceProtocolEvent. */
export function buildVoiceTtsAnnouncement(
  input: BuildVoiceTtsInput,
): VoiceTtsAnnouncement | null {
  const { event, prevCursor, prevState, correctedTarget, historyApplied } = input;
  const style: VoiceTtsToothStyle = input.toothStyle ?? 'quadrant';

  // 1. Draft partials are never spoken.
  if (event.kind === 'PARTIAL_INTENT') return null;

  // 1b. Read-only hard gate block -> alert.
  if (event.readOnlyBlocked) {
    return {
      text: '当前检查表已锁定只读，无法语音录入',
      priority: 'alert',
      category: 'readonly',
      interrupt: true,
      coalesceKey: 'readonly',
    };
  }

  // 1c. Pending confirmation / low-confidence suspend.
  if (event.commitState === 'NEEDS_CONFIRM' && event.pendingAction) {
    if (event.pendingAction.kind === 'high_risk') {
      return {
        text: `高危操作需确认，${event.pendingAction.reasonText}，请说确认执行或点击确认`,
        priority: 'alert',
        category: 'confirm',
        interrupt: true,
        coalesceKey: 'confirm',
      };
    }
    return {
      text: `${event.pendingAction.reasonText}，请重报或确认`,
      priority: 'high',
      category: 'confirm',
      interrupt: true,
      coalesceKey: 'confirm',
    };
  }
  if (event.confirmOutcome === 'rejected' && !event.dslText) {
    return {
      text: '已取消',
      priority: 'high',
      category: 'confirm',
      interrupt: true,
      coalesceKey: 'confirm',
    };
  }
  if (event.confirmOutcome === 'timeout') {
    return null;
  }

  // 1d. LLM fallback committed result (P2A / P5A).
  if (event.source === 'voice_llm' && event.commitState === 'COMMITTED') {
    return {
      text: 'AI 已填入',
      priority: 'high',
      category: 'llm',
      interrupt: true,
      coalesceKey: 'llm',
    };
  }

  // 2. DSL strict rejection -> alert; standby/paused ignored chitchat -> silent.
  if (event.commitState === 'ROLLED_BACK') {
    if (event.dslDiagnostics && event.dslDiagnostics.length > 0) {
      return classifyRejectAnnouncement(event);
    }
    return null;
  }

  // 3. Query answer.
  if (event.kind === 'QUERY_ANSWER' && event.answer) {
    const text = formatQueryAnswerTts(event.answer);
    return text
      ? { text, priority: 'high', category: 'query', interrupt: true, coalesceKey: 'query' }
      : null;
  }

  const intents = event.intents.filter(isMeaningfulIntent);

  // 4. Undo / redo.
  if (event.kind === 'ROLLBACK') {
    const isUndo = intents.some((i) => i.type === 'UNDO');
    if (historyApplied === false) {
      return {
        text: isUndo ? '没有可撤销的操作' : '没有可重做的操作',
        priority: 'high',
        category: 'undo_redo',
        interrupt: true,
        coalesceKey: 'undo_redo',
      };
    }
    const tooth = formatToothTts(event.cursor.fdi, style);
    const prefix = isUndo ? '已撤销' : '已重做';
    return {
      text: tooth ? `${prefix}，当前${tooth}` : prefix,
      priority: 'high',
      category: 'undo_redo',
      interrupt: true,
      coalesceKey: 'undo_redo',
    };
  }

  // 5. Session state transitions (pause / auto-pause / resume / wake / end).
  const autoPaused = intents.some((i) => i.type === 'AUTO_PAUSE')
    || (event.state === 'PAUSED' && event.pauseReason === 'auto' && prevState !== 'PAUSED');
  if (event.state === 'PAUSED' && prevState !== 'PAUSED') {
    return {
      text: autoPaused ? '三十秒无录入，已自动暂停' : '已暂停',
      priority: 'high',
      category: 'state',
      interrupt: true,
      coalesceKey: 'state',
    };
  }
  if (event.state === 'STANDBY' && prevState !== undefined && prevState !== 'STANDBY') {
    return {
      text: '已结束录入',
      priority: 'high',
      category: 'state',
      interrupt: true,
      coalesceKey: 'state',
    };
  }
  if (event.state === 'ACTIVE') {
    if (prevState === 'PAUSED') {
      return {
        text: `已继续，${formatCursorTts(event.cursor, style)}`,
        priority: 'high',
        category: 'wake',
        interrupt: true,
        coalesceKey: 'wake',
      };
    }
    if (prevState === 'STANDBY') {
      return {
        text: `在，${formatCursorTts(event.cursor, style)}`,
        priority: 'high',
        category: 'wake',
        interrupt: true,
        coalesceKey: 'wake',
      };
    }
  }
  if (intents.length === 1 && intents[0].type === 'WAKE') {
    return {
      text: '在',
      priority: 'high',
      category: 'wake',
      interrupt: true,
      coalesceKey: 'wake',
    };
  }

  if (intents.length === 0) return null;

  // 6. Correction confirmations.
  for (let i = intents.length - 1; i >= 0; i--) {
    const intent = intents[i];
    if (intent.type === 'CORRECT_TARGET') {
      const targetMetric = intent.metric ?? event.cursor.metric;
      const tooth = formatToothTts(intent.fdi, style);
      const sideText =
        intent.side && targetMetric !== 'MOB' && targetMetric !== 'KTW'
          ? formatSideTts(intent.fdi, intent.side)
          : '';
      const vals = formatValuesTts(intent.values, targetMetric);
      return {
        text: `已改${tooth}${sideText}，${vals}`,
        priority: 'high',
        category: 'correction',
        interrupt: true,
        coalesceKey: 'correction',
      };
    }
    if (intent.type === 'CORRECT_LAST_GROUP') {
      const targetMetric = intent.metric ?? correctedTarget?.metric ?? event.cursor.metric;
      const vals = formatValuesTts(intent.values, targetMetric);
      if (correctedTarget) {
        const tooth = formatToothTts(correctedTarget.fdi, style);
        const side = intent.side ?? correctedTarget.side;
        const sideText =
          targetMetric !== 'MOB' && targetMetric !== 'KTW'
            ? formatSideTts(correctedTarget.fdi, side)
            : '';
        return {
          text: `已改${tooth}${sideText}，${vals}`,
          priority: 'high',
          category: 'correction',
          interrupt: true,
          coalesceKey: 'correction',
        };
      }
      return {
        text: `已改上一组，${vals}`,
        priority: 'high',
        category: 'correction',
        interrupt: true,
        coalesceKey: 'correction',
      };
    }
    if (intent.type === 'CORRECT_LAST') {
      const targetMetric = correctedTarget?.metric ?? event.cursor.metric;
      const valText = formatValuesTts([intent.value], targetMetric);
      if (correctedTarget) {
        const tooth = formatToothTts(correctedTarget.fdi, style);
        const where =
          targetMetric === 'MOB' || targetMetric === 'KTW'
            ? formatMetricTts(targetMetric)
            : formatSiteTts(correctedTarget.fdi, correctedTarget.side, correctedTarget.siteIndex);
        return {
          text: `已改${tooth}${where}为${valText}`,
          priority: 'high',
          category: 'correction',
          interrupt: true,
          coalesceKey: 'correction',
        };
      }
      return {
        text: `已改为${valText}`,
        priority: 'high',
        category: 'correction',
        interrupt: true,
        coalesceKey: 'correction',
      };
    }
    if (intent.type === 'PENDING_CORRECTION') {
      const tooth = intent.fdi ? formatToothTts(intent.fdi, style) : '';
      return {
        text: tooth ? `请说${tooth}正确数值` : '请说正确数值',
        priority: 'high',
        category: 'correction',
        interrupt: true,
        coalesceKey: 'correction',
      };
    }
  }

  // 7. Tooth type marks (missing / implant).
  const markIntents = intents.filter(
    (i): i is Extract<VoiceIntent, { type: 'MARK_TOOTH_TYPE' }> => i.type === 'MARK_TOOTH_TYPE',
  );
  if (markIntents.length > 0) {
    const typeLabel = formatToothTypeLabel(markIntents[markIntents.length - 1].toothType);
    if (markIntents.length <= 2) {
      const names = markIntents.map((m) => formatToothTts(m.fdi, style)).filter(Boolean).join('、');
      return {
        text: `已标${names}${typeLabel}`,
        priority: 'high',
        category: 'mark_tooth',
        interrupt: true,
        coalesceKey: 'mark_tooth',
      };
    }
    return {
      text: `已标${formatNumberTts(markIntents.length)}颗牙${typeLabel}`,
      priority: 'high',
      category: 'mark_tooth',
      interrupt: true,
      coalesceKey: 'mark_tooth',
    };
  }

  // 8. Explicit list defaults & range/bulk defaults.
  const listDefault = intents.find(
    (i): i is Extract<VoiceIntent, { type: 'FILL_LIST_DEFAULT' }> => i.type === 'FILL_LIST_DEFAULT',
  );
  if (listDefault) {
    const isDegree = listDefault.metric === 'MOB' || listDefault.metric === 'FURC';
    return {
      text: isDegree ? '其余牙已补零度' : '其余位点已补阴性',
      priority: 'high',
      category: 'list_default',
      interrupt: true,
      coalesceKey: 'list_default',
    };
  }
  const bulkFill = intents.find(
    (i): i is Extract<VoiceIntent, { type: 'FILL_DEFAULT' | 'FILL_RANGE' }> =>
      i.type === 'FILL_DEFAULT' || i.type === 'FILL_RANGE',
  );
  if (bulkFill) {
    const metric =
      bulkFill.type === 'FILL_RANGE' && bulkFill.metric ? bulkFill.metric : event.cursor.metric;
    const isZeroDefault =
      bulkFill.type === 'FILL_DEFAULT'
        ? bulkFill.value === 0
        : bulkFill.values.length > 0 && bulkFill.values.every((v) => v === 0);
    if (isZeroDefault && (metric === 'BOP' || metric === 'PI' || metric === 'SUP')) {
      return {
        text: '其余已补阴性',
        priority: 'high',
        category: 'list_default',
        interrupt: true,
        coalesceKey: 'list_default',
      };
    }
    if (isZeroDefault && (metric === 'MOB' || metric === 'FURC')) {
      return {
        text: '其余已补零度',
        priority: 'high',
        category: 'list_default',
        interrupt: true,
        coalesceKey: 'list_default',
      };
    }
    return {
      text: '已批量填入',
      priority: 'normal',
      category: 'list_default',
      interrupt: true,
      coalesceKey: 'list_default',
    };
  }

  // 9. Context switch — skip if trailing FILL_SEQUENCE immediately follows (avoid truncating speech).
  const lastIntent = intents[intents.length - 1];
  const hasTrailingSequence = lastIntent.type === 'FILL_SEQUENCE';
  const contextIntent = [...intents]
    .reverse()
    .find((i): i is Extract<VoiceIntent, { type: 'SET_CONTEXT' }> => i.type === 'SET_CONTEXT');
  const hasListWrite = intents.some(
    (i) =>
      i.type === 'SET_LIST_SITE'
      || i.type === 'SET_LIST_TEETH'
      || i.type === 'SET_MOB_TOOTH'
      || i.type === 'SET_LIST_VALUE',
  );

  if (contextIntent && !hasTrailingSequence && !hasListWrite) {
    // Pure pending quadrant/list collector heads move nothing yet — stay quiet.
    if (
      contextIntent.holdListTeeth
      || (contextIntent.quadrant
        && !contextIntent.metric
        && !contextIntent.side
        && !contextIntent.fdi
        && !contextIntent.direction)
    ) {
      return null;
    }
    const metricChanged =
      contextIntent.metric !== undefined
      && (!prevCursor || prevCursor.metric !== event.cursor.metric);
    const directionOnly =
      contextIntent.direction !== undefined
      && !contextIntent.metric
      && !contextIntent.side
      && !contextIntent.fdi
      && !contextIntent.quadrant;

    if (directionOnly) {
      const dirText =
        event.cursor.direction === 'mesialToDistal' ? '改为近中到远中' : '改为远中到近中';
      return {
        text: dirText,
        priority: 'normal',
        category: 'switch',
        interrupt: true,
        coalesceKey: 'switch',
      };
    }
    if (metricChanged) {
      return {
        text: `${formatMetricTts(event.cursor.metric)}，${formatToothTts(event.cursor.fdi, style)}${
          event.cursor.metric === 'MOB' || event.cursor.metric === 'KTW'
            ? ''
            : `，${formatSideTts(event.cursor.fdi, event.cursor.side)}`
        }`,
        priority: 'normal',
        category: 'switch',
        interrupt: true,
        coalesceKey: 'switch',
      };
    }
    if (
      contextIntent.side
      || contextIntent.fdi
      || contextIntent.quadrant
      || contextIntent.jaw
    ) {
      const tooth = formatToothTts(event.cursor.fdi, style);
      const text =
        event.cursor.metric === 'MOB' || event.cursor.metric === 'KTW'
          ? tooth
          : `${tooth}，${formatSideTts(event.cursor.fdi, event.cursor.side)}`;
      return text
        ? {
            text,
            priority: 'normal',
            category: 'switch',
            interrupt: true,
            coalesceKey: 'switch',
          }
        : null;
    }
    if (contextIntent.metric !== undefined) {
      return {
        text: formatCursorTts(event.cursor, style),
        priority: 'normal',
        category: 'switch',
        interrupt: true,
        coalesceKey: 'switch',
      };
    }
  }

  // 10. Exception-list entries: speak metric name once only if metric just switched.
  if (hasListWrite) {
    if (prevCursor && prevCursor.metric !== event.cursor.metric) {
      return {
        text: formatMetricTts(event.cursor.metric),
        priority: 'low',
        category: 'switch',
        interrupt: false,
        coalesceKey: 'switch',
      };
    }
    return null;
  }

  // 11. Continuous sequential dictation: silent inside same quadrant+side;
  //     low-priority brief stage cue only on natural quadrant/side wrap.
  if (hasTrailingSequence) {
    if (prevCursor && prevCursor.metric === event.cursor.metric) {
      const sideChanged = prevCursor.side !== event.cursor.side;
      const quadChanged = Math.floor(prevCursor.fdi / 10) !== Math.floor(event.cursor.fdi / 10);
      if (sideChanged || quadChanged) {
        const tooth = formatToothTts(event.cursor.fdi, style);
        const needSide =
          sideChanged && event.cursor.metric !== 'MOB' && event.cursor.metric !== 'KTW';
        const text = needSide
          ? `转至${tooth}，${formatSideTts(event.cursor.fdi, event.cursor.side)}`
          : `转至${tooth}`;
        return {
          text,
          priority: 'low',
          category: 'stage_change',
          interrupt: false,
          coalesceKey: 'stage_change',
        };
      }
    }
    return null;
  }

  return null;
}

export type VoiceTtsScheduleDecision =
  | {
      action: 'speak';
      announcement: VoiceTtsAnnouncement;
      utteranceId: string;
      flush: boolean;
    }
  | {
      action: 'drop';
      reason: string;
    };

/** Zero-backlog priority/throttle/dedup scheduler for non-blocking voice prompts. */
export class VoiceTtsScheduler {
  private speaking = false;
  private speakingPriority: VoiceTtsPriority = 'low';
  private activeUtteranceId: string | null = null;
  private lastCategoryAt = new Map<string, number>();
  private lastCategoryText = new Map<string, string>();
  private seq = 0;

  schedule(
    announcement: VoiceTtsAnnouncement | null,
    enabled: boolean,
    now: number = Date.now(),
  ): VoiceTtsScheduleDecision {
    if (!enabled) return { action: 'drop', reason: 'disabled' };
    if (!announcement || !announcement.text.trim()) return { action: 'drop', reason: 'empty' };

    const key = announcement.coalesceKey ?? announcement.category;
    const prevAt = this.lastCategoryAt.get(key);
    const prevText = this.lastCategoryText.get(key);
    const elapsed = prevAt !== undefined ? now - prevAt : Number.POSITIVE_INFINITY;

    if (announcement.priority === 'low') {
      if (this.speaking && PRIORITY_RANK[this.speakingPriority] >= PRIORITY_RANK.normal) {
        return { action: 'drop', reason: 'busy_higher_priority' };
      }
      if (elapsed < 1500) {
        return { action: 'drop', reason: 'stage_throttled' };
      }
    } else if (announcement.priority === 'normal') {
      if (this.speaking && PRIORITY_RANK[this.speakingPriority] >= PRIORITY_RANK.high) {
        return { action: 'drop', reason: 'busy_higher_priority' };
      }
      if (prevText === announcement.text && elapsed < 450) {
        return { action: 'drop', reason: 'switch_dedup' };
      }
    } else if (announcement.priority === 'alert') {
      if (prevText === announcement.text && elapsed < 3000) {
        return { action: 'drop', reason: 'alert_dedup' };
      }
    } else if (announcement.priority === 'high') {
      if (prevText === announcement.text && elapsed < 500) {
        return { action: 'drop', reason: 'high_dedup' };
      }
    }

    this.seq += 1;
    const utteranceId = `tts-${this.seq}`;
    this.speaking = true;
    this.speakingPriority = announcement.priority;
    this.activeUtteranceId = utteranceId;
    this.lastCategoryAt.set(key, now);
    this.lastCategoryText.set(key, announcement.text);

    return {
      action: 'speak',
      announcement,
      utteranceId,
      flush: announcement.interrupt,
    };
  }

  onSpeakEnd(utteranceId: string | null): void {
    if (utteranceId === null || utteranceId === this.activeUtteranceId) {
      this.speaking = false;
      this.speakingPriority = 'low';
      this.activeUtteranceId = null;
    }
  }

  reset(): void {
    this.speaking = false;
    this.speakingPriority = 'low';
    this.activeUtteranceId = null;
    this.lastCategoryAt.clear();
    this.lastCategoryText.clear();
  }
}

/** Half-duplex anti-echo gate with tail guard window and stuck-callback watchdog. */
export class VoiceEchoGate {
  private tailGuardMs: number;
  private readonly maxSpeakDurationMs: number;
  private speaking = false;
  private activeUtteranceId: string | null = null;
  private speakingStartedAtMs = 0;
  private blockedUntilMs = 0;

  constructor(tailGuardMs = DEFAULT_VOICE_TTS_CONFIG.tailGuardMs, maxSpeakDurationMs = 12_000) {
    this.tailGuardMs = Math.max(0, Math.min(1500, tailGuardMs));
    this.maxSpeakDurationMs = Math.max(1000, maxSpeakDurationMs);
  }

  setTailGuardMs(ms: number): void {
    if (!Number.isFinite(ms)) return;
    this.tailGuardMs = Math.max(0, Math.min(1500, ms));
  }

  onSpeakStart(utteranceId: string, now: number = Date.now()): void {
    this.speaking = true;
    this.activeUtteranceId = utteranceId;
    this.speakingStartedAtMs = now;
  }

  onSpeakEnd(
    utteranceId: string,
    now: number = Date.now(),
    overrideTailGuardMs?: number,
  ): void {
    if (this.activeUtteranceId !== null && utteranceId !== this.activeUtteranceId) {
      return;
    }
    this.speaking = false;
    this.activeUtteranceId = null;
    this.speakingStartedAtMs = 0;
    const effectiveTailMs =
      typeof overrideTailGuardMs === 'number' && Number.isFinite(overrideTailGuardMs)
        ? Math.max(0, Math.min(1500, overrideTailGuardMs))
        : this.tailGuardMs;
    const until = now + effectiveTailMs;
    if (until > this.blockedUntilMs) {
      this.blockedUntilMs = until;
    }
  }

  getState(now: number = Date.now()): 'open' | 'tts_speaking' | 'tail_guard' {
    if (this.isSpeaking(now)) return 'tts_speaking';
    if (now < this.blockedUntilMs) return 'tail_guard';
    return 'open';
  }

  isSpeaking(now: number = Date.now()): boolean {
    if (!this.speaking) return false;
    if (now - this.speakingStartedAtMs >= this.maxSpeakDurationMs) {
      // Watchdog self-heal if native callback never arrived.
      this.speaking = false;
      this.activeUtteranceId = null;
      this.speakingStartedAtMs = 0;
      return false;
    }
    return true;
  }

  isGated(now: number = Date.now()): boolean {
    if (this.isSpeaking(now)) {
      return true;
    }
    return now < this.blockedUntilMs;
  }

  shouldDropAsr(now: number = Date.now()): boolean {
    return this.isGated(now);
  }

  remainingMs(now: number = Date.now()): number {
    if (!this.isGated(now)) return 0;
    if (this.speaking) {
      return Math.max(0, this.speakingStartedAtMs + this.maxSpeakDurationMs - now);
    }
    return Math.max(0, this.blockedUntilMs - now);
  }

  reset(): void {
    this.speaking = false;
    this.activeUtteranceId = null;
    this.speakingStartedAtMs = 0;
    this.blockedUntilMs = 0;
  }
}

/** Emits a degradation notice once per session/reset so missing TTS never spams the UI. */
export class VoiceTtsDegradeNotice {
  private shown = false;

  consume(reason: string): string | null {
    if (this.shown) return null;
    this.shown = true;
    const clean = (reason || '').trim();
    return clean ? `语音播报不可用（${clean}），已静默降级` : '语音播报不可用，已静默降级';
  }

  reset(): void {
    this.shown = false;
  }
}
