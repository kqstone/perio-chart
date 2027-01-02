import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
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
  UploadOutlined,
} from '@ant-design/icons';
import {
  buildExtensionCatalog,
  buildExtensionConsentCopy,
  computeConsentTextSha256,
  type ExtensionCatalogItem,
} from '@kqstone/dsl-ext-runtime';
import {
  disableMobileExtension,
  enableMobileExtensionWithConsent,
  fetchMobileExtensionRegistry,
  installMobileExtensionBytes,
  installMobileExtensionFromRegistry,
  installMobileExtensionFromUrls,
  listMobileExtensions,
  uninstallMobileExtension,
  type MobileInstalledExtensionRecord,
  type MobileRegistryFetchResult,
} from '../storage/extensionStore';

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

interface MobileDslExtensionsSectionProps {
  onExtensionsChanged?: () => void;
  onUpdateCountChange?: (count: number) => void;
}

export const MobileDslExtensionsSection: React.FC<MobileDslExtensionsSectionProps> = ({
  onExtensionsChanged,
  onUpdateCountChange,
}) => {
  const [installed, setInstalled] = useState<MobileInstalledExtensionRecord[]>(() =>
    listMobileExtensions(),
  );
  const [registryState, setRegistryState] = useState<MobileRegistryFetchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [extUrl, setExtUrl] = useState('');
  const [extBusy, setExtBusy] = useState(false);
  const [consentTarget, setConsentTarget] = useState<MobileInstalledExtensionRecord | null>(null);
  const [consentChecked, setConsentChecked] = useState(false);
  const [uninstallTarget, setUninstallTarget] = useState<MobileInstalledExtensionRecord | null>(null);

  const consentCopy = useMemo(
    () =>
      consentTarget
        ? buildExtensionConsentCopy(
            consentTarget.manifest.name.zh,
            consentTarget.version,
            'zh',
            consentTarget.manifest.riskSummary.zh,
          )
        : null,
    [consentTarget],
  );

  const refreshInstalled = useCallback(() => {
    const next = listMobileExtensions();
    setInstalled(next);
    return next;
  }, []);

  const loadRegistry = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    try {
      const res = await fetchMobileExtensionRegistry({ forceRefresh });
      setRegistryState(res);
      refreshInstalled();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载扩展目录失败');
    } finally {
      setLoading(false);
    }
  }, [refreshInstalled]);

  useEffect(() => {
    void loadRegistry(false);
  }, [loadRegistry]);

  const catalog = useMemo(
    () =>
      buildExtensionCatalog(
        registryState?.registry ?? null,
        installed.map((rec) => ({
          id: rec.id,
          version: rec.version,
          manifest: rec.manifest,
          packageSha256: rec.packageSha256,
          trustLevel: rec.trustLevel,
          signingKeyId: rec.signingKeyId,
          enabled: rec.enabled,
          consentedVersion: rec.consentedVersion,
          reconsentRequired: rec.reconsentRequired,
        })),
      ),
    [registryState, installed],
  );

  useEffect(() => {
    const count = catalog.filter((i) => i.updateStatus === 'available').length;
    onUpdateCountChange?.(count);
  }, [catalog, onUpdateCountChange]);

  const installedItems = useMemo(() => catalog.filter((i) => Boolean(i.installed)), [catalog]);
  const installableItems = useMemo(() => catalog.filter((i) => !i.installed), [catalog]);

  const handleInstallFromRegistry = async (item: ExtensionCatalogItem, isUpdate: boolean) => {
    if (!item.remote) return;
    setBusyId(item.id);
    try {
      const rec = await installMobileExtensionFromRegistry(item.remote);
      refreshInstalled();
      onExtensionsChanged?.();
      if (rec.reconsentRequired) {
        message.warning('已更新扩展；因风险或同意版本升级，已自动暂停，请重新勾选知情同意后开启');
      } else if (isUpdate) {
        message.success(`已更新 ${item.id} 至 v${rec.version}`);
      } else {
        message.success(`已安装 ${item.id} v${rec.version}（默认停用，请点击开启）`);
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '安装失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleImportExtFile = async (file: File) => {
    setExtBusy(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const rec = installMobileExtensionBytes(buf);
      refreshInstalled();
      onExtensionsChanged?.();
      if (rec.reconsentRequired) {
        message.warning('已更新扩展；因风险或同意版本升级，已自动暂停，请重新勾选知情同意后开启');
      } else {
        message.success('扩展包已验签并导入');
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '导入失败');
    } finally {
      setExtBusy(false);
    }
  };

  const handleInstallExtUrl = async () => {
    const url = extUrl.trim();
    if (!url) return;
    setExtBusy(true);
    try {
      const rec = await installMobileExtensionFromUrls([url]);
      setExtUrl('');
      refreshInstalled();
      onExtensionsChanged?.();
      if (rec.reconsentRequired) {
        message.warning('已更新扩展；因风险或同意版本升级，已自动暂停，请重新勾选知情同意后开启');
      } else {
        message.success('扩展包已下载验签并安装');
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '下载安装失败');
    } finally {
      setExtBusy(false);
    }
  };

  const handleConfirmExtConsent = () => {
    if (!consentTarget || !consentCopy || !consentChecked) return;
    try {
      const hash = computeConsentTextSha256(consentCopy);
      enableMobileExtensionWithConsent(consentTarget.id, hash);
      refreshInstalled();
      onExtensionsChanged?.();
      setConsentTarget(null);
      setConsentChecked(false);
      message.success('已开启扩展');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '开启失败');
    }
  };

  const handleConfirmUninstall = () => {
    if (!uninstallTarget) return;
    uninstallMobileExtension(uninstallTarget.id);
    refreshInstalled();
    onExtensionsChanged?.();
    setUninstallTarget(null);
    message.success('已卸载扩展（历史同意记录已保留）');
  };

  const sourceLabel = registryState?.sourceName
    ? registryState.sourceName
    : registryState?.sourceUrl?.includes('github.com')
      ? 'GitHub'
      : registryState?.sourceUrl
        ? '国内镜像'
        : '未连接';

  return (
    <Flex vertical gap={10}>
      <Alert
        type="warning"
        showIcon
        title="非临床用途提示"
        description="可选 DSL 扩展仅供演示、教学与测试，安装时强制执行 Ed25519 验签与 SHA-256 校验。"
      />

      <Flex justify="space-between" align="center" wrap="wrap" gap={6}>
        <Text type="secondary" style={{ fontSize: 11 }}>
          来源：{sourceLabel}
          {registryState?.fetchedAt
            ? ` · ${registryState.fetchedAt.slice(5, 16).replace('T', ' ')}`
            : ''}
          {registryState?.fromCache ? '（缓存）' : ''}
          {registryState?.stale ? ' · 已超 7 天' : ''}
        </Text>
        <Button
          size="small"
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => void loadRegistry(true)}
        >
          刷新
        </Button>
      </Flex>

      {registryState?.verificationFailed ? (
        <Alert
          type="error"
          showIcon
          title={`安全警告：目录验签失败（${registryState.errorCode ?? 'INVALID_SIGNATURE'}）`}
          description={registryState.errorMessage ?? '已拒绝加载远端目录，请升级客户端或联系维护者。'}
        />
      ) : registryState?.errorCode ? (
        <Alert
          type="warning"
          showIcon
          title="暂时无法连接扩展目录"
          description={
            registryState.fromCache
              ? '当前展示上次已验签缓存目录；离线导入与手动 URL 安装仍可用。'
              : '请稍后重试，或展开下方「离线导入 / 手动 URL 安装」。'
          }
        />
      ) : null}

      <Text strong style={{ fontSize: 12 }}>
        已安装扩展
      </Text>
      {installedItems.length === 0 ? (
        <Text type="secondary" style={{ fontSize: 12 }}>
          尚未安装任何 DSL 扩展包。
        </Text>
      ) : (
        <Flex vertical gap={8}>
          {installedItems.map((entry) => {
            const rec = installed.find((x) => x.id === entry.id);
            if (!rec) return null;
            const isRevoked = entry.status === 'revoked';
            const isBusy = busyId === entry.id;
            return (
              <div
                key={entry.id}
                style={{
                  border: `1px solid ${isRevoked ? '#fca5a5' : '#e2e8f0'}`,
                  borderRadius: 6,
                  padding: 8,
                }}
              >
                <Flex justify="space-between" align="center" wrap="wrap" gap={4}>
                  <Space size={4} wrap>
                    <Text strong style={{ fontSize: 12 }}>
                      {rec.manifest.name.zh}
                    </Text>
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      v{rec.version}
                    </Text>
                    <Tag color={riskColor(rec.manifest.riskLevel)}>{riskLabel(rec.manifest.riskLevel)}</Tag>
                    <Tag>{impactLabel(rec.manifest.clinicalDataImpact)}</Tag>
                    {isRevoked ? (
                      <Tag color="red">已吊销</Tag>
                    ) : rec.enabled ? (
                      <Tag icon={<CheckCircleOutlined />} color="blue">
                        已启用
                      </Tag>
                    ) : (
                      <Tag>未启用</Tag>
                    )}
                  </Space>
                  <Space size={4} wrap>
                    {!isRevoked ? (
                      rec.enabled ? (
                        <Button
                          size="small"
                          onClick={() => {
                            disableMobileExtension(rec.id);
                            refreshInstalled();
                            onExtensionsChanged?.();
                          }}
                        >
                          停用
                        </Button>
                      ) : (
                        <Button
                          size="small"
                          type="primary"
                          onClick={() => {
                            setConsentChecked(false);
                            setConsentTarget(rec);
                          }}
                        >
                          开启
                        </Button>
                      )
                    ) : null}
                    {!isRevoked && entry.updateStatus === 'available' && entry.availableVersion ? (
                      <Button
                        size="small"
                        type="primary"
                        ghost
                        loading={isBusy}
                        icon={<CloudDownloadOutlined />}
                        onClick={() => void handleInstallFromRegistry(entry, true)}
                      >
                        更新 v{entry.availableVersion}
                      </Button>
                    ) : null}
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      onClick={() => setUninstallTarget(rec)}
                    >
                      卸载
                    </Button>
                  </Space>
                </Flex>

                {isRevoked ? (
                  <Text type="danger" style={{ display: 'block', marginTop: 4, fontSize: 11 }}>
                    已吊销（已自动跳过加载）：{entry.revocationReason ?? '请卸载该扩展'}
                  </Text>
                ) : null}
                {rec.reconsentRequired ? (
                  <Text type="warning" style={{ display: 'block', marginTop: 4, fontSize: 11 }}>
                    风险等级或同意版本已升级，已自动暂停，请重新勾选知情同意后开启。
                  </Text>
                ) : null}
                {rec.consentedVersion && rec.consentedVersion !== rec.version ? (
                  <Text type="warning" style={{ display: 'block', marginTop: 4, fontSize: 11 }}>
                    版本已变更：v{rec.consentedVersion} → v{rec.version}
                  </Text>
                ) : null}
                {entry.updateStatus === 'available' && entry.availableVersion ? (
                  <Text style={{ display: 'block', marginTop: 4, fontSize: 11, color: '#0369a1' }}>
                    可更新至 v{entry.availableVersion}
                    {entry.reconsentOnUpdate ? '（更新后需重勾同意）' : ''}
                    {entry.releaseNotes?.zh ? `：${entry.releaseNotes.zh}` : ''}
                  </Text>
                ) : null}
                {entry.registryHashMismatch ? (
                  <Text type="warning" style={{ display: 'block', marginTop: 4, fontSize: 11 }}>
                    本地包校验和与官方目录不一致
                  </Text>
                ) : null}
              </div>
            );
          })}
        </Flex>
      )}

      <Text strong style={{ fontSize: 12 }}>
        可安装扩展
      </Text>
      {installableItems.length === 0 ? (
        <Text type="secondary" style={{ fontSize: 12 }}>
          {loading
            ? '正在同步目录…'
            : registryState?.errorMessage
              ? '暂无可展示的远端扩展条目。'
              : '目录中的官方扩展均已安装，或当前目录为空。'}
        </Text>
      ) : (
        <Flex vertical gap={8}>
          {installableItems.map((entry) => {
            const rm = entry.remote!;
            const isRevoked = entry.status === 'revoked';
            const isIncompat = entry.status === 'incompatible';
            const isBusy = busyId === entry.id;
            return (
              <div
                key={entry.id}
                style={{
                  border: `1px solid ${isRevoked ? '#fca5a5' : '#e2e8f0'}`,
                  borderRadius: 6,
                  padding: 8,
                }}
              >
                <Flex justify="space-between" align="center" wrap="wrap" gap={4}>
                  <Space size={4} wrap>
                    <Text strong style={{ fontSize: 12 }}>
                      {rm.name?.zh || entry.id}
                    </Text>
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      v{rm.version} · {formatBytes(rm.sizeBytes)}
                    </Text>
                    <Tag color={riskColor(rm.riskLevel)}>{riskLabel(rm.riskLevel)}</Tag>
                    <Tag>{impactLabel(rm.clinicalDataImpact)}</Tag>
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
                  <Text type="secondary" style={{ display: 'block', marginTop: 4, fontSize: 11 }}>
                    {rm.description.zh}
                  </Text>
                ) : null}
                <Text type="secondary" style={{ display: 'block', marginTop: 2, fontSize: 10 }}>
                  兼容核心：{rm.coreVersionRange} · SHA-256：{rm.sha256.slice(0, 12)}…
                </Text>
                {isRevoked && entry.revocationReason ? (
                  <Text type="danger" style={{ display: 'block', marginTop: 2, fontSize: 11 }}>
                    吊销原因：{entry.revocationReason}
                  </Text>
                ) : null}
                {isIncompat && entry.incompatibilityReason ? (
                  <Text type="warning" style={{ display: 'block', marginTop: 2, fontSize: 11 }}>
                    {entry.incompatibilityReason}
                  </Text>
                ) : null}
              </div>
            );
          })}
        </Flex>
      )}

      <Collapse
        size="small"
        items={[
          {
            key: 'manual',
            label: '离线导入 / 手动 URL 安装',
            children: (
              <Flex gap={6} wrap="wrap">
                <label style={{ cursor: 'pointer' }}>
                  <input
                    type="file"
                    accept="*/*"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleImportExtFile(file);
                      e.target.value = '';
                    }}
                  />
                  <Button
                    icon={<UploadOutlined />}
                    loading={extBusy}
                    size="small"
                    onClick={(e) => (e.currentTarget.previousSibling as HTMLInputElement)?.click()}
                  >
                    导入 .pdslx
                  </Button>
                </label>
                <Input
                  size="small"
                  style={{ flex: 1, minWidth: 160 }}
                  value={extUrl}
                  onChange={(e) => setExtUrl(e.target.value)}
                  placeholder="输入签名扩展包 URL"
                />
                <Button
                  size="small"
                  loading={extBusy}
                  disabled={!extUrl.trim()}
                  onClick={() => void handleInstallExtUrl()}
                >
                  下载
                </Button>
              </Flex>
            ),
          },
        ]}
      />

      <Modal
        open={Boolean(consentTarget && consentCopy)}
        title={consentCopy?.title}
        onCancel={() => {
          setConsentTarget(null);
          setConsentChecked(false);
        }}
        destroyOnHidden
        footer={[
          <Button
            key="cancel"
            onClick={() => {
              setConsentTarget(null);
              setConsentChecked(false);
            }}
          >
            取消
          </Button>,
          <Button
            key="ok"
            type="primary"
            disabled={!consentChecked}
            onClick={handleConfirmExtConsent}
          >
            确认开启
          </Button>,
        ]}
      >
        {consentCopy ? (
          <Flex vertical gap={8}>
            {consentCopy.paragraphs.map((p) => (
              <Text key={p} style={{ fontSize: 12 }}>
                {p}
              </Text>
            ))}
            <Checkbox
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
            >
              <Text strong style={{ fontSize: 12 }}>
                {consentCopy.checkboxLabel}
              </Text>
            </Checkbox>
          </Flex>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(uninstallTarget)}
        title="确认卸载扩展"
        okText="确认卸载"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        onCancel={() => setUninstallTarget(null)}
        onOk={handleConfirmUninstall}
      >
        <Text style={{ display: 'block', fontSize: 13, marginBottom: 6 }}>
          确定卸载「{uninstallTarget?.manifest.name.zh || uninstallTarget?.id}」（v{uninstallTarget?.version}）吗？
        </Text>
        <Text type="secondary" style={{ fontSize: 12 }}>
          卸载仅移除本地扩展包，历史知情同意记录与已保存检查表数据将保留不变。
        </Text>
      </Modal>
    </Flex>
  );
};
