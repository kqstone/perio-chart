/**
 * Composite browser/Electron ASR runtime combining:
 * - `VoiceAudioCapturePort` (AudioWorklet 16kHz PCM + half-duplex gate)
 * - `VoiceAsrTransportPort` (Web relay WS or Electron main-process Bailian WS)
 * - `VoiceWakeDetectorPort` (defaults to `NoopWakeDetector`)
 * - `VoiceIdleAutoPauseMonitor` (30s idle disconnect matching Android native rule)
 */
import { VoiceIdleAutoPauseMonitor } from '../engine/idleAutoPause';
import type {
  VoiceAsrRuntimeDiagnostics,
  VoiceAsrRuntimePort,
  VoiceAsrStatus,
  VoiceAsrTransportPort,
} from '../ports/asrRuntime';
import type { VoiceAudioCapturePort } from '../ports/audioCapture';
import { NoopWakeDetector, type VoiceWakeDetectorPort } from '../ports/wakeDetector';
import { DASHSCOPE_SAMPLE_RATE, DASHSCOPE_VOCABULARY_ID } from './dashscopeProtocol';

export interface CompositeBrowserAsrRuntimeOptions {
  capture: VoiceAudioCapturePort;
  transport: VoiceAsrTransportPort;
  wakeDetector?: VoiceWakeDetectorPort;
  vocabularyId?: string;
  isCloudReady?: () => Promise<boolean> | boolean;
  /** Optional clock & poll interval overrides for deterministic testing. */
  now?: () => number;
  idlePollIntervalMs?: number;
  autoPauseTimeoutMs?: number;
}

export class CompositeBrowserAsrRuntime implements VoiceAsrRuntimePort {
  private readonly capture: VoiceAudioCapturePort;
  private readonly transport: VoiceAsrTransportPort;
  private readonly wakeDetector: VoiceWakeDetectorPort;
  private readonly vocabularyId: string;
  private readonly isCloudReady: () => Promise<boolean> | boolean;
  private readonly idleMonitor: VoiceIdleAutoPauseMonitor;

  private listening = false;
  private echoGated = false;
  private voicePhase: 'dictation' | 'wake' = 'wake';
  private lastSegmentText = '';
  private lastError = '';
  private unsubs: Array<() => void> = [];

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

  constructor(options: CompositeBrowserAsrRuntimeOptions) {
    this.capture = options.capture;
    this.transport = options.transport;
    this.wakeDetector = options.wakeDetector ?? new NoopWakeDetector();
    this.vocabularyId = options.vocabularyId ?? DASHSCOPE_VOCABULARY_ID;
    this.isCloudReady = options.isCloudReady ?? (() => true);
    this.idleMonitor = new VoiceIdleAutoPauseMonitor({
      timeoutMs: options.autoPauseTimeoutMs,
      pollIntervalMs: options.idlePollIntervalMs,
      now: options.now,
      onAutoPause: (ev) => {
        void this.handleIdleAutoPause(ev.idleMs);
      },
    });
    this.bindInternalListeners();
  }

  private bindInternalListeners(): void {
    this.unsubs.push(
      this.capture.onFrame((frame) => {
        if (!this.listening || this.voicePhase !== 'dictation') return;
        const effectiveRms = this.echoGated ? 0 : frame.rms;
        const effectiveLevel = this.echoGated ? 0 : frame.level;
        for (const cb of this.volumeListeners) {
          cb({ rms: effectiveRms, level: effectiveLevel, elapsedMs: frame.elapsedMs });
        }
        if (this.echoGated) return;
        this.idleMonitor.noteAudioFrame(frame.rms, false);
        this.transport.sendPcm(frame.pcm16);
      }),
      this.capture.onError((err) => {
        this.lastError = err.message;
        for (const cb of this.errorListeners) cb({ code: err.code, message: err.message });
      }),
      this.transport.onEvent((ev) => {
        switch (ev.type) {
          case 'partial':
            if (this.echoGated) return;
            this.idleMonitor.noteTextActivity(ev.text);
            for (const cb of this.partialListeners) cb({ text: ev.text, seq: ev.seq });
            break;
          case 'segment':
            if (this.echoGated) return;
            this.lastSegmentText = ev.text;
            this.idleMonitor.noteTextActivity(ev.text);
            for (const cb of this.segmentListeners) cb({ text: ev.text, seq: ev.seq });
            break;
          case 'error':
            this.lastError = ev.message;
            for (const cb of this.errorListeners) cb({ code: ev.code, message: ev.message });
            break;
          case 'finished':
            break;
          default:
            break;
        }
      }),
      this.wakeDetector.onWake((ev) => {
        for (const cb of this.wakeListeners) cb(ev);
      }),
    );
  }

