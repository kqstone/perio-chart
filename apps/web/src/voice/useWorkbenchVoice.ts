import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as AntdApp } from 'antd';
import {
  DEFAULT_VOICE_M3_CONFIG,
  deriveVoicePanelViewModel,
  resolveDisplayedVoiceCursor,
  useVoiceSessionController,
  VoiceAuditStore,
  voiceCursorToBoardCursor,
  WebSpeechTtsAdapter,
  type VoiceAsrRuntimeDiagnostics,
  type VoiceAsrRuntimePort,
  type VoicePanelViewModel,
  type VoiceTtsConfig,
} from '@kqstone/perio-voice';
import {
  createDefaultChartData,
  type ChartData,
  type CursorTarget,
  type PerioCursorPosition,
} from '@kqstone/perio-chart';
import { isDesktopApp } from '../api';
import type { DesktopVoiceMainDiagnostics } from '../api/desktop';
import { ElectronDesktopAsrRuntime } from './electronAsrRuntime';
import {
  hasVoicePrivacyAck,
  loadAuditSaveTranscript,
  loadVoiceRawMicMode,
  loadVoiceTtsConfig,
  markVoicePrivacyAck,
  voiceAuditDbNameForUser,
} from './voiceLocalPrefs';
import { WorkbenchLockAdapter } from './workbenchLockAdapter';
import { deriveWorkbenchVoiceLock } from './workbenchVoiceLock';

export const VOICE_SETTINGS_CHANGED_EVENT = 'perio:voice-settings-changed';
export const VOICE_OPEN_SETTINGS_EVENT = 'perio:open-voice-settings';

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export interface UseWorkbenchVoiceOptions {
  /** Whether voice feature is allowed/available for the current user (D9A). */
  available: boolean;
  /**
   * Whether the underlying ASR runtime (desktop IPC bridge or web capture/relay)
   * may be instantiated. When false (master switch off), a no-op stub is used
   * and no voice listeners/IPC/wake watch are attached. Defaults to true so
   * async web whitelist checks can flip `available` from false -> true later.
   */
  runtimeEnabled?: boolean;
  /** User id used for per-user IndexedDB audit store and local prefs isolation (D8A). */
  userId?: string | null;
  /** Whether a regular (non-merged) chart is currently open. */
  hasChart: boolean;
  /** Whether the merged (read-only) view is active. */
  isMergedView: boolean;
  /** Patient lock mode from the workbench (null = undecided, treated as editable like manual editing). */
  lockMode: 'editor' | 'readonly' | null;
  /** Account-level edit permission (default true; no backend source yet). */
  editPermission?: boolean;
  /** Chart identifier (triggers session reset when switching charts). */
  chartId: string | null;
  /** Current chart data ref. */
  latestChartDataRef: React.MutableRefObject<ChartData>;
  /** Reactive committed chart snapshot used for rendering voice panel site cards. */
  committedChart?: ChartData;
  /** True when the patient edit lock was lost due to takeover by another session. */
  lockLost?: boolean;
  /** Save status label for VoicePanel footer. */
  saveStatusLabel?: string;
  /** Optional Web runtime factory (injected by Phase 3 when running in browser). */
  createWebAsrRuntime?: () => VoiceAsrRuntimePort;
  /** Commit chart data produced by voice rule engine (sets audit_source='voice_dsl'). */
  onCommitChart: (nextChart: ChartData) => void;
  /** Flush pending auto-saves on pause/standby/lock loss. */
  onFlushSave: () => void;
  /** Optional callback to open settings page directly to the Voice tab. */
  onRequireSetup?: () => void;
  /** Optional callback invoked right before opening the voice dock panel (e.g. close competing dock). */
  onBeforePanelOpen?: () => void;
}

export interface WorkbenchVoiceDiagnostics {
  convState: 'off' | 'standby' | 'active' | 'paused';
  asrMode: 'cloud' | 'local';
  ttsSpeaking: boolean;
  echoGateState: 'open' | 'tts_speaking' | 'tail_guard';
  runtime: VoiceAsrRuntimeDiagnostics | null;
  main: DesktopVoiceMainDiagnostics | null;
}

