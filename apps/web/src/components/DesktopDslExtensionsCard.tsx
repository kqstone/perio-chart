import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Flex, Input, Space, Tag, Typography, message } from 'antd';
import {
  CheckCircleOutlined,
  CloudDownloadOutlined,
  DeleteOutlined,
  RollbackOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import {
  type AvailableDslExtensionItem,
  listHostExtensions,
} from '../dslExtensions';
import { DslExtensionConsentModal } from './DslExtensionConsentModal';

const { Text } = Typography;

/**
 * Desktop-only Settings tab for managing local `.pdslx` DSL extensions.
 * Per-local-account enable/consent isolation is enforced in the main-process
 * SQLite store (`user_dsl_extension_state` / `dsl_extension_consents`).
 */
export const DesktopDslExtensionsCard: React.FC = () => {
  const [items, setItems] = useState<AvailableDslExtensionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [installing, setInstalling] = useState(false);
  const [consentTarget, setConsentTarget] = useState<AvailableDslExtensionItem | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await listHostExtensions());
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载扩展列表失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handlePickAndImport = async () => {
    const api = window.perioApi;
    if (!api?.dslExtPickFile || !api?.dslExtImportFile) return;
    try {
      const filePath = await api.dslExtPickFile();
      if (!filePath) return;
      setInstalling(true);
      await api.dslExtImportFile(filePath);
      message.success('扩展包已验签并导入本地');
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '导入失败');
    } finally {
      setInstalling(false);
    }
  };

  const handleInstallUrl = async () => {
    const api = window.perioApi;
    const url = urlInput.trim();
    if (!api?.dslExtInstallUrl || !url) return;
    setInstalling(true);
    try {
      await api.dslExtInstallUrl(url);
      setUrlInput('');
      message.success('扩展包已下载验签并安装');
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '下载安装失败');
    } finally {
      setInstalling(false);
    }
  };

  const handleConfirmConsent = async (consentTextSha256: string) => {
    const api = window.perioApi;
    if (!api?.dslExtEnable || !consentTarget) return;
    try {
      await api.dslExtEnable(consentTarget.extension_id, {
        consent_accepted: true,
        consent_text_sha256: consentTextSha256,
      });
      message.success(`已为当前本地账号开启 ${consentTarget.manifest?.name?.zh ?? consentTarget.extension_id}`);
      setConsentTarget(null);
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '开启失败');
    }
  };

  const handleDisable = async (extId: string) => {
    try {
      await window.perioApi?.dslExtDisable?.(extId);
      message.success('已停用扩展');
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '停用失败');
    }
  };

  const handleRollback = async (extId: string) => {
    try {
      await window.perioApi?.dslExtRollback?.(extId);
      message.success('已回滚到上一版本');
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '回滚失败');
    }
  };

  const handleUninstall = async (extId: string) => {
    try {
      await window.perioApi?.dslExtUninstall?.(extId);
      message.success('已卸载扩展（历史同意记录已保留）');
      await refresh();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '卸载失败');
    }
  };

  return (
    <div className="settings-card">
      <div className="settings-card-title">DSL 扩展包管理（.pdslx）</div>
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 12 }}
        title="非临床用途提示"
        description="可选 DSL 扩展仅限教学、演示、模拟与个人测试使用，非真实临床测量工具。启用状态与知情同意按当前本地账号严格隔离；扩展使用记录随审计元数据留痕。"
      />

      <Flex vertical gap={10} style={{ marginBottom: 16 }}>
        <Flex gap={8} wrap="wrap">
          <Button
            type="primary"
            icon={<UploadOutlined />}
            loading={installing}
            onClick={() => void handlePickAndImport()}
          >
            从本地导入 .pdslx
          </Button>
          <Input
            style={{ flex: 1, minWidth: 220 }}
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="或输入签名扩展包 URL 下载安装"
          />
          <Button
            icon={<CloudDownloadOutlined />}
            loading={installing}
            disabled={!urlInput.trim()}
            onClick={() => void handleInstallUrl()}
          >
            下载安装
          </Button>
        </Flex>
      </Flex>

      {items.length === 0 ? (
        <Text type="secondary">
          {loading ? '正在加载…' : '尚未安装任何 DSL 扩展包。核心 PerioDSL 2.0 确定性录入已随客户端内置。'}
        </Text>
      ) : (
        <Flex vertical gap={10}>
          {items.map((item) => {
            const name = item.manifest?.name?.zh || item.extension_id;
            return (
              <div
                key={item.extension_id}
                style={{
                  border: '1px solid #e2e8f0',
                  borderRadius: 8,
                  padding: 12,
                }}
              >
                <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                  <Space wrap size={6}>
                    <Text strong>{name}</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {item.extension_id} · v{item.version}
                    </Text>
                    <Tag color={item.trust_level === 'custom' ? 'orange' : 'green'}>
                      {item.trust_level === 'custom' ? '自定义密钥' : '官方签名'}
                    </Tag>
                    {item.enabled ? (
                      <Tag icon={<CheckCircleOutlined />} color="blue">
                        已启用
                      </Tag>
                    ) : (
                      <Tag>未启用</Tag>
                    )}
                  </Space>
                  <Space size={6} wrap>
                    {item.enabled ? (
                      <Button size="small" onClick={() => void handleDisable(item.extension_id)}>
                        停用
                      </Button>
                    ) : (
                      <Button
                        size="small"
                        type="primary"
                        onClick={() => setConsentTarget(item)}
                      >
                        开启
                      </Button>
                    )}
                    {item.can_rollback ? (
                      <Button
                        size="small"
                        icon={<RollbackOutlined />}
                        onClick={() => void handleRollback(item.extension_id)}
                      >
                        回滚 v{item.previous_version}
                      </Button>
                    ) : null}
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      onClick={() => void handleUninstall(item.extension_id)}
                    >
                      卸载
                    </Button>
                  </Space>
                </Flex>
                {item.version_changed && item.consented_version ? (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginTop: 8 }}
                    title={`扩展版本已变更：v${item.consented_version} → v${item.version}，使用前请留意当前版本与风险说明。`}
                  />
                ) : null}
                {item.manifest?.description?.zh ? (
                  <div style={{ marginTop: 6, fontSize: 12, color: '#475569' }}>
                    {item.manifest.description.zh}
                  </div>
                ) : null}
              </div>
            );
          })}
        </Flex>
      )}

      <DslExtensionConsentModal
        open={Boolean(consentTarget)}
        extensionName={consentTarget?.manifest?.name?.zh || consentTarget?.extension_id || ''}
        extensionVersion={consentTarget?.version || ''}
        riskSummary={consentTarget?.manifest?.riskSummary?.zh}
        previousConsentedVersion={consentTarget?.consented_version}
        onCancel={() => setConsentTarget(null)}
        onConfirm={(hash) => void handleConfirmConsent(hash)}
      />
    </div>
  );
};
