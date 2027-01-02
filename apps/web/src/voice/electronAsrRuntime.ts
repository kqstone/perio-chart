/**
 * Electron renderer ASR runtime implementing `VoiceAsrRuntimePort`.
 *
 * - Captures 16kHz Int16 PCM via shared `WebAudioCaptureAdapter` (Blob AudioWorklet).
 * - Streams PCM to Electron main process via `window.perioApi.voiceAsrSendPcm`.
 * - Enforces 30s idle auto-pause via shared `VoiceIdleAutoPauseMonitor` (disconnects
 *   cloud/relay WS immediately on pause; keeps local wake-word watch ONLY when the
 *   offline SenseVoice model + runtime are ready).
 * - API keys and OAuth tokens never enter the renderer.
 */
import {
  DASHSCOPE_SAMPLE_RATE,
  VoiceIdleAutoPauseMonitor,
  WebAudioCaptureAdapter,
  type VoiceAsrRuntimePort,
  type VoiceAsrStatus,
  type VoiceAudioCapturePort,
} from '@kqstone/perio-voice';
import type { DesktopVoiceAsrEvent, PerioDesktopApi } from '../api/desktop';

export interface ElectronDesktopAsrRuntimeOptions {
  api: PerioDesktopApi;
  capture?: VoiceAudioCapturePort;
  now?: () => number;
  idlePollIntervalMs?: number;
  autoPauseTimeoutMs?: number;
}

export class ElectronDesktopAsrRuntime implements VoiceAsrRuntimePort {
  private readonly api: PerioDesktopApi;
  private readonly capture: VoiceAudioCapturePort;
  private readonly idleMonitor: VoiceIdleAutoPauseMonitor;

  private listening = false;
  private echoGated = false;
  private activeMode: 'cloud' | 'local' = 'cloud';
  private voicePhase: 'dictation' | 'wake' = 'wake';
  private unsubCaptureFrame: (() => void) | null = null;
  private unsubCaptureError: (() => void) | null = null;
  private unsubMainEvent: (() => void) | null = null;

  private readonly partialListeners = new Set<(ev: { text: string; seq?: number }) => void>();
  private readonly segmentListeners = new Set<(ev: { text: string; seq?: number }) => void>();
  private readonly finalListeners = new Set<(ev: { text: string; timedOut?: boolean }) => void>();
  private readonly volumeListeners = new Set<(ev: { rms: number; level: number; elapsedMs: number }) => void>();
  private readonly modeListeners = new Set<(ev: { mode: 'cloud' | 'local'; message: string }) => void>();
  private readonly wakeListeners = new Set<(ev: { kind: 'wake' | 'resume'; text: string }) => void>();
  private readonly autoPauseListeners = new Set<(ev: { idleMs: number; wakeWatchAvailable: boolean }) => void>();
  private readonly errorListeners = new Set<(ev: { code?: string; message: string }) => void>();
  private readonly stateListeners = new Set<
    (ev: {
      listening: boolean;
      mode?: 'cloud' | 'local';
      voicePhase?: 'dictation' | 'wake';
      timedOut?: boolean;
    }) => void
  >();

  constructor(options: ElectronDesktopAsrRuntimeOptions) {
    this.api = options.api;
    this.capture = options.capture ?? new WebAudioCaptureAdapter();
    this.idleMonitor = new VoiceIdleAutoPauseMonitor({
      timeoutMs: options.autoPauseTimeoutMs,
      pollIntervalMs: options.idlePollIntervalMs,
      now: options.now,
      onAutoPause: (ev) => {
        void this.handleIdleAutoPause(ev.idleMs);
      },
    });
    this.bindListeners();
  }

