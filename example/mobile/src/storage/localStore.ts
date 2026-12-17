import { buildChartData, createDefaultChartData, type ChartData } from '../../../../src/types';

export interface LlmConfig {
  presetId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  autoFillDefaultPd: boolean;
}

const CHART_STORAGE_KEY = 'perio_mobile_chart_v1';
const CONFIG_STORAGE_KEY = 'perio_mobile_llm_config_v1';

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  presetId: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  autoFillDefaultPd: true,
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
    const parsed = JSON.parse(raw) as Partial<LlmConfig>;
    return {
      ...DEFAULT_LLM_CONFIG,
      ...parsed,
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

