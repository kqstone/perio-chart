import type { VoiceTtsConfig } from '../engine/voiceTts';
import type { VoiceM3Config } from '../llm/types';

export interface CloudAsrCredentialStatus {
  mode: 'server_managed' | 'local_key' | 'byok_session' | 'unconfigured';
  ready: boolean;
  editable: boolean;
  hint?: string;
}

export interface VoiceConfigStorePort {
  loadTtsConfig(): Promise<VoiceTtsConfig>;
  saveTtsConfig(cfg: VoiceTtsConfig): Promise<void>;
  loadM3Config(): Promise<VoiceM3Config>;
  saveM3Config(cfg: VoiceM3Config): Promise<void>;
  getCloudAsrCredentialStatus(): Promise<CloudAsrCredentialStatus>;
  /** Empty string clears stored key. Write-only: plaintext is never returned. */
  setCloudAsrKey?(apiKey: string): Promise<{ ready: boolean }>;
  loadLlmDailyUsage(): Promise<number>;
  incrementLlmDailyUsage(delta: number): Promise<number>;
}