  private bindListeners(): void {
    this.unsubCaptureFrame = this.capture.onFrame((frame) => {
      if (!this.listening) return;
      const effectiveRms = this.echoGated ? 0 : frame.rms;
      const effectiveLevel = this.echoGated ? 0 : frame.level;
      if (this.voicePhase === 'dictation') {
        for (const cb of this.volumeListeners) {
          cb({ rms: effectiveRms, level: effectiveLevel, elapsedMs: frame.elapsedMs });
        }
      }
      if (this.echoGated) return;
      if (this.voicePhase === 'dictation') {
        this.idleMonitor.noteAudioFrame(frame.rms, false);
      }
      this.api.voiceAsrSendPcm?.(frame.pcm16);
    });

    this.unsubCaptureError = this.capture.onError((err) => {
      for (const cb of this.errorListeners) cb({ code: err.code, message: err.message });
    });

    if (this.api.onVoiceAsrEvent) {
      this.unsubMainEvent = this.api.onVoiceAsrEvent((ev: DesktopVoiceAsrEvent) => {
        switch (ev.type) {
          case 'partial':
            if (this.echoGated || !ev.text) return;
            this.idleMonitor.noteTextActivity(ev.text);
            for (const cb of this.partialListeners) cb({ text: ev.text, seq: ev.seq });
            break;
          case 'segment':
            if (this.echoGated || !ev.text) return;
            this.idleMonitor.noteTextActivity(ev.text);
            for (const cb of this.segmentListeners) cb({ text: ev.text, seq: ev.seq });
            break;
          case 'modeChange':
            if (ev.mode) this.activeMode = ev.mode;
            for (const cb of this.modeListeners) {
              cb({ mode: ev.mode ?? 'cloud', message: ev.message ?? '' });
            }
            break;
          case 'wakeDetected':
            if (this.echoGated || !ev.kind) return;
            for (const cb of this.wakeListeners) {
              cb({ kind: ev.kind, text: ev.text ?? '' });
            }
            break;
          case 'error':
            for (const cb of this.errorListeners) {
              cb({ code: ev.code, message: ev.message ?? '语音识别出错' });
            }
            break;
          case 'stateChange':
            if (ev.mode) this.activeMode = ev.mode;
            if (ev.voicePhase) this.voicePhase = ev.voicePhase;
            for (const cb of this.stateListeners) {
              cb({
                listening: Boolean(ev.listening),
                mode: ev.mode,
                voicePhase: ev.voicePhase,
              });
            }
            break;
          default:
            break;
        }
      });
    }
  }

  /** Expose manual idle check for deterministic unit tests (when pollIntervalMs = 0). */
  checkIdle(at?: number): void {
    this.idleMonitor.check(at);
  }

  async getStatus(): Promise<VoiceAsrStatus> {
    const cap = this.capture.isSupported();
    const perm = await this.capture.getPermissionState();
    const remote = await this.api.voiceStatus?.().catch(() => null);
    return {
      supported: cap.supported && Boolean(remote?.supported ?? true),
      listening: this.listening,
      mode: remote?.mode ?? this.activeMode,
      voicePhase: remote?.voicePhase ?? this.voicePhase,
      cloudReady: Boolean(remote?.cloudReady),
      modelReady: Boolean(remote?.modelReady),
      hasMicPermission: perm === 'granted',
      wakeWatchAvailable: Boolean(remote?.wakeWatchAvailable),
      unavailableReason: cap.reason,
    };
  }

  async startDictation(_opts: { continuous: boolean }): Promise<{ started: boolean }> {
    return this.resumeDictation();
  }

  async startWakeWatch(): Promise<{ started: boolean; wakeWatchAvailable: boolean }> {
    const res = await this.api.voiceAsrStart?.({ phase: 'wake' });
    const avail = Boolean(res?.wakeWatchAvailable);
    if (!avail) {
      return { started: false, wakeWatchAvailable: false };
    }
    this.voicePhase = 'wake';
    this.activeMode = 'local';
    try {
      await this.capture.start({
        targetSampleRate: DASHSCOPE_SAMPLE_RATE,
        frameDurationMs: 100,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      });
      this.capture.setGated(this.echoGated);
      this.listening = true;
      return { started: true, wakeWatchAvailable: true };
    } catch {
      await this.api.voiceAsrPause?.().catch(() => undefined);
      this.listening = false;
      return { started: false, wakeWatchAvailable: true };
    }
  }

  async resumeDictation(): Promise<{ started: boolean }> {
    const cap = this.capture.isSupported();
    if (!cap.supported) {
      throw new Error(cap.reason ?? '当前环境不支持麦克风采集');
    }
    const startRes = await this.api.voiceAsrStart?.({ phase: 'dictation' });
    if (!startRes?.started) {
      throw new Error('无法启动桌面语音识别');
    }
    this.activeMode = startRes.mode ?? 'cloud';
    this.voicePhase = 'dictation';
    try {
      await this.capture.start({
        targetSampleRate: DASHSCOPE_SAMPLE_RATE,
        frameDurationMs: 100,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      });
    } catch (err) {
      await this.api.voiceAsrPause?.().catch(() => undefined);
      throw err;
    }
    this.capture.setGated(this.echoGated);
    this.listening = true;
    this.idleMonitor.start();
    for (const cb of this.stateListeners) {
      cb({ listening: true, mode: this.activeMode, voicePhase: 'dictation' });
    }
    return { started: true };
  }

