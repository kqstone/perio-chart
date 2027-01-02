/**
 * Headless, framework-free voice session controller shared across Android, Web, and Desktop.
 *
 * Centralizes orchestration previously embedded in `apps/mobile/src/App.tsx`:
 * - `VoiceSessionEngine` + `VoicePreviewAligner`
 * - `VoiceTtsScheduler` + `VoiceEchoGate` + `VoiceTtsDegradeNotice`
 * - `VoiceIdleAutoPauseMonitor` (host fallback, idempotent with native `autoPaused`)
 * - Optional `VoiceLlmFallbackController` (P1A/P3A/P4A)
 * - `VoiceAsrRuntimePort` + `VoiceTtsPort` + `VoiceEditLockPort` + `VoiceAuditStore`
 * - Pending confirmation countdown paused during TTS playback and resumed after `tailGuardMs`
 *
 * Zero React or DOM dependencies so every transition is unit-testable in Node Vitest.
 */
import type { ChartData, CursorTarget, ToothData, ToothFieldValue } from '@kqstone/perio-chart';
import type { DslExtension } from '@kqstone/perio-chart/dsl';
import {
  VOICE_ACTIVITY_RMS_THRESHOLD,
  VoicePreviewAligner,
  VoiceSessionEngine,
  normalizeVoiceTranscript,
  type VoiceCursor,
  type VoiceProtocolEvent,
} from '../engine/voice';
import { boardCursorToVoiceCursorPatch } from '../engine/voiceCursor';
import type { VoiceDslSiteWrite } from '../engine/voiceDslBridge';
import type { VoicePendingAction } from '../engine/voiceRisk';
import {
  DEFAULT_VOICE_TTS_CONFIG,
  VoiceEchoGate,
  VoiceTtsDegradeNotice,
  VoiceTtsScheduler,
  buildVoiceTtsAnnouncement,
  buildVoiceTtsSystemAlert,
  type VoiceTtsAnnouncement,
  type VoiceTtsConfig,
} from '../engine/voiceTts';
import {
  getPreviousRound,
  setPreviousRound,
} from '../llm/entryContext';
import {
  DEFAULT_LLM_CONFIG,
  DEFAULT_VOICE_M3_CONFIG,
  resolveLlmFallbackEnabled,
  type LlmConfig,
  type VoiceM3Config,
} from '../llm/types';
import {
  VoiceLlmFallbackController,
  hasCellConflict,
  shouldRouteToLlmFallback,
} from '../llm/voiceLlmFallback';
import type { VoiceAuditEventType, VoiceAuditStore } from '../audit/voiceAuditStore';
import type { VoiceAsrRuntimePort, VoiceAsrStatus } from '../ports/asrRuntime';
import type { EditLockState, VoiceEditLockPort } from '../ports/editLock';
import type { VoiceTtsPort, VoiceTtsStatus } from '../ports/tts';
import {
  formatLastCommitSummary,
  type VoiceHistoryItem,
  type VoiceLastCommitSummary,
  type VoicePauseUiReason,
} from '../ui/voicePanelModel';
import { createWaveformBuffer, pushWaveformSample } from '../ui/waveform';

export type VoiceControllerConvState = 'off' | 'standby' | 'active' | 'paused';

export const VOICE_STATUS_TEXT = {
  standbyWake: '待机 · 喊「小周小周」或点按钮开始录入',
  standbyNoWake: '本地模型未下载，唤醒词不可用，点按钮开始录入',
  autoPaused: '已自动暂停（30秒无录入，云端已断开，说「小周继续」恢复）',
  autoPausedNoModel: '已自动暂停（30秒无录入，云端已断开；本地模型未下载，只能点按钮恢复）',
  bgPaused: '已暂停（切换后台，云端已断开，切回后说「小周继续」或点按钮恢复）',
  bgPausedNoModel: '已暂停（切换后台，云端已断开；本地模型未下载，切回后点按钮恢复）',
  manualPaused: '已暂停（云端已断开，说「小周继续」或「小周小周」恢复）',
  manualPausedNoModel: '已暂停（云端已断开；本地模型未下载，只能点按钮恢复）',
  dictating: '录入中 · 直接报数，说「暂停」可暂停（暂停即断开云端，30秒无录入自动暂停）',
} as const;

function cloneChartSnapshot(chart: ChartData): ChartData {
  return JSON.parse(JSON.stringify(chart)) as ChartData;
}

export interface VoiceSessionControllerSnapshot {
  convState: VoiceControllerConvState;
  convStatus: string;
  pauseReason?: VoicePauseUiReason;
  asrStatus: VoiceAsrStatus;
  asrMode: 'cloud' | 'local';
  ttsStatus: VoiceTtsStatus;
  ttsSpeaking: boolean;
  ttsSpeakingText: string | null;
  editLockState: EditLockState;
  voiceCursor: VoiceCursor | null;
  previewChart: ChartData | null;
  previewCursor: VoiceCursor | null;
  previewLastWrite: VoiceDslSiteWrite | null;
  sessionElapsedSec: number;
  rawTranscript: string;
  calibratedTranscript: string;
  isPartialTranscript: boolean;
  lastCommitSummary: VoiceLastCommitSummary | null;
  recentCommits: VoiceHistoryItem[];
  canUndoVoice: boolean;
  llmBusy: boolean;
  pendingAction: VoicePendingAction | null;
  pendingRemainingSec: number;
  mediumRiskWarnings: string[];
}

export interface VoiceSessionControllerDeps {
  asr: VoiceAsrRuntimePort;
  tts: VoiceTtsPort;
  editLock: VoiceEditLockPort;
  auditStore: VoiceAuditStore;
  initialChart: ChartData;
  chartSessionKey?: string;
  llmConfig?: LlmConfig;
  m3Config?: VoiceM3Config;
  ttsConfig?: VoiceTtsConfig;
  extensions?: readonly DslExtension[];
  /** Host-provided clock for deterministic testing. */
  now?: () => number;
  /** Disable setInterval timers when testing manually (default true). */
  enableTimers?: boolean;
  /** Whether LLM fallback feature is enabled on this platform (default true). */
  llmFallbackAvailable?: boolean;
  /** Daily quota helpers (optional; defaults to 0 / noop). */
  getLlmDailyUsage?: () => number;
  incrementLlmDailyUsage?: (delta: number) => void;
  /** Host callbacks */
  onChartCommit: (nextChart: ChartData) => void;
  onFlushSave?: () => void;
  onPauseSave?: () => void;
  onNotify?: (level: 'info' | 'warning' | 'error' | 'success', text: string) => void;
  onRequireSetup?: () => void;
  onLockLostModal?: (state: EditLockState) => void;
  onOpenAiFallback?: (text: string) => void;
  onExternalVolume?: (ev: { rms: number; level: number; elapsedMs: number }) => void;
  onExternalStateChange?: (ev: { listening: boolean; mode?: 'cloud' | 'local'; timedOut?: boolean }) => void;
  onExternalFinal?: (ev: { text: string; timedOut?: boolean }) => void;
  onExternalPartial?: (text: string) => void;
  isHoldRecording?: () => boolean;
  /**
   * Bind ports in the constructor (default true). React hosts pass false and
   * call `attach()`/`detach()` from effects so StrictMode remounts stay live.
   */
  autoAttach?: boolean;
}

export class VoiceSessionController {
  readonly waveformSamplesRef: { current: number[] } = { current: createWaveformBuffer() };
  readonly waveformLastAtRef: { current: number } = { current: 0 };

  private readonly asr: VoiceAsrRuntimePort;
  private readonly tts: VoiceTtsPort;
  private readonly editLock: VoiceEditLockPort;
  private readonly auditStore: VoiceAuditStore;
  private readonly now: () => number;
  private readonly enableTimers: boolean;
  private readonly llmFallbackAvailable: boolean;
  private readonly getLlmDailyUsage: () => number;
  private readonly incrementLlmDailyUsage: (delta: number) => void;
  private readonly deps: VoiceSessionControllerDeps;

