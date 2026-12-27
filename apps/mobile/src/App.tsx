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
  PerioChartBoard,
  VoicePreviewAligner,
  VoiceSessionEngine,
  createDefaultChartData,
  type ChartData,
  type ToothData,
  type ToothFieldValue,
} from '@kqstone/perio-chart';
import '@kqstone/perio-chart/css';
import './mobile.css';
import { AiEntryDrawer } from './components/AiEntryDrawer';
import { QrExportModal } from './components/QrExportModal';
import { SettingsModal } from './components/SettingsModal';
import { ZoomableBoard } from './components/ZoomableBoard';
import { SherpaAsr, type AsrStatusResult } from './native/sherpaAsr';
import { generateAndApplyEntry } from './llm/applyVoiceEntry';
import {
  loadLlmConfig,
  loadStoredChart,
  saveLlmConfig,
  saveStoredChart,
  type LlmConfig,
} from './storage/localStore';

const SHORT_PRESS_MS = 300;
/** Voice-conversation package (periochart语音录入): same app, continuous dialogue entry. */
const IS_VOICE_APP = import.meta.env.VITE_VOICE_APP === '1';
/** Swipe up past this while holding to open the panel instead of auto-filling. */
const SWIPE_UP_THRESHOLD_PX = 60;

type VoicePhase = 'idle' | 'holding' | 'stopping' | 'generating';

