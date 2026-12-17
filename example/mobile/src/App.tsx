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
  createDefaultChartData,
  type ChartData,
  type ToothData,
  type ToothFieldValue,
} from '../../../src/index';
import '../../../src/PerioChart.css';
import './mobile.css';
import { AiEntryDrawer } from './components/AiEntryDrawer';
import { QrExportModal } from './components/QrExportModal';
import { SettingsModal } from './components/SettingsModal';
import { ZoomableBoard } from './components/ZoomableBoard';
import { SherpaAsr, type AsrStatusResult } from './native/sherpaAsr';
import {
  loadLlmConfig,
  loadStoredChart,
  saveLlmConfig,
  saveStoredChart,
  type LlmConfig,
} from './storage/localStore';

const SHORT_PRESS_MS = 300;

type VoicePhase = 'idle' | 'holding' | 'stopping';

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
    downloading: false,
    listening: false,
    hasMicPermission: false,
    modelDir: '',
  });

  const [voicePhase, setVoicePhase] = useState<VoicePhase>('idle');
  const [partialText, setPartialText] = useState('');
  const voiceSessionRef = useRef<{
    startedAt: number;
    recording: boolean;
    segments: string[];
  } | null>(null);

  const refreshAsrStatus = useCallback(async () => {
    try {
      const next = await SherpaAsr.getStatus();
      setAsrStatus(next);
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

  // ASR events for the hold-to-talk session only; the drawer keeps its own
  // listeners for in-panel dictation.
  useEffect(() => {
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [];
    handles.push(
      SherpaAsr.addListener('partialResult', (ev) => {
        if (voiceSessionRef.current?.recording) setPartialText(ev.text);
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

  const handleVoicePressStart = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (voicePhase !== 'idle') return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const recording = asrStatus.nativeSupported && asrStatus.modelReady;
    voiceSessionRef.current = { startedAt: Date.now(), recording, segments: [] };
    setPartialText('');
    setVoicePhase('holding');
    if (recording) {
      void SherpaAsr.startListening().catch((err: unknown) => {
        if (voiceSessionRef.current) voiceSessionRef.current.recording = false;
        message.error(err instanceof Error ? err.message : '启动语音识别失败');
      });
    }
  };

  const handleVoicePressEnd = async () => {
    const session = voiceSessionRef.current;
    if (!session || voicePhase !== 'holding') return;
    voiceSessionRef.current = null;
    const heldMs = Date.now() - session.startedAt;

    if (heldMs < SHORT_PRESS_MS) {
      setVoicePhase('idle');
      setPartialText('');
      if (session.recording) void SherpaAsr.stopListening().catch(() => undefined);
      message.info('长按语音录入，松手进入录入面板');
      return;
    }

    if (!session.recording) {
      setVoicePhase('idle');
      if (asrStatus.nativeSupported && !asrStatus.modelReady) {
        message.warning('尚未下载离线语音模型，可在面板内前往设置下载，或用键盘/输入法语音输入');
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
    setPartialText('');
    setVoicePhase('idle');
    void refreshAsrStatus();
    openAiPanel(segments.join('，'));
  };

  const voiceHint = !asrStatus.nativeSupported
    ? '浏览器预览：松手进入录入面板'
    : !asrStatus.modelReady
      ? '离线语音模型未下载，松手进入录入面板'
      : partialText || '正在聆听，松手进入录入面板…';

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
        <PerioChartBoard chartData={chartData} hideRowLabels onToothChange={handleToothChange} />
      </ZoomableBoard>

      {voicePhase !== 'idle' && <div className="mobile-voice-overlay">{voiceHint}</div>}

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
            onPointerUp={() => void handleVoicePressEnd()}
            onPointerCancel={() => void handleVoicePressEnd()}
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
        asrStatus={asrStatus}
        onOpenSettings={() => setSettingsOpen(true)}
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
