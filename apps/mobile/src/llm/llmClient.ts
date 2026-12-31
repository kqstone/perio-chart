import type { ChartData } from '@kqstone/perio-chart';
import {
  isChartEmpty,
  serializeChartToDsl,
  type ChartTypeSummary,
  type PerioDslField,
} from '@kqstone/perio-chart/dsl';
import type { LlmConfig } from '../storage/localStore';
import type { PreviousRound } from './entryContext';
import {
  buildPerioLlmSystemPrompt,
  normalizeAsrText,
  type ActiveExtensionPromptMeta,
} from './promptBuilder';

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
  chartStructureSummary?: string | null;
  /** Optional PerioDSL 2.0 snapshot of currentChart (set null to suppress). */
  chartDslSnapshot?: string | null;
  /** Serialization format for chart read context. Default 'compact' (Decision 7A). */
  serializeFormat?: 'compact' | 'flat';
  previousRound?: PreviousRound | null;
  incremental?: boolean;
  /** Optional verified enabled extensions providing neutral prompt hints. */
  activeExtensions?: readonly ActiveExtensionPromptMeta[];
  /** Optional max_tokens cap (used by voice LLM fallback to bound latency & cost). */
  maxTokens?: number;
  /** Optional compact cursor JSON string prepended in voice LLM fallback mode. */
  voiceCursorContext?: string;
  signal?: AbortSignal;
}

/**
 * Assemble the user message for the LLM. Includes PerioDSL 2.0 chart snapshot
 * (Compact Canonical by default) and/or structure summary and previous round.
 */
export function buildUserMessage({
  userText,
  previousRound,
  chartStructureSummary,
  chartDslSnapshot,
  voiceCursorContext,
}: {
  userText: string;
  previousRound?: PreviousRound | null;
  chartStructureSummary?: string | null;
  chartDslSnapshot?: string | null;
  voiceCursorContext?: string;
}): string {
  const summary = chartStructureSummary?.trim();
  const snapshot = chartDslSnapshot?.trim();
  const cursorCtx = voiceCursorContext?.trim();
  const hasPrev = Boolean(previousRound && (previousRound.inputText.trim() || previousRound.dslText.trim()));

  if (!summary && !snapshot && !cursorCtx && !hasPrev) {
    return userText;
  }

  const sections: string[] = [];
  if (cursorCtx) {
    sections.push(`【当前游标】\n${cursorCtx}`);
  }
  if (snapshot) {
    sections.push(`【当前表 PerioDSL 2.0 状态】\n${snapshot}`);
  }
  if (summary) {
    sections.push(`【当前表状态】\n${summary}`);
  }
  if (hasPrev && previousRound) {
    sections.push(
      [
        '【上一轮参考（仅供指代消解；只输出本轮变更，不要重复上一轮 DSL；纠正/修改类除外，按本轮指令输出修正行）】',
        `原文：${previousRound.inputText.trim()}`,
        'DSL：',
        previousRound.dslText.trim() || '(无)',
      ].join('\n'),
    );
  }
  sections.push(`【本轮输入】\n${userText}`);
  return sections.join('\n\n');
}

/** Call an OpenAI-compatible chat completions endpoint and return PerioDSL 2.0 lines. */
export async function convertTextToPerioDsl({
  inputText,
  config,
  uiScopeTeeth,
  uiScopeFields,
  currentChart,
  chartSummary,
  chartStructureSummary,
  chartDslSnapshot,
  serializeFormat = 'compact',
  previousRound,
  incremental,
  activeExtensions,
  maxTokens,
  voiceCursorContext,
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
    activeExtensions,
    serializeFormat,
    voiceCursorHint: voiceCursorContext,
  });

  const resolvedSnapshot =
    chartDslSnapshot !== undefined
      ? chartDslSnapshot
      : currentChart && !isChartEmpty(currentChart)
        ? serializeChartToDsl(currentChart, { compact: serializeFormat !== 'flat' })
        : null;

  const userMessage = buildUserMessage({
    userText,
    previousRound,
    chartStructureSummary,
    chartDslSnapshot: resolvedSnapshot,
    voiceCursorContext,
  });

  const body: Record<string, unknown> = {
    model: config.model.trim(),
    temperature: 0.1,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userMessage },
    ],
  };
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) {
    body.max_tokens = Math.round(maxTokens);
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey.trim()}`,
    },
    body: JSON.stringify(body),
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