function MobileWorkspace() {
  const { message, modal } = AntdApp.useApp();
  const [chartData, setChartData] = useState<ChartData>(() => loadStoredChart());
  const [undoSnapshot, setUndoSnapshot] = useState<ChartData | null>(null);
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(() => loadLlmConfig());

  const [aiOpen, setAiOpen] = useState(false);
  const [aiInitialText, setAiInitialText] = useState('');
  const [aiInitialTextKey, setAiInitialTextKey] = useState(0);
  const [qrOpen, setQrOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [asrStatus, setAsrStatus] = useState<AsrStatusResult>({
    nativeSupported: false,
    modelReady: false,
    offlineModelReady: false,
    downloading: false,
    listening: false,
    hasMicPermission: false,
    modelDir: '',
    cloudKeySet: false,
    mode: 'local',
  });
  const [asrMode, setAsrMode] = useState<'cloud' | 'local'>('local');

  const [voicePhase, setVoicePhase] = useState<VoicePhase>('idle');
  const [convOn, setConvOn] = useState(false);
  const [convStatus, setConvStatus] = useState('点语音对话，喊「小周小周」开始');
  const [previewChart, setPreviewChart] = useState<ChartData | null>(null);
  const convEngineRef = useRef<VoiceSessionEngine | null>(null);
  const convOnRef = useRef(false);
  const alignerRef = useRef(new VoicePreviewAligner());
  const fallbackSeqRef = useRef(0);
  const [partialText, setPartialText] = useState('');
  const [swipeUp, setSwipeUp] = useState(false);
  const voiceSessionRef = useRef<{
    startedAt: number;
    recording: boolean;
    segments: string[];
    startY: number;
    swipeUp: boolean;
  } | null>(null);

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

  const stopConversation = useCallback(async () => {
    setConvOn(false);
    setPreviewChart(null);
    setConvStatus('点语音对话，喊「小周小周」开始');
    await SherpaAsr.stopListening().catch(() => undefined);
  }, []);
  useEffect(() => { convOnRef.current = convOn; }, [convOn]);

  // ASR events for the hold-to-talk session only; the drawer keeps its own
  // listeners for in-panel dictation.
  useEffect(() => {
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [];
    handles.push(
      SherpaAsr.addListener('partialResult', (ev) => {
        if (voiceSessionRef.current?.recording) setPartialText(ev.text);
        const engine = convEngineRef.current;
        if (convOnRef.current && engine && ev.text.trim()) {
          // 边报边填, but only the stable, capped preview: raw zipformer
          // partials duplicate digit tokens and used to fill 5-7 cells for
          // 3 spoken digits, then jump back on the clean segment final.
          const seq = ev.seq ?? fallbackSeqRef.current + 1;
          if (alignerRef.current.feedPartial(seq, ev.text)) {
            setPreviewChart(engine.previewPartials(alignerRef.current.pendingPreviews()));
          }
          setConvStatus(ev.text);
        }
      }),
      SherpaAsr.addListener('segmentResult', (ev) => {
        const engine = convEngineRef.current;
        if (!convOnRef.current || !engine || !ev.text.trim()) return;
        // Idempotent per segment seq. (Same-text/800ms dedup swallowed
        // legitimate repeated groups and let re-spoken groups double-fill.)
        const seq = ev.seq ?? ++fallbackSeqRef.current;
        if (!alignerRef.current.commit(seq)) return;
        const event = engine.feedFinal(ev.text);
        // Keep later segments' previews, replayed on the new committed state.
        const pending = alignerRef.current.pendingPreviews();
        if (pending.length) {
          setPreviewChart(engine.previewPartials(pending));
        } else {
          setPreviewChart(null);
        }
        setChartData(engine.chart);
        const cursor = event.cursor;
        const stateLabel = { WAKE_LISTENING: '待唤醒', ACTIVE: '录入中', PAUSED: '已暂停', ENDED: '已结束' }[event.state];
        setConvStatus(event.answer ?? `${stateLabel} · ${cursor.fdi} ${cursor.metric} ${cursor.side === 'buccal' ? '颊侧' : '舌腭侧'}`);
        const speak = event.answer ?? (event.intents.some((i) => i.type === 'WAKE') ? '在' : undefined);
        if (speak && 'speechSynthesis' in window) {
          window.speechSynthesis.cancel();
          window.speechSynthesis.speak(new SpeechSynthesisUtterance(speak));
        }
        if (event.state === 'ENDED') void stopConversation();
      }),
    );
    handles.push(
      SherpaAsr.addListener('finalResult', (ev) => {
        const session = voiceSessionRef.current;
        if (session?.recording && ev.text.trim()) {
          session.segments.push(ev.text.trim());
          setPartialText('');
        }
      }),
    );
    handles.push(
      SherpaAsr.addListener('asrError', (ev) => {
        if (voiceSessionRef.current?.recording || convOnRef.current) {
          message.error(ev.message || '语音识别出错');
        }
        if (convOnRef.current) setConvStatus(ev.message || '语音识别出错');
      }),
      SherpaAsr.addListener('modeChange', (ev) => {
        setAsrMode(ev.mode);
        if (ev.mode === 'local' && (convOnRef.current || voiceSessionRef.current?.recording)) {
          // Cloud failure fallback must be visible, never silent.
          message.warning(ev.message);
          if (convOnRef.current) setConvStatus(`本地模式 · ${ev.message}`);
        }
      }),
    );
    return () => {
      handles.forEach((p) => {
        void p.then((h) => h.remove());
      });
    };
  }, [message, stopConversation]);

  const handleSaveConfig = useCallback((next: LlmConfig) => {
    setLlmConfig(next);
    saveLlmConfig(next);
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
        message.success('已新建空白检查表');
      },
    });
  };

  const openAiPanel = useCallback((text: string) => {
    setAiInitialText(text);
    setAiInitialTextKey((key) => key + 1);
    setAiOpen(true);
  }, []);

  const toggleConversation = async () => {
    if (convOn) { await stopConversation(); return; }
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
    convEngineRef.current = new VoiceSessionEngine(chartData);
    alignerRef.current.reset();
    fallbackSeqRef.current = 0;
    setConvOn(true);
    setConvStatus('待唤醒 · 喊「小周小周」');
    try {
      await SherpaAsr.startListening({ continuous: true });
    } catch (err) {
      setConvOn(false);
      message.error(err instanceof Error ? err.message : '启动语音对话失败');
    }
  };

  const handleVoicePressStart = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (voicePhase !== 'idle') return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const recording = asrStatus.nativeSupported && (asrStatus.cloudKeySet || asrStatus.modelReady);
    voiceSessionRef.current = {
      startedAt: Date.now(),
      recording,
      segments: [],
      startY: event.clientY,
      swipeUp: false,
    };
    setPartialText('');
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

  const handleVoicePressEnd = async () => {
    const session = voiceSessionRef.current;
    if (!session || voicePhase !== 'holding') return;
    voiceSessionRef.current = null;
    const heldMs = Date.now() - session.startedAt;
    const openPanel = session.swipeUp;
    setSwipeUp(false);

    if (heldMs < SHORT_PRESS_MS) {
      setVoicePhase('idle');
      setPartialText('');
      if (session.recording) void SherpaAsr.stopListening().catch(() => undefined);
      message.info('长按语音录入：松手自动填入，上滑松手打开录入面板');
      return;
    }

    if (!session.recording) {
      setVoicePhase('idle');
      if (asrStatus.nativeSupported && !asrStatus.cloudKeySet && !asrStatus.modelReady) {
        message.warning('尚未填写百炼 API Key，请在设置中填写（或下载离线语音模型），或在面板内用键盘/输入法语音输入');
        setSettingsOpen(true);
      }
      openAiPanel('');
      return;
    }

    setVoicePhase('stopping');
    let stoppedText = '';
    try {
      const result = await SherpaAsr.stopListening();
      stoppedText = result.text.trim();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '停止语音识别失败');
    }
    const segments = [...session.segments];
    if (stoppedText && !segments.join('，').includes(stoppedText)) {
      segments.push(stoppedText);
    }
    const transcript = segments.join('，');
    setPartialText('');
    void refreshAsrStatus();

    // Swipe up (or nothing recognised): hand the transcript to the panel.
    if (openPanel || !transcript.trim()) {
      setVoicePhase('idle');
      openAiPanel(transcript);
      return;
    }

    // Direct release: generate rules and fill the chart without the panel.
    setVoicePhase('generating');
    try {
      const { result, summaryText, pdDefaultStripped } = await generateAndApplyEntry({
        inputText: transcript,
        config: llmConfig,
        currentChart: chartData,
        autoFillUnmentionedTeeth: llmConfig.autoFillUnmentionedTeeth,
        autoFillMentionedSites: llmConfig.autoFillMentionedSites,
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
  };

  const voiceHint =
    voicePhase === 'stopping'
      ? '正在识别…'
      : voicePhase === 'generating'
        ? '正在生成规则并填入…'
        : !asrStatus.nativeSupported
          ? '浏览器预览：松手进入录入面板'
          : !asrStatus.cloudKeySet && !asrStatus.modelReady
            ? '未填百炼 API Key，松手进入设置'
            : partialText || (asrMode === 'cloud' ? '云端识别中…' : '本地识别中…');
  const gestureHint =
    voicePhase === 'holding' && asrStatus.nativeSupported && (asrStatus.cloudKeySet || asrStatus.modelReady)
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
        <PerioChartBoard chartData={previewChart ?? chartData} hideRowLabels onToothChange={handleToothChange} />
      </ZoomableBoard>

      {voicePhase !== 'idle' && (
        <div className={`mobile-voice-overlay${swipeUp ? ' swipe-up' : ''}`}>
          <div>{voiceHint}</div>
          {gestureHint && <div className="mobile-voice-gesture">{gestureHint}</div>}
        </div>
      )}

      {IS_VOICE_APP && (
        <div className={`mobile-conv-bar${convOn ? ' on' : ''}`}>
          {convOn ? `${asrMode === 'cloud' ? '云端' : '本地'} · ${convStatus}` : convStatus}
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
                className={`mobile-fab mobile-fab-voice${convOn ? ' holding' : ''}`}
                aria-label="语音对话"
                onClick={() => void toggleConversation()}
              >
                <AudioOutlined />
              </button>
              <span>{convOn ? '结束对话' : '语音对话'}</span>
            </>
          ) : (
            <>
              <button
                type="button"
                className={`mobile-fab mobile-fab-voice${voicePhase !== 'idle' ? ' holding' : ''}`}
                aria-label="长按语音录入"
                onPointerDown={handleVoicePressStart}
                onPointerMove={handleVoicePressMove}
                onPointerUp={() => void handleVoicePressEnd()}
                onPointerCancel={() => void handleVoicePressEnd()}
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
