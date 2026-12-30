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
