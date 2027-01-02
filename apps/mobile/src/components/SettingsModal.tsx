import React, { useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Divider,
  Flex,
  Input,
  Modal,
  Progress,
  Segmented,
  Select,
  Space,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  ApiOutlined,
  CheckCircleOutlined,
  CloudDownloadOutlined,
  DeleteOutlined,
  SoundOutlined,
} from '@ant-design/icons';
import { LLM_PRESETS, testLlmConnection, type LlmConfig } from '@kqstone/perio-voice/llm';
import {
  SherpaAsr,
  isNativeAndroid,
  type AsrDownloadProgressEvent,
  type AsrStatusResult,
} from '../native/sherpaAsr';
import type { ChartDisplayMode } from '@kqstone/perio-chart';
import { MobileDslExtensionsSection } from './MobileDslExtensionsSection';

const { Text } = Typography;

type SettingsTab = 'basic' | 'voice' | 'extensions';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  config: LlmConfig;
  onSaveConfig: (next: LlmConfig) => void;
  chartDisplayMode: ChartDisplayMode;
  onChartDisplayModeChange: (mode: ChartDisplayMode) => void;
  asrStatus: AsrStatusResult;
  onRefreshAsrStatus: () => Promise<void>;
  onExtensionsChanged?: () => void;
  /** Optional voice-flavor-only tab injected by `VoiceMobileWorkspace` (zero leakage in standard). */
  voiceTabLabel?: string;
  voiceTabContent?: React.ReactNode;
  onSaveVoiceSettings?: () => Promise<boolean | void>;
  onOpenModal?: (llmDraft: LlmConfig) => void;
  onLlmDraftChange?: (draft: LlmConfig) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  config,
  onSaveConfig,
  chartDisplayMode,
  onChartDisplayModeChange,
  asrStatus,
  onRefreshAsrStatus,
  onExtensionsChanged,
  voiceTabLabel = '语音设置',
  voiceTabContent,
  onSaveVoiceSettings,
  onOpenModal,
  onLlmDraftChange,
}) => {
  const hasVoiceTab = Boolean(voiceTabContent);
  const [tab, setTab] = useState<SettingsTab>('basic');
  const [draft, setDraft] = useState<LlmConfig>(config);
  const [testing, setTesting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<AsrDownloadProgressEvent | null>(null);
  const [extUpdateCount, setExtUpdateCount] = useState(0);

  useEffect(() => {
    if (open) {
      setDraft(config);
      onOpenModal?.(config);
      void onRefreshAsrStatus();
    } else {
      setTab('basic');
    }
  }, [open, config, onOpenModal, onRefreshAsrStatus]);

  useEffect(() => {
    if (!open || !isNativeAndroid()) return;
    const listenerPromise = SherpaAsr.addListener('downloadProgress', (ev) => {
      setDownloadProgress(ev);
      if (ev.ready || ev.progress >= 100 || ev.progress < 0) {
        setDownloading(false);
        void onRefreshAsrStatus();
      }
    });
    return () => {
      void listenerPromise.then((h) => h.remove());
    };
  }, [open, onRefreshAsrStatus]);

  const updateDraft = (updater: (prev: LlmConfig) => LlmConfig) => {
    setDraft((prev) => {
      const next = updater(prev);
      onLlmDraftChange?.(next);
      return next;
    });
  };

  const handlePresetChange = (presetId: string) => {
    const preset = LLM_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    updateDraft((prev) => ({
      ...prev,
      presetId,
      baseUrl: preset.baseUrl || prev.baseUrl,
      model: preset.defaultModel || prev.model,
    }));
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      await testLlmConnection(draft);
      message.success('LLM 接口连接成功');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '连接失败');
    } finally {
      setTesting(false);
    }
  };

  const handleDownloadAsr = async () => {
    setDownloading(true);
    setDownloadProgress({ progress: 0, message: '准备下载离线语音模型...' });
    try {
      await SherpaAsr.downloadModel();
      await onRefreshAsrStatus();
      message.success('离线中文语音模型已就绪');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '模型下载失败');
    } finally {
      setDownloading(false);
    }
  };

  const handleDeleteAsr = async () => {
    await SherpaAsr.deleteModel();
    setDownloadProgress(null);
    await onRefreshAsrStatus();
    message.success('已清理本地离线语音模型');
  };

  const handleSave = async () => {
    onSaveConfig(draft);
    if (onSaveVoiceSettings) {
      const ok = await onSaveVoiceSettings();
      if (ok === false) return;
    }
    message.success('设置已保存');
    onClose();
  };

  const tabOptions = [
    { label: '基础设置', value: 'basic' },
    ...(hasVoiceTab ? [{ label: voiceTabLabel, value: 'voice' }] : []),
    {
      label: (
        <Space size={4}>
          <span>DSL 扩展</span>
          {extUpdateCount > 0 ? <Badge count={extUpdateCount} size="small" /> : null}
        </Space>
      ),
      value: 'extensions',
    },
  ];

  return (
    <Modal
      title="设置"
      open={open}
      onCancel={onClose}
      destroyOnHidden
      width={440}
      footer={
        tab !== 'extensions' ? (
          <Space>
            <Button onClick={onClose}>取消</Button>
            <Button type="primary" onClick={() => void handleSave()}>
              保存设置
            </Button>
          </Space>
        ) : (
          <Button type="primary" onClick={onClose}>
            完成
          </Button>
        )
      }
    >
      <Flex vertical gap={12}>
        <Segmented
          block
          value={tab}
          onChange={(v) => setTab(v as SettingsTab)}
          options={tabOptions}
        />

        {tab === 'basic' ? (
          <Flex vertical gap={12}>
            <Flex align="center" justify="space-between" gap={8}>
              <Text strong>检查表显示方式</Text>
              <Segmented
                aria-label="检查表显示方式"
                value={chartDisplayMode}
                options={[
                  { label: '经典', value: 'classic' },
                  { label: '解剖弧形', value: 'anatomic' },
                ]}
                onChange={(v) => onChartDisplayModeChange(v as ChartDisplayMode)}
              />
            </Flex>

            <Divider style={{ margin: '4px 0' }} />

            <Flex align="center" gap={6}>
              <ApiOutlined />
              <Text strong>LLM API 配置（OpenAI 兼容格式）</Text>
            </Flex>

            <Select
              value={draft.presetId}
              onChange={handlePresetChange}
              options={LLM_PRESETS.map((p) => ({ label: p.label, value: p.id }))}
            />

            <Input
              addonBefore="Base URL"
              value={draft.baseUrl}
              onChange={(e) => updateDraft((prev) => ({ ...prev, baseUrl: e.target.value }))}
              placeholder="https://api.deepseek.com/v1"
            />

            <Input.Password
              addonBefore="API Key"
              value={draft.apiKey}
              onChange={(e) => updateDraft((prev) => ({ ...prev, apiKey: e.target.value }))}
              placeholder="sk-..."
            />

            <Input
              addonBefore="Model"
              value={draft.model}
              onChange={(e) => updateDraft((prev) => ({ ...prev, model: e.target.value }))}
              placeholder="deepseek-chat / qwen-plus / gpt-4o-mini"
            />

            <Button loading={testing} onClick={() => void handleTest()}>
              测试 LLM 连通性
            </Button>

            <Divider style={{ margin: '4px 0' }} />

            <Flex align="center" justify="space-between">
              <Space>
                <SoundOutlined />
                <Text strong>
                  {hasVoiceTab
                    ? '离线中文语音识别（Sherpa-ONNX，云端回退）'
                    : '离线中文语音识别（Sherpa-ONNX）'}
                </Text>
              </Space>
              {asrStatus.modelReady ? (
                <Tag color="green" icon={<CheckCircleOutlined />}>
                  已就绪
                </Tag>
              ) : (
                <Tag color="default">未下载</Tag>
              )}
            </Flex>

            {!asrStatus.nativeSupported ? (
              <Alert
                type="info"
                showIcon
                title="当前运行在浏览器调试环境。安装 Android APK 后可在端内按需下载离线语音模型（SenseVoice 约 240MB），或直接使用系统输入法语音输入。"
              />
            ) : (
              <Flex vertical gap={8}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  单模型离线识别（支持 SHA-256 校验）：SenseVoice 中文高精度模型（约 240MB），松手后整句识别并自动纠错。无需 Google 服务或云端语音接口。
                </Text>
                {downloadProgress ? (
                  <Flex vertical gap={4}>
                    <Progress
                      percent={Math.max(0, Math.min(100, downloadProgress.progress))}
                      status={downloadProgress.progress < 0 ? 'exception' : 'active'}
                      size="small"
                    />
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      {downloadProgress.message}
                    </Text>
                  </Flex>
                ) : null}
                <Space>
                  <Button
                    type="primary"
                    ghost
                    icon={<CloudDownloadOutlined />}
                    loading={downloading || asrStatus.downloading}
                    onClick={() => void handleDownloadAsr()}
                  >
                    {asrStatus.modelReady
                      ? '校验 / 重新下载模型'
                      : '下载离线语音模型 (~240MB)'}
                  </Button>
                  {asrStatus.modelReady ? (
                    <Button danger icon={<DeleteOutlined />} onClick={() => void handleDeleteAsr()}>
                      删除模型
                    </Button>
                  ) : null}
                </Space>
              </Flex>
            )}
          </Flex>
        ) : tab === 'voice' && hasVoiceTab ? (
          voiceTabContent
        ) : (
          <MobileDslExtensionsSection
            onExtensionsChanged={onExtensionsChanged}
            onUpdateCountChange={setExtUpdateCount}
          />
        )}
      </Flex>
    </Modal>
  );
};
