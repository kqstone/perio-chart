import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as AntdApp } from 'antd';
import {
  AudioOutlined,
  FileAddOutlined,
  FileTextOutlined,
  LockOutlined,
  QrcodeOutlined,
  RollbackOutlined,
  SettingOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import {
  ALL_PERIO_ITEMS,
  PerioChartBoard,
  createDefaultChartData,
  type ChartData,
  type ChartDisplayMode,
  type ToothData,
  type ToothFieldValue,
} from '@kqstone/perio-chart';
import {
  LocalChartLockAdapter,
  VoiceAuditDrawer,
  VoiceAuditStore,
  VoicePanel,
  buildVoiceTtsSystemAlert,
  deriveVoicePanelViewModel,
  generateChartSessionKey,
  resolveDisplayedVoiceCursor,
  useVoiceSessionController,
  voiceCursorToBoardCursor,
  type VoiceTtsConfig,
} from '@kqstone/perio-voice';
import {
  clearPreviousRound,
  type LlmConfig,
  type VoiceM3Config,
} from '@kqstone/perio-voice/llm';
import '@kqstone/perio-voice/styles.css';
import { AiEntryDrawer } from './components/AiEntryDrawer';
import { PerioDslFileModal } from './components/PerioDslFileModal';
import { QrExportModal } from './components/QrExportModal';
import { SettingsModal } from './components/SettingsModal';
import { VoiceSettingsTab } from './components/VoiceSettingsTab';
import { ZoomableBoard } from './components/ZoomableBoard';
import { SherpaAsr, isNativeAndroid, type AsrStatusResult } from './native/sherpaAsr';
import {
  CHART_META_KEY,
  ChartAutoSaver,
  type ChartSaveStatus,
} from './storage/chartAutoSaver';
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
} from './storage/localStore';
import {
  incrementLlmDailyUsage,
  loadLlmDailyUsage,
  loadVoiceM3Config,
  loadVoiceTtsConfig,
  saveVoiceM3Config,
  saveVoiceTtsConfig,
} from './storage/voiceLocalStore';
import {
  CapacitorAndroidTtsAdapter,
  CapacitorSherpaAsrRuntime,
} from './voice/capacitorAdapters';
import { computeMobileLayout, type MobileLayoutMode } from './voice/layoutMode';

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
 * Standalone voice Android mobile workspace (`VITE_VOICE_APP === '1'`).
 * Thin shell delegating orchestration to `@kqstone/perio-voice`'s
 * `useVoiceSessionController`, `VoicePanel`, and `VoiceAuditDrawer`.
 */
