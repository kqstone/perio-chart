import React, { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntdApp, ConfigProvider } from 'antd';
import {
  AudioOutlined,
  FileAddOutlined,
  QrcodeOutlined,
  RollbackOutlined,
  SettingOutlined,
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
  buildVoiceTtsAnnouncement,
  buildVoiceTtsSystemAlert,
  createDefaultChartData,
  normalizeVoiceTranscript,
  type ChartData,
  type ToothData,
  type ToothFieldValue,
  type VoiceTtsAnnouncement,
  type VoiceTtsConfig,
} from '@kqstone/perio-chart';
import '@kqstone/perio-chart/css';
import './mobile.css';
import { AiEntryDrawer } from './components/AiEntryDrawer';
import { QrExportModal } from './components/QrExportModal';
import { SettingsModal } from './components/SettingsModal';
import { ZoomableBoard } from './components/ZoomableBoard';
import { AndroidTts, type TtsStatusResult } from './native/androidTts';
import { SherpaAsr, type AsrStatusResult } from './native/sherpaAsr';
import { generateAndApplyEntry } from './llm/applyVoiceEntry';
import { clearPreviousRound } from './llm/entryContext';
import { normalizeVoiceText } from './llm/voiceNormalize';
import {
  loadLlmConfig,
  loadStoredChart,
  loadVoiceTtsConfig,
  saveLlmConfig,
  saveStoredChart,
  saveVoiceTtsConfig,
  type LlmConfig,
} from './storage/localStore';
import {
  loadActiveMobileExtensions,
  type LoadedMobileExtensionsResult,
} from './storage/extensionStore';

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

