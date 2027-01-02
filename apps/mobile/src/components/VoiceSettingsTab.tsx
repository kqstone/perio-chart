import React, { useState } from 'react';
import {
  Alert,
  Button,
  Divider,
  Flex,
  Input,
  Slider,
  Space,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import { CheckCircleOutlined, DeleteOutlined, SoundOutlined } from '@ant-design/icons';
import type { VoiceTtsConfig, VoiceTtsStatus } from '@kqstone/perio-voice';
import { resolveLlmFallbackEnabled, type LlmConfig, type VoiceM3Config } from '@kqstone/perio-voice/llm';
import { AndroidTts } from '../native/androidTts';
import { SherpaAsr, type AsrStatusResult } from '../native/sherpaAsr';

const { Text } = Typography;

export interface VoiceSettingsTabProps {
  asrStatus: AsrStatusResult;
  onRefreshAsrStatus: () => Promise<void>;
  cloudKeyDraft: string;
  onCloudKeyDraftChange: (value: string) => void;
  ttsDraft: VoiceTtsConfig;
  onTtsDraftChange: (next: VoiceTtsConfig) => void;
  ttsStatus: VoiceTtsStatus;
  onRefreshTtsStatus: () => Promise<void>;
  m3Draft: VoiceM3Config;
  onM3DraftChange: (next: VoiceM3Config) => void;
  llmDraft: LlmConfig;
  dailyLlmUsed: number;
  onOpenAuditDrawer?: () => void;
  onCloseModal: () => void;
}

/**
 * Voice-flavor-only settings tab (Bailian cloud key, offline Android TTS, M3 LLM fallback & audit).
 * Never imported by `StandardMobileWorkspace` or `SettingsModal`.
 */
export const VoiceSettingsTab: React.FC<VoiceSettingsTabProps> = ({
  asrStatus,
  onRefreshAsrStatus,
  cloudKeyDraft,
  onCloudKeyDraftChange,
  ttsDraft,
  onTtsDraftChange,
  ttsStatus,
  onRefreshTtsStatus,
  m3Draft,
  onM3DraftChange,
  llmDraft,
  dailyLlmUsed,
  onOpenAuditDrawer,
  onCloseModal,
}) => {
  const [testingTts, setTestingTts] = useState(false);

  const handleTestTts = async () => {
    setTestingTts(true);
    try {
      const res = await AndroidTts.speak({
        text: '右上六，探诊深度，颊侧',
        rate: ttsDraft.rate,
        volume: ttsDraft.volume,
        tailGuardMs: ttsDraft.tailGuardMs,
        queueMode: 'flush',
      });
      if (!res.spoken) {
        message.warning(res.reason || '当前无法播报，已静默降级');
      }
      void onRefreshTtsStatus();
    } catch {
      message.warning('当前无法播报，已静默降级');
    } finally {
      setTestingTts(false);
    }
  };

  const handleClearCloudKey = async () => {
    await SherpaAsr.setCloudApiKey({ apiKey: '' });
    onCloudKeyDraftChange('');
    await onRefreshAsrStatus();
    message.success('已清除百炼 API Key，语音将使用本地离线模型');
  };

  return (
    <Flex vertical gap={12}>
      <Flex align="center" justify="space-between">
        <Space>
          <SoundOutlined />
          <Text strong>云端语音识别（阿里云百炼）</Text>
        </Space>
        {asrStatus.cloudKeySet ? (
          <Tag color="green" icon={<CheckCircleOutlined />}>
            Key 已保存
          </Tag>
        ) : (
          <Tag color="orange">未填 Key</Tag>
        )}
      </Flex>
      <Text type="secondary" style={{ fontSize: 12 }}>
        填入百炼 API Key 后语音录入走云端流式识别（Paraformer，含牙周热词），录音音频会上传阿里云；Key 只存本机、不进安装包。云端失败时自动回退本地离线模型并提示。留空保存表示不修改已存 Key。
      </Text>
      <Input.Password
        addonBefore="百炼 Key"
        value={cloudKeyDraft}
        onChange={(e) => onCloudKeyDraftChange(e.target.value)}
        placeholder={asrStatus.cloudKeySet ? '已保存，输入新 Key 可覆盖' : 'sk-...'}
        autoComplete="off"
      />
      {asrStatus.cloudKeySet ? (
        <Button danger icon={<DeleteOutlined />} onClick={() => void handleClearCloudKey()}>
          清除百炼 Key
        </Button>
      ) : null}

      <Divider style={{ margin: '4px 0' }} />

      <Flex align="center" justify="space-between">
        <Space>
          <SoundOutlined />
          <Text strong>语音播报（本机离线 TTS）</Text>
        </Space>
        {!ttsStatus.supported ? (
          <Tag color="default">仅 Android 支持</Tag>
        ) : ttsStatus.available && ttsStatus.zhSupported ? (
          <Tag color="green" icon={<CheckCircleOutlined />}>
            中文语音就绪
          </Tag>
        ) : (
          <Tag color="orange">未安装中文语音包</Tag>
        )}
      </Flex>
      <Text type="secondary" style={{ fontSize: 12 }}>
        仅使用 Android 系统本地语音合成播报当前牙位、切换提示、纠错确认、查询结果与状态；文本不上传云端、不接后端。播报期间自动屏蔽麦克风输入与唤醒检测以防回声。
      </Text>
      {ttsStatus.supported && ttsStatus.initialized && !ttsStatus.zhSupported ? (
        <Alert
          type="warning"
          showIcon
          title={
            ttsStatus.reason
              ? `${ttsStatus.reason}。请在系统设置 → 文字转语音输出中安装中文语音包；当前将静默降级为纯文字状态栏提示，不阻塞录入。`
              : '未检测到可用中文语音包。请在系统设置 → 文字转语音输出中安装中文语音包；当前将静默降级为纯文字状态栏提示，不阻塞录入。'
          }
        />
      ) : null}
      <Flex align="center" justify="space-between">
        <Text>开启语音播报</Text>
        <Switch
          checked={ttsDraft.enabled}
          onChange={(checked) => onTtsDraftChange({ ...ttsDraft, enabled: checked })}
        />
      </Flex>
      <Flex vertical gap={2}>
        <Flex justify="space-between">
          <Text style={{ fontSize: 12 }}>语速</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {ttsDraft.rate.toFixed(2)}x
          </Text>
        </Flex>
        <Slider
          min={0.8}
          max={1.6}
          step={0.05}
          value={ttsDraft.rate}
          disabled={!ttsDraft.enabled}
          onChange={(value) => onTtsDraftChange({ ...ttsDraft, rate: Number(value) })}
        />
      </Flex>
      <Flex vertical gap={2}>
        <Flex justify="space-between">
          <Text style={{ fontSize: 12 }}>音量</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {Math.round(ttsDraft.volume * 100)}%
          </Text>
        </Flex>
        <Slider
          min={0.2}
          max={1.0}
          step={0.1}
          value={ttsDraft.volume}
          disabled={!ttsDraft.enabled}
          onChange={(value) => onTtsDraftChange({ ...ttsDraft, volume: Number(value) })}
        />
      </Flex>
      <Button
        icon={<SoundOutlined />}
        loading={testingTts}
        disabled={!ttsDraft.enabled}
        onClick={() => void handleTestTts()}
      >
        试听播报
      </Button>

      <Divider style={{ margin: '4px 0' }} />

      <Flex align="center" justify="space-between">
        <Text strong>智能兜底与安全（M3）</Text>
        <Tag color={resolveLlmFallbackEnabled(m3Draft, llmDraft) ? 'blue' : 'default'}>
          {resolveLlmFallbackEnabled(m3Draft, llmDraft)
            ? `已启用 · 今日 ${dailyLlmUsed}/${m3Draft.llmDailyLimit}`
            : llmDraft.apiKey.trim()
              ? '已关闭'
              : '未填 Key'}
        </Tag>
      </Flex>
      <Flex align="center" justify="space-between">
        <Text style={{ fontSize: 12 }}>复杂句自动走 LLM 兜底（含已开启扩展 DSL）</Text>
        <Switch
          size="small"
          checked={m3Draft.llmFallbackEnabled !== false}
          onChange={(checked) =>
            onM3DraftChange({ ...m3Draft, llmFallbackEnabled: checked ? 'auto' : false })
          }
        />
      </Flex>
      <Text type="secondary" style={{ fontSize: 11.5 }}>
        填有 LLM API Key 时默认开启（P1A），仅复杂句/未解析句触发；纯数字报数零 Token。返回 DSL 经严格校验与高危二次确认。
      </Text>
      <Flex align="center" justify="space-between">
        <Text style={{ fontSize: 12 }}>审计日志保留脱敏转写原文（仅存本机）</Text>
        <Switch
          size="small"
          checked={m3Draft.auditSaveTranscript}
          onChange={(checked) =>
            onM3DraftChange({ ...m3Draft, auditSaveTranscript: checked })
          }
        />
      </Flex>
      {onOpenAuditDrawer ? (
        <Button
          size="small"
          onClick={() => {
            onCloseModal();
            onOpenAuditDrawer();
          }}
        >
          查看 / 导出语音审计日志
        </Button>
      ) : null}
    </Flex>
  );
};