export function VoiceMobileWorkspace() {
  const { message, modal } = AntdApp.useApp();
  const layout = useViewportLayout();
  const [chartData, setChartData] = useState<ChartData>(() => loadStoredChart());
  const [undoSnapshot, setUndoSnapshot] = useState<ChartData | null>(null);
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(() => loadLlmConfig());
  const [chartDisplayMode, setChartDisplayMode] = useState<ChartDisplayMode>(() =>
    loadChartDisplayMode(),
  );
  const [m3Config, setM3Config] = useState<VoiceM3Config>(() => loadVoiceM3Config());
  const [ttsConfig, setTtsConfig] = useState<VoiceTtsConfig>(() => loadVoiceTtsConfig());
  const [saveStatus, setSaveStatus] = useState<ChartSaveStatus>({
    state: 'idle',
    revision: 0,
    retryCount: 0,
  });

  const [aiOpen, setAiOpen] = useState(false);
  const [aiInitialText, setAiInitialText] = useState('');
  const [aiInitialTextKey, setAiInitialTextKey] = useState(0);
  const [qrOpen, setQrOpen] = useState(false);
  const [perioFileOpen, setPerioFileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [loadedExts, setLoadedExts] = useState<LoadedMobileExtensionsResult>(() =>
    loadActiveMobileExtensions(),
  );
  const [nativeAsrStatus, setNativeAsrStatus] = useState<AsrStatusResult>({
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

  // Draft state for VoiceSettingsTab
  const [cloudKeyDraft, setCloudKeyDraft] = useState('');
  const [ttsDraft, setTtsDraft] = useState<VoiceTtsConfig>(ttsConfig);
  const [m3Draft, setM3Draft] = useState<VoiceM3Config>(m3Config);
  const [llmDraftForVoiceTab, setLlmDraftForVoiceTab] = useState<LlmConfig>(llmConfig);
  const [dailyLlmUsed, setDailyLlmUsed] = useState(0);

  const chartDataRef = useRef(chartData);
  useEffect(() => {
    chartDataRef.current = chartData;
  }, [chartData]);
  const [auditStore] = useState<VoiceAuditStore>(() => new VoiceAuditStore());
  const chartSessionKeyRef = useRef<string>(generateChartSessionKey());
  const lockAdapterRef = useRef<LocalChartLockAdapter>(
    new LocalChartLockAdapter({ watchStorageKey: CHART_META_KEY }),
  );
  const autoSaverRef = useRef<ChartAutoSaver | null>(null);
  const didMountChartSaveRef = useRef(false);
  const startedStandbyWakeRef = useRef(false);

  const openAiPanel = useCallback((text: string) => {
    setAiInitialText(text);
    setAiInitialTextKey((k) => k + 1);
    setAiOpen(true);
  }, []);

  const {
    controller,
    snapshot,
    waveformSamplesRef,
    waveformLastAtRef,
  } = useVoiceSessionController(() => ({
    asr: new CapacitorSherpaAsrRuntime(),
    tts: new CapacitorAndroidTtsAdapter(),
    editLock: lockAdapterRef.current,
    auditStore,
    initialChart: chartDataRef.current,
    chartSessionKey: chartSessionKeyRef.current,
    llmConfig,
    m3Config,
    ttsConfig,
    extensions: loadedExts.extensions,
    llmFallbackAvailable: true,
    getLlmDailyUsage: loadLlmDailyUsage,
    incrementLlmDailyUsage: (delta) => {
      incrementLlmDailyUsage(delta);
    },
    onChartCommit: (nextChart) => {
      setChartData(nextChart);
    },
    onFlushSave: () => {
      autoSaverRef.current?.flush();
    },
    onPauseSave: () => {
      autoSaverRef.current?.pause();
    },
    onNotify: (level, text) => {
      message[level](text);
    },
    onRequireSetup: () => {
      setSettingsOpen(true);
    },
    onLockLostModal: (st) => {
      const hasUnsaved = autoSaverRef.current?.hasPendingChanges() ?? false;
      modal.warning({
        title: '编辑锁已失效',
        content: hasUnsaved
          ? `${st.reasonText ?? '锁已丢失'}，已停止麦克风并暂停自动保存（当前存在未保存变更，请勿直接关闭页面）。`
          : `${st.reasonText ?? '锁已丢失'}，已停止麦克风并切为只读观察态。`,
      });
    },
    onOpenAiFallback: openAiPanel,
  }));

  const refreshExtensions = useCallback(() => {
    const next = loadActiveMobileExtensions();
    setLoadedExts(next);
    controller.setExtensions(next.extensions);
  }, [controller]);

  const refreshAsrStatus = useCallback(async () => {
    try {
      const raw = await SherpaAsr.getStatus();
      setNativeAsrStatus(raw);
    } catch {
      // Ignore outside native shell
    }
    await controller.refreshAsrStatus();
  }, [controller]);

  const refreshTtsStatus = useCallback(async () => {
    await controller.refreshTtsStatus();
  }, [controller]);

  // Keep controller synchronized with chart & config state
  useEffect(() => {
    controller.syncChart(chartData);
  }, [chartData, controller]);

  useEffect(() => {
    void refreshAsrStatus();
  }, [refreshAsrStatus]);

  // Attempt standby wake watch once native status reports ready + mic permission
  useEffect(() => {
    if (startedStandbyWakeRef.current || snapshot.convState !== 'off') return;
    if (!snapshot.asrStatus.supported) return;
    if (!snapshot.asrStatus.wakeWatchAvailable || !snapshot.asrStatus.hasMicPermission) return;
    startedStandbyWakeRef.current = true;
    void controller.tryStartStandbyWakeWatch();
  }, [
    controller,
    snapshot.asrStatus.hasMicPermission,
    snapshot.asrStatus.supported,
    snapshot.asrStatus.wakeWatchAvailable,
    snapshot.convState,
  ]);

  // Auto-saver lifecycle
  useEffect(() => {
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
            controller.replaceChart(fresh);
          },
        });
      },
      onSaveErrorExhausted: (msg) => {
        message.error(msg);
        controller.speakAnnouncement(buildVoiceTtsSystemAlert('save_failed', msg));
      },
    });
    saver.setChartSessionKey(chartSessionKeyRef.current);
    autoSaverRef.current = saver;
    setSaveStatus(saver.getStatus());

    const onPageHide = () => saver.flush();
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      saver.flush();
      saver.dispose();
      autoSaverRef.current = null;
    };
  }, [controller, message, modal]);

  useEffect(() => {
    return () => {
      lockAdapterRef.current.dispose();
    };
  }, []);

  useEffect(() => {
    if (!didMountChartSaveRef.current) {
      didMountChartSaveRef.current = true;
      return;
    }
    if (snapshot.editLockState.canEdit) {
      autoSaverRef.current?.schedule(chartData);
    }
  }, [chartData, snapshot.editLockState.canEdit]);

  const handleSaveConfig = useCallback(
    (next: LlmConfig) => {
      setLlmConfig(next);
      saveLlmConfig(next);
      controller.setLlmConfig(next);
    },
    [controller],
  );

  const handleChartDisplayModeChange = useCallback((next: ChartDisplayMode) => {
    setChartDisplayMode(next);
    saveChartDisplayMode(next);
  }, []);

  const handleOpenSettings = useCallback(
    (draft: LlmConfig) => {
      setCloudKeyDraft('');
      setTtsDraft(ttsConfig);
      setM3Draft(m3Config);
      setLlmDraftForVoiceTab(draft);
      setDailyLlmUsed(loadLlmDailyUsage());
      void refreshTtsStatus();
    },
    [m3Config, refreshTtsStatus, ttsConfig],
  );

  const handleSaveVoiceSettings = useCallback(async (): Promise<boolean> => {
    setTtsConfig(ttsDraft);
    saveVoiceTtsConfig(ttsDraft);
    controller.setTtsConfig(ttsDraft);

    setM3Config(m3Draft);
    saveVoiceM3Config(m3Draft);
    controller.setM3Config(m3Draft);

    if (cloudKeyDraft.trim() && isNativeAndroid()) {
      try {
        await SherpaAsr.setCloudApiKey({ apiKey: cloudKeyDraft.trim() });
        await refreshAsrStatus();
      } catch (err) {
        message.error(err instanceof Error ? err.message : '百炼 API Key 保存失败');
        return false;
      }
    }
    return true;
  }, [cloudKeyDraft, controller, m3Draft, message, refreshAsrStatus, ttsDraft]);

  const handleToothChange = useCallback(
    (fdi: number, field: keyof ToothData, value: ToothFieldValue) => {
      controller.patchTooth(fdi, field, value);
      const key = String(fdi);
      setChartData((prev) => ({
        ...prev,
        [key]: { ...prev[key], [field]: value },
      }));
    },
    [controller],
  );

  const handleApplyAiChart = useCallback(
    (nextChart: ChartData, summaryText: string) => {
      if (!snapshot.editLockState.canEdit) {
        message.warning('当前检查表已锁定只读，无法填入');
        return;
      }
      setUndoSnapshot(chartData);
      setChartData(nextChart);
      controller.replaceChart(nextChart);
      message.success(`已填入：${summaryText}`);
    },
    [chartData, controller, message, snapshot.editLockState.canEdit],
  );

  const handleUndo = () => {
    if (!snapshot.editLockState.canEdit) {
      message.warning('当前检查表已锁定只读，无法撤回');
      return;
    }
    if (!undoSnapshot) return;
    controller.replaceChart(undoSnapshot);
    setChartData(undoSnapshot);
    setUndoSnapshot(null);
    message.info('已撤回上一次操作');
  };

  const handleNewChart = () => {
    if (!snapshot.editLockState.canEdit) {
      message.warning('当前检查表已锁定只读，无法新建');
      controller.speakAnnouncement(buildVoiceTtsSystemAlert('readonly_locked'));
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
        chartSessionKeyRef.current = generateChartSessionKey();
        autoSaverRef.current?.setChartSessionKey(chartSessionKeyRef.current);
        controller.setChartSessionKey(chartSessionKeyRef.current);
        controller.replaceChart(fresh, { resetSession: true });
        clearPreviousRound();
        message.success('已新建空白检查表');
      },
    });
  };

  const handleToggleManualLock = useCallback(() => {
    const adapter = lockAdapterRef.current;
    if (adapter.getState().canEdit) {
      autoSaverRef.current?.flush();
      adapter.setManualLock(true);
      controller.speakAnnouncement(buildVoiceTtsSystemAlert('readonly_locked'));
    } else {
      adapter.setManualLock(false);
    }
  }, [controller]);

  const displayedVoiceCursor = useMemo(() => {
    if (!snapshot.voiceCursor) return null;
    if (snapshot.convState !== 'active' && snapshot.convState !== 'paused') return null;
    return resolveDisplayedVoiceCursor(
      snapshot.voiceCursor,
      snapshot.previewCursor
        ? { cursor: snapshot.previewCursor, lastWrite: snapshot.previewLastWrite ?? undefined }
        : null,
    );
  }, [snapshot.convState, snapshot.previewCursor, snapshot.previewLastWrite, snapshot.voiceCursor]);

  const boardExternalCursor = useMemo(
    () => (displayedVoiceCursor ? voiceCursorToBoardCursor(displayedVoiceCursor) : null),
    [displayedVoiceCursor],
  );

  const saveStatusMeta = useMemo(() => {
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
        convState: snapshot.convState,
        asrMode: snapshot.asrMode,
        wakeWatchAvailable: snapshot.asrStatus.wakeWatchAvailable,
        pauseReason: snapshot.pauseReason,
        ttsSpeaking: snapshot.ttsSpeaking,
        ttsText: snapshot.ttsSpeakingText,
        elapsedSec: snapshot.sessionElapsedSec,
        cursor: displayedVoiceCursor,
        committedChart: chartData,
        previewChart: snapshot.previewChart,
        rawTranscript: snapshot.rawTranscript,
        calibratedTranscript: snapshot.calibratedTranscript,
        isPartialTranscript: snapshot.isPartialTranscript,
        lastCommitSummary: snapshot.lastCommitSummary,
        recentCommits: snapshot.recentCommits,
        canUndo: snapshot.canUndoVoice,
        statusMessage: snapshot.convStatus,
        pendingAction: snapshot.pendingAction,
        pendingRemainingSec: snapshot.pendingRemainingSec,
        llmBusy: snapshot.llmBusy,
        mediumRiskWarnings: snapshot.mediumRiskWarnings,
        saveStatusLabel: saveStatusMeta.label,
        saveStatusTone: saveStatusMeta.tone,
        readOnly: !snapshot.editLockState.canEdit,
        readOnlyReason: snapshot.editLockState.reasonText,
      }),
    [chartData, displayedVoiceCursor, saveStatusMeta.label, saveStatusMeta.tone, snapshot],
  );

  const showVoicePanel = snapshot.convState === 'active' || snapshot.convState === 'paused';
  const convOn = snapshot.convState !== 'off';
  const shellClasses = [
    'mobile-shell',
    layout.isLandscape ? 'is-landscape' : 'is-portrait',
    layout.isCompactHeight ? 'compact-height' : '',
    'voice-app',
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
            chartData={snapshot.previewChart ?? chartData}
            readOnly={!snapshot.editLockState.canEdit}
            hideRowLabels={!layout.showLandscapeRowLabels}
            chartDisplayMode={chartDisplayMode}
            visibleItems={ALL_PERIO_ITEMS}
            externalCursor={boardExternalCursor}
            onManualCursorChange={(target) => controller.handleManualCursorChange(target)}
            onToothChange={handleToothChange}
          />
        </ZoomableBoard>

        {undoSnapshot && (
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
          onPause={() => void controller.pauseVoice()}
          onResume={() => void controller.enterDictation()}
          onStart={() => void controller.enterDictation()}
          onUndo={() => controller.undoVoice()}
          onEnd={() => void controller.toStandby()}
          onConfirmPending={() => controller.confirmPending()}
          onCancelPending={() => controller.cancelPending()}
          onRetryLlm={(raw, cal) => controller.retryLlmPending(raw, cal)}
          onAbortLlm={() => controller.abortLlm()}
          onOpenAiFallback={(text) => controller.openAiFromPending(text)}
        />
      )}

      {!showVoicePanel && !layout.isLandscape && (
        <div className={`mobile-standby-strip${convOn ? ' is-listening' : ''}`}>
          <span className="mobile-standby-dot" />
          <span className="mobile-standby-text">{snapshot.convStatus}</span>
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
              disabled={!snapshot.editLockState.canEdit}
              onClick={handleNewChart}
            >
              <FileAddOutlined />
            </button>
            <span>新建</span>
          </div>
          <div
            className={`mobile-fab-item${snapshot.convState === 'active' ? ' is-recording' : ' is-primary'}`}
          >
            <button
              type="button"
              className={`mobile-fab mobile-fab-voice${snapshot.convState === 'active' ? ' holding' : ''}`}
              aria-label="语音对话"
              disabled={!snapshot.editLockState.canEdit}
              onClick={() => void controller.toggleConversation()}
            >
              <AudioOutlined />
            </button>
            <span>
              {!snapshot.editLockState.canEdit
                ? '已锁定'
                : snapshot.convState === 'active'
                  ? '结束录入'
                  : '开始录入'}
            </span>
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
          <div className="mobile-fab-item">
            <button
              type="button"
              className={`mobile-fab${!snapshot.editLockState.canEdit ? ' is-locked' : ''}`}
              aria-label={snapshot.editLockState.canEdit ? '锁定只读' : '解锁编辑'}
              onClick={handleToggleManualLock}
            >
              {snapshot.editLockState.canEdit ? <UnlockOutlined /> : <LockOutlined />}
            </button>
            <span>{snapshot.editLockState.canEdit ? '锁定' : '已锁'}</span>
          </div>
        </div>

        {layout.isLandscape && (
          <div className={`mobile-rail-foot tone-${voicePanelModel.railStatusTone}`}>
            <span className="mobile-rail-foot-dot" />
            <span className="mobile-rail-foot-text">{voicePanelModel.railStatusLabel}</span>
          </div>
        )}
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
        asrStatus={nativeAsrStatus}
        onRefreshAsrStatus={refreshAsrStatus}
        onExtensionsChanged={refreshExtensions}
        onOpenModal={handleOpenSettings}
        onLlmDraftChange={setLlmDraftForVoiceTab}
        onSaveVoiceSettings={handleSaveVoiceSettings}
        voiceTabContent={
          <VoiceSettingsTab
            asrStatus={nativeAsrStatus}
            onRefreshAsrStatus={refreshAsrStatus}
            cloudKeyDraft={cloudKeyDraft}
            onCloudKeyDraftChange={setCloudKeyDraft}
            ttsDraft={ttsDraft}
            onTtsDraftChange={setTtsDraft}
            ttsStatus={snapshot.ttsStatus}
            onRefreshTtsStatus={refreshTtsStatus}
            m3Draft={m3Draft}
            onM3DraftChange={setM3Draft}
            llmDraft={llmDraftForVoiceTab}
            dailyLlmUsed={dailyLlmUsed}
            onOpenAuditDrawer={() => setAuditOpen(true)}
            onCloseModal={() => setSettingsOpen(false)}
          />
        }
      />

      <VoiceAuditDrawer
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        auditStore={auditStore}
      />
    </div>
  );
}
