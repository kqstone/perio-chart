import type { AudioCaptureDiagnostics } from './audioCapture';

export interface VoiceAsrRuntimeDiagnostics {
  listening: boolean;
  echoGated: boolean;
  mode: 'cloud' | 'local';
  voicePhase: 'dictation' | 'wake';
  lastError: string;
  capture: AudioCaptureDiagnostics | null;
}

export interface VoiceAsrStatus {
  supported: boolean;
  listening: boolean;
  mode: 'cloud' | 'local';
  voicePhase: 'dictation' | 'wake';
  /** Android: cloudKeySet; Desktop: safeStorage key or relay ready; Web: server relay ready. */
  cloudReady: boolean;
  /** Local offline model ready (Android SenseVoice / Desktop optional model). */
  modelReady?: boolean;
  hasMicPermission?: boolean;
  wakeWatchAvailable: boolean;
  unavailableReason?: string;
}

export interface VoiceAsrRuntimePort {
  getStatus(): Promise<VoiceAsrStatus>;
  startDictation(opts: { continuous: boolean }): Promise<{ started: boolean }>;
  startWakeWatch(): Promise<{ started: boolean; wakeWatchAvailable: boolean }>;
  pauseDictation(): Promise<{
    paused: boolean;
    cloudDisconnected: boolean;
    wakeWatchAvailable: boolean;
  }>;
  resumeDictation(): Promise<{ started: boolean }>;
  stop(): Promise<{ text: string; timedOut?: boolean }>;
  /** Optional echo gate hook: Web/Desktop forward to AudioCapture; Android gates natively. */
  setEchoGated?(gated: boolean): void;
  /** Optional privacy-safe live diagnostics snapshot. */
  getDiagnostics?(): VoiceAsrRuntimeDiagnostics;
  onPartial(cb: (ev: { text: string; seq?: number }) => void): () => void;
  onSegment(cb: (ev: { text: string; seq?: number }) => void): () => void;
  onFinal(cb: (ev: { text: string; timedOut?: boolean }) => void): () => void;
  onVolume(cb: (ev: { rms: number; level: number; elapsedMs: number }) => void): () => void;
  onModeChange(cb: (ev: { mode: 'cloud' | 'local'; message: string }) => void): () => void;
  onWakeDetected(cb: (ev: { kind: 'wake' | 'resume'; text: string }) => void): () => void;
  onAutoPaused(cb: (ev: { idleMs: number; wakeWatchAvailable: boolean }) => void): () => void;
  onError(cb: (ev: { code?: string; message: string }) => void): () => void;
  onStateChange(
    cb: (ev: {
      listening: boolean;
      mode?: 'cloud' | 'local';
      voicePhase?: 'dictation' | 'wake';
      timedOut?: boolean;
    }) => void,
  ): () => void;
}

export type VoiceAsrTransportEvent =
  | { type: 'started' }
  | { type: 'partial'; text: string; seq: number }
  | { type: 'segment'; text: string; seq: number }
  | { type: 'finished' }
  | { type: 'error'; code: string; message: string };

/** Low-level streaming ASR transport injected into `CompositeBrowserAsrRuntime`. */
export interface VoiceAsrTransportPort {
  connect(opts: { vocabularyId: string; sampleRate: 16000 }): Promise<void>;
  sendPcm(pcm16: ArrayBuffer): boolean;
  finish(): Promise<void>;
  close(): void;
  onEvent(cb: (ev: VoiceAsrTransportEvent) => void): () => void;
}