  async pauseDictation(): Promise<{
    paused: boolean;
    cloudDisconnected: boolean;
    wakeWatchAvailable: boolean;
  }> {
    this.idleMonitor.stop();
    this.voicePhase = 'wake';
    const res = (await this.api.voiceAsrPause?.().catch(() => null)) ?? {
      paused: true,
      cloudDisconnected: true,
      wakeWatchAvailable: false,
    };
    if (res.wakeWatchAvailable) {
      // Keep mic open locally ONLY for offline wake-word watch; cloud WS is already closed.
      this.listening = true;
      this.activeMode = 'local';
    } else {
      this.listening = false;
      await this.capture.stop();
    }
    for (const cb of this.stateListeners) {
      cb({ listening: false, mode: this.activeMode, voicePhase: 'wake' });
    }
    return res;
  }

  async stop(): Promise<{ text: string; timedOut?: boolean }> {
    this.idleMonitor.stop();
    this.listening = false;
    this.voicePhase = 'wake';
    await this.capture.stop();
    const res = await this.api.voiceAsrStop?.().catch(() => ({ text: '' }));
    const text = res?.text ?? '';
    for (const cb of this.finalListeners) cb({ text });
    for (const cb of this.stateListeners) {
      cb({ listening: false, mode: this.activeMode, voicePhase: 'wake' });
    }
    return { text };
  }

  setEchoGated(gated: boolean): void {
    this.echoGated = gated;
    this.capture.setGated(gated);
    void this.api.voiceAsrSetEchoGated?.(gated).catch(() => undefined);
  }

  private async handleIdleAutoPause(idleMs: number): Promise<void> {
    if (!this.listening || this.voicePhase !== 'dictation') return;
    const res = await this.pauseDictation();
    for (const cb of this.autoPauseListeners) {
      cb({ idleMs, wakeWatchAvailable: res.wakeWatchAvailable });
    }
  }

  onPartial(cb: (ev: { text: string; seq?: number }) => void): () => void {
    this.partialListeners.add(cb);
    return () => {
      this.partialListeners.delete(cb);
    };
  }
  onSegment(cb: (ev: { text: string; seq?: number }) => void): () => void {
    this.segmentListeners.add(cb);
    return () => {
      this.segmentListeners.delete(cb);
    };
  }
  onFinal(cb: (ev: { text: string; timedOut?: boolean }) => void): () => void {
    this.finalListeners.add(cb);
    return () => {
      this.finalListeners.delete(cb);
    };
  }
  onVolume(cb: (ev: { rms: number; level: number; elapsedMs: number }) => void): () => void {
    this.volumeListeners.add(cb);
    return () => {
      this.volumeListeners.delete(cb);
    };
  }
  onModeChange(cb: (ev: { mode: 'cloud' | 'local'; message: string }) => void): () => void {
    this.modeListeners.add(cb);
    return () => {
      this.modeListeners.delete(cb);
    };
  }
  onWakeDetected(cb: (ev: { kind: 'wake' | 'resume'; text: string }) => void): () => void {
    this.wakeListeners.add(cb);
    return () => {
      this.wakeListeners.delete(cb);
    };
  }
  onAutoPaused(cb: (ev: { idleMs: number; wakeWatchAvailable: boolean }) => void): () => void {
    this.autoPauseListeners.add(cb);
    return () => {
      this.autoPauseListeners.delete(cb);
    };
  }
  onError(cb: (ev: { code?: string; message: string }) => void): () => void {
    this.errorListeners.add(cb);
    return () => {
      this.errorListeners.delete(cb);
    };
  }
  onStateChange(
    cb: (ev: {
      listening: boolean;
      mode?: 'cloud' | 'local';
      voicePhase?: 'dictation' | 'wake';
      timedOut?: boolean;
    }) => void,
  ): () => void {
    this.stateListeners.add(cb);
    return () => {
      this.stateListeners.delete(cb);
    };
  }

  dispose(): void {
    this.idleMonitor.stop();
    this.listening = false;
    void this.capture.stop();
    this.unsubCaptureFrame?.();
    this.unsubCaptureError?.();
    this.unsubMainEvent?.();
    this.unsubCaptureFrame = null;
    this.unsubCaptureError = null;
    this.unsubMainEvent = null;
  }
}
