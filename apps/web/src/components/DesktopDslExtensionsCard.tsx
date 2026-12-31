import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Collapse,
  Flex,
  Input,
  Modal,
  Space,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CheckCircleOutlined,
  CloudDownloadOutlined,
  DeleteOutlined,
  ReloadOutlined,
  RollbackOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import type {
  DesktopRegistryCatalogItem,
  DesktopRegistryCatalogResponse,
} from '../api/desktop';
import type { AvailableDslExtensionItem } from '../dslExtensions';
import { DslExtensionConsentModal } from './DslExtensionConsentModal';

const { Text } = Typography;

function formatBytes(n?: number): string {
  if (!n || n <= 0) return '-';
  return n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`;
}

function impactLabel(impact?: string): string {
  if (impact === 'synthetic') return '模拟合成数据';
  if (impact === 'derived') return '规则派生';
  return '只读质控';
}

function riskColor(level?: string): string {
  if (level === 'high') return 'red';
  if (level === 'medium') return 'orange';
  return 'blue';
}

function riskLabel(level?: string): string {
  if (level === 'high') return '高风险';
  if (level === 'medium') return '中风险';
  return '低风险';
}

/**
 * Desktop-only Settings tab for managing local `.pdslx` DSL extensions.
 * Per-local-account enable/consent isolation is enforced in the main-process
 * SQLite store (`user_dsl_extension_state` / `dsl_extension_consents`).
 *
 * Decisions: 2B (NAS mirror first, GitHub fallback), 3A (auto-load on open
 * with 5-min cache + manual refresh), 4A (manual update only), 5A (uninstall
 * preserves consent & audit records), 6B (re-consent on consentVersion/risk escalation).
 */
export const DesktopDslExtensionsCard: React.FC = () => {
  const [catalog, setCatalog] = useState<DesktopRegistryCatalogResponse | null>(null);
  const [fallbackItems, setFallbackItems] = useState<AvailableDslExtensionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [installing, setInstalling] = useState(false);
  const [consentTarget, setConsentTarget] = useState<AvailableDslExtensionItem | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<AvailableDslExtensionItem | null>(null);

  const loadCatalog = useCallback(async (forceRefresh = false) => {
    const api = window.perioApi;
    setLoading(true);
    try {
      if (api?.dslExtFetchRegistry) {
        const res = await api.dslExtFetchRegistry({ forceRefresh });
        setCatalog(res);
        setFallbackItems([]);
      } else if (api?.dslExtList) {
        const rows = await api.dslExtList();
        setFallbackItems(Array.isArray(rows) ? rows : []);
        setCatalog(null);
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载扩展目录失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCatalog(false);
  }, [loadCatalog]);

  const handleInstallFromRegistry = async (entry: DesktopRegistryCatalogItem, isUpdate: boolean) => {
    const api = window.perioApi;
    if (!api?.dslExtInstallFromRegistry) return;
    const expectedVersion = entry.available_version || entry.remote?.version || undefined;
    setBusyId(entry.extension_id);
    try {
      const res = await api.dslExtInstallFromRegistry(entry.extension_id, { expectedVersion });
      if (res?.reconsent_required) {
        message.warning('已更新扩展；因风险等级或同意版本升级，已自动暂停，请重新勾选知情同意后开启');
      } else if (isUpdate) {
        message.success(`已更新 ${entry.extension_id} 至 v${res.version}`);
      } else {
        message.success(`已安装 ${entry.extension_id} v${res.version}（默认停用，请点击开启）`);
      }
      await loadCatalog(false);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '安装失败');
    } finally {
      setBusyId(null);
    }
  };

  const handlePickAndImport = async () => {
    const api = window.perioApi;
    if (!api?.dslExtPickFile || !api?.dslExtImportFile) return;
    try {
      const filePath = await api.dslExtPickFile();
      if (!filePath) return;
      setInstalling(true);
      const res = await api.dslExtImportFile(filePath);
      if (res?.reconsent_required) {
        message.warning('扩展已更新；因风险或同意版本升级，已自动暂停，请重新勾选知情同意后开启');
      } else {
        message.success('扩展包已验签并导入本地');
      }
      await loadCatalog(false);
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
      const res = await api.dslExtInstallUrl(url);
      setUrlInput('');
      if (res?.reconsent_required) {
        message.warning('扩展已更新；因风险或同意版本升级，已自动暂停，请重新勾选知情同意后开启');
      } else {
        message.success('扩展包已下载验签并安装');
      }
      await loadCatalog(false);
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
      await loadCatalog(false);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '开启失败');
    }
  };

  const handleDisable = async (extId: string) => {
    try {
      await window.perioApi?.dslExtDisable?.(extId);
      message.success('已停用扩展');
      await loadCatalog(false);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '停用失败');
    }
  };

  const handleRollback = async (extId: string) => {
    try {
      await window.perioApi?.dslExtRollback?.(extId);
      message.success('已回滚到上一版本');
      await loadCatalog(false);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '回滚失败');
    }
  };

  const handleConfirmUninstall = async () => {
    if (!uninstallTarget) return;
    const extId = uninstallTarget.extension_id;
    setBusyId(extId);
    try {
      await window.perioApi?.dslExtUninstall?.(extId);
      message.success('已卸载扩展（历史同意与审计记录已保留）');
      setUninstallTarget(null);
      await loadCatalog(false);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '卸载失败');
    } finally {
      setBusyId(null);
    }
  };

  const items: DesktopRegistryCatalogItem[] = catalog
    ? catalog.items
    : fallbackItems.map((ext) => ({
        extension_id: ext.extension_id,
        origin: 'local_only' as const,
        status: ext.enabled ? 'installed_enabled' : 'installed_disabled',
        update_status: 'none' as const,
        installed: ext,
        remote: null,
        available_version: null,
        release_notes: null,
        registry_hash_mismatch: false,
        revocation_reason: null,
        incompatibility_reason: null,
        reconsent_on_update: false,
      }));

  const installedItems = items.filter((i) => Boolean(i.installed));
  const installableItems = items.filter((i) => !i.installed);

  const sourceLabel = catalog?.source_name
    ? catalog.source_name
    : catalog?.source_url?.includes('github.com')
      ? 'GitHub'
      : catalog?.source_url
        ? '国内镜像'
        : '未连接';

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

      {catalog ? (
        <Flex
          justify="space-between"
          align="center"
          wrap="wrap"
          gap={8}
          style={{ marginBottom: 10, fontSize: 12, color: '#64748b' }}
        >
          <span>
            目录来源：{sourceLabel}
            {catalog.fetched_at ? ` · 上次同步：${catalog.fetched_at.slice(0, 19).replace('T', ' ')}` : ''}
            {catalog.from_cache ? '（本地缓存）' : ''}
            {catalog.stale ? ' · 目录已超过 7 天未更新' : ''}
          </span>
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loading}
            onClick={() => void loadCatalog(true)}
          >
            刷新目录
          </Button>
        </Flex>
      ) : null}

      {catalog?.verification_failed ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          title={`安全警告：远端扩展目录签名校验失败（${catalog.error_code ?? 'INVALID_SIGNATURE'}）`}
          description={catalog.error_message ?? '已拒绝加载未通过验签的远端目录，请检查网络或升级客户端。'}
        />
      ) : catalog?.error_code ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          title="暂时无法连接扩展目录源"
          description={
            catalog.from_cache
              ? '当前显示上次已验签缓存目录；离线导入与手动 URL 安装仍可正常使用。'
              : '请检查网络后点击刷新，或展开下方「离线导入 / 手动 URL 安装」。'
          }
        />
      ) : null}

      <Text strong style={{ display: 'block', marginBottom: 8 }}>
        已安装扩展
      </Text>
      {installedItems.length === 0 ? (
        <Text type="secondary" style={{ display: 'block', marginBottom: 14, fontSize: 12 }}>
          {loading ? '正在加载…' : '尚未安装任何 DSL 扩展包。核心 PerioDSL 2.0 确定性录入已随客户端内置。'}
        </Text>
      ) : (
        <Flex vertical gap={10} style={{ marginBottom: 16 }}>
          {installedItems.map((entry) => {
            const item = entry.installed!;
            const m = item.manifest;
            const name = m?.name?.zh || item.extension_id;
            const isRevoked = entry.status === 'revoked';
            const isBusy = busyId === item.extension_id;
            return (
              <div
                key={item.extension_id}
                style={{
                  border: `1px solid ${isRevoked ? '#fca5a5' : '#e2e8f0'}`,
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
                    <Tag color={riskColor(m?.riskLevel)}>{riskLabel(m?.riskLevel)}</Tag>
                    <Tag>{impactLabel(m?.clinicalDataImpact)}</Tag>
                    {isRevoked ? (
                      <Tag color="red">已吊销</Tag>
                    ) : item.enabled ? (
                      <Tag icon={<CheckCircleOutlined />} color="blue">
                        已启用
                      </Tag>
                    ) : (
                      <Tag>未启用</Tag>
                    )}
                  </Space>
                  <Space size={6} wrap>
                    {!isRevoked ? (
                      item.enabled ? (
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
                      )
                    ) : null}
                    {!isRevoked && entry.update_status === 'available' && entry.available_version ? (
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        loading={isBusy}
                        icon={<CloudDownloadOutlined />}
                        onClick={() => void handleInstallFromRegistry(entry, true)}
                      >
                        更新 v{entry.available_version}
                      </Button>
                    ) : null}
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
                      onClick={() => setUninstallTarget(item)}
                    >
                      卸载
                    </Button>
                  </Space>
                </Flex>

                {isRevoked ? (
                  <Alert
                    type="error"
                    showIcon
                    style={{ marginTop: 8 }}
                    title={`已吊销（已自动禁止使用）：${entry.revocation_reason ?? '请联系维护者或卸载该扩展'}`}
                  />
                ) : null}
                {entry.update_status === 'available' && entry.available_version ? (
                  <Alert
                    type="info"
                    showIcon
                    style={{ marginTop: 8 }}
                    title={`发现新版本 v${entry.available_version}${entry.reconsent_on_update ? '（风险或同意版本升级，更新后需重新勾选同意）' : ''}`}
                    description={entry.release_notes?.zh || undefined}
                  />
                ) : entry.update_status === 'incompatible' && entry.available_version ? (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginTop: 8 }}
                    title={`有新版 v${entry.available_version}，但需先升级客户端：${entry.incompatibility_reason ?? ''}`}
                  />
                ) : null}
                {item.version_changed && item.consented_version ? (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginTop: 8 }}
                    title={`扩展版本已变更：v${item.consented_version} → v${item.version}，使用前请留意当前版本与风险说明。`}
                  />
                ) : null}
                {entry.registry_hash_mismatch ? (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginTop: 8 }}
                    title="本地包校验和与官方签名目录不一致（可能为自定义构建）。"
                  />
                ) : null}
                {m?.description?.zh ? (
                  <div style={{ marginTop: 6, fontSize: 12, color: '#475569' }}>
                    {m.description.zh}
                  </div>
                ) : null}
              </div>
            );
          })}
        </Flex>
      )}

      {catalog ? (
        <>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            可安装扩展目录
          </Text>
          {installableItems.length === 0 ? (
            <Text type="secondary" style={{ display: 'block', marginBottom: 14, fontSize: 12 }}>
              {loading
                ? '正在同步目录…'
                : catalog.error_message
                  ? '暂无可展示的远端扩展条目。'
                  : '目录中的官方扩展均已安装，或当前目录为空。'}
            </Text>
          ) : (
            <Flex vertical gap={10} style={{ marginBottom: 16 }}>
              {installableItems.map((entry) => {
                const rm = entry.remote!;
                const isRevoked = entry.status === 'revoked';
                const isIncompat = entry.status === 'incompatible';
                const isBusy = busyId === entry.extension_id;
                const shaShort = rm.sha256 ? `${rm.sha256.slice(0, 12)}…` : '-';
                return (
                  <div
                    key={entry.extension_id}
                    style={{
                      border: `1px solid ${isRevoked ? '#fca5a5' : '#e2e8f0'}`,
                      borderRadius: 8,
                      padding: 12,
                    }}
                  >
                    <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
                      <Space wrap size={6}>
                        <Text strong>{rm.name?.zh || entry.extension_id}</Text>
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {entry.extension_id} · v{rm.version} · {formatBytes(rm.sizeBytes)}
                        </Text>
                        <Tag color={riskColor(rm.riskLevel)}>{riskLabel(rm.riskLevel)}</Tag>
                        <Tag>{impactLabel(rm.clinicalDataImpact)}</Tag>
                        {isRevoked ? <Tag color="red">已吊销</Tag> : null}
                        {isIncompat ? <Tag color="orange">不兼容</Tag> : null}
                      </Space>
                      <Button
                        size="small"
                        type="primary"
                        disabled={isRevoked || isIncompat}
                        loading={isBusy}
                        icon={<CloudDownloadOutlined />}
                        onClick={() => void handleInstallFromRegistry(entry, false)}
                      >
                        {isRevoked ? '已吊销' : isIncompat ? '不兼容' : '安装'}
                      </Button>
                    </Flex>
                    {rm.description?.zh ? (
                      <div style={{ marginTop: 6, fontSize: 12, color: '#475569' }}>
                        {rm.description.zh}
                      </div>
                    ) : null}
                    <div style={{ marginTop: 4, fontSize: 11, color: '#94a3b8' }}>
                      兼容核心：{rm.coreVersionRange} · SHA-256：{shaShort}
                    </div>
                    {isRevoked && entry.revocation_reason ? (
                      <div style={{ marginTop: 4, fontSize: 12, color: '#b91c1c' }}>
                        吊销原因：{entry.revocation_reason}
                      </div>
                    ) : null}
                    {isIncompat && entry.incompatibility_reason ? (
                      <div style={{ marginTop: 4, fontSize: 12, color: '#b45309' }}>
                        {entry.incompatibility_reason}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </Flex>
          )}
        </>
      ) : null}

      <Collapse
        size="small"
        items={[
          {
            key: 'manual',
            label: '离线导入 / 手动 URL 安装',
            children: (
              <Flex gap={8} wrap="wrap">
                <Button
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
                  placeholder="或输入已签名 .pdslx URL 下载安装"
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
            ),
          },
        ]}
      />

      <DslExtensionConsentModal
        open={Boolean(consentTarget)}
        extensionName={consentTarget?.manifest?.name?.zh || consentTarget?.extension_id || ''}
        extensionVersion={consentTarget?.version || ''}
        riskSummary={consentTarget?.manifest?.riskSummary?.zh}
        previousConsentedVersion={consentTarget?.consented_version}
        onCancel={() => setConsentTarget(null)}
        onConfirm={(hash) => void handleConfirmConsent(hash)}
      />

      <Modal
        open={Boolean(uninstallTarget)}
        title="确认卸载扩展"
        okText="确认卸载"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: busyId === uninstallTarget?.extension_id }}
        onCancel={() => setUninstallTarget(null)}
        onOk={() => void handleConfirmUninstall()}
      >
        <p style={{ fontSize: 13, marginBottom: 8 }}>
          确定卸载「{uninstallTarget?.manifest?.name?.zh || uninstallTarget?.extension_id}」（v{uninstallTarget?.version}）吗？
        </p>
        <p style={{ fontSize: 12, color: '#64748b', marginBottom: 0 }}>
          注意：.pdslx 扩展包为本机多本地账号共享存储，卸载将同时清除同机其他本地账号的启用状态；历史知情同意记录与审计日志将永久保留，已保存的检查表数据不受影响。
        </p>
      </Modal>
    </div>
  );
};
