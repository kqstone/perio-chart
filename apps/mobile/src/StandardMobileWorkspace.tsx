import React, { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntdApp } from 'antd';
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
import {
  clearPreviousRound,
  generateAndApplyEntry,
  normalizeVoiceText,
  type LlmConfig,
} from '@kqstone/perio-voice/llm';
import { AiEntryDrawer } from './components/AiEntryDrawer';
import { PerioDslFileModal } from './components/PerioDslFileModal';
import { QrExportModal } from './components/QrExportModal';
import { SettingsModal } from './components/SettingsModal';
import { ZoomableBoard } from './components/ZoomableBoard';
import { SherpaAsr, type AsrStatusResult } from './native/sherpaAsr';
import {
  loadActiveMobileExtensions,
  type LoadedMobileExtensionsResult,
} from './storage/extensionStore';
import {
  loadChartDisplayMode,
  loadLlmConfig,
  loadStoredChart,
  saveChartDisplayMode,
  saveLlmConfig,
  saveStoredChart,
} from './storage/localStore';
import { computeMobileLayout, type MobileLayoutMode } from './voice/layoutMode';

const SHORT_PRESS_MS = 300;
const SWIPE_UP_THRESHOLD_PX = 60;
const MAX_RECORDING_MS = 60_000;
const WARN_TIMEOUT_MS = 50_000;
const QUIET_HINT_DELAY_MS = 1_500;
const QUIET_LEVEL_THRESHOLD = 0.08;
const METER_BAR_WEIGHTS = [0.42, 0.65, 0.85, 1.0, 1.12, 1.0, 0.85, 0.65, 0.42];

type HoldPhase = 'idle' | 'holding' | 'stopping' | 'generating';

interface HoldSession {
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

function readViewportLayout(): MobileLayoutMode {
  if (typeof window === 'undefined') return computeMobileLayout(412, 915);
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

/**
 * Standard Android mobile workspace (`VITE_VOICE_APP !== '1'`).
 * Zero imports from `@kqstone/perio-voice` root, `VoicePanel`, `VoiceAuditDrawer`,
 * or `voice-panel.css` so standard APK stays completely isolated from voice features (D9A).
 */
export function StandardMobileWorkspace() {
  const { message, modal } = AntdApp.useApp();
  const layout = useViewportLayout();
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
    cloudKeySet: false,
    mode: 'local',
    voicePhase: 'dictation',
    wakeWatchAvailable: false,
  });

  const [voicePhase, setVoicePhase] = useState<HoldPhase>('idle');
  const [partialText, setPartialText] = useState('');
  const [volumeLevel, setVolumeLevel] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [quietHint, setQuietHint] = useState<'none' | 'tooQuiet' | 'lowAfterSpeech'>('none');
  const [swipeUp, setSwipeUp] = useState(false);
  const [timedOutHint, setTimedOutHint] = useState(false);

  const sessionRef = useRef<HoldSession | null>(null);
  const phaseRef = useRef<HoldPhase>('idle');
  const finishRef = useRef<(timedOutFromEvent?: boolean) => Promise<void>>(async () => undefined);

  useEffect(() => {
    phaseRef.current = voicePhase;
  }, [voicePhase]);

  useEffect(() => {
    saveStoredChart(chartData);
  }, [chartData]);

  const refreshAsrStatus = useCallback(async () => {
    try {
      const next = await SherpaAsr.getStatus();
      setAsrStatus(next);
      if (next.modelReady) void SherpaAsr.warmUp().catch(() => undefined);
    } catch {
      // Ignore outside native shell
    }
  }, []);

  useEffect(() => {
    void refreshAsrStatus();
  }, [refreshAsrStatus]);

  useEffect(() => {
    if (voicePhase !== 'holding') return;
    const timer = window.setInterval(() => {
      const session = sessionRef.current;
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
        [key]: { ...prev[key], [field]: value },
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
    setAiInitialTextKey((k) => k + 1);
    setAiOpen(true);
  }, []);

  const canRecordNative = asrStatus.nativeSupported && asrStatus.modelReady;

  const finishVoiceSession = useCallback(
    async (timedOutFromEvent = false) => {
      const session = sessionRef.current;
      if (!session || phaseRef.current !== 'holding') return;
      sessionRef.current = null;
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
      const transcript = normalizeVoiceText((stoppedText || session.segments.join('，')).trim());
      setElapsedMs(0);
      setTimedOutHint(false);
      void refreshAsrStatus();

      if (openPanel || !transcript) {
        setVoicePhase('idle');
        openAiPanel(transcript);
        return;
      }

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
    finishRef.current = finishVoiceSession;
  }, [finishVoiceSession]);

  useEffect(() => {
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [
      SherpaAsr.addListener('volumeLevel', (ev) => {
        const session = sessionRef.current;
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
        if (sessionRef.current?.recording) setPartialText(normalizeVoiceText(ev.text));
      }),
      SherpaAsr.addListener('finalResult', (ev) => {
        const session = sessionRef.current;
        if (session?.recording && ev.text.trim()) {
          session.segments.push(ev.text.trim());
          setPartialText('');
        }
      }),
      SherpaAsr.addListener('stateChange', (ev) => {
        if (!ev.listening && ev.timedOut && sessionRef.current?.recording) {
          void finishRef.current(true);
        }
      }),
      SherpaAsr.addListener('asrError', (ev) => {
        if (sessionRef.current?.recording) {
          message.error(ev.message || '语音识别出错');
        }
      }),
    ];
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
    const recording = canRecordNative;
    sessionRef.current = {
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
        if (sessionRef.current) sessionRef.current.recording = false;
        message.error(err instanceof Error ? err.message : '启动语音识别失败');
      });
    }
  };

  const handleVoicePressMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const session = sessionRef.current;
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
          : !asrStatus.modelReady
            ? '未下载离线模型，松手进入录入面板'
            : isNearTimeout
              ? '即将到达 60 秒上限'
              : isTooQuiet
                ? '声音太小，请靠近麦克风'
                : isLowVolumeAfterSpeech
                  ? '当前声音较轻'
                  : partialText || '本地识别中…';

  const statusWarn = isNearTimeout || isTooQuiet || isLowVolumeAfterSpeech || timedOutHint;
  const gestureHint = activeNativeRecording
    ? swipeUp
      ? '松手打开语音/文字面板'
      : '上滑打开面板 · 松手自动生成并填入'
    : null;

  const shellClasses = [
    'mobile-shell',
    layout.isLandscape ? 'is-landscape' : 'is-portrait',
    layout.isCompactHeight ? 'compact-height' : '',
    'standard-app',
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
            chartData={chartData}
            hideRowLabels={!layout.showLandscapeRowLabels}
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
      </div>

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
            <span>{layout.isLandscape ? '二维码' : '导出二维码'}</span>
          </div>
        </div>

        {layout.isLandscape && <div className="mobile-rail-spacer" />}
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