function MobileWorkspace() {
  const { message, modal } = AntdApp.useApp();
  const [chartData, setChartData] = useState<ChartData>(() => loadStoredChart());
  const [undoSnapshot, setUndoSnapshot] = useState<ChartData | null>(null);
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(() => loadLlmConfig());
  const [ttsConfig, setTtsConfig] = useState<VoiceTtsConfig>(() => loadVoiceTtsConfig());
  const [ttsStatus, setTtsStatus] = useState<TtsStatusResult>({
    nativeSupported: false,
    initialized: false,
    available: false,
    zhSupported: false,
    speaking: false,
    reason: '',
  });
  const [ttsSpeaking, setTtsSpeaking] = useState(false);

  const [aiOpen, setAiOpen] = useState(false);
  const [aiInitialText, setAiInitialText] = useState('');
  const [aiInitialTextKey, setAiInitialTextKey] = useState(0);
  const [qrOpen, setQrOpen] = useState(false);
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
  const [previewChart, setPreviewChart] = useState<ChartData | null>(null);
  const [voiceCursorFdi, setVoiceCursorFdi] = useState<number | null>(null);
  const convEngineRef = useRef<VoiceSessionEngine | null>(null);
  const convOnRef = useRef(false);
  const convStateRef = useRef<'off' | 'standby' | 'active' | 'paused'>('off');
  const chartDataRef = useRef(chartData);
  chartDataRef.current = chartData;
  const alignerRef = useRef(new VoicePreviewAligner());
  const fallbackSeqRef = useRef(0);
  const ttsConfigRef = useRef(ttsConfig);
  ttsConfigRef.current = ttsConfig;
  const ttsStatusRef = useRef(ttsStatus);
  ttsStatusRef.current = ttsStatus;
  const ttsSchedulerRef = useRef(new VoiceTtsScheduler());
  const echoGateRef = useRef(new VoiceEchoGate(ttsConfig.tailGuardMs));
  const degradeNoticeRef = useRef(new VoiceTtsDegradeNotice());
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
      echoGateRef.current.setTailGuardMs(cfg.tailGuardMs);
      echoGateRef.current.onSpeakStart(utteranceId, Date.now());
      setTtsSpeaking(true);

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
            echoGateRef.current.onSpeakEnd(utteranceId, Date.now());
            ttsSchedulerRef.current.onSpeakEnd(utteranceId);
            setTtsSpeaking(false);
            if (res.reason) notifyTtsDegradedOnce(res.reason);
          }
        })
        .catch(() => {
          echoGateRef.current.onSpeakEnd(utteranceId, Date.now());
          ttsSchedulerRef.current.onSpeakEnd(utteranceId);
          setTtsSpeaking(false);
          notifyTtsDegradedOnce('系统语音插件不可用');
        });
    },
    [notifyTtsDegradedOnce],
  );

  const handleSaveTtsConfig = useCallback(
    (next: VoiceTtsConfig) => {
      setTtsConfig(next);
      ttsConfigRef.current = next;
      echoGateRef.current.setTailGuardMs(next.tailGuardMs);
      degradeNoticeRef.current.reset();
      saveVoiceTtsConfig(next);
      if (!next.enabled) {
        void AndroidTts.stop().catch(() => undefined);
        echoGateRef.current.reset();
        ttsSchedulerRef.current.reset();
        setTtsSpeaking(false);
      } else {
        void refreshTtsStatus();
      }
    },
    [refreshTtsStatus],
  );

  useEffect(() => {
    void refreshAsrStatus();
    if (IS_VOICE_APP) void refreshTtsStatus();
  }, [refreshAsrStatus, refreshTtsStatus]);

  // Sync TTS native playback lifecycle to JS anti-echo gate & scheduler.
  useEffect(() => {
    if (!IS_VOICE_APP) return;
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [
      AndroidTts.addListener('speakStart', (ev) => {
        echoGateRef.current.onSpeakStart(ev.utteranceId, Date.now());
        setTtsSpeaking(true);
      }),
      AndroidTts.addListener('speakEnd', (ev) => {
        echoGateRef.current.onSpeakEnd(ev.utteranceId, Date.now());
        ttsSchedulerRef.current.onSpeakEnd(ev.utteranceId);
        setTtsSpeaking(false);
      }),
    ];
    return () => {
      handles.forEach((p) => {
        void p.then((h) => h.remove());
      });
    };
  }, []);

  useEffect(() => {
    saveStoredChart(chartData);
  }, [chartData]);

  const standbyStatus = useCallback(
    () =>
      asrStatus.wakeWatchAvailable
        ? '待机 · 喊「小周小周」或点按钮开始录入'
        : '本地模型未下载，唤醒词不可用，点按钮开始录入',
    [asrStatus.wakeWatchAvailable],
  );

  /** Back to standby: cloud disconnects, local wake watch continues. */
  const toStandby = useCallback(async () => {
    const prevState = convStateRef.current;
    convEngineRef.current?.standby();
    alignerRef.current.reset();
    setConvState('standby');
    setPreviewChart(null);
    setVoiceCursorFdi(null);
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
  }, [standbyStatus, speakAnnouncement]);

  useEffect(() => {
    convOnRef.current = convOn;
    convStateRef.current = convState;
  }, [convOn, convState]);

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
      setConvState('paused');
      setPreviewChart(null);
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
  }, [convState, speakAnnouncement]);

  // Pause & disconnect cloud when the app goes to background so quota is
  // never burned silently while the user is away.
  useEffect(() => {
    if (!IS_VOICE_APP) return;
    const onVisibilityChange = () => {
      if (!document.hidden || convStateRef.current !== 'active') return;
      void AndroidTts.stop().catch(() => undefined);
      echoGateRef.current.reset();
      ttsSchedulerRef.current.reset();
      setTtsSpeaking(false);
      convEngineRef.current?.autoPause();
      alignerRef.current.reset();
      setConvState('paused');
      setPreviewChart(null);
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
  }, []);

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
      convEngineRef.current?.patchTooth(fdi, field, value);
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

  const handleApplyAiChart = useCallback(
    (nextChart: ChartData, summaryText: string) => {
      setUndoSnapshot(chartData);
      setChartData(nextChart);
      convEngineRef.current?.replaceChart(nextChart);
      alignerRef.current.reset();
      setPreviewChart(null);
      message.success(`已填入：${summaryText}`);
    },
    [chartData, message],
  );

  const handleUndo = () => {
    if (!undoSnapshot) return;
    convEngineRef.current?.replaceChart(undoSnapshot);
    alignerRef.current.reset();
    setPreviewChart(null);
    setChartData(undoSnapshot);
    setUndoSnapshot(null);
    message.info('已撤回上一次操作');
  };

  const handleNewChart = () => {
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
        convEngineRef.current?.replaceChart(fresh);
        alignerRef.current.reset();
        setPreviewChart(null);
        if (convStateRef.current === 'active' || convStateRef.current === 'paused') {
          setVoiceCursorFdi(convEngineRef.current?.cursor.fdi ?? null);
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
    if (convStateRef.current !== 'paused' || !convEngineRef.current) {
      convEngineRef.current = new VoiceSessionEngine(chartDataRef.current);
      fallbackSeqRef.current = 0;
    }
    const prevEngineState = convStateRef.current === 'paused' ? 'PAUSED' : 'STANDBY';
    alignerRef.current.reset();
    convEngineRef.current.activate();
    setConvState('active');
    setVoiceCursorFdi(convEngineRef.current.cursor.fdi);
    setConvStatus('录入中 · 直接报数，说「暂停」可暂停（暂停即断开云端，30秒无录入自动暂停）');
    try {
      await SherpaAsr.resumeDictation();
      if (IS_VOICE_APP) {
        const cursor = convEngineRef.current.cursor;
        speakAnnouncement(
          buildVoiceTtsAnnouncement({
            event: {
              schemaVersion: 1,
              sessionId: convEngineRef.current.sessionId,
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
      setConvStatus(standbyStatus());
      message.error(err instanceof Error ? err.message : '启动语音对话失败');
    }
  }, [
    asrStatus.cloudKeySet,
    asrStatus.modelReady,
    asrStatus.nativeSupported,
    message,
    standbyStatus,
    speakAnnouncement,
  ]);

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
        if (voiceSessionRef.current?.recording) setPartialText(normalizeVoiceTranscript(ev.text));
        const engine = convEngineRef.current;
        if (convStateRef.current === 'active' && engine && ev.text.trim()) {
          // Recognized text: auxiliary auto-pause activity signal.
          engine.noteAudioActivity();
          // 边报边填, capped to stable prefix so token bursts never jump past one tooth.
          const seq = ev.seq ?? fallbackSeqRef.current + 1;
          if (alignerRef.current.feedPartial(seq, ev.text)) {
            setPreviewChart(engine.previewPartials(alignerRef.current.pendingPreviews()));
          }
          setConvStatus(normalizeVoiceTranscript(ev.text));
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
        const prevCursor = { ...engine.cursor };
        const prevState = engine.state;
        const prevLastWrite = engine.lastWrite;
        const prevCanUndo = engine.canUndo;
        const prevCanRedo = engine.canRedo;
        const event = engine.feedFinal(ev.text);
        // Keep later segments' previews, replayed on the new committed state.
        const pending = alignerRef.current.pendingPreviews();
        if (pending.length) {
          setPreviewChart(engine.previewPartials(pending));
        } else {
          setPreviewChart(null);
        }
        // Clone snapshot so PerioChartBoard memo comparators (#106) always detect mutations.
        setChartData(cloneChartSnapshot(engine.chart));
        const cursor = event.cursor;
        if (event.state === 'STANDBY') {
          setVoiceCursorFdi(null);
          alignerRef.current.reset();
        } else {
          setVoiceCursorFdi(cursor.fdi);
          if (event.state === 'PAUSED') alignerRef.current.reset();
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
        const calibrated = normalizeVoiceTranscript(ev.text);
        const cursorSummary = `${cursor.fdi} ${cursor.metric} ${cursor.side === 'buccal' ? '颊侧' : '舌腭侧'}`;
        setConvStatus(
          event.answer ??
            (event.state === 'ACTIVE'
              ? (calibrated ? `${cursorSummary} · ${calibrated}` : `${stateLabel} · ${cursorSummary}`)
              : stateLabel),
        );
        const announcement = buildVoiceTtsAnnouncement({
          event,
          prevCursor,
          prevState,
          correctedTarget: prevLastWrite,
          historyApplied: event.intents.some((i) => i.type === 'UNDO')
            ? prevCanUndo
            : prevCanRedo,
          toothStyle: ttsConfigRef.current.toothStyle,
        });
        // 暂停/结束：disconnect cloud immediately (stop quota burn) and
        // switch native audio to local wake watch BEFORE speaking.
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
      }),
      SherpaAsr.addListener('wakeDetected', (ev) => {
        if (IS_VOICE_APP && echoGateRef.current.shouldDropAsr(Date.now())) {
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
        setConvState('paused');
        setPreviewChart(null);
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
      handles.forEach((p) => {
        void p.then((h) => h.remove());
      });
    };
  }, [message, enterDictation, speakAnnouncement]);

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

  return (
    <div className="mobile-shell">
      <button
        type="button"
        className="mobile-settings-button"
        aria-label="设置"
        onClick={() => setSettingsOpen(true)}
      >
        <SettingOutlined />
      </button>

      <ZoomableBoard>
        <PerioChartBoard
          chartData={previewChart ?? chartData}
          hideRowLabels
          // Voice package records every metric (incl. KTW/SUP); the board
          // default excludes ktw/sup, so pass all items explicitly. Mobile
          // has no stored visible-items setting to migrate.
          visibleItems={IS_VOICE_APP ? ALL_PERIO_ITEMS : undefined}
          selectedTooth={IS_VOICE_APP ? voiceCursorFdi : undefined}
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

      {IS_VOICE_APP && (
        <div className={`mobile-conv-bar${convOn ? ' on' : ''}`}>
          {ttsSpeaking ? '播报中 · ' : ''}
          {convState === 'active'
            ? `${asrMode === 'cloud' ? '云端' : '本地'} · ${convStatus}`
            : convStatus}
        </div>
      )}

      {undoSnapshot && voicePhase === 'idle' && (
        <button type="button" className="mobile-undo-button" onClick={handleUndo}>
          <RollbackOutlined /> 撤回
        </button>
      )}

      <div className="mobile-fab-bar">
        <div className="mobile-fab-item">
          <button
            type="button"
            className="mobile-fab"
            aria-label="新建检查表"
            onClick={handleNewChart}
          >
            <FileAddOutlined />
          </button>
          <span>新建</span>
        </div>
        <div className="mobile-fab-item">
          {IS_VOICE_APP ? (
            <>
              <button
                type="button"
                className={`mobile-fab mobile-fab-voice${convState === 'active' ? ' holding' : ''}`}
                aria-label="语音对话"
                onClick={() => void toggleConversation()}
              >
                <AudioOutlined />
              </button>
              <span>{convState === 'active' ? '结束录入' : '开始录入'}</span>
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
            aria-label="导出二维码"
            onClick={() => setQrOpen(true)}
          >
            <QrcodeOutlined />
          </button>
          <span>导出二维码</span>
        </div>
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
      />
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