  private engine: VoiceSessionEngine | null = null;
  private readonly aligner = new VoicePreviewAligner();
  private readonly ttsScheduler = new VoiceTtsScheduler();
  private readonly echoGate: VoiceEchoGate;
  private readonly degradeNotice = new VoiceTtsDegradeNotice();
  private readonly llmCtrl = new VoiceLlmFallbackController();

  private chart: ChartData;
  private chartSessionKey: string;
  private llmConfig: LlmConfig;
  private m3Config: VoiceM3Config;
  private ttsConfig: VoiceTtsConfig;
  private extensions: readonly DslExtension[];
  private activeTtsUtteranceId: string | null = null;
  private fallbackSeq = 0;
  private historySeq = 0;
  private disposed = false;
  private bound = false;

  private snapshot: VoiceSessionControllerSnapshot;
  private readonly listeners = new Set<(snap: VoiceSessionControllerSnapshot) => void>();
  private unsubs: Array<() => void> = [];
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  private autoPauseTimer: ReturnType<typeof setInterval> | null = null;
  private pendingTimer: ReturnType<typeof setInterval> | null = null;
  private echoGateReleaseTimer: ReturnType<typeof setTimeout> | null = null;
  private echoGateWatchdogTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: VoiceSessionControllerDeps) {
    this.deps = deps;
    this.asr = deps.asr;
    this.tts = deps.tts;
    this.editLock = deps.editLock;
    this.auditStore = deps.auditStore;
    this.now = deps.now ?? (() => Date.now());
    this.enableTimers = deps.enableTimers ?? true;
    this.llmFallbackAvailable = deps.llmFallbackAvailable ?? true;
    this.getLlmDailyUsage = deps.getLlmDailyUsage ?? (() => 0);
    this.incrementLlmDailyUsage = deps.incrementLlmDailyUsage ?? (() => {});

    this.chart = deps.initialChart;
    this.chartSessionKey = deps.chartSessionKey ?? `cs-${this.now().toString(36)}`;
    this.llmConfig = deps.llmConfig ?? { ...DEFAULT_LLM_CONFIG };
    this.m3Config = deps.m3Config ?? { ...DEFAULT_VOICE_M3_CONFIG };
    this.ttsConfig = deps.ttsConfig ?? { ...DEFAULT_VOICE_TTS_CONFIG };
    this.extensions = deps.extensions ?? [];
    this.echoGate = new VoiceEchoGate(this.ttsConfig.tailGuardMs);

    this.snapshot = {
      convState: 'off',
      convStatus: VOICE_STATUS_TEXT.standbyWake,
      pauseReason: undefined,
      asrStatus: {
        supported: false,
        listening: false,
        mode: 'local',
        voicePhase: 'dictation',
        cloudReady: false,
        modelReady: false,
        hasMicPermission: false,
        wakeWatchAvailable: false,
      },
      asrMode: 'local',
      ttsStatus: {
        supported: false,
        initialized: false,
        available: false,
        zhSupported: false,
        speaking: false,
        reason: '',
      },
      ttsSpeaking: false,
      ttsSpeakingText: null,
      editLockState: this.editLock.getState(),
      voiceCursor: null,
      previewChart: null,
      previewCursor: null,
      previewLastWrite: null,
      sessionElapsedSec: 0,
      rawTranscript: '',
      calibratedTranscript: '',
      isPartialTranscript: false,
      lastCommitSummary: null,
      recentCommits: [],
      canUndoVoice: false,
      llmBusy: false,
      pendingAction: null,
      pendingRemainingSec: 0,
      mediumRiskWarnings: [],
    };

    if (deps.autoAttach !== false) this.attach();
  }

  isAttached(): boolean {
    return this.bound;
  }

  /** Idempotently bind port subscriptions and catch up with the current edit-lock state. */
  attach(): void {
    if (this.disposed || this.bound) return;
    this.bound = true;
    this.bindPorts();
    this.applyEditLockState(this.editLock.getState());
  }

  /** Re-read the edit-lock port and apply it (defensive resync against drift). */
  resyncEditLock(): void {
    if (this.disposed || !this.bound) return;
    this.applyEditLockState(this.editLock.getState());
  }

  /** Reversible counterpart of attach(): unbind ports & timers without making the controller terminal. */
  detach(): void {
    this.llmCtrl.abort();
    this.clearEchoGateTimers();
    if (this.elapsedTimer) clearInterval(this.elapsedTimer);
    if (this.autoPauseTimer) clearInterval(this.autoPauseTimer);
    if (this.pendingTimer) clearInterval(this.pendingTimer);
    this.elapsedTimer = null;
    this.autoPauseTimer = null;
    this.pendingTimer = null;
    for (const unsub of this.unsubs) unsub();
    this.unsubs = [];
    this.bound = false;
  }

  getSnapshot(): VoiceSessionControllerSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snap: VoiceSessionControllerSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private patch(partial: Partial<VoiceSessionControllerSnapshot>): void {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...partial };
    this.syncTimers();
    for (const cb of this.listeners) cb(this.snapshot);
  }

  private syncTimers(): void {
    if (!this.enableTimers || this.disposed) return;

    if (this.snapshot.convState === 'active') {
      if (!this.elapsedTimer) {
        this.elapsedTimer = setInterval(() => {
          this.patch({ sessionElapsedSec: this.snapshot.sessionElapsedSec + 1 });
        }, 1_000);
      }
      if (!this.autoPauseTimer) {
        this.autoPauseTimer = setInterval(() => {
          this.checkAutoPauseTick();
        }, 1_000);
      }
    } else {
      if (this.elapsedTimer) {
        clearInterval(this.elapsedTimer);
        this.elapsedTimer = null;
      }
      if (this.autoPauseTimer) {
        clearInterval(this.autoPauseTimer);
        this.autoPauseTimer = null;
      }
    }

    if (this.snapshot.pendingAction) {
      if (!this.pendingTimer) {
        this.pendingTimer = setInterval(() => {
          this.checkPendingTimeoutTick();
        }, 250);
      }
    } else if (this.pendingTimer) {
      clearInterval(this.pendingTimer);
      this.pendingTimer = null;
    }
  }

  // ---- Config / Host state sync ----
  syncChart(chart: ChartData): void {
    this.chart = chart;
  }

  setChartSessionKey(key: string): void {
    this.chartSessionKey = key;
  }

  setLlmConfig(cfg: LlmConfig): void {
    this.llmConfig = cfg;
  }

  setM3Config(cfg: VoiceM3Config): void {
    this.m3Config = cfg;
    this.engine?.setConfirmTimeoutMs(cfg.confirmTimeoutMs);
  }

  setTtsConfig(cfg: VoiceTtsConfig): void {
    this.ttsConfig = cfg;
    this.echoGate.setTailGuardMs(cfg.tailGuardMs);
    this.degradeNotice.reset();
    if (!cfg.enabled) {
      this.stopActiveTts();
      if (this.engine?.pendingConfirm?.timerPaused) {
        const resumed = this.engine.resumePendingTimeout(this.now(), 0);
        if (resumed) this.patch({ pendingAction: { ...resumed } });
      }
    } else {
      void this.refreshTtsStatus();
    }
  }

  setExtensions(exts: readonly DslExtension[]): void {
    this.extensions = exts;
  }

  private standbyStatus(): string {
    return this.snapshot.asrStatus.wakeWatchAvailable
      ? VOICE_STATUS_TEXT.standbyWake
      : VOICE_STATUS_TEXT.standbyNoWake;
  }

  private resetWaveform(): void {
    this.waveformSamplesRef.current.fill(0);
    this.waveformLastAtRef.current = 0;
  }

  private clearPreviewPatch(): Pick<
    VoiceSessionControllerSnapshot,
    'previewChart' | 'previewCursor' | 'previewLastWrite'
  > {
    return {
      previewChart: null,
      previewCursor: null,
      previewLastWrite: null,
    };
  }

  // ---- Status Refresh ----
  async refreshAsrStatus(): Promise<VoiceAsrStatus> {
    try {
      const next = await this.asr.getStatus();
      this.patch({ asrStatus: next, asrMode: next.mode });
      return next;
    } catch {
      return this.snapshot.asrStatus;
    }
  }

  async refreshTtsStatus(): Promise<VoiceTtsStatus> {
    try {
      const next = await this.tts.getStatus();
      this.patch({ ttsStatus: next });
      return next;
    } catch {
      return this.snapshot.ttsStatus;
    }
  }

  async tryStartStandbyWakeWatch(): Promise<void> {
    if (this.snapshot.convState !== 'off') return;
    const st = this.snapshot.asrStatus;
    if (!st.supported) return;
    if (!st.wakeWatchAvailable || !st.hasMicPermission) {
      this.patch({ convStatus: this.standbyStatus() });
      return;
    }
    const res = await this.asr.startWakeWatch().catch(() => null);
    if (!res?.started || this.snapshot.convState !== 'off') return;
    if (!this.engine) {
      this.engine = new VoiceSessionEngine(this.chart);
      this.engine.setConfirmTimeoutMs(this.m3Config.confirmTimeoutMs);
    }
    this.patch({
      convState: 'standby',
      convStatus: VOICE_STATUS_TEXT.standbyWake,
    });
  }

  // ---- TTS & Anti-Echo Gate ----
  private clearEchoGateTimers(): void {
    if (this.echoGateReleaseTimer !== null) {
      clearTimeout(this.echoGateReleaseTimer);
      this.echoGateReleaseTimer = null;
    }
    if (this.echoGateWatchdogTimer !== null) {
      clearTimeout(this.echoGateWatchdogTimer);
      this.echoGateWatchdogTimer = null;
    }
  }

  /** Sync runtime/capture echo gate with `VoiceEchoGate` and return whether currently gated. */
  syncEchoGate(at?: number): boolean {
    const now = at ?? this.now();
    const gated = this.echoGate.shouldDropAsr(now);
    this.asr.setEchoGated?.(gated);
    if (!gated) {
      this.clearEchoGateTimers();
    }
    return gated;
  }

  /** Read-only anti-echo gate state for diagnostics UI. */
  getEchoGateState(at?: number): 'open' | 'tts_speaking' | 'tail_guard' {
    return this.echoGate.getState(at ?? this.now());
  }

  private scheduleEchoGateRelease(now: number): void {
    if (this.echoGateReleaseTimer !== null) {
      clearTimeout(this.echoGateReleaseTimer);
      this.echoGateReleaseTimer = null;
    }
    if (!this.enableTimers || this.disposed) return;
    const remaining = this.echoGate.remainingMs(now);
    if (remaining <= 0) return;
    this.echoGateReleaseTimer = setTimeout(() => {
      this.echoGateReleaseTimer = null;
      if (this.disposed) return;
      this.syncEchoGate();
    }, remaining + 10);
  }

  private scheduleEchoGateWatchdog(now: number): void {
    if (this.echoGateWatchdogTimer !== null) {
      clearTimeout(this.echoGateWatchdogTimer);
      this.echoGateWatchdogTimer = null;
    }
    if (!this.enableTimers || this.disposed) return;
    const remaining = this.echoGate.remainingMs(now);
    if (remaining <= 0) return;
    this.echoGateWatchdogTimer = setTimeout(() => {
      this.echoGateWatchdogTimer = null;
      if (this.disposed) return;
      const checkNow = this.now();
      const gated = this.syncEchoGate(checkNow);
      if (!gated && this.snapshot.ttsSpeaking) {
        this.activeTtsUtteranceId = null;
        this.ttsScheduler.reset();
        this.patch({ ttsSpeaking: false, ttsSpeakingText: null });
      }
    }, remaining + 20);
  }

  private notifyTtsDegradedOnce(reason: string): void {
    if (!this.ttsConfig.enabled) return;
    const notice = this.degradeNotice.consume(reason);
    if (!notice) return;
    this.deps.onNotify?.('warning', notice);
    this.patch({ convStatus: notice });
  }

  speakAnnouncement(announcement: VoiceTtsAnnouncement | null): void {
    if (!announcement) return;
    const cfg = this.ttsConfig;
    if (!cfg.enabled) return;
    const st = this.snapshot.ttsStatus;
    if (st.initialized && (!st.available || !st.zhSupported)) {
      this.notifyTtsDegradedOnce(st.reason);
      return;
    }
    const now = this.now();
    const decision = this.ttsScheduler.schedule(announcement, cfg.enabled, now);
    if (decision.action !== 'speak') return;

    const { utteranceId, flush } = decision;
    this.activeTtsUtteranceId = utteranceId;
    this.clearEchoGateTimers();
    this.echoGate.setTailGuardMs(cfg.tailGuardMs);
    this.echoGate.onSpeakStart(utteranceId, now);
    this.asr.setEchoGated?.(true);
    this.scheduleEchoGateWatchdog(now);

    let pausedPending: VoicePendingAction | null = this.snapshot.pendingAction;
    if (this.engine?.pendingConfirm) {
      const p = this.engine.pausePendingTimeout(now);
      if (p) pausedPending = { ...p };
    }
    this.patch({
      ttsSpeaking: true,
      ttsSpeakingText: decision.announcement.text,
      pendingAction: pausedPending,
    });

    void this.tts
      .speak({
        text: decision.announcement.text,
        rate: cfg.rate,
        volume: cfg.volume,
        tailGuardMs: cfg.tailGuardMs,
        utteranceId,
        queueMode: flush ? 'flush' : 'add',
      })
      .then((res) => {
        if (!res.spoken) {
          this.handleTtsEnded(utteranceId, 0, res.reason);
        }
      })
      .catch(() => {
        this.handleTtsEnded(utteranceId, 0, '系统语音插件不可用');
      });
  }

  private handleTtsEnded(utteranceId: string, tailGuardMs?: number, degradeReason?: string): void {
    const endNow = this.now();
    const tailMs =
      typeof tailGuardMs === 'number' && Number.isFinite(tailGuardMs)
        ? tailGuardMs
        : this.ttsConfig.tailGuardMs;
    this.echoGate.onSpeakEnd(utteranceId, endNow, tailMs);
    this.ttsScheduler.onSpeakEnd(utteranceId);
    if (this.activeTtsUtteranceId === null || this.activeTtsUtteranceId === utteranceId) {
      this.activeTtsUtteranceId = null;
      if (this.echoGateWatchdogTimer !== null) {
        clearTimeout(this.echoGateWatchdogTimer);
        this.echoGateWatchdogTimer = null;
      }
      const resumed = this.engine?.resumePendingTimeout(endNow, tailMs);
      const stillGated = this.syncEchoGate(endNow);
      if (stillGated) {
        this.scheduleEchoGateRelease(endNow);
      }
      this.patch({
        ttsSpeaking: false,
        ttsSpeakingText: null,
        ...(resumed ? { pendingAction: { ...resumed } } : {}),
      });
      if (degradeReason) {
        this.notifyTtsDegradedOnce(degradeReason);
      }
    }
  }

  stopActiveTts(): void {
    this.activeTtsUtteranceId = null;
    this.clearEchoGateTimers();
    void this.tts.stop().catch(() => undefined);
    this.echoGate.reset();
    this.ttsScheduler.reset();
    this.asr.setEchoGated?.(false);
    this.patch({ ttsSpeaking: false, ttsSpeakingText: null });
  }

  // ---- Audit ----
  recordAudit(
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
  ): void {
    void this.auditStore.append(
      {
        timestamp: this.now(),
        sessionId: this.engine?.sessionId ?? 'voice-session',
        utteranceId: payload.utteranceId,
        chartSessionKey: this.chartSessionKey,
        eventType,
        asrMode: this.snapshot.asrMode,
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
      { saveTranscript: this.m3Config.auditSaveTranscript },
    );
  }

  // ---- Session Actions ----
  async enterDictation(): Promise<void> {
    if (!this.snapshot.editLockState.canEdit) {
      this.deps.onNotify?.(
        'warning',
        this.snapshot.editLockState.reasonText || '当前检查表已锁定只读，无法语音录入',
      );
      this.speakAnnouncement(buildVoiceTtsSystemAlert('readonly_locked', this.snapshot.editLockState.reasonText));
      this.recordAudit('readonly_blocked', {
        utteranceId: 0,
        source: 'voice_system',
        riskReasons: [
          this.snapshot.editLockState.reasonCode || this.snapshot.editLockState.reasonText || 'readonly',
        ],
      });
      return;
    }
    const asrStatus = this.snapshot.asrStatus;
    if (!asrStatus.supported) {
      this.deps.onNotify?.('warning', asrStatus.unavailableReason || '当前环境不支持语音对话');
      return;
    }
    if (!asrStatus.cloudReady && !asrStatus.modelReady) {
      this.deps.onNotify?.('warning', '请先在设置中填写百炼 API Key（或下载离线语音模型）');
      this.deps.onRequireSetup?.();
      return;
    }
    if (!asrStatus.cloudReady && asrStatus.modelReady) {
      this.deps.onNotify?.('info', '未填百炼 API Key，本次使用本地离线识别');
    }

    const isResuming = this.snapshot.convState === 'paused' && Boolean(this.engine);
    if (!isResuming) {
      this.engine = new VoiceSessionEngine(this.chart);
      this.engine.setConfirmTimeoutMs(this.m3Config.confirmTimeoutMs);
      this.fallbackSeq = 0;
    }
    const prevEngineState = isResuming ? 'PAUSED' : 'STANDBY';
    this.aligner.reset();
    this.resetWaveform();
    this.engine!.activate();
    const cursor = { ...this.engine!.cursor };

    this.patch({
      convState: 'active',
      pauseReason: undefined,
      voiceCursor: cursor,
      convStatus: VOICE_STATUS_TEXT.dictating,
      ...this.clearPreviewPatch(),
      ...(!isResuming
        ? {
            sessionElapsedSec: 0,
            rawTranscript: '',
            calibratedTranscript: '',
            isPartialTranscript: false,
            lastCommitSummary: null,
            recentCommits: [],
            canUndoVoice: false,
          }
        : {}),
    });

    try {
      this.syncEchoGate();
      await this.asr.resumeDictation();
      this.speakAnnouncement(
        buildVoiceTtsAnnouncement({
          event: {
            schemaVersion: 1,
            sessionId: this.engine!.sessionId,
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
          toothStyle: this.ttsConfig.toothStyle,
        }),
      );
    } catch (err) {
      this.patch({
        convState: 'standby',
        pauseReason: undefined,
        voiceCursor: null,
        convStatus: this.standbyStatus(),
      });
      this.deps.onNotify?.('error', err instanceof Error ? err.message : '启动语音对话失败');
    }
  }

  async pauseVoice(): Promise<void> {
    if (!this.engine || this.snapshot.convState !== 'active') return;
    this.llmCtrl.abort();
    this.deps.onFlushSave?.();
    const prevState = this.engine.state;
    const event = this.engine.pause('manual');
    if (!event) return;
    this.aligner.reset();
    this.resetWaveform();
    this.patch({
      convState: 'paused',
      pauseReason: 'manual',
      llmBusy: false,
      voiceCursor: { ...event.cursor },
      convStatus: VOICE_STATUS_TEXT.manualPaused,
      ...this.clearPreviewPatch(),
    });
    await this.asr
      .pauseDictation()
      .then((res) => {
        if (!res.wakeWatchAvailable && this.snapshot.convState === 'paused') {
          this.patch({ convStatus: VOICE_STATUS_TEXT.manualPausedNoModel });
        }
      })
      .catch(() => undefined);
    this.speakAnnouncement(
      buildVoiceTtsAnnouncement({
        event,
        prevState,
        toothStyle: this.ttsConfig.toothStyle,
      }),
    );
  }

  async toStandby(): Promise<void> {
    const prevState = this.snapshot.convState;
    this.llmCtrl.abort();
    this.deps.onFlushSave?.();
    void this.auditStore.prune();
    this.engine?.standby();
    this.aligner.reset();
    this.resetWaveform();
    this.patch({
      convState: 'standby',
      pauseReason: undefined,
      voiceCursor: null,
      sessionElapsedSec: 0,
      rawTranscript: '',
      calibratedTranscript: '',
      isPartialTranscript: false,
      lastCommitSummary: null,
      recentCommits: [],
      canUndoVoice: false,
      llmBusy: false,
      pendingAction: null,
      pendingRemainingSec: 0,
      mediumRiskWarnings: [],
      convStatus: this.standbyStatus(),
      ...this.clearPreviewPatch(),
    });
    await this.asr.pauseDictation().catch(() => undefined);
    if (prevState !== 'off' && prevState !== 'standby') {
      this.speakAnnouncement({
        text: '已结束录入',
        priority: 'high',
        category: 'state',
        interrupt: true,
        coalesceKey: 'state',
      });
    }
  }

  async toggleConversation(): Promise<void> {
    if (this.snapshot.convState === 'active') {
      await this.toStandby();
      return;
    }
    await this.enterDictation();
  }

  handleBackgroundPause(): void {
    if (this.snapshot.convState !== 'active') return;
    this.stopActiveTts();
    this.llmCtrl.abort();
    this.deps.onFlushSave?.();
    let resumedPending: VoicePendingAction | null = this.snapshot.pendingAction;
    if (this.engine?.pendingConfirm?.timerPaused) {
      const resumed = this.engine.resumePendingTimeout(this.now(), 0);
      if (resumed) resumedPending = { ...resumed };
    }
    this.engine?.autoPause();
    this.aligner.reset();
    this.resetWaveform();
    this.patch({
      convState: 'paused',
      pauseReason: 'bg',
      llmBusy: false,
      pendingAction: resumedPending,
      convStatus: VOICE_STATUS_TEXT.bgPaused,
      ...this.clearPreviewPatch(),
    });
    void this.asr
      .pauseDictation()
      .then((res) => {
        if (!res.wakeWatchAvailable && this.snapshot.convState === 'paused') {
          this.patch({ convStatus: VOICE_STATUS_TEXT.bgPausedNoModel });
        }
      })
      .catch(() => undefined);
  }

  checkAutoPauseTick(): void {
    this.syncEchoGate();
    if (!this.engine || this.snapshot.convState !== 'active') return;
    const event = this.engine.checkAutoPause();
    if (!event) return;
    this.aligner.reset();
    this.resetWaveform();
    this.patch({
      convState: 'paused',
      pauseReason: 'auto',
      convStatus: VOICE_STATUS_TEXT.autoPaused,
      ...this.clearPreviewPatch(),
    });
    void this.asr
      .pauseDictation()
      .then((res) => {
        if (!res.wakeWatchAvailable && this.snapshot.convState === 'paused') {
          this.patch({ convStatus: VOICE_STATUS_TEXT.autoPausedNoModel });
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.speakAnnouncement(buildVoiceTtsAnnouncement({ event, prevState: 'ACTIVE' }));
      });
  }

  checkPendingTimeoutTick(): void {
    const pending = this.snapshot.pendingAction;
    if (!pending) {
      if (this.snapshot.pendingRemainingSec !== 0) {
        this.patch({ pendingRemainingSec: 0 });
      }
      return;
    }
    const now = this.now();
    // Keep echo gate echo-free check synced with audio capture
    this.asr.setEchoGated?.(this.echoGate.shouldDropAsr(now));

    const timeoutEv = this.engine?.checkPendingTimeout(now);
    if (timeoutEv) {
      this.patch({
        pendingAction: null,
        pendingRemainingSec: 0,
        convStatus: '待确认已超时取消',
      });
      this.recordAudit('confirm_timeout', {
        utteranceId: timeoutEv.utteranceId,
        rawText: pending.rawText,
        calibratedText: pending.calibratedText,
        source: pending.source,
        dslText: pending.candidateDsl,
        confirmOutcome: 'timeout',
      });
      return;
    }
    if (this.engine?.pendingConfirm) {
      const nextPending =
        this.engine.pendingConfirm.timerPaused !== pending.timerPaused
          ? { ...this.engine.pendingConfirm }
          : pending;
      this.patch({
        pendingAction: nextPending,
        pendingRemainingSec: this.engine.getPendingRemainingMs(now) / 1000,
      });
    } else {
      this.patch({
        pendingRemainingSec: Math.max(0, (pending.expiresAt - now) / 1000),
      });
    }
  }

  // ---- Chart / Cursor sync ----
  patchTooth(fdi: number, field: keyof ToothData, value: ToothFieldValue): void {
    this.engine?.patchTooth(fdi, field, value);
    if (
      this.engine &&
      (this.snapshot.convState === 'active' || this.snapshot.convState === 'paused')
    ) {
      this.patch({ voiceCursor: { ...this.engine.cursor } });
    }
  }

  handleManualCursorChange(target: CursorTarget): void {
    if (!this.engine) return;
    if (this.snapshot.convState !== 'active' && this.snapshot.convState !== 'paused') return;
    const cursorPatch = boardCursorToVoiceCursorPatch(target);
    if (!cursorPatch) return;
    const next = this.engine.setCursor(cursorPatch);
    this.aligner.reset();
    this.patch({
      voiceCursor: next,
      ...this.clearPreviewPatch(),
    });
  }

  replaceChart(nextChart: ChartData, opts?: { resetSession?: boolean }): void {
    this.chart = nextChart;
    if (opts?.resetSession) {
      this.llmCtrl.resetSession();
    }
    this.engine?.replaceChart(nextChart);
    this.aligner.reset();
    const inSession = this.snapshot.convState === 'active' || this.snapshot.convState === 'paused';
    this.patch({
      pendingAction: null,
      pendingRemainingSec: 0,
      ...(opts?.resetSession ? { mediumRiskWarnings: [] } : {}),
      canUndoVoice: false,
      lastCommitSummary: null,
      ...(opts?.resetSession ? { recentCommits: [] } : {}),
      ...(inSession && this.engine ? { voiceCursor: { ...this.engine.cursor } } : {}),
      ...this.clearPreviewPatch(),
    });
  }

  // ---- Undo / Confirm / Cancel / LLM ----
  undoVoice(): void {
    if (!this.engine) return;
    const prevCanUndo = this.engine.canUndo;
    const event = this.engine.undo();
    if (!event) {
      this.speakAnnouncement({
        text: '没有可撤销的操作',
        priority: 'high',
        category: 'undo_redo',
        interrupt: true,
        coalesceKey: 'undo_redo',
      });
      return;
    }
    this.aligner.reset();
    const cloned = cloneChartSnapshot(this.engine.chart);
    this.chart = cloned;
    this.deps.onChartCommit(cloned);
    this.patch({
      voiceCursor: { ...event.cursor },
      canUndoVoice: this.engine.canUndo,
      lastCommitSummary: formatLastCommitSummary(this.engine.lastCommittedWrites, cloned),
      isPartialTranscript: false,
      convStatus: `已撤销 · 当前 ${event.cursor.fdi} ${event.cursor.metric}`,
      ...this.clearPreviewPatch(),
    });
    this.recordAudit('undo', { utteranceId: event.utteranceId, source: 'voice_rule' });
    this.speakAnnouncement(
      buildVoiceTtsAnnouncement({
        event,
        historyApplied: prevCanUndo,
        toothStyle: this.ttsConfig.toothStyle,
      }),
    );
  }

  confirmPending(): void {
    if (!this.engine) return;
    this.stopActiveTts();
    const pending = this.engine.pendingConfirm;
    const ev = this.engine.confirmPending();
    if (!ev) return;
    const cloned = cloneChartSnapshot(this.engine.chart);
    this.chart = cloned;
    this.deps.onChartCommit(cloned);
    if (ev.commitState === 'COMMITTED') {
      if (pending?.source === 'voice_llm' && pending.candidateDsl) {
        setPreviousRound({
          inputText: pending.calibratedText || pending.rawText,
          dslText: pending.candidateDsl,
        });
      }
      this.patch({
        voiceCursor: { ...ev.cursor },
        canUndoVoice: this.engine.canUndo,
        pendingAction: null,
        pendingRemainingSec: 0,
        lastCommitSummary: formatLastCommitSummary(this.engine.lastCommittedWrites, cloned),
        convStatus: '已确认执行',
      });
      this.recordAudit('confirm_accept', {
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
      this.patch({
        voiceCursor: { ...ev.cursor },
        canUndoVoice: this.engine.canUndo,
        pendingAction: null,
        pendingRemainingSec: 0,
        convStatus: '确认执行失败，未通过规则校验',
      });
    }
    this.speakAnnouncement(
      buildVoiceTtsAnnouncement({ event: ev, toothStyle: this.ttsConfig.toothStyle }),
    );
  }

  cancelPending(): void {
    if (!this.engine) return;
    this.stopActiveTts();
    const pending = this.engine.pendingConfirm;
    const ev = this.engine.cancelPending('rejected');
    this.patch({ pendingAction: null, pendingRemainingSec: 0 });
    if (!ev) return;
    this.patch({ convStatus: '已取消挂起，请重报' });
    this.recordAudit('confirm_reject', {
      utteranceId: ev.utteranceId,
      rawText: pending?.rawText,
      calibratedText: pending?.calibratedText,
      source: pending?.source,
      confirmOutcome: 'rejected',
    });
    this.speakAnnouncement(
      buildVoiceTtsAnnouncement({ event: ev, toothStyle: this.ttsConfig.toothStyle }),
    );
  }

  retryLlmPending(rawText: string, calibratedText: string): void {
    this.stopActiveTts();
    this.engine?.cancelPending('superseded');
    const targetText = calibratedText || rawText;
    this.patch({
      pendingAction: null,
      pendingRemainingSec: 0,
      convStatus: `AI 重试中（全口上下文）：${targetText}`,
    });
    this.launchLlmFallback(rawText || targetText, targetText, {
      forceFullContext: true,
      bypassCache: true,
    });
  }

  openAiFromPending(text: string): void {
    this.stopActiveTts();
    if (this.engine?.pendingConfirm) {
      this.engine.cancelPending('superseded');
      this.patch({ pendingAction: null, pendingRemainingSec: 0 });
    }
    this.deps.onOpenAiFallback?.(text);
  }

  abortLlm(): void {
    this.llmCtrl.abort();
    this.patch({ llmBusy: false, convStatus: '已取消 AI 解析' });
  }

  // ---- Internal Event Handling ----
  private applyProtocolEvent(
    event: VoiceProtocolEvent,
    rawText: string,
    calibratedText: string,
    opts?: {
      prevCursor?: VoiceCursor;
      prevState?: 'STANDBY' | 'ACTIVE' | 'PAUSED';
      prevLastWrite?:
        | VoiceDslSiteWrite
        | { fdi: number; side: 'buccal' | 'lingual'; siteIndex: number; metric: VoiceCursor['metric'] };
      prevCanUndo?: boolean;
      prevCanRedo?: boolean;
      llmMeta?: { model: string; latencyMs: number; repairAttempted: boolean };
    },
  ): void {
    const engine = this.engine;
    if (!engine) return;
    const clonedChart = cloneChartSnapshot(engine.chart);
    this.chart = clonedChart;
    this.deps.onChartCommit(clonedChart);

    const cursor = event.cursor;
    const nextPatch: Partial<VoiceSessionControllerSnapshot> = {
      rawTranscript: rawText,
      calibratedTranscript: calibratedText,
      isPartialTranscript: false,
    };

    if (event.state === 'STANDBY') {
      this.aligner.reset();
      this.resetWaveform();
      this.deps.onFlushSave?.();
      void this.auditStore.prune();
      Object.assign(nextPatch, {
        voiceCursor: null,
        pauseReason: undefined,
        sessionElapsedSec: 0,
        lastCommitSummary: null,
        recentCommits: [],
        canUndoVoice: false,
        pendingAction: null,
        pendingRemainingSec: 0,
        mediumRiskWarnings: [],
      });
    } else {
      Object.assign(nextPatch, {
        voiceCursor: { ...cursor },
        canUndoVoice: engine.canUndo,
      });
      if (event.state === 'PAUSED') {
        this.aligner.reset();
        this.resetWaveform();
        this.deps.onFlushSave?.();
        nextPatch.pauseReason = event.pauseReason === 'auto' ? 'auto' : 'manual';
      } else {
        nextPatch.pauseReason = undefined;
      }
    }

    const nextPending = event.pendingAction ?? engine.pendingConfirm ?? null;
    if (nextPending && this.echoGate.isSpeaking(this.now())) {
      const paused = engine.pausePendingTimeout(this.now());
      nextPatch.pendingAction = paused ? { ...paused } : nextPending;
    } else {
      nextPatch.pendingAction = nextPending;
    }
    if (!nextPatch.pendingAction) {
      nextPatch.pendingRemainingSec = 0;
    }

    if (event.riskLevel === 'medium' && event.riskFindings?.length) {
      nextPatch.mediumRiskWarnings = event.riskFindings.map((f) => f.message);
    } else if (event.commitState === 'COMMITTED' && event.dslText) {
      nextPatch.mediumRiskWarnings = [];
    }

    const commitSummary = formatLastCommitSummary(engine.lastCommittedWrites, clonedChart);
    if (event.commitState === 'COMMITTED' && event.dslText) {
      nextPatch.lastCommitSummary = commitSummary;
      const itemSummary = commitSummary
        ? `${commitSummary.label} ${commitSummary.valuesText}`
        : `${cursor.fdi} ${cursor.metric}`;
      const itemStatus =
        event.source === 'voice_llm'
          ? ('llm' as const)
          : event.riskLevel === 'medium'
            ? ('warning' as const)
            : ('committed' as const);
      this.historySeq += 1;
      nextPatch.recentCommits = [
        { id: this.historySeq, summary: itemSummary, text: calibratedText, status: itemStatus },
        ...this.snapshot.recentCommits,
      ].slice(0, 2);
    } else if (event.commitState === 'ROLLED_BACK' && event.dslDiagnostics?.length) {
      this.historySeq += 1;
      nextPatch.recentCommits = [
        { id: this.historySeq, summary: `${cursor.fdi} ${cursor.metric}`, text: calibratedText, status: 'rejected' as const },
        ...this.snapshot.recentCommits,
      ].slice(0, 2);
    } else if (event.kind === 'ROLLBACK') {
      nextPatch.lastCommitSummary = commitSummary;
    }

    // Audit logging
    const affected = event.dslPatches ? [...new Set(event.dslPatches.map((p) => p.fdi))] : [];
    const riskReasons = event.riskFindings?.map((f) => f.message) ?? [];
    if (event.readOnlyBlocked) {
      this.recordAudit('readonly_blocked', { utteranceId: event.utteranceId, rawText, calibratedText, source: 'voice_system' });
    } else if (event.confirmOutcome === 'accepted' && event.commitState === 'COMMITTED') {
      this.recordAudit('confirm_accept', {
        utteranceId: event.utteranceId,
        rawText,
        calibratedText,
        source: event.source,
        dslText: event.dslText,
        patchCount: event.dslPatches?.length ?? 0,
        affectedTeeth: affected,
        extensionsUsed: event.extensionsUsed,
        riskLevel: event.riskLevel,
        riskReasons,
        confirmOutcome: 'accepted',
      });
    } else if (event.confirmOutcome === 'rejected') {
      this.recordAudit('confirm_reject', { utteranceId: event.utteranceId, rawText, calibratedText, source: event.source, confirmOutcome: 'rejected' });
    } else if (event.commitState === 'NEEDS_CONFIRM' && event.pendingAction) {
      this.recordAudit(
        event.pendingAction.kind === 'high_risk' ? 'confirm_prompt' : 'low_conf_suspend',
        {
          utteranceId: event.utteranceId,
          rawText,
          calibratedText,
          source: event.source,
          dslText: event.pendingAction.candidateDsl,
          affectedTeeth: event.pendingAction.affectedTeeth,
          extensionsUsed: event.extensionsUsed,
          riskLevel: event.riskLevel ?? 'low',
          riskReasons: riskReasons.length ? riskReasons : [event.pendingAction.reasonText],
        },
      );
    } else if (event.commitState === 'ROLLED_BACK' && event.dslDiagnostics?.length) {
      this.recordAudit('rejected', {
        utteranceId: event.utteranceId,
        rawText,
        calibratedText,
        source: event.source,
        dslText: event.dslText,
        diagnostics: event.dslDiagnostics,
        extensionsUsed: event.extensionsUsed,
      });
    } else if (event.kind === 'ROLLBACK') {
      const isUndo = event.intents.some((i) => i.type === 'UNDO');
      this.recordAudit(isUndo ? 'undo' : 'redo', { utteranceId: event.utteranceId, rawText, calibratedText, source: 'voice_rule' });
    } else if (event.commitState === 'COMMITTED' && event.dslText) {
      this.recordAudit(
        event.source === 'voice_llm'
          ? 'llm_apply'
          : event.riskLevel === 'medium'
            ? 'medium_risk_warn'
            : 'rule_apply',
        {
          utteranceId: event.utteranceId,
          rawText,
          calibratedText,
          source: event.source,
          dslText: event.dslText,
          patchCount: event.dslPatches?.length ?? 0,
          affectedTeeth: affected,
          extensionsUsed: event.extensionsUsed,
          riskLevel: event.riskLevel,
          riskReasons,
          llmMeta: opts?.llmMeta,
        },
      );
    }

    const stateLabel = {
      ACTIVE: '录入中',
      PAUSED:
        event.pauseReason === 'auto'
          ? VOICE_STATUS_TEXT.autoPaused
          : VOICE_STATUS_TEXT.manualPaused,
      STANDBY: VOICE_STATUS_TEXT.standbyWake,
    }[event.state];
    const cursorSummary = `${cursor.fdi} ${cursor.metric} ${cursor.side === 'buccal' ? '颊侧' : '舌腭侧'}`;

    nextPatch.convState =
      event.state === 'ACTIVE' ? 'active' : event.state === 'PAUSED' ? 'paused' : 'standby';
    nextPatch.convStatus = event.pendingAction
      ? event.pendingAction.reasonText
      : event.answer ??
        (event.state === 'ACTIVE'
          ? calibratedText
            ? `${cursorSummary} · ${calibratedText}`
            : `${stateLabel} · ${cursorSummary}`
          : stateLabel);

    this.patch(nextPatch);

    const announcement = buildVoiceTtsAnnouncement({
      event,
      prevCursor: opts?.prevCursor,
      prevState: opts?.prevState,
      correctedTarget: opts?.prevLastWrite,
      historyApplied: event.intents.some((i) => i.type === 'UNDO')
        ? opts?.prevCanUndo
        : opts?.prevCanRedo,
      toothStyle: this.ttsConfig.toothStyle,
    });
    if (event.connectionAction === 'disconnect') {
      void this.asr
        .pauseDictation()
        .then((res) => {
          if (!res.wakeWatchAvailable) {
            this.patch({
              convStatus:
                event.pauseReason === 'auto'
                  ? VOICE_STATUS_TEXT.autoPausedNoModel
                  : VOICE_STATUS_TEXT.manualPausedNoModel,
            });
          }
        })
        .catch(() => undefined)
        .finally(() => {
          this.speakAnnouncement(announcement);
        });
    } else {
      this.speakAnnouncement(announcement);
    }
  }

  private launchLlmFallback(
    rawText: string,
    calibratedText: string,
    opts?: { forceFullContext?: boolean; bypassCache?: boolean },
  ): void {
    const engine = this.engine;
    if (!this.llmFallbackAvailable || !engine || !this.snapshot.editLockState.canEdit) return;
    const baseRevision = engine.chartRevision;
    const baseCursor = { ...engine.cursor };
    const baseChart = cloneChartSnapshot(engine.chart);
    const activeExtensions = this.extensions;
    this.patch({ llmBusy: true });

    void this.llmCtrl
      .run(
        {
          rawText,
          calibratedText,
          cursor: baseCursor,
          currentChart: baseChart,
          llmConfig: this.llmConfig,
          m3Config: this.m3Config,
          extensions: activeExtensions,
          previousRound: getPreviousRound(),
          dailyUsedCount: this.getLlmDailyUsage(),
          forceFullContext: opts?.forceFullContext,
          bypassCache: opts?.bypassCache,
        },
        (callsMade) => this.incrementLlmDailyUsage(callsMade),
      )
      .then(({ stale, outcome }) => {
        this.patch({ llmBusy: false });
        if (stale || this.snapshot.convState !== 'active' || !this.snapshot.editLockState.canEdit) {
          return;
        }
        const liveEngine = this.engine;
        if (!liveEngine || outcome.status === 'aborted') return;
        if (outcome.status !== 'ok') {
          const now = this.now();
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
              timeoutMs: this.m3Config.confirmTimeoutMs,
            },
            now,
          );
          const pending = this.echoGate.isSpeaking(now)
            ? (liveEngine.pausePendingTimeout(now) ?? created)
            : created;
          this.patch({ pendingAction: { ...pending }, convStatus: outcome.message });
          this.recordAudit('llm_fallback_failed', {
            utteranceId: 0,
            rawText,
            calibratedText,
            source: 'voice_llm',
            dslText: outcome.status === 'failed' ? outcome.dslText : undefined,
            riskReasons: [outcome.message],
            llmMeta:
              outcome.status === 'failed'
                ? {
                    model: this.llmConfig.model,
                    latencyMs: outcome.latencyMs,
                    repairAttempted: outcome.repairAttempted,
                    errorCode: outcome.errorCode,
                  }
                : undefined,
          });
          return;
        }

        const interimCells = liveEngine.getWritesSince(baseRevision);
        if (interimCells.size > 0 && hasCellConflict(outcome.touchedCells, interimCells)) {
          const now = this.now();
          const created = liveEngine.setPendingAction(
            {
              kind: 'llm_conflict',
              reasonCode: 'LLM_CONFLICT',
              reasonText: 'AI 解析期间已有新录入重叠，请确认是否应用',
              rawText,
              calibratedText,
              candidateDsl: outcome.dslText,
              candidateSummary:
                outcome.result.summaryLines.join('；') ||
                `影响 ${outcome.result.affectedTeeth.length} 颗牙`,
              affectedTeeth: outcome.result.affectedTeeth,
              canConfirm: true,
              source: 'voice_llm',
              extensions: activeExtensions,
              seed: outcome.seed,
              timeoutMs: this.m3Config.confirmTimeoutMs,
            },
            now,
          );
          const pending = this.echoGate.isSpeaking(now)
            ? (liveEngine.pausePendingTimeout(now) ?? created)
            : created;
          this.patch({ pendingAction: { ...pending }, convStatus: 'AI 结果与新录入冲突，待确认' });
          this.recordAudit('confirm_prompt', {
            utteranceId: 0,
            rawText,
            calibratedText,
            source: 'voice_llm',
            dslText: outcome.dslText,
            affectedTeeth: outcome.result.affectedTeeth,
            extensionsUsed: outcome.extensionsUsed,
            riskReasons: [pending.reasonText],
          });
          this.speakAnnouncement({
            text: 'AI 结果与新录入冲突，请确认是否应用',
            priority: 'high',
            category: 'confirm',
            interrupt: true,
            coalesceKey: 'confirm',
          });
          return;
        }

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
        this.applyProtocolEvent(ev, rawText, calibratedText, {
          llmMeta: {
            model: outcome.model,
            latencyMs: outcome.latencyMs,
            repairAttempted: outcome.repairAttempted,
          },
        });
      })
      .catch(() => {
        this.patch({ llmBusy: false });
      });
  }

  private applyEditLockState(st: EditLockState): void {
    if (!st.canEdit) {
      this.llmCtrl.abort();
      const lockEv = this.engine?.setReadOnly(true, st.reasonText);
      if (lockEv?.connectionAction === 'disconnect') {
        this.aligner.reset();
        this.resetWaveform();
        void this.asr.pauseDictation().catch(() => undefined);
        this.patch({
          editLockState: st,
          llmBusy: false,
          pendingAction: null,
          pendingRemainingSec: 0,
          convState: 'standby',
          pauseReason: undefined,
          voiceCursor: null,
          ...this.clearPreviewPatch(),
        });
        return;
      }
      this.patch({
        editLockState: st,
        llmBusy: false,
        pendingAction: null,
        pendingRemainingSec: 0,
      });
    } else {
      this.engine?.setReadOnly(false);
      this.patch({ editLockState: st });
    }
  }

  private bindPorts(): void {
    // 1. Edit lock subscription + lock-loss hard stop
    this.unsubs.push(
      this.editLock.subscribe((st) => this.applyEditLockState(st)),
      this.editLock.onLockLost((st) => {
        this.deps.onPauseSave?.();
        this.llmCtrl.abort();
        void this.asr.pauseDictation().catch(() => undefined);
        this.patch({
          editLockState: st,
          llmBusy: false,
          pendingAction: null,
          pendingRemainingSec: 0,
          ...this.clearPreviewPatch(),
        });
        this.speakAnnouncement(buildVoiceTtsSystemAlert('lock_lost', st.reasonText));
        this.deps.onLockLostModal?.(st);
      }),
    );

    // 2. TTS lifecycle
    this.unsubs.push(
      this.tts.onSpeakStart((ev) => {
        const now = this.now();
        this.activeTtsUtteranceId = ev.utteranceId;
        this.clearEchoGateTimers();
        this.echoGate.onSpeakStart(ev.utteranceId, now);
        this.asr.setEchoGated?.(true);
        this.scheduleEchoGateWatchdog(now);
        const p = this.engine?.pendingConfirm
          ? this.engine.pausePendingTimeout(now)
          : null;
        this.patch({
          ttsSpeaking: true,
          ...(p ? { pendingAction: { ...p } } : {}),
        });
      }),
      this.tts.onSpeakEnd((ev) => {
        this.handleTtsEnded(ev.utteranceId, ev.tailGuardMs);
      }),
    );

    // 3. ASR events
    this.unsubs.push(
      this.asr.onVolume((ev) => {
        if (this.echoGate.shouldDropAsr(this.now())) return;
        if (
          this.snapshot.convState === 'active' &&
          Number.isFinite(ev.rms) &&
          ev.rms >= VOICE_ACTIVITY_RMS_THRESHOLD
        ) {
          this.engine?.noteAudioActivity();
        }
        if (this.snapshot.convState === 'active') {
          const level = Number.isFinite(ev.level) ? ev.level : 0;
          const rms = Number.isFinite(ev.rms) ? ev.rms : 0;
          pushWaveformSample(this.waveformSamplesRef.current, level, rms);
          this.waveformLastAtRef.current = this.now();
        }
        this.deps.onExternalVolume?.(ev);
      }),
      this.asr.onPartial((ev) => {
        if (this.echoGate.shouldDropAsr(this.now())) return;
        const calibrated = normalizeVoiceTranscript(ev.text);
        if (this.deps.isHoldRecording?.()) this.deps.onExternalPartial?.(calibrated);
        const engine = this.engine;
        if (this.snapshot.convState === 'active' && engine && ev.text.trim()) {
          engine.noteAudioActivity();
          const seq = ev.seq ?? this.fallbackSeq + 1;
          let previewPatch: Partial<VoiceSessionControllerSnapshot> = {};
          if (this.aligner.feedPartial(seq, ev.text)) {
            const preview = engine.previewPartialsWithCursor(this.aligner.pendingPreviews());
            previewPatch = {
              previewChart: preview.chart,
              previewCursor: preview.cursor,
              previewLastWrite: preview.lastWrite ?? null,
            };
          }
          this.patch({
            ...previewPatch,
            rawTranscript: ev.text,
            calibratedTranscript: calibrated,
            isPartialTranscript: true,
            convStatus: calibrated,
          });
        }
      }),
      this.asr.onSegment((ev) => {
        if (this.echoGate.shouldDropAsr(this.now())) return;
        const engine = this.engine;
        if (this.snapshot.convState !== 'active' || !engine || !ev.text.trim()) return;
        const seq = ev.seq ?? ++this.fallbackSeq;
        if (!this.aligner.commit(seq)) return;
        const calibrated = normalizeVoiceTranscript(ev.text);
        const llmEnabled =
          this.llmFallbackAvailable &&
          resolveLlmFallbackEnabled(this.m3Config, this.llmConfig);

        if (
          llmEnabled &&
          !engine.pendingConfirm &&
          shouldRouteToLlmFallback({
            rawText: ev.text,
            calibratedText: calibrated,
            activeExtensions: this.extensions,
            preRuleOnly: true,
          }).shouldRoute
        ) {
          this.patch({
            rawTranscript: ev.text,
            calibratedTranscript: calibrated,
            isPartialTranscript: false,
            convStatus: `AI 解析中：${calibrated}`,
          });
          this.launchLlmFallback(ev.text, calibrated);
          return;
        }

        const prevCursor = { ...engine.cursor };
        const prevState = engine.state;
        const prevLastWrite = engine.lastWrite;
        const prevCanUndo = engine.canUndo;
        const prevCanRedo = engine.canRedo;
        const event = engine.feedFinal(ev.text);

        const pending = this.aligner.pendingPreviews();
        if (pending.length && event.state === 'ACTIVE') {
          const preview = engine.previewPartialsWithCursor(pending);
          this.patch({
            previewChart: preview.chart,
            previewCursor: preview.cursor,
            previewLastWrite: preview.lastWrite ?? null,
          });
        } else {
          this.patch(this.clearPreviewPatch());
        }
        this.applyProtocolEvent(event, ev.text, calibrated, {
          prevCursor,
          prevState,
          prevLastWrite,
          prevCanUndo,
          prevCanRedo,
        });

        if (
          this.llmFallbackAvailable &&
          event.state === 'ACTIVE' &&
          !event.pendingAction &&
          !event.readOnlyBlocked
        ) {
          const postRoute = shouldRouteToLlmFallback({
            rawText: ev.text,
            calibratedText: calibrated,
            ruleEvent: event,
            activeExtensions: this.extensions,
          });
          if (postRoute.shouldRoute) {
            if (llmEnabled) {
              this.launchLlmFallback(ev.text, calibrated);
            } else if (event.lowConfReason === 'UNPARSED_WITH_SIGNAL') {
              const now = this.now();
              const created = engine.setPendingAction(
                {
                  kind: 'low_confidence',
                  reasonCode: 'UNPARSED_WITH_SIGNAL',
                  reasonText: '未能按规则解析（未配置 LLM，已挂起）',
                  rawText: ev.text,
                  calibratedText: calibrated,
                  canConfirm: false,
                  source: 'voice_rule',
                  timeoutMs: this.m3Config.confirmTimeoutMs,
                },
                now,
              );
              const p = this.echoGate.isSpeaking(now)
                ? (engine.pausePendingTimeout(now) ?? created)
                : created;
              this.patch({ pendingAction: { ...p } });
              this.recordAudit('low_conf_suspend', {
                utteranceId: event.utteranceId,
                rawText: ev.text,
                calibratedText: calibrated,
                source: 'voice_rule',
                riskReasons: [p.reasonText],
              });
              this.speakAnnouncement({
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
      this.asr.onWakeDetected((ev) => {
        if (this.echoGate.shouldDropAsr(this.now())) return;
        if (!this.snapshot.editLockState.canEdit) {
          this.speakAnnouncement(buildVoiceTtsSystemAlert('readonly_locked', this.snapshot.editLockState.reasonText));
          this.recordAudit('readonly_blocked', {
            utteranceId: 0,
            rawText: ev.text,
            source: 'voice_system',
            riskReasons: [
          this.snapshot.editLockState.reasonCode || this.snapshot.editLockState.reasonText || 'readonly',
        ],
          });
          return;
        }
        const st = this.snapshot.convState;
        if (st === 'standby' && ev.kind === 'wake') {
          void this.enterDictation();
        } else if (st === 'paused') {
          this.engine?.feedFinal(ev.kind === 'wake' ? '小周小周' : '小周继续');
          void this.enterDictation();
        }
      }),
      this.asr.onAutoPaused((ev) => {
        if (!this.engine || this.snapshot.convState !== 'active') return;
        const autoEvent = this.engine.autoPause();
        if (!autoEvent) return;
        this.aligner.reset();
        this.resetWaveform();
        this.patch({
          convState: 'paused',
          pauseReason: 'auto',
          convStatus: ev.wakeWatchAvailable
            ? VOICE_STATUS_TEXT.autoPaused
            : VOICE_STATUS_TEXT.autoPausedNoModel,
          ...this.clearPreviewPatch(),
        });
        this.speakAnnouncement(buildVoiceTtsAnnouncement({ event: autoEvent, prevState: 'ACTIVE' }));
      }),
      this.asr.onFinal((ev) => {
        this.deps.onExternalFinal?.(ev);
      }),
      this.asr.onStateChange((ev) => {
        if (ev.mode) this.patch({ asrMode: ev.mode });
        this.deps.onExternalStateChange?.(ev);
      }),
      this.asr.onError((ev) => {
        const active = this.snapshot.convState !== 'off';
        if (active || this.deps.isHoldRecording?.()) {
          this.deps.onNotify?.('error', ev.message || '语音识别出错');
        }
        if (active) {
          this.patch({ convStatus: ev.message || '语音识别出错' });
          this.speakAnnouncement(buildVoiceTtsSystemAlert('asr_error', ev.message));
        }
      }),
      this.asr.onModeChange((ev) => {
        this.patch({ asrMode: ev.mode });
        const active = this.snapshot.convState !== 'off';
        if (ev.mode === 'local' && (active || this.deps.isHoldRecording?.())) {
          this.deps.onNotify?.('warning', ev.message);
          if (active) {
            this.patch({ convStatus: `本地模式 · ${ev.message}` });
            this.speakAnnouncement(buildVoiceTtsSystemAlert('cloud_fallback', ev.message));
          }
        }
      }),
    );
  }

  dispose(): void {
    this.detach();
    this.disposed = true;
    this.listeners.clear();
  }
}
