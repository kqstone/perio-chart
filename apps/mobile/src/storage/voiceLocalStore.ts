import {
  DEFAULT_VOICE_TTS_CONFIG,
  normalizeVoiceTtsConfig,
  type VoiceTtsConfig,
} from '@kqstone/perio-voice';
import {
  DEFAULT_VOICE_M3_CONFIG,
  resolveLlmFallbackEnabled,
  type VoiceM3Config,
} from '@kqstone/perio-voice/llm';

export { DEFAULT_VOICE_M3_CONFIG, resolveLlmFallbackEnabled, type VoiceM3Config };

const VOICE_TTS_STORAGE_KEY = 'perio_mobile_voice_tts_v1';
const VOICE_M3_STORAGE_KEY = 'perio_mobile_voice_m3_v1';
const VOICE_LLM_QUOTA_KEY = 'perio_mobile_voice_llm_quota_v1';

export function loadVoiceTtsConfig(): VoiceTtsConfig {
  try {
    const raw = localStorage.getItem(VOICE_TTS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_VOICE_TTS_CONFIG };
    const parsed = JSON.parse(raw) as Partial<VoiceTtsConfig>;
    return normalizeVoiceTtsConfig(parsed);
  } catch {
    return { ...DEFAULT_VOICE_TTS_CONFIG };
  }
}

export function saveVoiceTtsConfig(config: VoiceTtsConfig): void {
  try {
    localStorage.setItem(VOICE_TTS_STORAGE_KEY, JSON.stringify(normalizeVoiceTtsConfig(config)));
  } catch {
    // Ignore quota failures
  }
}

export function loadVoiceM3Config(): VoiceM3Config {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_VOICE_M3_CONFIG };
    const raw = localStorage.getItem(VOICE_M3_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_VOICE_M3_CONFIG };
    const parsed = JSON.parse(raw) as Partial<VoiceM3Config>;
    return {
      llmFallbackEnabled:
        parsed.llmFallbackEnabled === true || parsed.llmFallbackEnabled === false
          ? parsed.llmFallbackEnabled
          : 'auto',
      llmTimeoutMs:
        typeof parsed.llmTimeoutMs === 'number' && Number.isFinite(parsed.llmTimeoutMs)
          ? Math.max(2_000, Math.min(15_000, Math.round(parsed.llmTimeoutMs)))
          : DEFAULT_VOICE_M3_CONFIG.llmTimeoutMs,
      llmDailyLimit:
        typeof parsed.llmDailyLimit === 'number' && Number.isFinite(parsed.llmDailyLimit)
          ? Math.max(1, Math.min(1000, Math.round(parsed.llmDailyLimit)))
          : DEFAULT_VOICE_M3_CONFIG.llmDailyLimit,
      llmSessionLimit:
        typeof parsed.llmSessionLimit === 'number' && Number.isFinite(parsed.llmSessionLimit)
          ? Math.max(1, Math.min(200, Math.round(parsed.llmSessionLimit)))
          : DEFAULT_VOICE_M3_CONFIG.llmSessionLimit,
      auditSaveTranscript:
        typeof parsed.auditSaveTranscript === 'boolean'
          ? parsed.auditSaveTranscript
          : DEFAULT_VOICE_M3_CONFIG.auditSaveTranscript,
      confirmTimeoutMs:
        typeof parsed.confirmTimeoutMs === 'number' && Number.isFinite(parsed.confirmTimeoutMs)
          ? Math.max(5_000, Math.min(30_000, Math.round(parsed.confirmTimeoutMs)))
          : DEFAULT_VOICE_M3_CONFIG.confirmTimeoutMs,
    };
  } catch {
    return { ...DEFAULT_VOICE_M3_CONFIG };
  }
}

export function saveVoiceM3Config(config: VoiceM3Config): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(VOICE_M3_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore quota failures
  }
}

function todayKey(now: number = Date.now()): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function loadLlmDailyUsage(now: number = Date.now()): number {
  try {
    if (typeof localStorage === 'undefined') return 0;
    const raw = localStorage.getItem(VOICE_LLM_QUOTA_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { date?: string; count?: number };
    if (parsed.date !== todayKey(now)) return 0;
    return typeof parsed.count === 'number' && Number.isFinite(parsed.count)
      ? Math.max(0, Math.floor(parsed.count))
      : 0;
  } catch {
    return 0;
  }
}

export function incrementLlmDailyUsage(delta = 1, now: number = Date.now()): number {
  const next = loadLlmDailyUsage(now) + Math.max(0, Math.floor(delta));
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        VOICE_LLM_QUOTA_KEY,
        JSON.stringify({ date: todayKey(now), count: next }),
      );
    }
  } catch {
    // Ignore quota failures
  }
  return next;
}
