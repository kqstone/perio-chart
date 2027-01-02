export interface LlmConfig {
  presetId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** A: unmentioned empty teeth get healthy defaults. Default off. */
  autoFillUnmentionedTeeth: boolean;
  /** B: mentioned teeth get unmentioned empty sites filled. Default on. */
  autoFillMentionedSites: boolean;
}

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  presetId: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  autoFillUnmentionedTeeth: false,
  autoFillMentionedSites: true,
};

export interface VoiceM3Config {
  /** P1A: 'auto' enables fallback whenever LLM API Key is configured; explicit boolean overrides. */
  llmFallbackEnabled: boolean | 'auto';
  /** Single-call timeout (ms). Total budget with 1x repair/upgrade capped at 15000ms. */
  llmTimeoutMs: number;
  /** Daily call cap across all sessions on this device. */
  llmDailyLimit: number;
  /** Per-session call cap. */
  llmSessionLimit: number;
  /** P8A: persist redacted raw/calibrated transcripts in local IndexedDB audit log. */
  auditSaveTranscript: boolean;
  /** Pending confirmation auto-cancel timeout (ms). */
  confirmTimeoutMs: number;
}

export const DEFAULT_VOICE_M3_CONFIG: VoiceM3Config = {
  llmFallbackEnabled: 'auto',
  llmTimeoutMs: 9_000,
  llmDailyLimit: 100,
  llmSessionLimit: 20,
  auditSaveTranscript: true,
  confirmTimeoutMs: 10_000,
};

export function resolveLlmFallbackEnabled(m3: VoiceM3Config, llm: LlmConfig): boolean {
  if (m3.llmFallbackEnabled === false) return false;
  if (!llm.apiKey.trim() || !llm.baseUrl.trim() || !llm.model.trim()) return false;
  return true;
}
