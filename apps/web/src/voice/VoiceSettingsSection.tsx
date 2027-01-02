import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Divider,
  Flex,
  Input,
  Progress,
  Radio,
  Slider,
  Space,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CheckCircleOutlined,
  CloudDownloadOutlined,
  DeleteOutlined,
  HistoryOutlined,
  SoundOutlined,
} from '@ant-design/icons';
import {
  DASHSCOPE_SAMPLE_RATE,
  VoiceAuditDrawer,
  VoiceAuditStore,
  WebAudioCaptureAdapter,
  WebSpeechTtsAdapter,
  type AudioCaptureDiagnostics,
  type VoiceTtsConfig,
  type VoiceTtsStatus,
} from '@kqstone/perio-voice';
import { isDesktopApp } from '../api';
import type { DesktopVoiceAsrEvent, DesktopVoiceStatus } from '../api/desktop';
import {
  loadAuditSaveTranscript,
  loadVoiceRawMicMode,
  loadVoiceTtsConfig,
  saveAuditSaveTranscript,
  saveVoiceRawMicMode,
  saveVoiceTtsConfig,
  voiceAuditDbNameForUser,
} from './voiceLocalPrefs';
import { VOICE_SETTINGS_CHANGED_EVENT } from './useWorkbenchVoice';

const { Text } = Typography;

export interface VoiceSettingsSectionProps {
  userId?: string | null;
  webQuota?: {
    dailyLimitSeconds: number;
    dailyUsedSeconds: number;
    dailyRemainingSeconds: number;
    maxSessionSeconds: number;
    idleTimeoutSeconds: number;
  } | null;
}

function notifySettingsChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(VOICE_SETTINGS_CHANGED_EVENT));
  }
}

