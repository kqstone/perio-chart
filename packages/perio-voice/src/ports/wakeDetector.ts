export interface VoiceWakeEvent {
  kind: 'wake' | 'resume';
  text: string;
}

export interface VoiceWakeDetectorPort {
  isAvailable(): Promise<boolean>;
  start(): Promise<boolean>;
  stop(): Promise<void>;
  feedPcm?(pcm16: ArrayBuffer): void;
  onWake(cb: (ev: VoiceWakeEvent) => void): () => void;
}

/** No-op wake detector for Web MVP (button / keyboard shortcut activation). */
export class NoopWakeDetector implements VoiceWakeDetectorPort {
  async isAvailable(): Promise<boolean> {
    return false;
  }

  async start(): Promise<boolean> {
    return false;
  }

  async stop(): Promise<void> {
    // Nothing to stop.
  }

  onWake(_cb: (ev: VoiceWakeEvent) => void): () => void {
    return () => {};
  }
}
