import React, { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntdApp, ConfigProvider } from 'antd';
import {
  AudioOutlined,
  FileAddOutlined,
  FileTextOutlined,
  QrcodeOutlined,
  RollbackOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import {
  PerioChartBoard,
  createDefaultChartData,
  type ChartData,
  type ChartDisplayMode,
  type ToothData,
  type ToothFieldValue,
} from '@kqstone/perio-chart';
import '@kqstone/perio-chart/css';
import './mobile.css';
import { AiEntryDrawer } from './components/AiEntryDrawer';
import { PerioDslFileModal } from './components/PerioDslFileModal';
import { QrExportModal } from './components/QrExportModal';
import { SettingsModal } from './components/SettingsModal';
import { ZoomableBoard } from './components/ZoomableBoard';
import { SherpaAsr, type AsrStatusResult } from './native/sherpaAsr';
import { generateAndApplyEntry } from './llm/applyVoiceEntry';
import { clearPreviousRound } from './llm/entryContext';
import { normalizeVoiceText } from './llm/voiceNormalize';
import {
  loadChartDisplayMode,
  loadLlmConfig,
  loadStoredChart,
  saveChartDisplayMode,
  saveLlmConfig,
  saveStoredChart,
  type LlmConfig,
} from './storage/localStore';
import {
  loadActiveMobileExtensions,
  type LoadedMobileExtensionsResult,
} from './storage/extensionStore';

const SHORT_PRESS_MS = 300;
/** Swipe up past this while holding to open the panel instead of auto-filling. */
const SWIPE_UP_THRESHOLD_PX = 60;
const MAX_RECORDING_MS = 60_000;
const WARN_TIMEOUT_MS = 50_000;
const QUIET_HINT_DELAY_MS = 1_500;
const QUIET_LEVEL_THRESHOLD = 0.08;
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

function MobileWorkspace() {
  const { message, modal } = AntdApp.useApp();
  const [chartData, setChartData] = useState<ChartData>(() => loadStoredChart());
  const [undoSnapshot, setUndoSnapshot] = useState<ChartData | null>(null);
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(() => loadLlmConfig());
  const [chartDisplayMode, setChartDisplayMode] = useState<ChartDisplayMode>(() =>
    loadChartDisplayMode(),
  );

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
  });

  const [voicePhase, setVoicePhase] = useState<VoicePhase>('idle');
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
      if (next.modelReady) void SherpaAsr.warmUp().catch(() => {});
    } catch {
      // Ignore outside native shell
    }
  }, []);

  useEffect(() => {
    void refreshAsrStatus();
  }, [refreshAsrStatus]);

  useEffect(() => {
    saveStoredChart(chartData);
  }, [chartData]);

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

  const handleChartDisplayModeChange = useCallback((next: ChartDisplayMode) => {
    setChartDisplayMode(next);
    saveChartDisplayMode(next);
  }, []);

  const handleToothChange = useCallback(
    (fdi: number, field: keyof ToothData, value: ToothFieldValue) => {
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
      message.success(`已填入：${summaryText}`);
    },
    [chartData, message],
  );

  const handleUndo = () => {
    if (!undoSnapshot) return;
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
        setUndoSnapshot(chartData);
        setChartData(createDefaultChartData());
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

  const finishVoiceSession = useCallback(
    async (timedOutFromEvent = false) => {
      const session = voiceSessionRef.current;
      if (!session || voicePhaseRef.current !== 'holding') return;
      voiceSessionRef.current = null;
      const heldMs = Date.now() - session.startedAt;
      const openPanel = session.swipeUp;
      setSwipeUp(false);
      setVolumeLevel(0);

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
        if (asrStatus.nativeSupported && !asrStatus.modelReady) {
          message.warning('尚未下载离线语音模型，请在首页设置中下载，或在面板内用键盘/输入法语音输入');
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
    [asrStatus.modelReady, asrStatus.nativeSupported, chartData, handleApplyAiChart, llmConfig, loadedExts.extensions, message, openAiPanel, refreshAsrStatus],
  );

  useEffect(() => {
    finishVoiceSessionRef.current = finishVoiceSession;
  }, [finishVoiceSession]);

  // ASR events for the hold-to-talk session.
  useEffect(() => {
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [];
    handles.push(
      SherpaAsr.addListener('volumeLevel', (ev) => {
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
    );
    handles.push(
      SherpaAsr.addListener('finalResult', (ev) => {
        const session = voiceSessionRef.current;
        if (session?.recording && ev.text.trim()) {
          session.segments.push(ev.text.trim());
        }
      }),
    );
    handles.push(
      SherpaAsr.addListener('stateChange', (ev) => {
        if (!ev.listening && ev.timedOut && voiceSessionRef.current?.recording) {
          void finishVoiceSessionRef.current(true);
        }
      }),
    );
    handles.push(
      SherpaAsr.addListener('asrError', (ev) => {
        if (voiceSessionRef.current?.recording) {
          message.error(ev.message || '离线语音识别出错');
        }
      }),
    );
    return () => {
      handles.forEach((p) => {
        void p.then((h) => h.remove());
      });
    };
  }, [message]);

  const handleVoicePressStart = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (voicePhase !== 'idle') return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const now = Date.now();
    const recording = asrStatus.nativeSupported && asrStatus.modelReady;
    voiceSessionRef.current = {
      startedAt: now,
      recording,
      segments: [],
      startY: event.clientY,
      swipeUp: false,
      hasHeardSpeech: false,
      lastLoudAt: now,
    };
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

  const activeNativeRecording =
    voicePhase === 'holding' && asrStatus.nativeSupported && asrStatus.modelReady;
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
          : !asrStatus.modelReady
            ? '离线语音模型未下载，松手进入录入面板'
            : isNearTimeout
              ? '即将到达 60 秒上限'
              : isTooQuiet
                ? '声音太小，请靠近麦克风'
                : isLowVolumeAfterSpeech
                  ? '当前声音较轻'
                  : '正在录音…';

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
          chartData={chartData}
          hideRowLabels
          chartDisplayMode={chartDisplayMode}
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
        chartDisplayMode={chartDisplayMode}
        onChartDisplayModeChange={handleChartDisplayModeChange}
        asrStatus={asrStatus}
        onRefreshAsrStatus={refreshAsrStatus}
        onExtensionsChanged={refreshExtensions}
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
