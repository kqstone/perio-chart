import {
  DEFAULT_VOICE_TTS_CONFIG,
  buildChartData,
  createDefaultChartData,
  normalizeVoiceTtsConfig,
  type ChartData,
  type VoiceTtsConfig,
} from '@kqstone/perio-chart';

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

const CHART_STORAGE_KEY = 'perio_mobile_chart_v1';
const CONFIG_STORAGE_KEY = 'perio_mobile_llm_config_v1';
const VOICE_TTS_STORAGE_KEY = 'perio_mobile_voice_tts_v1';

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  presetId: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  autoFillUnmentionedTeeth: false,
  autoFillMentionedSites: true,
};

export function loadStoredChart(): ChartData {
  try {
    const raw = localStorage.getItem(CHART_STORAGE_KEY);
    if (!raw) return createDefaultChartData();
    const parsed = JSON.parse(raw) as ChartData;
    return buildChartData(parsed);
  } catch {
    return createDefaultChartData();
  }
}

export function saveStoredChart(chartData: ChartData): void {
  try {
    localStorage.setItem(CHART_STORAGE_KEY, JSON.stringify(chartData));
  } catch {
    // Ignore quota failures
  }
}

export function loadLlmConfig(): LlmConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LLM_CONFIG };
    const parsed = JSON.parse(raw) as Partial<LlmConfig> & {
      autoFillDefaultPd?: boolean;
      // Drop legacy extension flag without inheriting it (must go through consent flow).
      enableRandom?: unknown;
    };
    const { autoFillDefaultPd: legacyAutoFill, enableRandom: _droppedLegacyFlag, ...rest } = parsed;
    void _droppedLegacyFlag;
    return {
      ...DEFAULT_LLM_CONFIG,
      ...rest,
      // Migrate the old single auto-fill switch: A off, B follows old value.
      autoFillUnmentionedTeeth: rest.autoFillUnmentionedTeeth ?? false,
      autoFillMentionedSites: rest.autoFillMentionedSites ?? legacyAutoFill ?? true,
    };
  } catch {
    return { ...DEFAULT_LLM_CONFIG };
  }
}

export function saveLlmConfig(config: LlmConfig): void {
  try {
    localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore quota failures
  }
}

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

// ============================================================================
// Voice M3 configuration & daily LLM quota (independent keys; standard untouched)
// ============================================================================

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

const VOICE_M3_STORAGE_KEY = 'perio_mobile_voice_m3_v1';
const VOICE_LLM_QUOTA_KEY = 'perio_mobile_voice_llm_quota_v1';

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