export const VoiceSettingsSection: React.FC<VoiceSettingsSectionProps> = ({
  userId,
  webQuota,
}) => {
  const [desktopStatus, setDesktopStatus] = useState<DesktopVoiceStatus | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadMessage, setDownloadMessage] = useState('');

  const [ttsCfg, setTtsCfg] = useState<VoiceTtsConfig>(() => loadVoiceTtsConfig(userId));
  const [ttsStatus, setTtsStatus] = useState<VoiceTtsStatus | null>(null);
  const [testingTts, setTestingTts] = useState(false);
  const [saveTranscript, setSaveTranscript] = useState<boolean>(() =>
    loadAuditSaveTranscript(userId),
  );
  const [rawMicMode, setRawMicMode] = useState<boolean>(() => loadVoiceRawMicMode(userId));
  const [micTesting, setMicTesting] = useState(false);
  const [micTestDiag, setMicTestDiag] = useState<AudioCaptureDiagnostics | null>(null);
  const [micTestError, setMicTestError] = useState('');
  const [auditOpen, setAuditOpen] = useState(false);

  const [auditStore] = useState(
    () => new VoiceAuditStore({ dbName: voiceAuditDbNameForUser(userId) }),
  );
  const [ttsAdapter] = useState(() => new WebSpeechTtsAdapter());

  const refreshDesktopStatus = useCallback(async (checkServer = false) => {
    if (!isDesktopApp || !window.perioApi?.voiceStatus) return;
    try {
      const st = await window.perioApi.voiceStatus({ checkServer });
      setDesktopStatus(st);
      setDownloading(Boolean(st.downloading));
      if (st.downloading) {
        setDownloadProgress(Math.max(0, st.downloadProgress || 0));
        setDownloadMessage(st.downloadMessage || '');
      }
    } catch {
      // Ignore transient IPC error
    }
  }, []);

  useEffect(() => {
    void refreshDesktopStatus(true);
    void ttsAdapter.getStatus().then(setTtsStatus).catch(() => undefined);
  }, [refreshDesktopStatus, ttsAdapter]);

  useEffect(() => {
    if (!isDesktopApp || !window.perioApi?.onVoiceAsrEvent) return;
    return window.perioApi.onVoiceAsrEvent((ev: DesktopVoiceAsrEvent) => {
      if (ev.type === 'downloadProgress') {
        if (typeof ev.progress === 'number' && ev.progress >= 0) {
          setDownloadProgress(ev.progress);
          setDownloading(!ev.ready);
        } else if (ev.progress === -1) {
          setDownloading(false);
        }
        if (ev.message) setDownloadMessage(ev.message);
        if (ev.ready) {
          setDownloading(false);
          void refreshDesktopStatus(false);
          notifySettingsChanged();
        }
      }
    });
  }, [refreshDesktopStatus]);

  const handleSaveApiKey = async () => {
    const trimmed = apiKeyDraft.trim();
    if (!trimmed || !window.perioApi?.voiceSetApiKey) return;
    setSavingKey(true);
    try {
      await window.perioApi.voiceSetApiKey(trimmed);
      setApiKeyDraft('');
      await refreshDesktopStatus(false);
      notifySettingsChanged();
      message.success('百炼 API Key 已加密保存至本机安全存储');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '保存 API Key 失败');
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearApiKey = async () => {
    if (!window.perioApi?.voiceSetApiKey) return;
    try {
      await window.perioApi.voiceSetApiKey('');
      setApiKeyDraft('');
      await refreshDesktopStatus(false);
      notifySettingsChanged();
      message.success('已清除本机百炼 API Key');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '清除失败');
    }
  };

  const handleChannelModeChange = async (mode: 'direct' | 'server_relay') => {
    if (!window.perioApi?.voiceSetChannelMode) return;
    try {
      await window.perioApi.voiceSetChannelMode(mode);
      await refreshDesktopStatus(true);
      notifySettingsChanged();
      message.success(
        mode === 'direct' ? '已切换为桌面直连百炼' : '已切换为复用服务器语音通道',
      );
    } catch (err) {
      message.error(err instanceof Error ? err.message : '切换通道失败');
    }
  };

  const handleDownloadModel = async () => {
    if (!window.perioApi?.voiceModelDownload) return;
    setDownloading(true);
    setDownloadProgress(0);
    setDownloadMessage('正在连接镜像源下载 SenseVoice int8 模型...');
    try {
      const res = await window.perioApi.voiceModelDownload();
      if (res.ready) {
        message.success('离线 SenseVoice 模型下载并校验完成');
      } else if (res.cancelled) {
        message.info('已取消下载离线模型');
      } else {
        message.error(res.error || '离线模型下载失败，云端失败时将无法离线回退');
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '下载失败');
    } finally {
      setDownloading(false);
      void refreshDesktopStatus(false);
      notifySettingsChanged();
    }
  };

  const handleCancelDownload = async () => {
    await window.perioApi?.voiceModelCancel?.();
    setDownloading(false);
  };

  const handleDeleteModel = async () => {
    await window.perioApi?.voiceModelDelete?.();
    setDownloadProgress(0);
    setDownloadMessage('');
    await refreshDesktopStatus(false);
    notifySettingsChanged();
    message.success('已删除本地离线模型');
  };

  const updateTts = (patch: Partial<VoiceTtsConfig>) => {
    const next = { ...ttsCfg, ...patch };
    setTtsCfg(next);
    saveVoiceTtsConfig(next, userId);
    notifySettingsChanged();
  };

  const handleTestTts = async () => {
    setTestingTts(true);
    try {
      const res = await ttsAdapter.speak({
        text: '右上六，探诊深度，颊侧',
        rate: ttsCfg.rate,
        volume: ttsCfg.volume,
        tailGuardMs: ttsCfg.tailGuardMs,
        queueMode: 'flush',
      });
      if (!res.spoken) {
        message.warning(res.reason || '当前无法播报，已静默降级');
      }
      void ttsAdapter.getStatus().then(setTtsStatus).catch(() => undefined);
    } finally {
      setTestingTts(false);
    }
  };

  const handleToggleRawMic = (checked: boolean) => {
    setRawMicMode(checked);
    saveVoiceRawMicMode(checked, userId);
    notifySettingsChanged();
    message.info(
      checked
        ? '已切换为原始麦克风直通模式（下次开始或恢复录入时生效）'
        : '已恢复浏览器音频增强（回声消除/降噪/自动增益）',
    );
  };

  const handleTestMicCapture = async () => {
    if (micTesting) return;
    setMicTesting(true);
    setMicTestError('');
    const capture = new WebAudioCaptureAdapter();
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    try {
      await capture.start({
        targetSampleRate: DASHSCOPE_SAMPLE_RATE,
        frameDurationMs: 100,
        echoCancellation: !rawMicMode,
        noiseSuppression: !rawMicMode,
        autoGainControl: !rawMicMode,
      });
      setMicTestDiag(capture.getDiagnostics());
      pollTimer = setInterval(() => {
        setMicTestDiag(capture.getDiagnostics());
      }, 200);
      await new Promise<void>((resolve) => setTimeout(resolve, 3000));
      setMicTestDiag(capture.getDiagnostics());
    } catch (err) {
      setMicTestDiag(capture.getDiagnostics());
      const msg = err instanceof Error ? err.message : '麦克风测试失败';
      setMicTestError(msg);
      message.error(msg);
    } finally {
      if (pollTimer !== null) clearInterval(pollTimer);
      await capture.stop().catch(() => undefined);
      setMicTesting(false);
      void refreshDesktopStatus(false);
    }
  };

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {isDesktopApp ? (
        <div className="settings-card">
          <Flex align="center" justify="space-between" style={{ marginBottom: 8 }}>
            <div className="settings-card-title" style={{ margin: 0 }}>
              云端语音通道
            </div>
            {desktopStatus?.cloudReady ? (
              <Tag color="green" icon={<CheckCircleOutlined />}>
                {desktopStatus.channelMode === 'server_relay' ? '服务器通道' : '直连就绪'}
              </Tag>
            ) : (
              <Tag color="orange">未就绪</Tag>
            )}
          </Flex>

          <Space direction="vertical" size={10} style={{ width: '100%' }}>
            <Radio.Group
              value={desktopStatus?.channelMode ?? 'direct'}
              onChange={(e) => void handleChannelModeChange(e.target.value)}
            >
              <Radio value="direct">直连阿里云百炼（推荐，本机 safeStorage 加密存 Key）</Radio>
              <Radio value="server_relay" disabled={!desktopStatus?.serverSyncBound}>
                复用已绑定服务器语音通道
                {!desktopStatus?.serverSyncBound ? '（请先在开发者选项绑定服务器）' : ''}
              </Radio>
            </Radio.Group>

            {desktopStatus?.channelMode === 'server_relay' ? (
              <Alert
                type={desktopStatus.serverRelayAvailable ? 'success' : 'warning'}
                showIcon
                message={
                  desktopStatus.serverRelayAvailable
                    ? '服务器语音中继已就绪'
                    : desktopStatus.serverRelayReason || '服务器语音通道暂不可用'
                }
                description={
                  typeof desktopStatus.dailyRemainingSeconds === 'number'
                    ? `今日剩余额度：${Math.ceil(desktopStatus.dailyRemainingSeconds / 60)} 分钟`
                    : undefined
                }
              />
            ) : (
              <>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  百炼 API Key 经系统安全存储（safeStorage）加密保存在本机 SQLite，永不回传渲染进程、不进日志与安装包。
                </Text>
                <Space.Compact style={{ width: '100%' }}>
                  <Input.Password
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    placeholder={
                      desktopStatus?.cloudKeySet ? '已保存，输入新 Key 可覆盖' : 'sk-...'
                    }
                    autoComplete="off"
                  />
                  <Button
                    type="primary"
                    loading={savingKey}
                    disabled={!apiKeyDraft.trim()}
                    onClick={() => void handleSaveApiKey()}
                  >
                    保存 Key
                  </Button>
                </Space.Compact>
                {desktopStatus?.cloudKeySet ? (
                  <Button
                    danger
                    size="small"
                    icon={<DeleteOutlined />}
                    onClick={() => void handleClearApiKey()}
                  >
                    清除本机 Key
                  </Button>
                ) : null}
              </>
            )}
          </Space>
        </div>
      ) : (
        <div className="settings-card">
          <div className="settings-card-title">云端语音识别（服务端托管中继）</div>
          <Alert
            type="success"
            showIcon
            message="当前站点已为您开通服务端语音中继，无需填写 API Key"
            description={
              webQuota
                ? `今日已用 ${Math.floor(webQuota.dailyUsedSeconds / 60)} / ${Math.floor(webQuota.dailyLimitSeconds / 60)} 分钟 · 单次最长 ${Math.floor(webQuota.maxSessionSeconds / 60)} 分钟 · ${webQuota.idleTimeoutSeconds}s 静默自动断连。快捷键：Alt+V 开始 / 暂停 / 恢复。`
                : '快捷键：Alt+V 开始 / 暂停 / 恢复；音频纯内存转发、零落盘、零原文日志。'
            }
          />
        </div>
      )}

      {isDesktopApp ? (
        <div className="settings-card">
          <Flex align="center" justify="space-between" style={{ marginBottom: 8 }}>
            <div className="settings-card-title" style={{ margin: 0 }}>
              离线 SenseVoice 模型（约 240MB）
            </div>
            {desktopStatus?.modelReady ? (
              <Tag color="green" icon={<CheckCircleOutlined />}>
                已校验就绪
              </Tag>
            ) : (
              <Tag color="default">未下载</Tag>
            )}
          </Flex>
          <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
            按需下载至用户数据目录并执行 SHA-256 校验，不打入安装包。就绪后支持唤醒词「小周小周」「小周继续」及云端失败离线回退。
          </Text>
          {desktopStatus && !desktopStatus.runtimeAvailable ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 10 }}
              message="离线推理运行时未安装"
              description={desktopStatus.runtimeReason}
            />
          ) : null}
          {downloading || (downloadProgress > 0 && downloadProgress < 100) ? (
            <div style={{ marginBottom: 10 }}>
              <Progress percent={downloadProgress} size="small" />
              {downloadMessage ? (
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {downloadMessage}
                </Text>
              ) : null}
            </div>
          ) : null}
          <Space wrap>
            {!downloading ? (
              <Button
                icon={<CloudDownloadOutlined />}
                type={desktopStatus?.modelReady ? 'default' : 'primary'}
                onClick={() => void handleDownloadModel()}
              >
                {desktopStatus?.modelReady ? '重新校验 / 修复' : '按需下载模型 (~240MB)'}
              </Button>
            ) : (
              <Button onClick={() => void handleCancelDownload()}>取消下载</Button>
            )}
            {desktopStatus?.modelReady ? (
              <Button
                danger
                icon={<DeleteOutlined />}
                disabled={downloading}
                onClick={() => void handleDeleteModel()}
              >
                删除离线模型
              </Button>
            ) : null}
          </Space>
        </div>
      ) : null}

      <div className="settings-card">
        <Flex align="center" justify="space-between" style={{ marginBottom: 8 }}>
          <div className="settings-card-title" style={{ margin: 0 }}>
            <SoundOutlined /> 语音播报与防回声（TTS）
          </div>
          {ttsStatus?.available && ttsStatus.zhSupported ? (
            <Tag color="green">中文语音就绪</Tag>
          ) : (
            <Tag color="orange">无中文语音包（静默降级）</Tag>
          )}
        </Flex>
        <Space direction="vertical" size={10} style={{ width: '100%' }}>
          <div className="settings-pref-row" style={{ padding: '4px 0', border: 'none' }}>
            <div className="settings-pref-text">
              <div className="settings-pref-title">开启语音播报</div>
              <div className="settings-pref-desc">
                使用系统本地 speechSynthesis 播报牙位与状态；播报期间自动静音麦克风门控防回声。
              </div>
            </div>
            <Switch
              checked={ttsCfg.enabled}
              onChange={(enabled) => updateTts({ enabled })}
            />
          </div>
          <div>
            <Text style={{ fontSize: 12 }}>语速：{ttsCfg.rate.toFixed(1)}x</Text>
            <Slider
              min={0.6}
              max={1.8}
              step={0.1}
              value={ttsCfg.rate}
              onChange={(rate) => updateTts({ rate })}
            />
          </div>
          <div>
            <Text style={{ fontSize: 12 }}>音量：{Math.round(ttsCfg.volume * 100)}%</Text>
            <Slider
              min={0}
              max={1}
              step={0.05}
              value={ttsCfg.volume}
              onChange={(volume) => updateTts({ volume })}
            />
          </div>
          <div>
            <Text style={{ fontSize: 12 }}>尾音防回声窗：{ttsCfg.tailGuardMs} ms</Text>
            <Slider
              min={0}
              max={1500}
              step={40}
              value={ttsCfg.tailGuardMs}
              onChange={(tailGuardMs) => updateTts({ tailGuardMs })}
            />
          </div>
          <Button loading={testingTts} onClick={() => void handleTestTts()}>
            试播测试句
          </Button>
        </Space>
      </div>

      <div className="settings-card">
        <div className="settings-card-title">麦克风与拾音诊断（不含音频内容与 Key）</div>
        <div className="settings-pref-row" style={{ padding: '4px 0', border: 'none' }}>
          <div className="settings-pref-text">
            <div className="settings-pref-title">原始麦克风直通模式</div>
            <div className="settings-pref-desc">
              关闭浏览器回声消除 / 降噪 / 自动增益；若 Windows 音频驱动导致电平长期为 0，请尝试开启此项。
            </div>
          </div>
          <Switch checked={rawMicMode} onChange={handleToggleRawMic} />
        </div>
        <Space wrap style={{ marginTop: 8, marginBottom: 8 }}>
          <Button loading={micTesting} onClick={() => void handleTestMicCapture()}>
            {micTesting ? '正在采集 3 秒（请对着麦克风说话）...' : '本地拾音测试（3秒，零云端额度）'}
          </Button>
          {isDesktopApp ? (
            <Button onClick={() => void refreshDesktopStatus(false)}>刷新主进程诊断</Button>
          ) : null}
        </Space>
        {micTestDiag ? (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              fontSize: 12,
              lineHeight: 1.6,
              marginBottom: 8,
            }}
          >
            <div>
              Worklet: <strong>{micTestDiag.workletStatus}</strong> · AudioContext:{' '}
              <strong>{micTestDiag.audioContextState}</strong> ({micTestDiag.inputSampleRate}Hz →{' '}
              {micTestDiag.targetSampleRate}Hz)
            </div>
            <div>
              音轨: <strong>{micTestDiag.trackReadyState}</strong>
              {micTestDiag.trackMuted ? '（系统静音）' : ''} · 通道: {micTestDiag.channelCount} · 音频增强:{' '}
              {micTestDiag.audioProcessing.echoCancellation ? '开' : '直通'}
            </div>
            <div>
              采集帧数: <strong>{micTestDiag.frameCount}</strong>（门控拦截:{' '}
              {micTestDiag.gatedFrameCount}）· 最近 RMS:{' '}
              <strong>{micTestDiag.lastRms.toFixed(4)}</strong> · 峰值 RMS:{' '}
              <strong>{micTestDiag.peakRms.toFixed(4)}</strong> · 门控:{' '}
              <strong>{micTestDiag.gated ? '拦截中' : '放行'}</strong>
            </div>
            {micTestError || micTestDiag.workletError ? (
              <Text type="danger" style={{ fontSize: 12 }}>
                错误：{micTestError || micTestDiag.workletError}
              </Text>
            ) : null}
          </div>
        ) : null}
        {isDesktopApp && desktopStatus?.diagnostics ? (
          <div
            style={{
              padding: '8px 10px',
              borderRadius: 8,
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              fontSize: 12,
              lineHeight: 1.6,
            }}
          >
            <div>
              主进程 IPC: 收到 <strong>{desktopStatus.diagnostics.pcmFramesReceived}</strong> 帧 · 云端转发{' '}
              {desktopStatus.diagnostics.pcmFramesForwardedCloud} · 本地转发{' '}
              {desktopStatus.diagnostics.pcmFramesForwardedLocal} · 门控丢弃{' '}
              {desktopStatus.diagnostics.pcmFramesDroppedGated}
            </div>
            <div>
              主进程 RMS: <strong>{desktopStatus.diagnostics.lastMainRms.toFixed(4)}</strong> · 主进程门控:{' '}
              <strong>{desktopStatus.diagnostics.echoGated ? '拦截中' : '放行'}</strong> · WS:{' '}
              <strong>{desktopStatus.diagnostics.wsState}</strong> · 离线 VAD:{' '}
              <strong>{desktopStatus.diagnostics.vadSegmentsEmitted}</strong> 段 · Worker:{' '}
              <strong>{desktopStatus.diagnostics.offlineWorkerState}</strong>
            </div>
            {desktopStatus.diagnostics.offlineLastError || desktopStatus.diagnostics.lastError ? (
              <Text type="danger" style={{ fontSize: 12 }}>
                最近异常：
                {desktopStatus.diagnostics.offlineLastError || desktopStatus.diagnostics.lastError}
              </Text>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="settings-card">
        <div className="settings-card-title">本地语音审计记录（双轨）</div>
        <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
          图表保存时自动以 voice_dsl 写入审计时间线；句级明细仅存本机 IndexedDB（按账号隔离，脱敏处理，上限 2000 条 / 30 天）。
        </Text>
        <div className="settings-pref-row" style={{ padding: '4px 0', border: 'none' }}>
          <div className="settings-pref-text">
            <div className="settings-pref-title">保存脱敏转写原文</div>
            <div className="settings-pref-desc">关闭后仅保留 DSL 与风险/耗时元数据。</div>
          </div>
          <Switch
            checked={saveTranscript}
            onChange={(checked) => {
              setSaveTranscript(checked);
              saveAuditSaveTranscript(checked, userId);
              notifySettingsChanged();
            }}
          />
        </div>
        <Divider style={{ margin: '10px 0' }} />
        <Button icon={<HistoryOutlined />} onClick={() => setAuditOpen(true)}>
          查看本机语音记录
        </Button>
      </div>

      <VoiceAuditDrawer
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        auditStore={auditStore}
        placement="right"
        width={520}
      />
    </Space>
  );
};
