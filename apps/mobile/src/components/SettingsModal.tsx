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
  Slider,
  Space,
  Switch,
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
import type { VoiceTtsConfig } from '@kqstone/perio-chart';
import { LLM_PRESETS, testLlmConnection } from '../llm/llmClient';
import { AndroidTts, type TtsStatusResult } from '../native/androidTts';
import {
  SherpaAsr,
  isNativeAndroid,
  type AsrDownloadProgressEvent,
  type AsrStatusResult,
} from '../native/sherpaAsr';
import {
  DEFAULT_VOICE_M3_CONFIG,
  loadLlmDailyUsage,
  resolveLlmFallbackEnabled,
  type LlmConfig,
  type VoiceM3Config,
} from '../storage/localStore';
import { MobileDslExtensionsSection } from './MobileDslExtensionsSection';

const { Text } = Typography;

type SettingsTab = 'basic' | 'voice' | 'extensions';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  config: LlmConfig;
  onSaveConfig: (next: LlmConfig) => void;
  asrStatus: AsrStatusResult;
  onRefreshAsrStatus: () => Promise<void>;
  onExtensionsChanged?: () => void;
  /** Standalone voice package only: renders voice tab (cloud ASR + TTS + M3). */
  isVoiceApp?: boolean;
  ttsConfig?: VoiceTtsConfig;
  onSaveTtsConfig?: (next: VoiceTtsConfig) => void;
  ttsStatus?: TtsStatusResult;
  onRefreshTtsStatus?: () => Promise<void>;
  /** Standalone voice package only: M3 LLM fallback & audit config. */
  m3Config?: VoiceM3Config;
  onSaveM3Config?: (next: VoiceM3Config) => void;
  onOpenAuditDrawer?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  config,
  onSaveConfig,
  asrStatus,
  onRefreshAsrStatus,
  onExtensionsChanged,
  isVoiceApp = false,
  ttsConfig,
  onSaveTtsConfig,
  ttsStatus,
  onRefreshTtsStatus,
  m3Config,
  onSaveM3Config,
  onOpenAuditDrawer,
}) => {
  const [tab, setTab] = useState<SettingsTab>('basic');
  const [draft, setDraft] = useState<LlmConfig>(config);
  const [ttsDraft, setTtsDraft] = useState<VoiceTtsConfig | undefined>(ttsConfig);
  const [m3Draft, setM3Draft] = useState<VoiceM3Config>(m3Config ?? DEFAULT_VOICE_M3_CONFIG);
  const [dailyLlmUsed, setDailyLlmUsed] = useState(0);
  const [testingTts, setTestingTts] = useState(false);
  const [testing, setTesting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [cloudKeyDraft, setCloudKeyDraft] = useState('');
  const [downloadProgress, setDownloadProgress] = useState<AsrDownloadProgressEvent | null>(null);
  const [extUpdateCount, setExtUpdateCount] = useState(0);

  useEffect(() => {
    if (open) {
      setDraft(config);
      if (isVoiceApp) {
        setTtsDraft(ttsConfig);
        setM3Draft(m3Config ?? DEFAULT_VOICE_M3_CONFIG);
        setDailyLlmUsed(loadLlmDailyUsage());
        setCloudKeyDraft('');
        void onRefreshTtsStatus?.();
      }
      void onRefreshAsrStatus();
    } else {
      setTab('basic');
    }
  }, [open, config, ttsConfig, m3Config, isVoiceApp, onRefreshAsrStatus, onRefreshTtsStatus]);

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

  const handlePresetChange = (presetId: string) => {
    const preset = LLM_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setDraft((prev) => ({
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
    if (isVoiceApp && ttsDraft) {
      onSaveTtsConfig?.(ttsDraft);
    }
    if (isVoiceApp && onSaveM3Config) {
      onSaveM3Config(m3Draft);
    }
    if (isVoiceApp && cloudKeyDraft.trim() && isNativeAndroid()) {
      try {
        await SherpaAsr.setCloudApiKey({ apiKey: cloudKeyDraft.trim() });
        await onRefreshAsrStatus();
      } catch (err) {
        message.error(err instanceof Error ? err.message : '百炼 API Key 保存失败');
        return;
      }
    }
    message.success('设置已保存');
    onClose();
  };

  const handleTestTts = async () => {
    if (!ttsDraft) return;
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
      if (onRefreshTtsStatus) void onRefreshTtsStatus();
    } catch {
      message.warning('当前无法播报，已静默降级');
    } finally {
      setTestingTts(false);
    }
  };

  const handleClearCloudKey = async () => {
    await SherpaAsr.setCloudApiKey({ apiKey: '' });
    setCloudKeyDraft('');
    await onRefreshAsrStatus();
    message.success('已清除百炼 API Key，语音将使用本地离线模型');
  };

  const tabOptions = [
    { label: '基础设置', value: 'basic' },
    ...(isVoiceApp ? [{ label: '语音设置', value: 'voice' }] : []),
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
              onChange={(e) => setDraft((prev) => ({ ...prev, baseUrl: e.target.value }))}
              placeholder="https://api.deepseek.com/v1"
            />

            <Input.Password
              addonBefore="API Key"
              value={draft.apiKey}
              onChange={(e) => setDraft((prev) => ({ ...prev, apiKey: e.target.value }))}
              placeholder="sk-..."
            />

            <Input
              addonBefore="Model"
              value={draft.model}
              onChange={(e) => setDraft((prev) => ({ ...prev, model: e.target.value }))}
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
                  {isVoiceApp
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
        ) : tab === 'voice' && isVoiceApp ? (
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
              onChange={(e) => setCloudKeyDraft(e.target.value)}
              placeholder={asrStatus.cloudKeySet ? '已保存，输入新 Key 可覆盖' : 'sk-...'}
              autoComplete="off"
            />
            {asrStatus.cloudKeySet ? (
              <Button danger icon={<DeleteOutlined />} onClick={() => void handleClearCloudKey()}>
                清除百炼 Key
              </Button>
            ) : null}

            <Divider style={{ margin: '4px 0' }} />

            {ttsDraft ? (
              <>
                <Flex align="center" justify="space-between">
                  <Space>
                    <SoundOutlined />
                    <Text strong>语音播报（本机离线 TTS）</Text>
                  </Space>
                  {!ttsStatus?.nativeSupported ? (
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
                {ttsStatus?.nativeSupported && ttsStatus.initialized && !ttsStatus.zhSupported ? (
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
                    onChange={(checked) =>
                      setTtsDraft((prev) => (prev ? { ...prev, enabled: checked } : prev))
                    }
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
                    onChange={(value) =>
                      setTtsDraft((prev) => (prev ? { ...prev, rate: Number(value) } : prev))
                    }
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
                    onChange={(value) =>
                      setTtsDraft((prev) => (prev ? { ...prev, volume: Number(value) } : prev))
                    }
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
              </>
            ) : null}

            <Flex align="center" justify="space-between">
              <Text strong>智能兜底与安全（M3）</Text>
              <Tag color={resolveLlmFallbackEnabled(m3Draft, draft) ? 'blue' : 'default'}>
                {resolveLlmFallbackEnabled(m3Draft, draft)
                  ? `已启用 · 今日 ${dailyLlmUsed}/${m3Draft.llmDailyLimit}`
                  : draft.apiKey.trim()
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
                  setM3Draft((prev) => ({ ...prev, llmFallbackEnabled: checked ? 'auto' : false }))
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
                  setM3Draft((prev) => ({ ...prev, auditSaveTranscript: checked }))
                }
              />
            </Flex>
            {onOpenAuditDrawer ? (
              <Button
                size="small"
                onClick={() => {
                  onClose();
                  onOpenAuditDrawer();
                }}
              >
                查看 / 导出语音审计日志
              </Button>
            ) : null}
          </Flex>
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
