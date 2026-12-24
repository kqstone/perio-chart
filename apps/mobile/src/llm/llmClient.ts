import type { ChartData } from '@kqstone/perio-chart';
import type { LlmConfig } from '../storage/localStore';
import {
  buildPerioLlmSystemPrompt,
  normalizeAsrText,
  type ChartTypeSummary,
  type PerioDslField,
} from './perioRuleDsl';

export interface LlmPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
}

export const LLM_PRESETS: readonly LlmPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  },
  {
    id: 'qwen',
    label: '通义千问 (DashScope)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 (SiliconFlow)',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
  },
  {
    id: 'custom',
    label: '自定义 OpenAI 兼容接口',
    baseUrl: '',
    defaultModel: '',
  },
];

function normalizeCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('请先在设置中填写 LLM API Base URL');
  }
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

export interface ConvertTextToDslOptions {
  inputText: string;
  config: LlmConfig;
  uiScopeTeeth?: number[] | null;
  uiScopeFields?: PerioDslField[] | null;
  currentChart?: ChartData;
  chartSummary?: string | ChartTypeSummary;
  incremental?: boolean;
  signal?: AbortSignal;
}

/** Call an OpenAI-compatible chat completions endpoint and return compact DSL lines. */
export async function convertTextToPerioDsl({
  inputText,
  config,
  uiScopeTeeth,
  uiScopeFields,
  currentChart,
  chartSummary,
  incremental,
  signal,
}: ConvertTextToDslOptions): Promise<string> {
  const userText = normalizeAsrText(inputText).trim();
  if (!userText) {
    throw new Error('请先输入或口述牙周检查内容');
  }
  if (!config.apiKey.trim()) {
    throw new Error('请先在“设置”中配置 LLM API Key');
  }
  if (!config.model.trim()) {
    throw new Error('请先在“设置”中填写模型名称（如 deepseek-chat / qwen-plus）');
  }

  const url = normalizeCompletionsUrl(config.baseUrl);
  const systemPrompt = buildPerioLlmSystemPrompt({
    uiScopeTeeth,
    uiScopeFields,
    currentChart,
    chartSummary,
    incremental,
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: config.model.trim(),
      temperature: 0.1,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userText },
      ],
    }),
    signal,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`LLM 接口请求失败 (${response.status}): ${errText.slice(0, 180) || response.statusText}`);
  }

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string };
  };

  if (json.error?.message) {
    throw new Error(`LLM 返回错误: ${json.error.message}`);
  }

  const content = json.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error('LLM 未返回有效规则文本');
  }

  return content;
}

/** Verify API credentials and endpoint connectivity with a minimal request. */
export async function testLlmConnection(config: LlmConfig): Promise<void> {
  const url = normalizeCompletionsUrl(config.baseUrl);
  if (!config.apiKey.trim()) {
    throw new Error('请先填写 API Key');
  }
  if (!config.model.trim()) {
    throw new Error('请先填写模型名称');
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: config.model.trim(),
      max_tokens: 8,
      messages: [{ role: 'user', content: '回复 OK' }],
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`连接失败 (${response.status}): ${errText.slice(0, 160) || response.statusText}`);
  }
}

