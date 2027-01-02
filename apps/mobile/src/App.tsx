import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as AntdApp, ConfigProvider } from 'antd';
import {
  AudioOutlined,
  FileAddOutlined,
  LockOutlined,
  FileTextOutlined,
  QrcodeOutlined,
  RollbackOutlined,
  SettingOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import {
  ALL_PERIO_ITEMS,
  PerioChartBoard,
  VOICE_ACTIVITY_RMS_THRESHOLD,
  VoiceEchoGate,
  VoicePreviewAligner,
  VoiceSessionEngine,
  VoiceTtsDegradeNotice,
  VoiceTtsScheduler,
  boardCursorToVoiceCursorPatch,
  buildVoiceTtsAnnouncement,
  buildVoiceTtsSystemAlert,
  createDefaultChartData,
  normalizeVoiceTranscript,
  resolveDisplayedVoiceCursor,
  voiceCursorToBoardCursor,
  type ChartData,
  type CursorTarget,
  type ToothData,
  type ToothFieldValue,
  type VoiceCursor,
  type VoiceDslSiteWrite,
  type VoicePendingAction,
  type VoiceProtocolEvent,
  type VoiceTtsAnnouncement,
  type VoiceTtsConfig,
} from '@kqstone/perio-chart';
import '@kqstone/perio-chart/css';
import './mobile.css';
import { AiEntryDrawer } from './components/AiEntryDrawer';
import { PerioDslFileModal } from './components/PerioDslFileModal';
import { QrExportModal } from './components/QrExportModal';
import { SettingsModal } from './components/SettingsModal';
import { VoiceAuditDrawer } from './components/VoiceAuditDrawer';
import { VoicePanel } from './components/VoicePanel';
import { ZoomableBoard } from './components/ZoomableBoard';
import { AndroidTts, type TtsStatusResult } from './native/androidTts';
import { SherpaAsr, type AsrStatusResult } from './native/sherpaAsr';
import { generateAndApplyEntry } from './llm/applyVoiceEntry';
import { clearPreviousRound, getPreviousRound, setPreviousRound } from './llm/entryContext';
import {
  VoiceLlmFallbackController,
  hasCellConflict,
  shouldRouteToLlmFallback,
} from './llm/voiceLlmFallback';
import { normalizeVoiceText } from './llm/voiceNormalize';
import {
  CHART_META_KEY,
  ChartAutoSaver,
  type ChartSaveStatus,
} from './storage/chartAutoSaver';
import {
  VoiceAuditStore,
  generateChartSessionKey,
  type VoiceAuditEventType,
} from './storage/voiceAuditStore';
import {
  incrementLlmDailyUsage,
  loadLlmConfig,
  loadLlmDailyUsage,
  loadStoredChart,
  loadVoiceM3Config,
  loadVoiceTtsConfig,
  resolveLlmFallbackEnabled,
  saveLlmConfig,
  saveStoredChart,
  saveVoiceM3Config,
  saveVoiceTtsConfig,
  type LlmConfig,
  type VoiceM3Config,
} from './storage/localStore';
import {
  loadActiveMobileExtensions,
  type LoadedMobileExtensionsResult,
} from './storage/extensionStore';
import { LocalChartLockAdapter, type EditLockState } from './voice/editLock';
import { computeMobileLayout, type MobileLayoutMode } from './voice/layoutMode';
import {
  deriveVoicePanelViewModel,
  formatLastCommitSummary,
  type VoiceHistoryItem,
  type VoiceLastCommitSummary,
  type VoicePauseUiReason,
} from './voice/voicePanelModel';
import { createWaveformBuffer, pushWaveformSample } from './voice/waveform';

const SHORT_PRESS_MS = 300;
/** Voice-conversation package (periochart语音录入): same app, continuous dialogue entry. */
const IS_VOICE_APP = import.meta.env.VITE_VOICE_APP === '1';
/** Swipe up past this while holding to open the panel instead of auto-filling. */
const SWIPE_UP_THRESHOLD_PX = 60;
const MAX_RECORDING_MS = 60_000;
const WARN_TIMEOUT_MS = 50_000;
const QUIET_HINT_DELAY_MS = 1_500;
const QUIET_LEVEL_THRESHOLD = 0.08;
/** Auto-pause status (30s without effective audio input; cloud already
 *  disconnected by native, or by the host fallback timer below). */
const AUTO_PAUSED_STATUS = '已自动暂停（30秒无录入，云端已断开，说「小周继续」恢复）';
const AUTO_PAUSED_NO_MODEL_STATUS =
  '已自动暂停（30秒无录入，云端已断开；本地模型未下载，只能点按钮恢复）';
const BACKGROUND_PAUSED_STATUS =
  '已暂停（切换后台，云端已断开，切回后说「小周继续」或点按钮恢复）';
const BACKGROUND_PAUSED_NO_MODEL_STATUS =
  '已暂停（切换后台，云端已断开；本地模型未下载，切回后点按钮恢复）';
const MANUAL_PAUSED_NO_MODEL_STATUS = '已暂停（云端已断开；本地模型未下载，只能点按钮恢复）';
const METER_BAR_WEIGHTS = [0.42, 0.65, 0.85, 1.0, 1.12, 1.0, 0.85, 0.65, 0.42];

type VoicePhase = 'idle' | 'holding' | 'stopping' | 'generating';

interface VoiceSession {
  startedAt: number;
  recording: boolean;
  segments: string[];
  startY: number;
  swipeUp: boolean;
  hasHeardSpeech: boolean;
  lastLoudAt: number;
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.min(599, Math.floor(ms / 1000)));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function cloneChartSnapshot(chart: ChartData): ChartData {
  return JSON.parse(JSON.stringify(chart)) as ChartData;
}

function readViewportLayout(): MobileLayoutMode {
  if (typeof window === 'undefined') {
    return computeMobileLayout(412, 915);
  }
  return computeMobileLayout(window.innerWidth, window.innerHeight);
}

function useViewportLayout(): MobileLayoutMode {
  const [layout, setLayout] = useState<MobileLayoutMode>(() => readViewportLayout());
  useEffect(() => {
    const update = () => {
      const next = readViewportLayout();
      setLayout((prev) =>
        prev.isLandscape === next.isLandscape &&
        prev.isCompactHeight === next.isCompactHeight &&
        prev.showLandscapeRowLabels === next.showLandscapeRowLabels
          ? prev
          : next,
      );
    };
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);
  return layout;
}

function MobileWorkspace() {
  const { message, modal } = AntdApp.useApp();
  const layout = useViewportLayout();
  const [chartData, setChartData] = useState<ChartData>(() => loadStoredChart());
  const [undoSnapshot, setUndoSnapshot] = useState<ChartData | null>(null);
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(() => loadLlmConfig());
  const [m3Config, setM3Config] = useState<VoiceM3Config>(() => loadVoiceM3Config());
  const [ttsConfig, setTtsConfig] = useState<VoiceTtsConfig>(() => loadVoiceTtsConfig());
  const [auditOpen, setAuditOpen] = useState(false);
  const [llmBusy, setLlmBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState<VoicePendingAction | null>(null);
  const [pendingRemainingSec, setPendingRemainingSec] = useState(0);
  const [mediumRiskWarnings, setMediumRiskWarnings] = useState<string[]>([]);
  const [saveStatus, setSaveStatus] = useState<ChartSaveStatus>({
    state: 'idle',
    revision: 0,
    retryCount: 0,
  });
  const [editLockState, setEditLockState] = useState<EditLockState>({
    mode: 'editable',
    canEdit: true,
  });
  const [ttsStatus, setTtsStatus] = useState<TtsStatusResult>({
    nativeSupported: false,
    initialized: false,
    available: false,
    zhSupported: false,
    speaking: false,
    reason: '',
  });
  const [ttsSpeaking, setTtsSpeaking] = useState(false);
  const [ttsSpeakingText, setTtsSpeakingText] = useState<string | null>(null);

  const [aiOpen, setAiOpen] = useState(false);
  const [aiInitialText, setAiInitialText] = useState('');
  const [aiInitialTextKey, setAiInitialTextKey] = useState(0);
  const [qrOpen, setQrOpen] = useState(false);
  const [perioFileOpen, setPerioFileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loadedExts, setLoadedExts] = useState<LoadedMobileExtensionsResult>(() =>
    loadActiveMobileExtensions(),
  );
  const refreshExtensions = useCallback(() => {
    setLoadedExts(loadActiveMobileExtensions());
  }, []);

  const [asrStatus, setAsrStatus] = useState<AsrStatusResult>({
    nativeSupported: false,
    modelReady: false,
    downloading: false,
    listening: false,
    hasMicPermission: false,
    modelDir: '',
    cloudKeySet: false,
    mode: 'local',
    voicePhase: 'dictation',
    wakeWatchAvailable: false,
  });
  const [asrMode, setAsrMode] = useState<'cloud' | 'local'>('local');

  const [voicePhase, setVoicePhase] = useState<VoicePhase>('idle');
  // Conversation state: standby/paused = cloud disconnected, local model
  // watches for 小周小周/小周继续； active = cloud dictation. Button and wake
  // word are equivalent entries into active.
  const [convState, setConvState] = useState<'off' | 'standby' | 'active' | 'paused'>('off');
  const convOn = convState !== 'off';
  const [convStatus, setConvStatus] = useState('待机 · 喊「小周小周」或点按钮开始录入');
  const [pauseReason, setPauseReason] = useState<VoicePauseUiReason | undefined>(undefined);
  const [previewChart, setPreviewChart] = useState<ChartData | null>(null);
  const [previewCursor, setPreviewCursor] = useState<VoiceCursor | null>(null);
  const [previewLastWrite, setPreviewLastWrite] = useState<VoiceDslSiteWrite | null>(null);
  const [voiceCursor, setVoiceCursor] = useState<VoiceCursor | null>(null);
  const [sessionElapsedSec, setSessionElapsedSec] = useState(0);
  const [rawTranscript, setRawTranscript] = useState('');
  const [calibratedTranscript, setCalibratedTranscript] = useState('');
  const [isPartialTranscript, setIsPartialTranscript] = useState(false);
  const [lastCommitSummary, setLastCommitSummary] = useState<VoiceLastCommitSummary | null>(null);
  const [recentCommits, setRecentCommits] = useState<VoiceHistoryItem[]>([]);
  const [canUndoVoice, setCanUndoVoice] = useState(false);
  const convEngineRef = useRef<VoiceSessionEngine | null>(null);
  const convOnRef = useRef(false);
  const convStateRef = useRef<'off' | 'standby' | 'active' | 'paused'>('off');
  const chartDataRef = useRef(chartData);
  chartDataRef.current = chartData;
  const llmConfigRef = useRef(llmConfig);
  llmConfigRef.current = llmConfig;
  const m3ConfigRef = useRef(m3Config);
  m3ConfigRef.current = m3Config;
  const loadedExtsRef = useRef(loadedExts);
  loadedExtsRef.current = loadedExts;
  const asrModeRef = useRef(asrMode);
  asrModeRef.current = asrMode;
  const editLockStateRef = useRef(editLockState);
  editLockStateRef.current = editLockState;
  const auditStoreRef = useRef<VoiceAuditStore>(new VoiceAuditStore());
  const chartSessionKeyRef = useRef<string>(generateChartSessionKey());
  const llmCtrlRef = useRef<VoiceLlmFallbackController>(new VoiceLlmFallbackController());
  const lockAdapterRef = useRef<LocalChartLockAdapter | null>(null);
  const autoSaverRef = useRef<ChartAutoSaver | null>(null);
  const didMountChartSaveRef = useRef(false);
  const alignerRef = useRef(new VoicePreviewAligner());
  const fallbackSeqRef = useRef(0);
  const historySeqRef = useRef(0);
  const waveformSamplesRef = useRef<number[]>(createWaveformBuffer());
  const waveformLastAtRef = useRef<number>(0);
  const ttsConfigRef = useRef(ttsConfig);
  ttsConfigRef.current = ttsConfig;
  const ttsStatusRef = useRef(ttsStatus);
  ttsStatusRef.current = ttsStatus;
  const ttsSchedulerRef = useRef(new VoiceTtsScheduler());
  const echoGateRef = useRef(new VoiceEchoGate(ttsConfig.tailGuardMs));
  const degradeNoticeRef = useRef(new VoiceTtsDegradeNotice());
  const activeTtsUtteranceIdRef = useRef<string | null>(null);
  const launchLlmFallbackRef = useRef<
    | ((
        rawText: string,
        calibratedText: string,
        opts?: { forceFullContext?: boolean; bypassCache?: boolean },
      ) => void)
    | null
  >(null);
  const [partialText, setPartialText] = useState('');
  const [volumeLevel, setVolumeLevel] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [quietHint, setQuietHint] = useState<'none' | 'tooQuiet' | 'lowAfterSpeech'>('none');
  const [swipeUp, setSwipeUp] = useState(false);
  const [timedOutHint, setTimedOutHint] = useState(false);

  const voiceSessionRef = useRef<VoiceSession | null>(null);
  const voicePhaseRef = useRef<VoicePhase>('idle');
  const finishVoiceSessionRef = useRef<(timedOutFromEvent?: boolean) => Promise<void>>(
    async () => undefined,
  );

  useEffect(() => {
    voicePhaseRef.current = voicePhase;
  }, [voicePhase]);

  const refreshAsrStatus = useCallback(async () => {
    try {
      const next = await SherpaAsr.getStatus();
      setAsrStatus(next);
      setAsrMode(next.mode);
      if (next.modelReady) void SherpaAsr.warmUp().catch(() => {});
    } catch {
      // Ignore outside native shell
    }
  }, []);

  const refreshTtsStatus = useCallback(async () => {
    if (!IS_VOICE_APP) return;
    try {
      const next = await AndroidTts.getStatus();
      setTtsStatus(next);
    } catch {
      // Ignore outside native shell
    }
  }, []);

  const notifyTtsDegradedOnce = useCallback(
    (reason: string) => {
      if (!IS_VOICE_APP || !ttsConfigRef.current.enabled) return;
      const notice = degradeNoticeRef.current.consume(reason);
      if (!notice) return;
      message.warning(notice);
      setConvStatus(notice);
    },
    [message],
  );

  const speakAnnouncement = useCallback(
    (announcement: VoiceTtsAnnouncement | null) => {
      if (!IS_VOICE_APP || !announcement) return;
      const cfg = ttsConfigRef.current;
      if (!cfg.enabled) return;
      const status = ttsStatusRef.current;
      if (status.initialized && (!status.available || !status.zhSupported)) {
        notifyTtsDegradedOnce(status.reason);
        return;
      }
      const decision = ttsSchedulerRef.current.schedule(announcement, cfg.enabled, Date.now());
      if (decision.action !== 'speak') return;

      const { utteranceId, flush } = decision;
      const now = Date.now();
      activeTtsUtteranceIdRef.current = utteranceId;
      echoGateRef.current.setTailGuardMs(cfg.tailGuardMs);
      echoGateRef.current.onSpeakStart(utteranceId, now);
      setTtsSpeaking(true);
      setTtsSpeakingText(decision.announcement.text);
      if (convEngineRef.current?.pendingConfirm) {
        const paused = convEngineRef.current.pausePendingTimeout(now);
        if (paused) setPendingAction({ ...paused });
      }

      void AndroidTts.speak({
        text: decision.announcement.text,
        rate: cfg.rate,
        volume: cfg.volume,
        tailGuardMs: cfg.tailGuardMs,
        utteranceId,
        queueMode: flush ? 'flush' : 'add',
      })
        .then((res) => {
          if (!res.spoken) {
            const endNow = Date.now();
            echoGateRef.current.onSpeakEnd(utteranceId, endNow);
            ttsSchedulerRef.current.onSpeakEnd(utteranceId);
            if (activeTtsUtteranceIdRef.current === utteranceId) {
              activeTtsUtteranceIdRef.current = null;
              setTtsSpeaking(false);
              setTtsSpeakingText(null);
              const resumed = convEngineRef.current?.resumePendingTimeout(endNow, 0);
              if (resumed) setPendingAction({ ...resumed });
            }
            if (res.reason) notifyTtsDegradedOnce(res.reason);
          }
        })
        .catch(() => {
          const endNow = Date.now();
          echoGateRef.current.onSpeakEnd(utteranceId, endNow);
          ttsSchedulerRef.current.onSpeakEnd(utteranceId);
          if (activeTtsUtteranceIdRef.current === utteranceId) {
            activeTtsUtteranceIdRef.current = null;
            setTtsSpeaking(false);
            setTtsSpeakingText(null);
            const resumed = convEngineRef.current?.resumePendingTimeout(endNow, 0);
            if (resumed) setPendingAction({ ...resumed });
          }
          notifyTtsDegradedOnce('系统语音插件不可用');
        });
    },
    [notifyTtsDegradedOnce],
  );

  const stopActiveTts = useCallback(() => {
    if (!IS_VOICE_APP) return;
    activeTtsUtteranceIdRef.current = null;
    void AndroidTts.stop().catch(() => undefined);
    echoGateRef.current.reset();
    ttsSchedulerRef.current.reset();
    setTtsSpeaking(false);
    setTtsSpeakingText(null);
  }, []);

  const handleSaveTtsConfig = useCallback(
    (next: VoiceTtsConfig) => {
      setTtsConfig(next);
      ttsConfigRef.current = next;
      echoGateRef.current.setTailGuardMs(next.tailGuardMs);
      degradeNoticeRef.current.reset();
      saveVoiceTtsConfig(next);
      if (!next.enabled) {
        stopActiveTts();
        if (convEngineRef.current?.pendingConfirm?.timerPaused) {
          const resumed = convEngineRef.current.resumePendingTimeout(Date.now(), 0);
          if (resumed) setPendingAction({ ...resumed });
        }
      } else {
        void refreshTtsStatus();
      }
    },
    [refreshTtsStatus, stopActiveTts],
  );

  useEffect(() => {
    void refreshAsrStatus();
    if (IS_VOICE_APP) void refreshTtsStatus();
  }, [refreshAsrStatus, refreshTtsStatus]);

  // Sync TTS native playback lifecycle to JS anti-echo gate, scheduler & confirm timer.
  useEffect(() => {
    if (!IS_VOICE_APP) return;
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [
      AndroidTts.addListener('speakStart', (ev) => {
        const now = Date.now();
        activeTtsUtteranceIdRef.current = ev.utteranceId;
        echoGateRef.current.onSpeakStart(ev.utteranceId, now);
        setTtsSpeaking(true);
        if (convEngineRef.current?.pendingConfirm) {
          const paused = convEngineRef.current.pausePendingTimeout(now);
          if (paused) setPendingAction({ ...paused });
        }
      }),
      AndroidTts.addListener('speakEnd', (ev) => {
        const now = Date.now();
        echoGateRef.current.onSpeakEnd(ev.utteranceId, now);
        ttsSchedulerRef.current.onSpeakEnd(ev.utteranceId);
        if (
          activeTtsUtteranceIdRef.current === null ||
          activeTtsUtteranceIdRef.current === ev.utteranceId
        ) {
          activeTtsUtteranceIdRef.current = null;
          setTtsSpeaking(false);
          setTtsSpeakingText(null);
          const tailMs =
            typeof ev.tailGuardMs === 'number' && Number.isFinite(ev.tailGuardMs)
              ? ev.tailGuardMs
              : ttsConfigRef.current.tailGuardMs;
          const resumed = convEngineRef.current?.resumePendingTimeout(now, tailMs);
          if (resumed) setPendingAction({ ...resumed });
        }
      }),
    ];
    return () => {
      handles.forEach((p) => {
        void p.then((h) => h.remove());
      });
    };
  }, []);

  const recordVoiceAudit = useCallback(
    (
      eventType: VoiceAuditEventType,
      payload: {
        utteranceId: number;
        rawText?: string;
        calibratedText?: string;
        source?: 'voice_rule' | 'voice_llm' | 'voice_system';
        dslText?: string;
        patchCount?: number;
        affectedTeeth?: number[];
        extensionsUsed?: readonly string[];
        riskLevel?: 'low' | 'medium' | 'high';
        riskReasons?: string[];
        confirmOutcome?: 'accepted' | 'rejected' | 'timeout' | 'superseded';
        llmMeta?: { model: string; latencyMs: number; repairAttempted: boolean; errorCode?: string };
        diagnostics?: Array<{ code: string; severity: 'error' | 'warning' | 'info'; message: string }>;
      },
    ) => {
      if (!IS_VOICE_APP) return;
      void auditStoreRef.current.append(
        {
          timestamp: Date.now(),
          sessionId: convEngineRef.current?.sessionId ?? 'voice-session',
          utteranceId: payload.utteranceId,
          chartSessionKey: chartSessionKeyRef.current,
          eventType,
          asrMode: asrModeRef.current,
          rawText: payload.rawText,
          calibratedText: payload.calibratedText,
          source: payload.source ?? 'voice_rule',
          dslVersion: 2,
          dslText: payload.dslText ?? '',
          patchCount: payload.patchCount ?? 0,
          affectedTeeth: payload.affectedTeeth ?? [],
          extensionsUsed: [...(payload.extensionsUsed ?? [])],
          riskLevel: payload.riskLevel ?? 'low',
          riskReasons: payload.riskReasons ?? [],
          confirmOutcome: payload.confirmOutcome,
          llmMeta: payload.llmMeta,
          diagnostics: payload.diagnostics?.map((d) => ({
            code: d.code as never,
            severity: d.severity,
            message: d.message,
          })),
        },
        { saveTranscript: m3ConfigRef.current.auditSaveTranscript },
      );
    },
    [],
  );

  const handleSaveM3Config = useCallback((next: VoiceM3Config) => {
    setM3Config(next);
    m3ConfigRef.current = next;
    saveVoiceM3Config(next);
    convEngineRef.current?.setConfirmTimeoutMs(next.confirmTimeoutMs);
  }, []);

  // M3 auto-saver (IS_VOICE_APP only; standard keeps synchronous saveStoredChart).
  useEffect(() => {
    if (!IS_VOICE_APP) return;
    const saver = new ChartAutoSaver({
      onStatusChange: (st) => setSaveStatus(st),
      onConflict: () => {
        modal.confirm({
          title: '检测到本地数据版本冲突',
          content: '其他实例已更新检查表数据，已拦截自动覆盖。',
          okText: '保留当前并覆盖',
          cancelText: '重新加载最新',
          onOk: () => {
            saver.forceResolveConflict(chartDataRef.current);
          },
          onCancel: () => {
            saver.syncExternalRevision();
            const fresh = loadStoredChart();
            setChartData(fresh);
            convEngineRef.current?.replaceChart(fresh);
          },
        });
      },
      onSaveErrorExhausted: (msg) => {
        message.error(msg);
        speakAnnouncement(buildVoiceTtsSystemAlert('save_failed', msg));
      },
    });
    saver.setChartSessionKey(chartSessionKeyRef.current);
    autoSaverRef.current = saver;
    setSaveStatus(saver.getStatus());

    const onPageHide = () => {
      saver.flush();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      saver.flush();
      saver.dispose();
      autoSaverRef.current = null;
    };
  }, [message, modal, speakAnnouncement]);

  // Persist committed chart changes (standard: sync save; voice: debounced ChartAutoSaver).
  useEffect(() => {
    if (!IS_VOICE_APP) {
      saveStoredChart(chartData);
      return;
    }
    if (!didMountChartSaveRef.current) {
      didMountChartSaveRef.current = true;
      return;
    }
    if (editLockStateRef.current.canEdit) {
      autoSaverRef.current?.schedule(chartData);
    }
  }, [chartData]);

  // Pending confirmation countdown & automatic timeout expiry (respects TTS pause).
  useEffect(() => {
    if (!IS_VOICE_APP || !pendingAction) {
      setPendingRemainingSec(0);
      return;
    }
    const tick = () => {
      const engine = convEngineRef.current;
      const now = Date.now();
      const timeoutEv = engine?.checkPendingTimeout(now);
      if (timeoutEv) {
        setPendingAction(null);
        setPendingRemainingSec(0);
        setConvStatus('待确认已超时取消');
        recordVoiceAudit('confirm_timeout', {
          utteranceId: timeoutEv.utteranceId,
          rawText: pendingAction.rawText,
          calibratedText: pendingAction.calibratedText,
          source: pendingAction.source,
          dslText: pendingAction.candidateDsl,
          confirmOutcome: 'timeout',
        });
        return;
      }
      if (engine?.pendingConfirm) {
        if (engine.pendingConfirm.timerPaused !== pendingAction.timerPaused) {
          setPendingAction({ ...engine.pendingConfirm });
        }
        setPendingRemainingSec(engine.getPendingRemainingMs(now) / 1000);
      } else {
        setPendingRemainingSec(Math.max(0, (pendingAction.expiresAt - now) / 1000));
      }
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [pendingAction, recordVoiceAudit]);

  const standbyStatus = useCallback(
    () =>
      asrStatus.wakeWatchAvailable
        ? '待机 · 喊「小周小周」或点按钮开始录入'
        : '本地模型未下载，唤醒词不可用，点按钮开始录入',
    [asrStatus.wakeWatchAvailable],
  );

  const resetWaveform = useCallback(() => {
    waveformSamplesRef.current.fill(0);
    waveformLastAtRef.current = 0;
  }, []);

  const clearPreview = useCallback(() => {
    setPreviewChart(null);
    setPreviewCursor(null);
    setPreviewLastWrite(null);
  }, []);

  // M3 edit-lock adapter (P9A: local read-only lock + lock-loss hard stop).
  useEffect(() => {
    if (!IS_VOICE_APP) return;
    const adapter = new LocalChartLockAdapter({ watchStorageKey: CHART_META_KEY });
    lockAdapterRef.current = adapter;
    setEditLockState(adapter.getState());
    const unsub = adapter.subscribe((st) => {
      setEditLockState(st);
      if (!st.canEdit) {
        llmCtrlRef.current.abort();
        setLlmBusy(false);
        setPendingAction(null);
        const lockEv = convEngineRef.current?.setReadOnly(true, st.reasonText);
        if (lockEv?.connectionAction === 'disconnect') {
          alignerRef.current.reset();
          resetWaveform();
          clearPreview();
          setConvState('standby');
          setPauseReason(undefined);
          setVoiceCursor(null);
          void SherpaAsr.pauseDictation().catch(() => undefined);
        }
      } else {
        convEngineRef.current?.setReadOnly(false);
      }
    });
    const unsubLost = adapter.onLockLost((st) => {
      autoSaverRef.current?.pause();
      llmCtrlRef.current.abort();
      setLlmBusy(false);
      setPendingAction(null);
      clearPreview();
      void SherpaAsr.pauseDictation().catch(() => undefined);
      speakAnnouncement(buildVoiceTtsSystemAlert('lock_lost', st.reasonText));
      const hasUnsaved = autoSaverRef.current?.hasPendingChanges() ?? false;
      modal.warning({
        title: '编辑锁已失效',
        content: hasUnsaved
          ? `${st.reasonText ?? '锁已丢失'}，已停止麦克风并暂停自动保存（当前存在未保存变更，请勿直接关闭页面）。`
          : `${st.reasonText ?? '锁已丢失'}，已停止麦克风并切为只读观察态。`,
      });
    });
    return () => {
      unsub();
      unsubLost();
      adapter.dispose();
      lockAdapterRef.current = null;
    };
  }, [clearPreview, modal, resetWaveform, speakAnnouncement]);

  /** Back to standby: cloud disconnects, local wake watch continues. */
  const toStandby = useCallback(async () => {
    const prevState = convStateRef.current;
    if (IS_VOICE_APP) {
      llmCtrlRef.current.abort();
      setLlmBusy(false);
      setPendingAction(null);
      setMediumRiskWarnings([]);
      autoSaverRef.current?.flush();
      void auditStoreRef.current.prune();
    }
    convEngineRef.current?.standby();
    alignerRef.current.reset();
    resetWaveform();
    clearPreview();
    setConvState('standby');
    setPauseReason(undefined);
    setVoiceCursor(null);
    setSessionElapsedSec(0);
    setRawTranscript('');
    setCalibratedTranscript('');
    setIsPartialTranscript(false);
    setLastCommitSummary(null);
    setRecentCommits([]);
    setCanUndoVoice(false);
    setConvStatus(standbyStatus());
    await SherpaAsr.pauseDictation().catch(() => undefined);
    if (IS_VOICE_APP && prevState !== 'off' && prevState !== 'standby') {
      speakAnnouncement({
        text: '已结束录入',
        priority: 'high',
        category: 'state',
        interrupt: true,
        coalesceKey: 'state',
      });
    }
  }, [clearPreview, resetWaveform, standbyStatus, speakAnnouncement]);

  useEffect(() => {
    convOnRef.current = convOn;
    convStateRef.current = convState;
  }, [convOn, convState]);

  // Session elapsed timer (only increments while actively dictating).
  useEffect(() => {
    if (!IS_VOICE_APP || convState !== 'active') return;
    const timer = window.setInterval(() => {
      setSessionElapsedSec((sec) => sec + 1);
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [convState]);

  // Auto-pause fallback timer: native audio thread is the primary 30s
  // idle timer (per-chunk RMS) and emits autoPaused; this host tick covers
  // a missed native event. Activity is fed to the engine from volumeLevel
  // RMS (>= VOICE_ACTIVITY_RMS_THRESHOLD) and recognized text. Whichever
  // fires first wins — the other is a no-op once paused. Standby/paused
  // never tick, so auto-pause cannot re-trigger.
  useEffect(() => {
    if (convState !== 'active') return;
    const timer = window.setInterval(() => {
      const engine = convEngineRef.current;
      if (!engine || convStateRef.current !== 'active') return;
      const event = engine.checkAutoPause();
      if (!event) return;
      alignerRef.current.reset();
      resetWaveform();
      clearPreview();
      setConvState('paused');
      setPauseReason('auto');
      setConvStatus(AUTO_PAUSED_STATUS);
      void SherpaAsr.pauseDictation()
        .then((res) => {
          if (!res.wakeWatchAvailable && convStateRef.current === 'paused') {
            setConvStatus(AUTO_PAUSED_NO_MODEL_STATUS);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          speakAnnouncement(buildVoiceTtsAnnouncement({ event, prevState: 'ACTIVE' }));
        });
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [clearPreview, convState, resetWaveform, speakAnnouncement]);

  // Pause & disconnect cloud when the app goes to background so quota is
  // never burned silently while the user is away.
  useEffect(() => {
    if (!IS_VOICE_APP) return;
    const onVisibilityChange = () => {
      if (!document.hidden || convStateRef.current !== 'active') return;
      void AndroidTts.stop().catch(() => undefined);
      activeTtsUtteranceIdRef.current = null;
      llmCtrlRef.current.abort();
      setLlmBusy(false);
      autoSaverRef.current?.flush();
      echoGateRef.current.reset();
      ttsSchedulerRef.current.reset();
      setTtsSpeaking(false);
      setTtsSpeakingText(null);
      if (convEngineRef.current?.pendingConfirm?.timerPaused) {
        const resumed = convEngineRef.current.resumePendingTimeout(Date.now(), 0);
        if (resumed) setPendingAction({ ...resumed });
      }
      convEngineRef.current?.autoPause();
      alignerRef.current.reset();
      resetWaveform();
      clearPreview();
      setConvState('paused');
      setPauseReason('bg');
      setConvStatus(BACKGROUND_PAUSED_STATUS);
      void SherpaAsr.pauseDictation()
        .then((res) => {
          if (!res.wakeWatchAvailable && convStateRef.current === 'paused') {
            setConvStatus(BACKGROUND_PAUSED_NO_MODEL_STATUS);
          }
        })
        .catch(() => undefined);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [clearPreview, resetWaveform]);

  // Standby wake watch on entry (voice package only): local model hears
  // 小周小周, cloud stays disconnected until then. Never prompts for the
  // mic just to standby-watch; without permission/model the button is the
  // only entry and the status line says so.
  useEffect(() => {
    if (!IS_VOICE_APP || convStateRef.current !== 'off') return;
    if (!asrStatus.nativeSupported) return;
    if (!asrStatus.wakeWatchAvailable || !asrStatus.hasMicPermission) {
      setConvStatus(standbyStatus());
      return;
    }
    let cancelled = false;
    void (async () => {
      const res = await SherpaAsr.startWakeListening().catch(() => null);
      if (cancelled || !res?.started || convStateRef.current !== 'off') return;
      if (!convEngineRef.current) {
        convEngineRef.current = new VoiceSessionEngine(chartDataRef.current);
      }
      setConvState('standby');
      setConvStatus('待机 · 喊「小周小周」或点按钮开始录入');
    })();
    return () => {
      cancelled = true;
    };
  }, [
    asrStatus.nativeSupported,
    asrStatus.wakeWatchAvailable,
    asrStatus.hasMicPermission,
    standbyStatus,
  ]);

  // Smooth elapsed timer and quiet/silence hint while holding to talk.
  useEffect(() => {
    if (voicePhase !== 'holding') return;
    const timer = window.setInterval(() => {
      const session = voiceSessionRef.current;
      if (!session) return;
      const now = Date.now();
      const nextElapsed = Math.min(MAX_RECORDING_MS, now - session.startedAt);
      setElapsedMs(nextElapsed);
      if (!session.recording || nextElapsed >= WARN_TIMEOUT_MS) {
        setQuietHint('none');
      } else if (!session.hasHeardSpeech && nextElapsed >= QUIET_HINT_DELAY_MS) {
        setQuietHint('tooQuiet');
      } else if (session.hasHeardSpeech && now - session.lastLoudAt >= 3_000) {
        setQuietHint('lowAfterSpeech');
      } else {
        setQuietHint('none');
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [voicePhase]);

  const handleSaveConfig = useCallback((next: LlmConfig) => {
    setLlmConfig(next);
    saveLlmConfig(next);
  }, []);

  const handleToothChange = useCallback(
    (fdi: number, field: keyof ToothData, value: ToothFieldValue) => {
      const engine = convEngineRef.current;
      engine?.patchTooth(fdi, field, value);
      if (
        IS_VOICE_APP &&
        engine &&
        (convStateRef.current === 'active' || convStateRef.current === 'paused')
      ) {
        setVoiceCursor({ ...engine.cursor });
      }
      const key = String(fdi);
      setChartData((prev) => ({
        ...prev,
        [key]: {
          ...prev[key],
          [field]: value,
        },
      }));
    },
    [],
  );

  const handleManualCursorChange = useCallback(
    (target: CursorTarget) => {
      if (!IS_VOICE_APP) return;
      const state = convStateRef.current;
      const engine = convEngineRef.current;
      if (!engine || (state !== 'active' && state !== 'paused')) return;
      const patch = boardCursorToVoiceCursorPatch(target);
      if (!patch) return;
      const next = engine.setCursor(patch);
      alignerRef.current.reset();
      clearPreview();
      setVoiceCursor(next);
    },
    [clearPreview],
  );

  const handleApplyAiChart = useCallback(
    (nextChart: ChartData, summaryText: string) => {
      if (IS_VOICE_APP && !editLockStateRef.current.canEdit) {
        message.warning('当前检查表已锁定只读，无法填入');
        return;
      }
      setUndoSnapshot(chartData);
      setChartData(nextChart);
      convEngineRef.current?.replaceChart(nextChart);
      alignerRef.current.reset();
      clearPreview();
      setPendingAction(null);
      setCanUndoVoice(false);
      setLastCommitSummary(null);
      message.success(`已填入：${summaryText}`);
    },
    [chartData, clearPreview, message],
  );

  const handleUndo = () => {
    if (IS_VOICE_APP && !editLockStateRef.current.canEdit) {
      message.warning('当前检查表已锁定只读，无法撤回');
      return;
    }
    if (!undoSnapshot) return;
    convEngineRef.current?.replaceChart(undoSnapshot);
    alignerRef.current.reset();
    clearPreview();
    setChartData(undoSnapshot);
    if (
      IS_VOICE_APP &&
      convEngineRef.current &&
      (convStateRef.current === 'active' || convStateRef.current === 'paused')
    ) {
      setVoiceCursor({ ...convEngineRef.current.cursor });
      setCanUndoVoice(convEngineRef.current.canUndo);
      setLastCommitSummary(null);
    }
    setUndoSnapshot(null);
    message.info('已撤回上一次操作');
  };

  const handleNewChart = () => {
    if (IS_VOICE_APP && !editLockStateRef.current.canEdit) {
      message.warning('当前检查表已锁定只读，无法新建');
      speakAnnouncement(buildVoiceTtsSystemAlert('readonly_locked'));
      return;
    }
    modal.confirm({
      title: '新建检查表？',
      content: '当前检查表所有数据将被清空，可通过撤回恢复。',
      okText: '新建',
      okType: 'danger',
      cancelText: '取消',
      onOk: () => {
        const fresh = createDefaultChartData();
        setUndoSnapshot(chartData);
        setChartData(fresh);
        if (IS_VOICE_APP) {
          chartSessionKeyRef.current = generateChartSessionKey();
          autoSaverRef.current?.setChartSessionKey(chartSessionKeyRef.current);
          llmCtrlRef.current.resetSession();
          setPendingAction(null);
          setMediumRiskWarnings([]);
        }
        convEngineRef.current?.replaceChart(fresh);
        alignerRef.current.reset();
        clearPreview();
        if (convStateRef.current === 'active' || convStateRef.current === 'paused') {
          setVoiceCursor(convEngineRef.current ? { ...convEngineRef.current.cursor } : null);
          setCanUndoVoice(false);
          setLastCommitSummary(null);
          setRecentCommits([]);
        }
        clearPreviousRound();
        message.success('已新建空白检查表');
      },
    });
  };

  const openAiPanel = useCallback((text: string) => {
    setAiInitialText(text);
    setAiInitialTextKey((key) => key + 1);
    setAiOpen(true);
  }, []);

  /** Enter dictation (button press or wake word — equivalent entries).
   *  From standby a fresh engine starts on the current chart; from pause
   *  the engine/cursor are kept. Native reconnects cloud ASR. */
  const enterDictation = useCallback(async () => {
    if (IS_VOICE_APP && !editLockStateRef.current.canEdit) {
      message.warning(editLockStateRef.current.reasonText || '当前检查表已锁定只读，无法语音录入');
      speakAnnouncement(buildVoiceTtsSystemAlert('readonly_locked'));
      recordVoiceAudit('readonly_blocked', {
        utteranceId: 0,
        source: 'voice_system',
        riskReasons: [editLockStateRef.current.reasonText || 'readonly'],
      });
      return;
    }
    if (!asrStatus.nativeSupported) {
      message.warning('语音对话仅支持 Android APK');
      return;
    }
    if (!asrStatus.cloudKeySet && !asrStatus.modelReady) {
      message.warning('请先在设置中填写百炼 API Key（或下载离线语音模型）');
      setSettingsOpen(true);
      return;
    }
    if (!asrStatus.cloudKeySet) {
      message.info('未填百炼 API Key，本次使用本地离线识别');
    }
    const isResuming = convStateRef.current === 'paused' && Boolean(convEngineRef.current);
    if (!isResuming) {
      convEngineRef.current = new VoiceSessionEngine(chartDataRef.current);
      if (IS_VOICE_APP) {
        convEngineRef.current.setConfirmTimeoutMs(m3ConfigRef.current.confirmTimeoutMs);
      }
      fallbackSeqRef.current = 0;
      setSessionElapsedSec(0);
      setRawTranscript('');
      setCalibratedTranscript('');
      setIsPartialTranscript(false);
      setLastCommitSummary(null);
      setRecentCommits([]);
      setCanUndoVoice(false);
    }
    const prevEngineState = isResuming ? 'PAUSED' : 'STANDBY';
    alignerRef.current.reset();
    clearPreview();
    resetWaveform();
    convEngineRef.current!.activate();
    setConvState('active');
    setPauseReason(undefined);
    setVoiceCursor({ ...convEngineRef.current!.cursor });
    setConvStatus('录入中 · 直接报数，说「暂停」可暂停（暂停即断开云端，30秒无录入自动暂停）');
    try {
      await SherpaAsr.resumeDictation();
      if (IS_VOICE_APP) {
        const cursor = convEngineRef.current!.cursor;
        speakAnnouncement(
          buildVoiceTtsAnnouncement({
            event: {
              schemaVersion: 1,
              sessionId: convEngineRef.current!.sessionId,
              utteranceId: 0,
              revision: 1,
              commitState: 'COMMITTED',
              kind: 'STATE',
              intents: [{ type: prevEngineState === 'PAUSED' ? 'RESUME' : 'WAKE' }],
              state: 'ACTIVE',
              connectionAction: 'connect',
              cursor,
            },
            prevState: prevEngineState,
            toothStyle: ttsConfigRef.current.toothStyle,
          }),
        );
      }
    } catch (err) {
      setConvState('standby');
      setPauseReason(undefined);
      setVoiceCursor(null);
      setConvStatus(standbyStatus());
      message.error(err instanceof Error ? err.message : '启动语音对话失败');
    }
  }, [
    asrStatus.cloudKeySet,
    asrStatus.modelReady,
    asrStatus.nativeSupported,
    clearPreview,
    message,
    resetWaveform,
    standbyStatus,
    speakAnnouncement,
    recordVoiceAudit,
  ]);

  const handlePauseVoice = useCallback(async () => {
    const engine = convEngineRef.current;
    if (!engine || convStateRef.current !== 'active') return;
    if (IS_VOICE_APP) {
      llmCtrlRef.current.abort();
      setLlmBusy(false);
      autoSaverRef.current?.flush();
    }
    const prevState = engine.state;
    const event = engine.pause('manual');
    if (!event) return;
    alignerRef.current.reset();
    resetWaveform();
    clearPreview();
    setConvState('paused');
    setPauseReason('manual');
    setVoiceCursor({ ...event.cursor });
    setConvStatus('已暂停（云端已断开，说「小周继续」或「小周小周」恢复）');
    await SherpaAsr.pauseDictation()
      .then((res) => {
        if (!res.wakeWatchAvailable && convStateRef.current === 'paused') {
          setConvStatus(MANUAL_PAUSED_NO_MODEL_STATUS);
        }
      })
      .catch(() => undefined);
    speakAnnouncement(
      buildVoiceTtsAnnouncement({
        event,
        prevState,
        toothStyle: ttsConfigRef.current.toothStyle,
      }),
    );
  }, [clearPreview, resetWaveform, speakAnnouncement]);

  const handleUndoVoice = useCallback(() => {
    const engine = convEngineRef.current;
    if (!engine) return;
    const prevCanUndo = engine.canUndo;
    const event = engine.undo();
    if (!event) {
      speakAnnouncement({
        text: '没有可撤销的操作',
        priority: 'high',
        category: 'undo_redo',
        interrupt: true,
        coalesceKey: 'undo_redo',
      });
      return;
    }
    alignerRef.current.reset();
    clearPreview();
    const cloned = cloneChartSnapshot(engine.chart);
    setChartData(cloned);
    setVoiceCursor({ ...event.cursor });
    setCanUndoVoice(engine.canUndo);
    setLastCommitSummary(formatLastCommitSummary(engine.lastCommittedWrites, cloned));
    setIsPartialTranscript(false);
    setConvStatus(`已撤销 · 当前 ${event.cursor.fdi} ${event.cursor.metric}`);
    recordVoiceAudit('undo', { utteranceId: event.utteranceId, source: 'voice_rule' });
    speakAnnouncement(
      buildVoiceTtsAnnouncement({
        event,
        historyApplied: prevCanUndo,
        toothStyle: ttsConfigRef.current.toothStyle,
      }),
    );
  }, [clearPreview, recordVoiceAudit, speakAnnouncement]);

  const toggleConversation = async () => {
    if (convStateRef.current === 'active') {
      // Button while dictating = end session back to standby wake watch
      // (cloud disconnects; 小周小周 or the button re-enters).
      await toStandby();
      return;
    }
    await enterDictation();
  };

  const canRecordNative =
    asrStatus.nativeSupported && (asrStatus.cloudKeySet || asrStatus.modelReady);

  const finishVoiceSession = useCallback(
    async (timedOutFromEvent = false) => {
      const session = voiceSessionRef.current;
      if (!session || voicePhaseRef.current !== 'holding') return;
      voiceSessionRef.current = null;
      const heldMs = Date.now() - session.startedAt;
      const openPanel = session.swipeUp;
      setSwipeUp(false);
      setVolumeLevel(0);
      setPartialText('');

      if (!timedOutFromEvent && heldMs < SHORT_PRESS_MS) {
        setVoicePhase('idle');
        setElapsedMs(0);
        setQuietHint('none');
        setTimedOutHint(false);
        if (session.recording) void SherpaAsr.stopListening().catch(() => undefined);
        message.info('长按语音录入：松手自动填入，上滑松手打开录入面板');
        return;
      }

      if (!session.recording) {
        setVoicePhase('idle');
        setElapsedMs(0);
        setQuietHint('none');
        setTimedOutHint(false);
        if (asrStatus.nativeSupported && !asrStatus.cloudKeySet && !asrStatus.modelReady) {
          message.warning(
            '尚未填写百炼 API Key 或下载离线语音模型，请在首页设置中配置，或在面板内用键盘/输入法语音输入',
          );
          if (IS_VOICE_APP) {
            setSettingsOpen(true);
            return;
          }
        }
        openAiPanel('');
        return;
      }

      setQuietHint('none');
      setTimedOutHint(timedOutFromEvent);
      setVoicePhase('stopping');
      let stoppedText = '';
      let timedOut = timedOutFromEvent;
      try {
        const result = await SherpaAsr.stopListening();
        stoppedText = result.text.trim();
        timedOut = timedOut || Boolean(result.timedOut);
      } catch (err) {
        message.error(err instanceof Error ? err.message : '停止语音识别失败');
      }
      if (timedOut) {
        message.info('已达 60 秒录音上限，已自动结束录音');
      }
      const rawTranscript = stoppedText || session.segments.join('，');
      const transcript = normalizeVoiceText(rawTranscript.trim());
      setElapsedMs(0);
      setTimedOutHint(false);
      void refreshAsrStatus();

      // Swipe up (or nothing recognised): hand the normalized transcript to the panel.
      if (openPanel || !transcript) {
        setVoicePhase('idle');
        openAiPanel(transcript);
        return;
      }

      // Direct release: normalize -> LLM -> fill chart in one pass.
      setVoicePhase('generating');
      try {
        const { result, summaryText, pdDefaultStripped } = await generateAndApplyEntry({
          inputText: transcript,
          config: llmConfig,
          currentChart: chartData,
          autoFillUnmentionedTeeth: llmConfig.autoFillUnmentionedTeeth,
          autoFillMentionedSites: llmConfig.autoFillMentionedSites,
          extensions: loadedExts.extensions,
        });
        setVoicePhase('idle');
        handleApplyAiChart(result.chartData, summaryText);
        if (pdDefaultStripped) {
          message.info('增量录入：未明确提及余牙，已忽略余牙默认规则');
        }
        if (result.warnings.length > 0) {
          message.warning(result.warnings.join('；'));
        }
      } catch (err) {
        setVoicePhase('idle');
        message.error(err instanceof Error ? err.message : 'LLM 生成失败，已打开面板可手动重试');
        openAiPanel(transcript);
      }
    },
    [
      asrStatus.cloudKeySet,
      asrStatus.modelReady,
      asrStatus.nativeSupported,
      chartData,
      handleApplyAiChart,
      llmConfig,
      loadedExts.extensions,
      message,
      openAiPanel,
      refreshAsrStatus,
    ],
  );

  useEffect(() => {
    finishVoiceSessionRef.current = finishVoiceSession;
  }, [finishVoiceSession]);

  // ASR events for both hold-to-talk and continuous voice-conversation modes.
  useEffect(() => {
    const applyProtocolEventToUi = (
      event: VoiceProtocolEvent,
      rawText: string,
      calibratedText: string,
      opts?: { prevCursor?: VoiceCursor; prevState?: 'STANDBY' | 'ACTIVE' | 'PAUSED'; prevLastWrite?: VoiceDslSiteWrite | { fdi: number; side: 'buccal' | 'lingual'; siteIndex: number; metric: VoiceCursor['metric'] }; prevCanUndo?: boolean; prevCanRedo?: boolean; llmMeta?: { model: string; latencyMs: number; repairAttempted: boolean } },
    ) => {
      const engine = convEngineRef.current;
      if (!engine) return;
      const clonedChart = cloneChartSnapshot(engine.chart);
      setChartData(clonedChart);
      const cursor = event.cursor;
      if (event.state === 'STANDBY') {
        setVoiceCursor(null);
        setPauseReason(undefined);
        alignerRef.current.reset();
        resetWaveform();
        setSessionElapsedSec(0);
        setLastCommitSummary(null);
        setRecentCommits([]);
        setCanUndoVoice(false);
        setPendingAction(null);
        setMediumRiskWarnings([]);
        if (IS_VOICE_APP) {
          autoSaverRef.current?.flush();
          void auditStoreRef.current.prune();
        }
      } else {
        setVoiceCursor({ ...cursor });
        setCanUndoVoice(engine.canUndo);
        if (event.state === 'PAUSED') {
          setPauseReason(event.pauseReason === 'auto' ? 'auto' : 'manual');
          alignerRef.current.reset();
          resetWaveform();
          if (IS_VOICE_APP) autoSaverRef.current?.flush();
        } else {
          setPauseReason(undefined);
        }
      }
      const nextPending = event.pendingAction ?? engine.pendingConfirm ?? null;
      if (nextPending && IS_VOICE_APP && echoGateRef.current.isSpeaking(Date.now())) {
        const paused = engine.pausePendingTimeout(Date.now());
        setPendingAction(paused ? { ...paused } : nextPending);
      } else {
        setPendingAction(nextPending);
      }
      if (event.riskLevel === 'medium' && event.riskFindings?.length) {
        setMediumRiskWarnings(event.riskFindings.map((f) => f.message));
      } else if (event.commitState === 'COMMITTED' && event.dslText) {
        setMediumRiskWarnings([]);
      }
      setRawTranscript(rawText);
      setCalibratedTranscript(calibratedText);
      setIsPartialTranscript(false);
      const commitSummary = formatLastCommitSummary(engine.lastCommittedWrites, clonedChart);
      if (event.commitState === 'COMMITTED' && event.dslText) {
        setLastCommitSummary(commitSummary);
        const itemSummary = commitSummary
          ? `${commitSummary.label} ${commitSummary.valuesText}`
          : `${cursor.fdi} ${cursor.metric}`;
        const itemStatus =
          event.source === 'voice_llm'
            ? ('llm' as const)
            : event.riskLevel === 'medium'
              ? ('warning' as const)
              : ('committed' as const);
        historySeqRef.current += 1;
        setRecentCommits((prev) =>
          [{ id: historySeqRef.current, summary: itemSummary, text: calibratedText, status: itemStatus }, ...prev].slice(0, 2),
        );
      } else if (event.commitState === 'ROLLED_BACK' && event.dslDiagnostics?.length) {
        historySeqRef.current += 1;
        setRecentCommits((prev) =>
          [{ id: historySeqRef.current, summary: `${cursor.fdi} ${cursor.metric}`, text: calibratedText, status: 'rejected' as const }, ...prev].slice(0, 2),
        );
      } else if (event.kind === 'ROLLBACK') {
        setLastCommitSummary(commitSummary);
      }
      if (IS_VOICE_APP) {
        const affected = event.dslPatches ? [...new Set(event.dslPatches.map((p) => p.fdi))] : [];
        const riskReasons = event.riskFindings?.map((f) => f.message) ?? [];
        if (event.readOnlyBlocked) {
          recordVoiceAudit('readonly_blocked', { utteranceId: event.utteranceId, rawText, calibratedText, source: 'voice_system' });
        } else if (event.confirmOutcome === 'accepted' && event.commitState === 'COMMITTED') {
          recordVoiceAudit('confirm_accept', {
            utteranceId: event.utteranceId, rawText, calibratedText, source: event.source,
            dslText: event.dslText, patchCount: event.dslPatches?.length ?? 0, affectedTeeth: affected,
            extensionsUsed: event.extensionsUsed, riskLevel: event.riskLevel, riskReasons, confirmOutcome: 'accepted',
          });
        } else if (event.confirmOutcome === 'rejected') {
          recordVoiceAudit('confirm_reject', { utteranceId: event.utteranceId, rawText, calibratedText, source: event.source, confirmOutcome: 'rejected' });
        } else if (event.commitState === 'NEEDS_CONFIRM' && event.pendingAction) {
          recordVoiceAudit(
            event.pendingAction.kind === 'high_risk' ? 'confirm_prompt' : 'low_conf_suspend',
            {
              utteranceId: event.utteranceId, rawText, calibratedText, source: event.source,
              dslText: event.pendingAction.candidateDsl, affectedTeeth: event.pendingAction.affectedTeeth,
              extensionsUsed: event.extensionsUsed, riskLevel: event.riskLevel ?? 'low',
              riskReasons: riskReasons.length ? riskReasons : [event.pendingAction.reasonText],
            },
          );
        } else if (event.commitState === 'ROLLED_BACK' && event.dslDiagnostics?.length) {
          recordVoiceAudit('rejected', {
            utteranceId: event.utteranceId, rawText, calibratedText, source: event.source,
            dslText: event.dslText, diagnostics: event.dslDiagnostics, extensionsUsed: event.extensionsUsed,
          });
        } else if (event.kind === 'ROLLBACK') {
          const isUndo = event.intents.some((i) => i.type === 'UNDO');
          recordVoiceAudit(isUndo ? 'undo' : 'redo', { utteranceId: event.utteranceId, rawText, calibratedText, source: 'voice_rule' });
        } else if (event.commitState === 'COMMITTED' && event.dslText) {
          recordVoiceAudit(
            event.source === 'voice_llm' ? 'llm_apply' : event.riskLevel === 'medium' ? 'medium_risk_warn' : 'rule_apply',
            {
              utteranceId: event.utteranceId, rawText, calibratedText, source: event.source,
              dslText: event.dslText, patchCount: event.dslPatches?.length ?? 0, affectedTeeth: affected,
              extensionsUsed: event.extensionsUsed, riskLevel: event.riskLevel, riskReasons,
              llmMeta: opts?.llmMeta,
            },
          );
        }
      }
      const stateLabel = {
        ACTIVE: '录入中',
        PAUSED:
          event.pauseReason === 'auto'
            ? AUTO_PAUSED_STATUS
            : '已暂停（云端已断开，说「小周继续」或「小周小周」恢复）',
        STANDBY: '待机 · 喊「小周小周」或点按钮开始录入',
      }[event.state];
      setConvState(
        event.state === 'ACTIVE' ? 'active' : event.state === 'PAUSED' ? 'paused' : 'standby',
      );
      const cursorSummary = `${cursor.fdi} ${cursor.metric} ${cursor.side === 'buccal' ? '颊侧' : '舌腭侧'}`;
      setConvStatus(
        event.pendingAction
          ? event.pendingAction.reasonText
          : event.answer ??
            (event.state === 'ACTIVE'
              ? (calibratedText ? `${cursorSummary} · ${calibratedText}` : `${stateLabel} · ${cursorSummary}`)
              : stateLabel),
      );
      const announcement = buildVoiceTtsAnnouncement({
        event,
        prevCursor: opts?.prevCursor,
        prevState: opts?.prevState,
        correctedTarget: opts?.prevLastWrite,
        historyApplied: event.intents.some((i) => i.type === 'UNDO')
          ? opts?.prevCanUndo
          : opts?.prevCanRedo,
        toothStyle: ttsConfigRef.current.toothStyle,
      });
      if (event.connectionAction === 'disconnect') {
        void SherpaAsr.pauseDictation()
          .then((res) => {
            if (!res.wakeWatchAvailable) {
              setConvStatus(
                event.pauseReason === 'auto'
                  ? AUTO_PAUSED_NO_MODEL_STATUS
                  : MANUAL_PAUSED_NO_MODEL_STATUS,
              );
            }
          })
          .catch(() => undefined)
          .finally(() => {
            speakAnnouncement(announcement);
          });
      } else {
        speakAnnouncement(announcement);
      }
    };

    const launchVoiceLlmFallback = (
      rawText: string,
      calibratedText: string,
      opts?: { forceFullContext?: boolean; bypassCache?: boolean },
    ) => {
      const engine = convEngineRef.current;
      if (!IS_VOICE_APP || !engine || !editLockStateRef.current.canEdit) return;
      const baseRevision = engine.chartRevision;
      const baseCursor = { ...engine.cursor };
      const baseChart = cloneChartSnapshot(engine.chart);
      const activeExtensions = loadedExtsRef.current.extensions;
      setLlmBusy(true);
      void llmCtrlRef.current
        .run(
          {
            rawText,
            calibratedText,
            cursor: baseCursor,
            currentChart: baseChart,
            llmConfig: llmConfigRef.current,
            m3Config: m3ConfigRef.current,
            extensions: activeExtensions,
            previousRound: getPreviousRound(),
            dailyUsedCount: loadLlmDailyUsage(),
            forceFullContext: opts?.forceFullContext,
            bypassCache: opts?.bypassCache,
          },
          (callsMade) => incrementLlmDailyUsage(callsMade),
        )
        .then(({ stale, outcome }) => {
          setLlmBusy(false);
          if (stale || convStateRef.current !== 'active' || !editLockStateRef.current.canEdit) return;
          const liveEngine = convEngineRef.current;
          if (!liveEngine) return;
          if (outcome.status === 'aborted') return;
          if (outcome.status !== 'ok') {
            const created = liveEngine.setPendingAction(
              {
                kind: 'low_confidence',
                reasonCode: outcome.status === 'failed' ? outcome.errorCode : outcome.status.toUpperCase(),
                reasonText: outcome.message,
                rawText,
                calibratedText,
                candidateDsl: outcome.status === 'failed' ? outcome.dslText : undefined,
                canConfirm: false,
                source: 'voice_llm',
                timeoutMs: m3ConfigRef.current.confirmTimeoutMs,
              },
              Date.now(),
            );
            const pending = echoGateRef.current.isSpeaking(Date.now())
              ? (liveEngine.pausePendingTimeout(Date.now()) ?? created)
              : created;
            setPendingAction({ ...pending });
            setConvStatus(outcome.message);
            recordVoiceAudit('llm_fallback_failed', {
              utteranceId: 0,
              rawText,
              calibratedText,
              source: 'voice_llm',
              dslText: outcome.status === 'failed' ? outcome.dslText : undefined,
              riskReasons: [outcome.message],
              llmMeta:
                outcome.status === 'failed'
                  ? {
                      model: llmConfigRef.current.model,
                      latencyMs: outcome.latencyMs,
                      repairAttempted: outcome.repairAttempted,
                      errorCode: outcome.errorCode,
                    }
                  : undefined,
            });
            return;
          }

          // P3A: check whether interim rule writes collided with LLM patches.
          const interimCells = liveEngine.getWritesSince(baseRevision);
          if (interimCells.size > 0 && hasCellConflict(outcome.touchedCells, interimCells)) {
            const created = liveEngine.setPendingAction(
              {
                kind: 'llm_conflict',
                reasonCode: 'LLM_CONFLICT',
                reasonText: 'AI 解析期间已有新录入重叠，请确认是否应用',
                rawText,
                calibratedText,
                candidateDsl: outcome.dslText,
                candidateSummary: outcome.result.summaryLines.join('；') || `影响 ${outcome.result.affectedTeeth.length} 颗牙`,
                affectedTeeth: outcome.result.affectedTeeth,
                canConfirm: true,
                source: 'voice_llm',
                extensions: activeExtensions,
                seed: outcome.seed,
                timeoutMs: m3ConfigRef.current.confirmTimeoutMs,
              },
              Date.now(),
            );
            const pending = echoGateRef.current.isSpeaking(Date.now())
              ? (liveEngine.pausePendingTimeout(Date.now()) ?? created)
              : created;
            setPendingAction({ ...pending });
            setConvStatus('AI 结果与新录入冲突，待确认');
            recordVoiceAudit('confirm_prompt', {
              utteranceId: 0,
              rawText,
              calibratedText,
              source: 'voice_llm',
              dslText: outcome.dslText,
              affectedTeeth: outcome.result.affectedTeeth,
              extensionsUsed: outcome.extensionsUsed,
              riskReasons: [pending.reasonText],
            });
            speakAnnouncement({
              text: 'AI 结果与新录入冲突，请确认是否应用',
              priority: 'high',
              category: 'confirm',
              interrupt: true,
              coalesceKey: 'confirm',
            });
            return;
          }

          // P2A: apply through unified strict + risk-grading transaction entry.
          const ev = liveEngine.applyExternalDsl(outcome.dslText, {
            rawText,
            calibratedText,
            extensions: activeExtensions,
            seed: outcome.seed,
            source: 'voice_llm',
          });
          if (ev.commitState === 'COMMITTED') {
            setPreviousRound({ inputText: calibratedText, dslText: outcome.dslText });
          }
          applyProtocolEventToUi(ev, rawText, calibratedText, {
            llmMeta: {
              model: outcome.model,
              latencyMs: outcome.latencyMs,
              repairAttempted: outcome.repairAttempted,
            },
          });
        })
        .catch(() => {
          setLlmBusy(false);
        });
    };
    launchLlmFallbackRef.current = launchVoiceLlmFallback;

    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [];
    handles.push(
      SherpaAsr.addListener('volumeLevel', (ev) => {
        // Half-duplex JS second line of defense: echo energy must never reset
        // the 30s auto-pause timer.
        if (IS_VOICE_APP && echoGateRef.current.shouldDropAsr(Date.now())) {
          return;
        }
        // Speech-level RMS = effective audio input: reset the auto-pause
        // idle timer (primary signal; low ambient noise below the native
        // VAD threshold does not reset).
        if (
          convStateRef.current === 'active' &&
          Number.isFinite(ev.rms) &&
          ev.rms >= VOICE_ACTIVITY_RMS_THRESHOLD
        ) {
          convEngineRef.current?.noteAudioActivity();
        }
        if (IS_VOICE_APP && convStateRef.current === 'active') {
          const level = Number.isFinite(ev.level) ? ev.level : 0;
          const rms = Number.isFinite(ev.rms) ? ev.rms : 0;
          pushWaveformSample(waveformSamplesRef.current, level, rms);
          waveformLastAtRef.current = Date.now();
        }
        const session = voiceSessionRef.current;
        if (!session?.recording) return;
        const level = Math.max(0, Math.min(1, Number.isFinite(ev.level) ? ev.level : 0));
        setVolumeLevel(level);
        if (Number.isFinite(ev.elapsedMs)) {
          setElapsedMs(Math.min(MAX_RECORDING_MS, Math.max(0, ev.elapsedMs)));
        }
        if (level >= QUIET_LEVEL_THRESHOLD) {
          session.hasHeardSpeech = true;
          session.lastLoudAt = Date.now();
          setQuietHint('none');
        }
      }),
      SherpaAsr.addListener('partialResult', (ev) => {
        if (IS_VOICE_APP && echoGateRef.current.shouldDropAsr(Date.now())) {
          return;
        }
        // Display calibrated text; the engine still receives the raw ASR
        // transcript and calibrates internally for parsing.
        const calibrated = normalizeVoiceTranscript(ev.text);
        if (voiceSessionRef.current?.recording) setPartialText(calibrated);
        const engine = convEngineRef.current;
        if (convStateRef.current === 'active' && engine && ev.text.trim()) {
          // Recognized text: auxiliary auto-pause activity signal.
          engine.noteAudioActivity();
          // 边报边填, capped to stable prefix so token bursts never jump past one tooth.
          const seq = ev.seq ?? fallbackSeqRef.current + 1;
          if (alignerRef.current.feedPartial(seq, ev.text)) {
            const preview = engine.previewPartialsWithCursor(alignerRef.current.pendingPreviews());
            setPreviewChart(preview.chart);
            setPreviewCursor(preview.cursor);
            setPreviewLastWrite(preview.lastWrite ?? null);
          }
          setRawTranscript(ev.text);
          setCalibratedTranscript(calibrated);
          setIsPartialTranscript(true);
          setConvStatus(calibrated);
        }
      }),
      SherpaAsr.addListener('segmentResult', (ev) => {
        if (IS_VOICE_APP && echoGateRef.current.shouldDropAsr(Date.now())) {
          return;
        }
        const engine = convEngineRef.current;
        if (convStateRef.current !== 'active' || !engine || !ev.text.trim()) return;
        // Idempotent per segment seq.
        const seq = ev.seq ?? ++fallbackSeqRef.current;
        if (!alignerRef.current.commit(seq)) return;
        const calibrated = normalizeVoiceTranscript(ev.text);
        const llmEnabled =
          IS_VOICE_APP && resolveLlmFallbackEnabled(m3ConfigRef.current, llmConfigRef.current);

        // Pre-route complex / enabled-extension utterances to LLM (P1A/P3A).
        if (
          llmEnabled &&
          !engine.pendingConfirm &&
          shouldRouteToLlmFallback({
            rawText: ev.text,
            calibratedText: calibrated,
            activeExtensions: loadedExtsRef.current.extensions,
            preRuleOnly: true,
          }).shouldRoute
        ) {
          setRawTranscript(ev.text);
          setCalibratedTranscript(calibrated);
          setIsPartialTranscript(false);
          setConvStatus(`AI 解析中：${calibrated}`);
          launchVoiceLlmFallback(ev.text, calibrated);
          return;
        }

        const prevCursor = { ...engine.cursor };
        const prevState = engine.state;
        const prevLastWrite = engine.lastWrite;
        const prevCanUndo = engine.canUndo;
        const prevCanRedo = engine.canRedo;
        const event = engine.feedFinal(ev.text);
        // Keep later segments' previews, replayed on the new committed state.
        const pending = alignerRef.current.pendingPreviews();
        if (pending.length && event.state === 'ACTIVE') {
          const preview = engine.previewPartialsWithCursor(pending);
          setPreviewChart(preview.chart);
          setPreviewCursor(preview.cursor);
          setPreviewLastWrite(preview.lastWrite ?? null);
        } else {
          clearPreview();
        }
        applyProtocolEventToUi(event, ev.text, calibrated, {
          prevCursor,
          prevState,
          prevLastWrite,
          prevCanUndo,
          prevCanRedo,
        });

        // Post-rule LLM fallback for unparsed-with-signal or complex DSL rejections.
        if (
          IS_VOICE_APP &&
          event.state === 'ACTIVE' &&
          !event.pendingAction &&
          !event.readOnlyBlocked
        ) {
          const postRoute = shouldRouteToLlmFallback({
            rawText: ev.text,
            calibratedText: calibrated,
            ruleEvent: event,
            activeExtensions: loadedExtsRef.current.extensions,
          });
          if (postRoute.shouldRoute) {
            if (llmEnabled) {
              launchVoiceLlmFallback(ev.text, calibrated);
            } else if (event.lowConfReason === 'UNPARSED_WITH_SIGNAL') {
              const created = engine.setPendingAction(
                {
                  kind: 'low_confidence',
                  reasonCode: 'UNPARSED_WITH_SIGNAL',
                  reasonText: '未能按规则解析（未配置 LLM，已挂起）',
                  rawText: ev.text,
                  calibratedText: calibrated,
                  canConfirm: false,
                  source: 'voice_rule',
                  timeoutMs: m3ConfigRef.current.confirmTimeoutMs,
                },
                Date.now(),
              );
              const p = echoGateRef.current.isSpeaking(Date.now())
                ? (engine.pausePendingTimeout(Date.now()) ?? created)
                : created;
              setPendingAction({ ...p });
              recordVoiceAudit('low_conf_suspend', {
                utteranceId: event.utteranceId,
                rawText: ev.text,
                calibratedText: calibrated,
                source: 'voice_rule',
                riskReasons: [p.reasonText],
              });
              speakAnnouncement({
                text: '未能按规则解析，请重报或打开 AI 面板',
                priority: 'high',
                category: 'confirm',
                interrupt: true,
                coalesceKey: 'confirm',
              });
            }
          }
        }
      }),
      SherpaAsr.addListener('wakeDetected', (ev) => {
        if (IS_VOICE_APP && echoGateRef.current.shouldDropAsr(Date.now())) {
          return;
        }
        if (IS_VOICE_APP && !editLockStateRef.current.canEdit) {
          speakAnnouncement(buildVoiceTtsSystemAlert('readonly_locked'));
          recordVoiceAudit('readonly_blocked', {
            utteranceId: 0,
            rawText: ev.text,
            source: 'voice_system',
            riskReasons: [editLockStateRef.current.reasonText || 'readonly'],
          });
          return;
        }
        // Local model heard 小周小周 (standby/paused) or 小周继续 (paused):
        // equivalent to pressing the button — reconnect cloud, dictate.
        // enterDictation() handles the wake/resume TTS announcement once.
        const state = convStateRef.current;
        if (state === 'standby' && ev.kind === 'wake') {
          void enterDictation();
        } else if (state === 'paused') {
          convEngineRef.current?.feedFinal(ev.kind === 'wake' ? '小周小周' : '小周继续');
          void enterDictation();
        }
      }),
      SherpaAsr.addListener('autoPaused', (ev) => {
        // Native 30s-idle auto-pause: cloud already disconnected and local
        // wake watch already running natively — only sync engine/UI here
        // (no second pauseDictation). Cursor is kept; resume via
        // 小周继续/小周小周/button. If the host fallback timer fired first,
        // engine.autoPause() returns null and this is a no-op.
        const engine = convEngineRef.current;
        if (!engine || convStateRef.current !== 'active') return;
        const autoEvent = engine.autoPause();
        if (!autoEvent) return;
        alignerRef.current.reset();
        resetWaveform();
        clearPreview();
        setConvState('paused');
        setPauseReason('auto');
        setConvStatus(ev.wakeWatchAvailable ? AUTO_PAUSED_STATUS : AUTO_PAUSED_NO_MODEL_STATUS);
        speakAnnouncement(buildVoiceTtsAnnouncement({ event: autoEvent, prevState: 'ACTIVE' }));
      }),
      SherpaAsr.addListener('finalResult', (ev) => {
        const session = voiceSessionRef.current;
        if (session?.recording && ev.text.trim()) {
          session.segments.push(ev.text.trim());
          setPartialText('');
        }
      }),
      SherpaAsr.addListener('stateChange', (ev) => {
        if (ev.mode) setAsrMode(ev.mode);
        if (!ev.listening && ev.timedOut && voiceSessionRef.current?.recording) {
          void finishVoiceSessionRef.current(true);
        }
      }),
      SherpaAsr.addListener('asrError', (ev) => {
        if (voiceSessionRef.current?.recording || convOnRef.current) {
          message.error(ev.message || '语音识别出错');
        }
        if (convOnRef.current) {
          setConvStatus(ev.message || '语音识别出错');
          speakAnnouncement(buildVoiceTtsSystemAlert('asr_error', ev.message));
        }
      }),
      SherpaAsr.addListener('modeChange', (ev) => {
        setAsrMode(ev.mode);
        if (ev.mode === 'local' && (convOnRef.current || voiceSessionRef.current?.recording)) {
          // Cloud failure fallback must be visible, never silent.
          message.warning(ev.message);
          if (convOnRef.current) {
            setConvStatus(`本地模式 · ${ev.message}`);
            speakAnnouncement(buildVoiceTtsSystemAlert('cloud_fallback', ev.message));
          }
        }
      }),
    );
    return () => {
      launchLlmFallbackRef.current = null;
      handles.forEach((p) => {
        void p.then((h) => h.remove());
      });
    };
  }, [clearPreview, message, enterDictation, resetWaveform, speakAnnouncement]);

  const handleVoicePressStart = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (voicePhase !== 'idle') return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const now = Date.now();
    const recording = canRecordNative;
    voiceSessionRef.current = {
      startedAt: now,
      recording,
      segments: [],
      startY: event.clientY,
      swipeUp: false,
      hasHeardSpeech: false,
      lastLoudAt: now,
    };
    setPartialText('');
    setVolumeLevel(0);
    setElapsedMs(0);
    setQuietHint('none');
    setTimedOutHint(false);
    setSwipeUp(false);
    setVoicePhase('holding');
    if (recording) {
      void SherpaAsr.startListening().catch((err: unknown) => {
        if (voiceSessionRef.current) voiceSessionRef.current.recording = false;
        message.error(err instanceof Error ? err.message : '启动语音识别失败');
      });
    }
  };

  const handleVoicePressMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const session = voiceSessionRef.current;
    if (!session || voicePhase !== 'holding') return;
    const next = session.startY - event.clientY >= SWIPE_UP_THRESHOLD_PX;
    if (next !== session.swipeUp) {
      session.swipeUp = next;
      setSwipeUp(next);
    }
  };

  const activeNativeRecording = voicePhase === 'holding' && canRecordNative;
  const isNearTimeout = activeNativeRecording && elapsedMs >= WARN_TIMEOUT_MS;
  const isTooQuiet = activeNativeRecording && !isNearTimeout && quietHint === 'tooQuiet';
  const isLowVolumeAfterSpeech =
    activeNativeRecording && !isNearTimeout && quietHint === 'lowAfterSpeech';

  const voiceHint =
    voicePhase === 'stopping'
      ? timedOutHint
        ? '已达 60 秒上限，正在识别…'
        : '正在识别…'
      : voicePhase === 'generating'
        ? '正在生成规则并填入…'
        : !asrStatus.nativeSupported
          ? '浏览器预览：松手进入录入面板'
          : !asrStatus.cloudKeySet && !asrStatus.modelReady
            ? IS_VOICE_APP
              ? '未填百炼 API Key，松手进入设置'
              : '未配置百炼 Key 或离线模型，松手进入录入面板'
            : isNearTimeout
              ? '即将到达 60 秒上限'
              : isTooQuiet
                ? '声音太小，请靠近麦克风'
                : isLowVolumeAfterSpeech
                  ? '当前声音较轻'
                  : partialText || (asrMode === 'cloud' ? '云端识别中…' : '本地识别中…');

  const statusWarn = isNearTimeout || isTooQuiet || isLowVolumeAfterSpeech || timedOutHint;
  const gestureHint = activeNativeRecording
    ? swipeUp
      ? '松手打开语音/文字面板'
      : '上滑打开面板 · 松手自动生成并填入'
    : null;

  const displayedVoiceCursor = useMemo(() => {
    if (!IS_VOICE_APP || !voiceCursor) return null;
    if (convState !== 'active' && convState !== 'paused') return null;
    return resolveDisplayedVoiceCursor(
      voiceCursor,
      previewCursor
        ? { cursor: previewCursor, lastWrite: previewLastWrite ?? undefined }
        : null,
    );
  }, [convState, previewCursor, previewLastWrite, voiceCursor]);

  const boardExternalCursor = useMemo(
    () => (displayedVoiceCursor ? voiceCursorToBoardCursor(displayedVoiceCursor) : null),
    [displayedVoiceCursor],
  );

  const handleToggleManualLock = useCallback(() => {
    const adapter = lockAdapterRef.current;
    if (!IS_VOICE_APP || !adapter) return;
    const currentlyEditable = adapter.getState().canEdit;
    if (currentlyEditable) {
      autoSaverRef.current?.flush();
      adapter.setManualLock(true);
      setConvStatus('已手动锁定只读（防误触/防误录）');
      speakAnnouncement(buildVoiceTtsSystemAlert('readonly_locked'));
    } else {
      adapter.setManualLock(false);
      setConvStatus(standbyStatus());
    }
  }, [speakAnnouncement, standbyStatus]);

  const handleConfirmPending = useCallback(() => {
    const engine = convEngineRef.current;
    if (!engine) return;
    stopActiveTts();
    const pending = engine.pendingConfirm;
    const ev = engine.confirmPending();
    if (!ev) return;
    const cloned = cloneChartSnapshot(engine.chart);
    setChartData(cloned);
    setVoiceCursor({ ...ev.cursor });
    setCanUndoVoice(engine.canUndo);
    setPendingAction(null);
    if (ev.commitState === 'COMMITTED') {
      if (pending?.source === 'voice_llm' && pending.candidateDsl) {
        setPreviousRound({
          inputText: pending.calibratedText || pending.rawText,
          dslText: pending.candidateDsl,
        });
      }
      setLastCommitSummary(formatLastCommitSummary(engine.lastCommittedWrites, cloned));
      setConvStatus('已确认执行');
      recordVoiceAudit('confirm_accept', {
        utteranceId: ev.utteranceId,
        rawText: pending?.rawText,
        calibratedText: pending?.calibratedText,
        source: ev.source,
        dslText: ev.dslText,
        patchCount: ev.dslPatches?.length ?? 0,
        affectedTeeth: ev.dslPatches ? [...new Set(ev.dslPatches.map((p) => p.fdi))] : [],
        extensionsUsed: ev.extensionsUsed,
        riskLevel: ev.riskLevel,
        confirmOutcome: 'accepted',
      });
    } else {
      setConvStatus('确认执行失败，未通过规则校验');
    }
    speakAnnouncement(buildVoiceTtsAnnouncement({ event: ev, toothStyle: ttsConfigRef.current.toothStyle }));
  }, [recordVoiceAudit, speakAnnouncement, stopActiveTts]);

  const handleCancelPending = useCallback(() => {
    const engine = convEngineRef.current;
    if (!engine) return;
    stopActiveTts();
    const pending = engine.pendingConfirm;
    const ev = engine.cancelPending('rejected');
    setPendingAction(null);
    if (!ev) return;
    setConvStatus('已取消挂起，请重报');
    recordVoiceAudit('confirm_reject', {
      utteranceId: ev.utteranceId,
      rawText: pending?.rawText,
      calibratedText: pending?.calibratedText,
      source: pending?.source,
      confirmOutcome: 'rejected',
    });
    speakAnnouncement(buildVoiceTtsAnnouncement({ event: ev, toothStyle: ttsConfigRef.current.toothStyle }));
  }, [recordVoiceAudit, speakAnnouncement, stopActiveTts]);

  const handleRetryLlmPending = useCallback(
    (rawText: string, calibratedText: string) => {
      if (!IS_VOICE_APP) return;
      stopActiveTts();
      convEngineRef.current?.cancelPending('superseded');
      setPendingAction(null);
      const targetText = calibratedText || rawText;
      setConvStatus(`AI 重试中（全口上下文）：${targetText}`);
      launchLlmFallbackRef.current?.(rawText || targetText, targetText, {
        forceFullContext: true,
        bypassCache: true,
      });
    },
    [stopActiveTts],
  );

  const handleOpenAiFromPending = useCallback(
    (text: string) => {
      if (IS_VOICE_APP) {
        stopActiveTts();
        if (convEngineRef.current?.pendingConfirm) {
          convEngineRef.current.cancelPending('superseded');
          setPendingAction(null);
        }
      }
      openAiPanel(text);
    },
    [openAiPanel, stopActiveTts],
  );

  const handleAbortLlm = useCallback(() => {
    llmCtrlRef.current.abort();
    setLlmBusy(false);
    setConvStatus('已取消 AI 解析');
  }, []);

  const saveStatusMeta = useMemo(() => {
    if (!IS_VOICE_APP) return { label: '', tone: 'idle' as const };
    switch (saveStatus.state) {
      case 'pending':
      case 'saving':
        return { label: '保存中…', tone: 'saving' as const };
      case 'saved': {
        if (!saveStatus.savedAt) return { label: '已保存', tone: 'saved' as const };
        const d = new Date(saveStatus.savedAt);
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return { label: `已保存 ${hh}:${mm}`, tone: 'saved' as const };
      }
      case 'retrying':
        return { label: `重试保存(${saveStatus.retryCount})`, tone: 'warn' as const };
      case 'conflict':
        return { label: '版本冲突', tone: 'error' as const };
      case 'error':
        return { label: '保存失败', tone: 'error' as const };
      default:
        return { label: '', tone: 'idle' as const };
    }
  }, [saveStatus]);

  const voicePanelModel = useMemo(
    () =>
      deriveVoicePanelViewModel({
        convState,
        asrMode,
        wakeWatchAvailable: asrStatus.wakeWatchAvailable,
        pauseReason,
        ttsSpeaking,
        ttsText: ttsSpeakingText,
        elapsedSec: sessionElapsedSec,
        cursor: displayedVoiceCursor,
        committedChart: chartData,
        previewChart,
        rawTranscript,
        calibratedTranscript,
        isPartialTranscript,
        lastCommitSummary,
        recentCommits,
        canUndo: canUndoVoice,
        statusMessage: convStatus,
        pendingAction: IS_VOICE_APP ? pendingAction : null,
        pendingRemainingSec: IS_VOICE_APP ? pendingRemainingSec : 0,
        llmBusy: IS_VOICE_APP ? llmBusy : false,
        mediumRiskWarnings: IS_VOICE_APP ? mediumRiskWarnings : [],
        saveStatusLabel: saveStatusMeta.label,
        saveStatusTone: saveStatusMeta.tone,
        readOnly: IS_VOICE_APP ? !editLockState.canEdit : false,
        readOnlyReason: IS_VOICE_APP ? editLockState.reasonText : undefined,
      }),
    [
      asrMode,
      asrStatus.wakeWatchAvailable,
      calibratedTranscript,
      canUndoVoice,
      chartData,
      convState,
      convStatus,
      displayedVoiceCursor,
      editLockState.canEdit,
      editLockState.reasonText,
      isPartialTranscript,
      lastCommitSummary,
      llmBusy,
      mediumRiskWarnings,
      pauseReason,
      pendingAction,
      pendingRemainingSec,
      previewChart,
      rawTranscript,
      recentCommits,
      saveStatusMeta.label,
      saveStatusMeta.tone,
      sessionElapsedSec,
      ttsSpeaking,
      ttsSpeakingText,
    ],
  );

  const showVoicePanel = IS_VOICE_APP && (convState === 'active' || convState === 'paused');
  const shellClasses = [
    'mobile-shell',
    layout.isLandscape ? 'is-landscape' : 'is-portrait',
    layout.isCompactHeight ? 'compact-height' : '',
    IS_VOICE_APP ? 'voice-app' : 'standard-app',
    showVoicePanel ? 'has-voice-panel' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={shellClasses}>
      <div className="mobile-board-stage">
        {!layout.isLandscape && (
          <button
            type="button"
            className="mobile-settings-button"
            aria-label="设置"
            onClick={() => setSettingsOpen(true)}
          >
            <SettingOutlined />
          </button>
        )}

        <ZoomableBoard>
          <PerioChartBoard
            chartData={previewChart ?? chartData}
            readOnly={IS_VOICE_APP ? !editLockState.canEdit : false}
            hideRowLabels={!layout.showLandscapeRowLabels}
            // Voice package records every metric (incl. KTW/SUP); the board
            // default excludes ktw/sup, so pass all items explicitly. Mobile
            // has no stored visible-items setting to migrate.
            visibleItems={IS_VOICE_APP ? ALL_PERIO_ITEMS : undefined}
            externalCursor={IS_VOICE_APP ? boardExternalCursor : null}
            onManualCursorChange={IS_VOICE_APP ? handleManualCursorChange : undefined}
            onToothChange={handleToothChange}
          />
        </ZoomableBoard>

        {voicePhase !== 'idle' && (
          <div className={`mobile-voice-overlay${swipeUp ? ' swipe-up' : ''}`}>
            {activeNativeRecording && (
              <div className="mobile-voice-meter-row">
                <div className="mobile-voice-meter" aria-hidden="true">
                  {METER_BAR_WEIGHTS.map((weight, idx) => {
                    const pct = Math.min(100, Math.max(16, Math.round(volumeLevel * weight * 100)));
                    return (
                      <span
                        key={idx}
                        className={`mobile-voice-meter-bar${volumeLevel >= QUIET_LEVEL_THRESHOLD ? ' active' : ''}`}
                        style={{ height: `${pct}%` }}
                      />
                    );
                  })}
                </div>
                <span className={`mobile-voice-timer${isNearTimeout ? ' warn' : ''}`}>
                  {formatElapsed(elapsedMs)}
                </span>
              </div>
            )}
            <div className={`mobile-voice-status${statusWarn ? ' warn' : ''}`}>{voiceHint}</div>
            {gestureHint && <div className="mobile-voice-gesture">{gestureHint}</div>}
          </div>
        )}

        {undoSnapshot && voicePhase === 'idle' && (
          <button type="button" className="mobile-undo-button" onClick={handleUndo}>
            <RollbackOutlined /> 撤回
          </button>
        )}
      </div>

      {showVoicePanel && (
        <VoicePanel
          variant={layout.isLandscape ? 'landscape' : 'portrait'}
          model={voicePanelModel}
          samplesRef={waveformSamplesRef}
          lastSampleAtRef={waveformLastAtRef}
          onPause={() => void handlePauseVoice()}
          onResume={() => void enterDictation()}
          onStart={() => void enterDictation()}
          onUndo={handleUndoVoice}
          onEnd={() => void toStandby()}
          onConfirmPending={handleConfirmPending}
          onCancelPending={handleCancelPending}
          onRetryLlm={handleRetryLlmPending}
          onAbortLlm={handleAbortLlm}
          onOpenAiFallback={handleOpenAiFromPending}
        />
      )}

      {IS_VOICE_APP && !showVoicePanel && !layout.isLandscape && (
        <div className={`mobile-standby-strip${convOn ? ' is-listening' : ''}`}>
          <span className="mobile-standby-dot" />
          <span className="mobile-standby-text">{convStatus}</span>
        </div>
      )}

      <div className={layout.isLandscape ? 'mobile-tool-rail' : 'mobile-fab-bar'}>
        {layout.isLandscape && (
          <button
            type="button"
            className="mobile-rail-settings"
            aria-label="设置"
            onClick={() => setSettingsOpen(true)}
          >
            <SettingOutlined />
          </button>
        )}

        <div className={layout.isLandscape ? 'mobile-rail-mid' : 'mobile-fab-group'}>
          <div className="mobile-fab-item">
            <button
              type="button"
              className="mobile-fab"
              aria-label="新建检查表"
              disabled={IS_VOICE_APP && !editLockState.canEdit}
              onClick={handleNewChart}
            >
              <FileAddOutlined />
            </button>
            <span>新建</span>
          </div>
          <div className={`mobile-fab-item${IS_VOICE_APP && convState === 'active' ? ' is-recording' : IS_VOICE_APP ? ' is-primary' : ''}`}>
            {IS_VOICE_APP ? (
              <>
                <button
                  type="button"
                  className={`mobile-fab mobile-fab-voice${convState === 'active' ? ' holding' : ''}`}
                  aria-label="语音对话"
                  disabled={!editLockState.canEdit}
                  onClick={() => void toggleConversation()}
                >
                  <AudioOutlined />
                </button>
                <span>{!editLockState.canEdit ? '已锁定' : convState === 'active' ? '结束录入' : '开始录入'}</span>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={`mobile-fab mobile-fab-voice${voicePhase !== 'idle' ? ' holding' : ''}`}
                  aria-label="长按语音录入"
                  onPointerDown={handleVoicePressStart}
                  onPointerMove={handleVoicePressMove}
                  onPointerUp={() => void finishVoiceSession(false)}
                  onPointerCancel={() => void finishVoiceSession(false)}
                  onContextMenu={(event) => event.preventDefault()}
                >
                  <AudioOutlined />
                </button>
                <span>语音录入</span>
              </>
            )}
          </div>
          <div className="mobile-fab-item">
            <button
              type="button"
              className="mobile-fab"
              aria-label=".perio 文件"
              onClick={() => setPerioFileOpen(true)}
            >
              <FileTextOutlined />
            </button>
            <span>.perio</span>
          </div>
          <div className="mobile-fab-item">
            <button
              type="button"
              className="mobile-fab"
              aria-label="导出二维码"
              onClick={() => setQrOpen(true)}
            >
              <QrcodeOutlined />
            </button>
            <span>{layout.isLandscape ? '二维码' : '导出二维码'}</span>
          </div>
          {IS_VOICE_APP && (
            <div className="mobile-fab-item">
              <button
                type="button"
                className={`mobile-fab${!editLockState.canEdit ? ' is-locked' : ''}`}
                aria-label={editLockState.canEdit ? '锁定只读' : '解锁编辑'}
                onClick={handleToggleManualLock}
              >
                {editLockState.canEdit ? <UnlockOutlined /> : <LockOutlined />}
              </button>
              <span>{editLockState.canEdit ? '锁定' : '已锁'}</span>
            </div>
          )}
        </div>

        {layout.isLandscape && IS_VOICE_APP && (
          <div className={`mobile-rail-foot tone-${voicePanelModel.railStatusTone}`}>
            <span className="mobile-rail-foot-dot" />
            <span className="mobile-rail-foot-text">{voicePanelModel.railStatusLabel}</span>
          </div>
        )}
        {layout.isLandscape && !IS_VOICE_APP && <div className="mobile-rail-spacer" />}
      </div>

      <AiEntryDrawer
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        initialText={aiInitialText}
        initialTextKey={aiInitialTextKey}
        currentChart={chartData}
        config={llmConfig}
        activeExtensions={loadedExts.extensions}
        versionChanges={loadedExts.versionChanges}
        onOpenSettings={() => setSettingsOpen(true)}
        onSaveConfig={handleSaveConfig}
        onApplyChart={handleApplyAiChart}
      />

      <QrExportModal open={qrOpen} onClose={() => setQrOpen(false)} chartData={chartData} />

      <PerioDslFileModal
        open={perioFileOpen}
        onClose={() => setPerioFileOpen(false)}
        chartData={chartData}
        onApplyChart={handleApplyAiChart}
      />

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        config={llmConfig}
        onSaveConfig={handleSaveConfig}
        asrStatus={asrStatus}
        onRefreshAsrStatus={refreshAsrStatus}
        onExtensionsChanged={refreshExtensions}
        isVoiceApp={IS_VOICE_APP}
        ttsConfig={ttsConfig}
        onSaveTtsConfig={handleSaveTtsConfig}
        ttsStatus={ttsStatus}
        onRefreshTtsStatus={refreshTtsStatus}
        m3Config={m3Config}
        onSaveM3Config={handleSaveM3Config}
        onOpenAuditDrawer={IS_VOICE_APP ? () => setAuditOpen(true) : undefined}
      />

      {IS_VOICE_APP && (
        <VoiceAuditDrawer
          open={auditOpen}
          onClose={() => setAuditOpen(false)}
          auditStore={auditStoreRef.current}
        />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ConfigProvider>
      <AntdApp>
        <MobileWorkspace />
      </AntdApp>
    </ConfigProvider>
  );
}