export interface UseWorkbenchVoiceResult {
  available: boolean;
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  auditOpen: boolean;
  setAuditOpen: (open: boolean) => void;
  privacyModalOpen: boolean;
  confirmPrivacyAndStart: () => void;
  cancelPrivacyModal: () => void;
  auditStore: VoiceAuditStore;
  panelModel: VoicePanelViewModel;
  diagnostics: WorkbenchVoiceDiagnostics;
  waveformSamplesRef: React.MutableRefObject<number[]>;
  waveformLastAtRef: React.MutableRefObject<number>;
  externalCursor: PerioCursorPosition | null;
  handleManualCursorChange: (target: CursorTarget | null) => void;
  toggleVoicePanel: () => void;
  closeVoicePanel: () => void;
  startVoice: () => void;
  pauseVoice: () => void;
  resumeVoice: () => void;
  endVoice: () => void;
  undoVoice: () => void;
  confirmPending: () => void;
  cancelPending: () => void;
  convState: 'off' | 'standby' | 'active' | 'paused';
  asrMode: 'cloud' | 'local';
}

class DisabledAsrRuntime implements VoiceAsrRuntimePort {
  async getStatus() {
    return {
      supported: false,
      listening: false,
      mode: 'local' as const,
      voicePhase: 'dictation' as const,
      cloudReady: false,
      modelReady: false,
      hasMicPermission: false,
      wakeWatchAvailable: false,
      unavailableReason: '当前环境未启用语音录入',
    };
  }
  async startDictation() {
    return { started: false };
  }
  async startWakeWatch() {
    return { started: false, wakeWatchAvailable: false };
  }
  async resumeDictation() {
    return { started: false };
  }
  async pauseDictation() {
    return { paused: true, cloudDisconnected: true, wakeWatchAvailable: false };
  }
  async stop() {
    return { text: '' };
  }
  onPartial() {
    return () => {};
  }
  onSegment() {
    return () => {};
  }
  onFinal() {
    return () => {};
  }
  onVolume() {
    return () => {};
  }
  onModeChange() {
    return () => {};
  }
  onWakeDetected() {
    return () => {};
  }
  onAutoPaused() {
    return () => {};
  }
  onError() {
    return () => {};
  }
  onStateChange() {
    return () => {};
  }
}