  /** Expose manual idle check for deterministic unit tests (when pollIntervalMs = 0). */
  checkIdle(at?: number): void {
    this.idleMonitor.check(at);
  }

  async getStatus(): Promise<VoiceAsrStatus> {
    const cap = this.capture.isSupported();
    const wakeAvail = await this.wakeDetector.isAvailable();
    const cloudReady = Boolean(await this.isCloudReady());
    const perm = await this.capture.getPermissionState();
    return {
      supported: cap.supported,
      listening: this.listening,
      mode: 'cloud',
      voicePhase: this.voicePhase,
      cloudReady,
      hasMicPermission: perm === 'granted',
      wakeWatchAvailable: wakeAvail,
      unavailableReason: cap.reason,
    };
  }

  async startDictation(_opts: { continuous: boolean }): Promise<{ started: boolean }> {
    return this.resumeDictation();
  }

  async startWakeWatch(): Promise<{ started: boolean; wakeWatchAvailable: boolean }> {
    const avail = await this.wakeDetector.isAvailable();
    if (!avail) {
      return { started: false, wakeWatchAvailable: false };
    }
    const started = await this.wakeDetector.start();
    this.voicePhase = 'wake';
    return { started, wakeWatchAvailable: true };
  }

  async resumeDictation(): Promise<{ started: boolean }> {
    const cap = this.capture.isSupported();
    if (!cap.supported) {
      throw new Error(cap.reason ?? '当前环境不支持麦克风采集');
    }
    await this.wakeDetector.stop();
    await this.transport.connect({
      vocabularyId: this.vocabularyId,
      sampleRate: DASHSCOPE_SAMPLE_RATE,
    });
    try {
      await this.capture.start({
        targetSampleRate: DASHSCOPE_SAMPLE_RATE,
        frameDurationMs: 100,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      });
    } catch (err) {
      this.transport.close();
      throw err;
    }
    this.capture.setGated(this.echoGated);
    this.listening = true;
    this.voicePhase = 'dictation';
    this.lastSegmentText = '';
    this.idleMonitor.start();
    for (const cb of this.stateListeners) {
      cb({ listening: true, mode: 'cloud', voicePhase: 'dictation' });
    }
    return { started: true };
  }

  async pauseDictation(): Promise<{
    paused: boolean;
    cloudDisconnected: boolean;
    wakeWatchAvailable: boolean;
  }> {
    this.idleMonitor.stop();
    this.listening = false;
    this.voicePhase = 'wake';
    this.transport.close();
    await this.capture.stop();
    const wakeAvail = await this.wakeDetector.isAvailable();
    if (wakeAvail) {
      await this.wakeDetector.start();
    }
    for (const cb of this.stateListeners) {
      cb({ listening: false, mode: 'cloud', voicePhase: 'wake' });
    }
    return {
      paused: true,
      cloudDisconnected: true,
      wakeWatchAvailable: wakeAvail,
    };
  }

  async stop(): Promise<{ text: string; timedOut?: boolean }> {
    this.idleMonitor.stop();
    this.listening = false;
    this.voicePhase = 'wake';
    await this.capture.stop();
    await this.transport.finish().catch(() => undefined);
    this.transport.close();
    const text = this.lastSegmentText;
    this.lastSegmentText = '';
    for (const cb of this.finalListeners) cb({ text });
    for (const cb of this.stateListeners) {
      cb({ listening: false, mode: 'cloud', voicePhase: 'wake' });
    }
    return { text };
  }

  setEchoGated(gated: boolean): void {
    this.echoGated = gated;
    this.capture.setGated(gated);
  }

  getDiagnostics(): VoiceAsrRuntimeDiagnostics {
    return {
      listening: this.listening,
      echoGated: this.echoGated,
      mode: 'cloud',
      voicePhase: this.voicePhase,
      lastError: this.lastError,
      capture: this.capture.getDiagnostics?.() ?? null,
    };
  }

  private async handleIdleAutoPause(idleMs: number): Promise<void> {
    if (!this.listening) return;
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
    this.transport.close();
    void this.capture.stop();
    for (const unsub of this.unsubs) unsub();
    this.unsubs = [];
  }
}
