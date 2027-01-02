/**
 * Alibaba Cloud Bailian (DashScope) Paraformer-realtime-v2 protocol constants
 * and pure frame codec shared across Electron main process, Web relay, and tests.
 * Matches `DashScopeAsrClient.java` exactly.
 */
export const DASHSCOPE_ASR_WS_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference/';
export const DASHSCOPE_ASR_MODEL = 'paraformer-realtime-v2';
export const DASHSCOPE_VOCABULARY_ID = 'vocab-perio4-dd2cacae4dac4e349ae27dd75fca0643';
export const DASHSCOPE_SAMPLE_RATE = 16000;
export const DASHSCOPE_MAX_QUEUED_BYTES = DASHSCOPE_SAMPLE_RATE * 2 * 5; // ~5s PCM16

export interface DashScopeRunTaskFrame {
  header: {
    action: 'run-task';
    task_id: string;
    streaming: 'duplex';
  };
  payload: {
    task_group: 'audio';
    task: 'asr';
    function: 'recognition';
    model: string;
    parameters: {
      format: 'pcm';
      sample_rate: 16000;
      punctuation_prediction_enabled: true;
      inverse_text_normalization_enabled: true;
      vocabulary_id: string;
    };
    input: Record<string, never>;
  };
}

export interface DashScopeFinishTaskFrame {
  header: {
    action: 'finish-task';
    task_id: string;
    streaming: 'duplex';
  };
  payload: {
    input: Record<string, never>;
  };
}

export type DashScopeParsedEvent =
  | { type: 'started' }
  | { type: 'partial'; text: string }
  | { type: 'segment'; text: string }
  | { type: 'finished' }
  | { type: 'error'; code: string; message: string }
  | { type: 'ignored' };

export function buildDashScopeRunTaskFrame(
  taskId: string,
  vocabularyId: string = DASHSCOPE_VOCABULARY_ID,
): DashScopeRunTaskFrame {
  return {
    header: {
      action: 'run-task',
      task_id: taskId,
      streaming: 'duplex',
    },
    payload: {
      task_group: 'audio',
      task: 'asr',
      function: 'recognition',
      model: DASHSCOPE_ASR_MODEL,
      parameters: {
        format: 'pcm',
        sample_rate: DASHSCOPE_SAMPLE_RATE,
        punctuation_prediction_enabled: true,
        inverse_text_normalization_enabled: true,
        vocabulary_id: vocabularyId,
      },
      input: {},
    },
  };
}

export function buildDashScopeFinishTaskFrame(taskId: string): DashScopeFinishTaskFrame {
  return {
    header: {
      action: 'finish-task',
      task_id: taskId,
      streaming: 'duplex',
    },
    payload: {
      input: {},
    },
  };
}

export function parseDashScopeServerFrame(raw: string): DashScopeParsedEvent {
  let root: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return { type: 'ignored' };
    root = parsed as Record<string, unknown>;
  } catch {
    return { type: 'ignored' };
  }

  const header = root.header && typeof root.header === 'object'
    ? (root.header as Record<string, unknown>)
    : null;
  const event = typeof header?.event === 'string' ? header.event : '';

  switch (event) {
    case 'task-started':
      return { type: 'started' };
    case 'result-generated': {
      const payload = root.payload && typeof root.payload === 'object'
        ? (root.payload as Record<string, unknown>)
        : null;
      const output = payload?.output && typeof payload.output === 'object'
        ? (payload.output as Record<string, unknown>)
        : null;
      const sentence = output?.sentence && typeof output.sentence === 'object'
        ? (output.sentence as Record<string, unknown>)
        : null;
      if (!sentence) return { type: 'ignored' };
      const text = typeof sentence.text === 'string' ? sentence.text.trim() : '';
      if (!text) return { type: 'ignored' };
      return sentence.sentence_end === true
        ? { type: 'segment', text }
        : { type: 'partial', text };
    }
    case 'task-failed': {
      const code = typeof header?.error_code === 'string' ? header.error_code : '';
      const rawMessage = typeof header?.error_message === 'string' ? header.error_message : '';
      if (code.includes('AllocationQuota') || rawMessage.toLowerCase().includes('quota')) {
        return {
          type: 'error',
          code: code || 'AllocationQuota',
          message: `百炼免费额度已用完${code ? `（${code}）` : ''}`,
        };
      }
      return {
        type: 'error',
        code: code || 'TASK_FAILED',
        message:
          `云端语音识别失败${code ? `（${code}）` : ''}${rawMessage ? `: ${rawMessage}` : ''}`,
      };
    }
    case 'task-finished':
      return { type: 'finished' };
    default:
      return { type: 'ignored' };
  }
}
