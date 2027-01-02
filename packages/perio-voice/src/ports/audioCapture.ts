export type AudioCapturePermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

export interface AudioCaptureStartOptions {
  targetSampleRate: 16000;
  /** Frame duration in ms (default 100ms = 1600 samples = 3200 bytes). */
  frameDurationMs?: 50 | 100;
  /** Browser AEC hint (default true). Software half-duplex gate remains primary. */
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
}

export interface AudioCaptureFrame {
  pcm16: ArrayBuffer;
  rms: number;
  level: number;
  elapsedMs: number;
}

export interface AudioCaptureError {
  code: string;
  message: string;
}

export interface VoiceAudioCapturePort {
  isSupported(): { supported: boolean; reason?: string };
  getPermissionState(): Promise<AudioCapturePermissionState>;
  start(options: AudioCaptureStartOptions): Promise<void>;
  stop(): Promise<void>;
  /** Half-duplex anti-echo gate: when true, drop PCM output and zero RMS. */
  setGated(gated: boolean): void;
  onFrame(cb: (frame: AudioCaptureFrame) => void): () => void;
  onError(cb: (err: AudioCaptureError) => void): () => void;
}
