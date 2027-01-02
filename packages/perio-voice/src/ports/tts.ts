export interface VoiceTtsStatus {
  /** Platform supports TTS (Android native or browser speechSynthesis). */
  supported: boolean;
  initialized: boolean;
  available: boolean;
  zhSupported: boolean;
  speaking: boolean;
  reason: string;
}

export interface VoiceTtsSpeakOptions {
  text: string;
  rate?: number;
  volume?: number;
  tailGuardMs?: number;
  utteranceId?: string;
  queueMode?: 'flush' | 'add';
}

export interface VoiceTtsSpeakResult {
  spoken: boolean;
  utteranceId: string;
  reason?: string;
}

export interface VoiceTtsSpeakEvent {
  utteranceId: string;
  tailGuardMs?: number;
  error?: boolean;
  reason?: string;
}

export interface VoiceTtsPort {
  getStatus(): Promise<VoiceTtsStatus>;
  speak(opts: VoiceTtsSpeakOptions): Promise<VoiceTtsSpeakResult>;
  stop(): Promise<{ stopped: boolean }>;
  onSpeakStart(cb: (ev: VoiceTtsSpeakEvent) => void): () => void;
  onSpeakEnd(cb: (ev: VoiceTtsSpeakEvent) => void): () => void;
}