export function useWorkbenchVoice(options: UseWorkbenchVoiceOptions): UseWorkbenchVoiceResult {
  const { message } = AntdApp.useApp();
  const [panelOpen, setPanelOpen] = useState(false);
  const panelOpenRef = useRef(false);
  useEffect(() => {
    panelOpenRef.current = panelOpen;
  }, [panelOpen]);
  const [auditOpen, setAuditOpen] = useState(false);
  const [privacyModalOpen, setPrivacyModalOpen] = useState(false);
  const pendingStartActionRef = useRef<'start' | 'resume' | null>(null);

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const lockView = useMemo(
    () =>
      deriveWorkbenchVoiceLock({
        editPermission: options.editPermission ?? true,
        hasChart: options.hasChart,
        isMergedView: options.isMergedView,
        lockMode: options.lockMode,
        lockLost: Boolean(options.lockLost),
      }),
    [
      options.editPermission,
      options.hasChart,
      options.isMergedView,
      options.lockMode,
      options.lockLost,
    ],
  );
  const lockViewRef = useRef(lockView);
  useEffect(() => {
    lockViewRef.current = lockView;
  }, [lockView]);

  const [lockAdapter] = useState(() => new WorkbenchLockAdapter());

  const auditStore = useMemo(
    () => new VoiceAuditStore({ dbName: voiceAuditDbNameForUser(options.userId) }),
    [options.userId],
  );

  const runtimeEnabled = options.runtimeEnabled ?? true;

  const [asrRuntime] = useState<VoiceAsrRuntimePort>(() => {
    if (!runtimeEnabled) {
      return new DisabledAsrRuntime();
    }
    if (isDesktopApp && typeof window !== 'undefined' && window.perioApi) {
      return new ElectronDesktopAsrRuntime({
        api: window.perioApi,
        getRawMicMode: () => loadVoiceRawMicMode(options.userId),
      });
    }
    if (options.createWebAsrRuntime) {
      return options.createWebAsrRuntime();
    }
    return new DisabledAsrRuntime();
  });

  const [ttsAdapter] = useState(() => new WebSpeechTtsAdapter());

  // Keep ElectronDesktopAsrRuntime's raw-mic preference reader aligned with the active userId.
  useEffect(() => {
    if (asrRuntime instanceof ElectronDesktopAsrRuntime) {
      asrRuntime.setGetRawMicMode(() => loadVoiceRawMicMode(options.userId));
    }
  }, [asrRuntime, options.userId]);

  const initialTtsConfig = useMemo(
    () => loadVoiceTtsConfig(options.userId),
    [options.userId],
  );
  const initialSaveTranscript = useMemo(
    () => loadAuditSaveTranscript(options.userId),
    [options.userId],
  );

  const { controller, snapshot, waveformSamplesRef, waveformLastAtRef } =
    useVoiceSessionController(() => ({
      asr: asrRuntime,
      tts: ttsAdapter,
      editLock: lockAdapter,
      auditStore,
      initialChart: options.latestChartDataRef.current ?? createDefaultChartData(),
      chartSessionKey: options.chartId ? `cs-${options.chartId}` : 'cs-none',
      // D6A: Web & Desktop MVP run rule engine + M3 safety kernel only (no LLM fallback).
      llmFallbackAvailable: false,
      ttsConfig: initialTtsConfig,
      m3Config: {
        ...DEFAULT_VOICE_M3_CONFIG,
        auditSaveTranscript: initialSaveTranscript,
      },
      onChartCommit: (nextChart) => {
        optionsRef.current.onCommitChart(nextChart);
      },
      onFlushSave: () => {
        optionsRef.current.onFlushSave();
      },
      onPauseSave: () => {
        optionsRef.current.onFlushSave();
      },
      onNotify: (level, text) => {
        if (level === 'error') message.error(text);
        else if (level === 'warning') message.warning(text);
        else if (level === 'success') message.success(text);
        else message.info(text);
      },
      onRequireSetup: () => {
        optionsRef.current.onRequireSetup?.();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new Event(VOICE_OPEN_SETTINGS_EVENT));
        }
      },
    }));

  // Refresh ASR status when availability changes (e.g. after Web whitelist fetch).
  useEffect(() => {
    if (!options.available) return;
    void controller.refreshAsrStatus();
  }, [controller, options.available]);

  // Attempt standby wake-word watch once desktop offline model + runtime are ready
  // on an editable chart (mirrors mobile VoiceMobileWorkspace behavior).
  const startedStandbyWakeRef = useRef(false);
  useEffect(() => {
    if (snapshot.convState !== 'off') return;
    if (!options.available || !lockView.canEdit) return;
    if (!snapshot.asrStatus.supported || !snapshot.asrStatus.wakeWatchAvailable) return;
    if (!snapshot.asrStatus.hasMicPermission) return;
    if (startedStandbyWakeRef.current) return;
    startedStandbyWakeRef.current = true;
    void controller.tryStartStandbyWakeWatch().finally(() => {
      if (controller.getSnapshot().convState === 'off') {
        startedStandbyWakeRef.current = false;
      }
    });
  }, [
    controller,
    options.available,
    lockView.canEdit,
    snapshot.asrStatus.hasMicPermission,
    snapshot.asrStatus.supported,
    snapshot.asrStatus.wakeWatchAvailable,
    snapshot.convState,
  ]);

  // Auto-open voice dock and sync chart when wake word activates dictation.
  const prevConvStateRef = useRef(snapshot.convState);
  useEffect(() => {
    const prev = prevConvStateRef.current;
    prevConvStateRef.current = snapshot.convState;
    if (prev !== 'active' && snapshot.convState === 'active') {
      optionsRef.current.onBeforePanelOpen?.();
      controller.syncChart(optionsRef.current.latestChartDataRef.current);
      setPanelOpen(true);
    }
  }, [controller, snapshot.convState]);

  // Poll lightweight privacy-safe capture/main diagnostics while voice panel is open.
  const [runtimeDiag, setRuntimeDiag] = useState<VoiceAsrRuntimeDiagnostics | null>(null);
  const [mainDiag, setMainDiag] = useState<DesktopVoiceMainDiagnostics | null>(null);
  useEffect(() => {
    if (!panelOpen || !options.available) return;
    let alive = true;
    const poll = () => {
      const rt = asrRuntime;
      setRuntimeDiag(rt?.getDiagnostics?.() ?? null);
      if (rt instanceof ElectronDesktopAsrRuntime) {
        const cached = rt.getMainDiagnostics();
        if (cached) setMainDiag(cached);
      }
      if (isDesktopApp && window.perioApi?.voiceStatus) {
        void window.perioApi
          .voiceStatus({ checkServer: false })
          .then((st) => {
            if (alive) setMainDiag(st.diagnostics ?? null);
          })
          .catch(() => undefined);
      }
    };
    poll();
    const timer = setInterval(poll, 600);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [asrRuntime, options.available, panelOpen]);

  // Listen to settings updates (TTS, transcript retention, API key, channel mode, model download).
  useEffect(() => {
    if (!runtimeEnabled) return;
    const onSettingsChanged = () => {
      const uid = optionsRef.current.userId;
      const nextTts: VoiceTtsConfig = loadVoiceTtsConfig(uid);
      controller.setTtsConfig(nextTts);
      controller.setM3Config({
        ...DEFAULT_VOICE_M3_CONFIG,
        auditSaveTranscript: loadAuditSaveTranscript(uid),
      });
      if (optionsRef.current.available) {
        void controller.refreshAsrStatus();
      }
    };
    window.addEventListener(VOICE_SETTINGS_CHANGED_EVENT, onSettingsChanged);
    return () => window.removeEventListener(VOICE_SETTINGS_CHANGED_EVENT, onSettingsChanged);
  }, [controller, runtimeEnabled]);

  // Sync active chart changes into the controller (pauses dictation cleanly on switch).
  const prevChartIdRef = useRef<string | null>(options.chartId);
  useEffect(() => {
    if (prevChartIdRef.current === options.chartId) return;
    prevChartIdRef.current = options.chartId;
    if (controller.getSnapshot().convState === 'active') {
      void controller.pauseVoice();
    }
    controller.replaceChart(options.latestChartDataRef.current ?? createDefaultChartData(), {
      resetSession: true,
    });
    if (options.chartId) {
      controller.setChartSessionKey(`cs-${options.chartId}`);
    }
  }, [controller, options.chartId, options.latestChartDataRef]);

  // Sync edit lock state (patient lock takeover, merged view readonly, no active chart).
  useEffect(() => {
    lockAdapter.syncLock({
      canEdit: lockView.canEdit,
      mode: lockView.mode,
      reasonText: lockView.reasonText,
      reasonCode: lockView.reason ?? undefined,
      lost: lockView.lost,
    });
  }, [lockAdapter, lockView]);

  // Dispose underlying ASR runtime on unmount.
  useEffect(() => {
    return () => {
      const rt = asrRuntime as { dispose?: () => void };
      rt.dispose?.();
    };
  }, [asrRuntime]);

  // Force disconnect cloud WS on pagehide / unload (Plan §4.2).
  useEffect(() => {
    if (!runtimeEnabled) return;
    const onPageHide = () => {
      if (controller.getSnapshot().convState === 'active') {
        controller.handleBackgroundPause();
      }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [controller, runtimeEnabled]);

  const executeStart = useCallback(async () => {
    optionsRef.current.onBeforePanelOpen?.();
    setPanelOpen(true);
    controller.syncChart(optionsRef.current.latestChartDataRef.current);
    await controller.refreshAsrStatus();
    await controller.enterDictation();
  }, [controller]);

  const requestStartWithPrivacyCheck = useCallback(
    (kind: 'start' | 'resume') => {
      if (!optionsRef.current.available) return;
      const view = lockViewRef.current;
      if (!view.canEdit) {
        message.warning(view.reasonText || '当前检查表为只读状态，无法语音录入');
        return;
      }
      // Defensive: resync the controller if its snapshot drifted from the workbench view.
      if (!controller.getSnapshot().editLockState.canEdit) {
        console.warn('[voice] edit-lock snapshot drifted from workbench state; resyncing');
        controller.attach();
        controller.resyncEditLock();
      }
      if (!hasVoicePrivacyAck(optionsRef.current.userId)) {
        pendingStartActionRef.current = kind;
        setPrivacyModalOpen(true);
        return;
      }
      void executeStart();
    },
    [controller, executeStart, message],
  );

  const confirmPrivacyAndStart = useCallback(() => {
    markVoicePrivacyAck(optionsRef.current.userId);
    setPrivacyModalOpen(false);
    const pending = pendingStartActionRef.current;
    pendingStartActionRef.current = null;
    if (pending) void executeStart();
  }, [executeStart]);

  const cancelPrivacyModal = useCallback(() => {
    pendingStartActionRef.current = null;
    setPrivacyModalOpen(false);
  }, []);

  const pauseVoice = useCallback(() => {
    void controller.pauseVoice();
  }, [controller]);

  const endVoice = useCallback(() => {
    void controller.toStandby();
  }, [controller]);

  const undoVoice = useCallback(() => {
    controller.undoVoice();
  }, [controller]);

  const confirmPending = useCallback(() => {
    controller.confirmPending();
  }, [controller]);

  const cancelPending = useCallback(() => {
    controller.cancelPending();
  }, [controller]);

  const closeVoicePanel = useCallback(() => {
    setPanelOpen(false);
    if (controller.getSnapshot().convState === 'active') {
      void controller.pauseVoice();
    }
  }, [controller]);

  const toggleVoicePanel = useCallback(() => {
    if (!optionsRef.current.available) return;
    if (panelOpenRef.current) {
      closeVoicePanel();
      return;
    }
    optionsRef.current.onBeforePanelOpen?.();
    setPanelOpen(true);
  }, [closeVoicePanel]);

  // Global Alt+V shortcut (start / pause / resume) — ignores editable text fields.
  useEffect(() => {
    if (!options.available) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'v') return;
      if (isEditableKeyboardTarget(e.target)) return;
      e.preventDefault();
      const state = controller.getSnapshot().convState;
      if (state === 'active') {
        void controller.pauseVoice();
      } else if (state === 'paused') {
        requestStartWithPrivacyCheck('resume');
      } else {
        requestStartWithPrivacyCheck('start');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controller, options.available, requestStartWithPrivacyCheck]);

  const displayedCursor = useMemo(() => {
    if (snapshot.convState !== 'active' && snapshot.convState !== 'paused') return null;
    if (!snapshot.voiceCursor) return null;
    if (snapshot.previewCursor) {
      return resolveDisplayedVoiceCursor(snapshot.voiceCursor, {
        cursor: snapshot.previewCursor,
        lastWrite: snapshot.previewLastWrite ?? undefined,
      });
    }
    return snapshot.voiceCursor;
  }, [snapshot.convState, snapshot.previewCursor, snapshot.previewLastWrite, snapshot.voiceCursor]);

  const externalCursor = useMemo<PerioCursorPosition | null>(() => {
    if (!panelOpen || snapshot.convState !== 'active' || !displayedCursor) return null;
    return voiceCursorToBoardCursor(displayedCursor);
  }, [displayedCursor, panelOpen, snapshot.convState]);

  const handleManualCursorChange = useCallback(
    (target: CursorTarget | null) => {
      if (!target) return;
      if (controller.getSnapshot().convState === 'active') {
        controller.handleManualCursorChange(target);
      }
    },
    [controller],
  );

  const panelModel = useMemo(
    () =>
      deriveVoicePanelViewModel({
        convState: snapshot.convState,
        asrMode: snapshot.asrMode,
        wakeWatchAvailable: snapshot.asrStatus.wakeWatchAvailable,
        pauseReason: snapshot.pauseReason,
        ttsSpeaking: snapshot.ttsSpeaking,
        ttsText: snapshot.ttsSpeakingText,
        elapsedSec: snapshot.sessionElapsedSec,
        cursor: displayedCursor,
        committedChart: options.committedChart ?? createDefaultChartData(),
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
        llmBusy: false,
        mediumRiskWarnings: snapshot.mediumRiskWarnings,
        saveStatusLabel: options.saveStatusLabel,
        readOnly: !snapshot.editLockState.canEdit,
        readOnlyReason: snapshot.editLockState.reasonText,
        shortcutHint: 'Alt+V 开始 / 暂停 / 恢复',
      }),
    [displayedCursor, options.committedChart, options.saveStatusLabel, snapshot],
  );

  const diagnostics = useMemo<WorkbenchVoiceDiagnostics>(
    () => ({
      convState: snapshot.convState,
      asrMode: snapshot.asrMode,
      ttsSpeaking: snapshot.ttsSpeaking,
      echoGateState: controller.getEchoGateState(),
      runtime: runtimeDiag,
      main: mainDiag,
    }),
    [controller, mainDiag, runtimeDiag, snapshot.asrMode, snapshot.convState, snapshot.ttsSpeaking],
  );

  return {
    available: options.available,
    panelOpen,
    setPanelOpen,
    auditOpen,
    setAuditOpen,
    privacyModalOpen,
    confirmPrivacyAndStart,
    cancelPrivacyModal,
    auditStore,
    panelModel,
    diagnostics,
    waveformSamplesRef,
    waveformLastAtRef,
    externalCursor,
    handleManualCursorChange,
    toggleVoicePanel,
    closeVoicePanel,
    startVoice: () => requestStartWithPrivacyCheck('start'),
    pauseVoice,
    resumeVoice: () => requestStartWithPrivacyCheck('resume'),
    endVoice,
    undoVoice,
    confirmPending,
    cancelPending,
    convState: snapshot.convState,
    asrMode: snapshot.asrMode,
  };
}
