import React, { useEffect, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Divider,
  Drawer,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Tooltip,
} from 'antd';
import {
  CheckCircleOutlined,
  CloudOutlined,
  CloudSyncOutlined,
  DisconnectOutlined,
  ExclamationCircleOutlined,
  LoginOutlined,
  LogoutOutlined,
  ReloadOutlined,
  SwapOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import type { SyncConfirmPrepare, SyncConflictItem } from '../api';
import {
  DEFAULT_SYNC_SERVER_URL,
  REBIND_CONFIRM_TEXT,
  canConfirmDestructiveSync,
  conflictEntityLabel,
  conflictResolutionLabel,
  formatPreflightSummary,
  formatShortDateTime,
  getSyncStatusSummary,
} from './desktopSyncHelpers';
import type { DesktopSyncController } from './useDesktopSync';

function statusIcon(tone: string) {
  if (tone === 'syncing') return <CloudSyncOutlined spin />;
  if (tone === 'ok') return <CheckCircleOutlined />;
  if (tone === 'warn') return <WarningOutlined />;
  if (tone === 'error') return <ExclamationCircleOutlined />;
  return <CloudOutlined />;
}

/**
 * Compact, non-blocking sync status pill placed beside the user menu.
 * Never blocks data entry.
 */
export function SyncStatusBar({ controller }: { controller: DesktopSyncController }) {
  if (!controller.enabled) return null;
  const { status } = controller;
  const summary = getSyncStatusSummary(status);
  const unread = Math.max(0, Number(status?.unreadConflicts ?? 0));
  const failed = Math.max(0, Number(status?.failedPermanentCount ?? 0));

  if (!status?.bound || status.state === 'unbound') {
    return (
      <div className="sync-status-bar">
        <button
          type="button"
          className="sync-pill tone-neutral"
          onClick={controller.openDrawer}
          title={summary.detailLabel}
        >
          <CloudOutlined />
          <span className="sync-pill-text">仅本地</span>
        </button>
        <Button
          size="small"
          type="default"
          icon={<LoginOutlined />}
          onClick={() => void controller.startLogin('login')}
        >
          登录服务器
        </Button>
      </div>
    );
  }

  return (
    <div className="sync-status-bar">
      <Tooltip title={summary.detailLabel}>
        <button
          type="button"
          className={`sync-pill tone-${summary.tone}`}
          onClick={controller.openDrawer}
          aria-label={`同步状态：${summary.shortLabel}`}
        >
          {statusIcon(summary.tone)}
          <span className="sync-pill-text">{summary.shortLabel}</span>
          {unread > 0 ? (
            <Badge
              count={unread}
              size="small"
              color="#d97706"
              title={`${unread} 条未读冲突`}
              className="sync-pill-badge"
            />
          ) : null}
          {failed > 0 && summary.tone !== 'error' ? (
            <Badge
              count={failed}
              size="small"
              color="#dc2626"
              title={`${failed} 条异常待处理`}
              className="sync-pill-badge"
            />
          ) : null}
        </button>
      </Tooltip>
      {status.state === 'auth_expired' ? (
        <Button
          size="small"
          type="primary"
          danger
          onClick={() => void controller.startLogin('login')}
        >
          重新登录
        </Button>
      ) : status.state === 'preflight_pending' ? (
        <Button size="small" type="primary" onClick={() => void controller.openPreflight()}>
          待确认合并
        </Button>
      ) : null}
    </div>
  );
}

function DestructiveConfirmModal({
  open,
  title,
  warningText,
  prepare,
  accountComparison,
  busy,
  okLabel,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  warningText: string;
  prepare: SyncConfirmPrepare | null;
  accountComparison?: React.ReactNode;
  busy: boolean;
  okLabel: string;
  onConfirm: (confirmText: string) => Promise<void>;
  onCancel: () => void | Promise<void>;
}) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [inputText, setInputText] = useState('');

  useEffect(() => {
    if (open) {
      setAcknowledged(false);
      setInputText('');
    }
  }, [open, prepare?.token]);

  const expected = prepare?.confirmText || REBIND_CONFIRM_TEXT;
  const canSubmit = canConfirmDestructiveSync(acknowledged, inputText, expected);
  const counts = prepare?.counts;
  const unsyncedCount = counts
    ? Math.max(Number(counts.dirtyTotal ?? 0), Number(counts.pendingOutbox ?? 0))
    : 0;

  return (
    <Modal
      open={open}
      title={title}
      onCancel={() => {
        if (!busy) void onCancel();
      }}
      maskClosable={false}
      width={520}
      footer={
        <Space>
          <Button disabled={busy} onClick={() => void onCancel()}>
            取消
          </Button>
          <Button
            type="primary"
            danger
            loading={busy}
            disabled={!canSubmit}
            onClick={() => void onConfirm(inputText.trim())}
          >
            {okLabel}
          </Button>
        </Space>
      }
    >
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Alert
          type="error"
          showIcon
          title={warningText.replace('{n}', String(unsyncedCount))}
        />
        {accountComparison}
        {counts ? (
          <div className="sync-inventory-grid">
            <div className="sync-inventory-item">
              <span>本地患者</span>
              <b>{counts.patients}</b>
            </div>
            <div className="sync-inventory-item">
              <span>本地检查表</span>
              <b>{counts.charts}</b>
            </div>
            <div className="sync-inventory-item">
              <span>未同步变更</span>
              <b className={unsyncedCount > 0 ? 'sync-num-danger' : ''}>{unsyncedCount}</b>
            </div>
            <div className="sync-inventory-item">
              <span>未读冲突</span>
              <b>{counts.unreadConflicts}</b>
            </div>
          </div>
        ) : null}
        <Checkbox checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)}>
          我已知晓并同意清空本地数据
        </Checkbox>
        <div>
          <div className="sync-confirm-label">
            请输入确认词 <b>{expected}</b> 以继续：
          </div>
          <Input
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={expected}
            disabled={busy}
            aria-label="确认词输入"
          />
        </div>
      </Space>
    </Modal>
  );
}

function ConflictRow({
  item,
  onNavigate,
  onMarkRead,
}: {
  item: SyncConflictItem;
  onNavigate: (item: SyncConflictItem, target: 'original' | 'copy') => void;
  onMarkRead: (id: string) => void;
}) {
  const isUnread = !item.read_at;
  const hasOriginal = Boolean(item.entity_id);
  const hasCopy = Boolean(item.copy_entity_id);
  return (
    <div className={`sync-conflict-item${isUnread ? ' unread' : ''}`}>
      <div className="sync-conflict-head">
        <Space size={6} wrap>
          {isUnread ? <Badge status="warning" /> : null}
          <Tag color={item.entity_type === 'chart' ? 'orange' : 'blue'}>
            {conflictEntityLabel(item.entity_type)}
          </Tag>
          <Tag>{conflictResolutionLabel(item.resolution)}</Tag>
        </Space>
        <span className="sync-meta-time">{formatShortDateTime(item.created_at)}</span>
      </div>
      <div className="sync-conflict-msg">{item.message || '检测到并发编辑冲突'}</div>
      <Space size={4} wrap className="sync-conflict-actions">
        {hasOriginal && item.entity_type !== 'app_setting' ? (
          <Button type="link" size="small" onClick={() => onNavigate(item, 'original')}>
            {item.entity_type === 'chart' ? '查看原检查表' : '查看患者'}
          </Button>
        ) : null}
        {hasCopy ? (
          <Button type="link" size="small" onClick={() => onNavigate(item, 'copy')}>
            查看冲突副本
          </Button>
        ) : null}
        {isUnread ? (
          <Button type="link" size="small" onClick={() => onMarkRead(item.id)}>
            标记已读
          </Button>
        ) : (
          <span className="sync-read-label">已读</span>
        )}
      </Space>
    </div>
  );
}

/**
 * Global desktop sync drawer & modals mounted at AuthGate level so they
 * remain alive across home / patient view switches.
 */
export function DesktopSyncOverlay({
  controller,
  onOpenChangePassword,
}: {
  controller: DesktopSyncController;
  onOpenChangePassword: () => void;
}) {
  if (!controller.enabled) return null;
  const { status, preflightData, rebindPrepare, preflightResetPrepare } = controller;
  const summary = getSyncStatusSummary(status);
  const unreadConflicts = controller.conflicts.filter((c) => !c.read_at).length;
  const failedItems = status?.failedPermanentItems ?? [];
  const formattedPreflight = preflightData ? formatPreflightSummary(preflightData) : null;

  return (
    <>
      <Drawer
        title="桌面同步"
        placement="right"
        open={controller.drawerOpen}
        onClose={controller.closeDrawer}
        size="default"
        styles={{ wrapper: { width: 'min(460px, 100vw)' } }}
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          {controller.loginWaiting ? (
            <Alert
              type="info"
              showIcon
              icon={<Spin size="small" />}
              title="正在等待浏览器完成授权…"
              action={
                <Button size="small" onClick={() => void controller.cancelLogin()}>
                  取消登录
                </Button>
              }
            />
          ) : null}

          {status?.state === 'preflight_pending' ? (
            <Alert
              type="warning"
              showIcon
              title="双端均有数据，待确认合并方式"
              action={
                <Button
                  size="small"
                  type="primary"
                  onClick={() => void controller.openPreflight()}
                >
                  去确认
                </Button>
              }
            />
          ) : null}

          {status?.pendingRebind ? (
            <Alert
              type="warning"
              showIcon
              title={`待确认换绑：${status.pendingRebind.newAccount.label || '新账号'}`}
              action={
                <Space>
                  <Button
                    size="small"
                    type="primary"
                    onClick={() => void controller.openPendingRebind()}
                  >
                    确认换绑
                  </Button>
                  <Button size="small" onClick={() => void controller.discardRebind()}>
                    放弃
                  </Button>
                </Space>
              }
            />
          ) : null}

          <div className="sync-panel-card">
            <div className="sync-panel-status-row">
              <Space>
                {statusIcon(summary.tone)}
                <strong>{summary.shortLabel}</strong>
              </Space>
              {status?.bound ? (
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  loading={controller.syncingNow || status.syncing}
                  disabled={status.state !== 'active' && status.state !== 'initializing'}
                  onClick={() => void controller.triggerSyncNow()}
                >
                  立即同步
                </Button>
              ) : null}
            </div>

            <div className="sync-kv-list">
              <div className="sync-kv">
                <span>绑定账号</span>
                <span>{status?.bound ? status.serverAccountLabel || '已绑定' : '未绑定（仅本地）'}</span>
              </div>
              <div className="sync-kv">
                <span>服务器地址</span>
                <span className="sync-mono">{status?.serverOrigin || controller.serverUrl}</span>
              </div>
              {status?.deviceId ? (
                <div className="sync-kv">
                  <span>设备 ID</span>
                  <span className="sync-mono" title={status.deviceId}>
                    {status.deviceId.slice(0, 12)}…
                  </span>
                </div>
              ) : null}
              <div className="sync-kv">
                <span>上次同步</span>
                <span>{formatShortDateTime(status?.lastSyncAt)}</span>
              </div>
              {status?.bound ? (
                <>
                  <div className="sync-kv">
                    <span>待推送 / 异常</span>
                    <span>
                      {status.pendingCount} 条待推 · {status.failedPermanentCount} 条异常
                    </span>
                  </div>
                  {status.nextRetryAt ? (
                    <div className="sync-kv">
                      <span>下次重试</span>
                      <span>{formatShortDateTime(status.nextRetryAt)}</span>
                    </div>
                  ) : null}
                  {status.lastError ? (
                    <div className="sync-kv error">
                      <span>最近原因</span>
                      <span>{status.lastError}</span>
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>

            <Space wrap className="sync-panel-actions">
              {!status?.bound || status.state === 'unbound' ? (
                <Button
                  type="primary"
                  icon={<LoginOutlined />}
                  onClick={() => void controller.startLogin('login')}
                >
                  登录服务器
                </Button>
              ) : (
                <>
                  {status.state === 'auth_expired' ? (
                    <Button
                      type="primary"
                      danger
                      icon={<LoginOutlined />}
                      onClick={() => void controller.startLogin('login')}
                    >
                      重新登录
                    </Button>
                  ) : null}
                  <Button
                    icon={<SwapOutlined />}
                    onClick={() => void controller.startLogin('rebind')}
                  >
                    换绑账号
                  </Button>
                  <Popconfirm
                    title="退出服务器同步？"
                    description="退出后仅解除绑定并暂停同步，本地患者和检查表数据将全部保留。"
                    okText="确认退出"
                    cancelText="取消"
                    onConfirm={() => void controller.logoutSync()}
                  >
                    <Button icon={<LogoutOutlined />}>退出登录</Button>
                  </Popconfirm>
                </>
              )}
            </Space>
          </div>

          {failedItems.length > 0 ? (
            <div>
              <Divider orientationMargin={0} titlePlacement="left" style={{ margin: '8px 0' }}>
                <Space>
                  <span>同步异常（{failedItems.length}）</span>
                  <Button
                    type="link"
                    size="small"
                    onClick={() => void controller.retryFailed('all')}
                  >
                    全部重试
                  </Button>
                  <Popconfirm
                    title="丢弃全部异常变更？"
                    description="丢弃后这些未同步变更将不再推送到服务器。"
                    okText="确认丢弃"
                    okButtonProps={{ danger: true }}
                    cancelText="取消"
                    onConfirm={() => void controller.discardFailed('all')}
                  >
                    <Button type="link" size="small" danger>
                      全部丢弃
                    </Button>
                  </Popconfirm>
                </Space>
              </Divider>
              <div className="sync-failed-list">
                {failedItems.map((item) => (
                  <div key={item.id} className="sync-failed-item">
                    <div className="sync-conflict-head">
                      <Space size={6}>
                        <Tag color="red">{conflictEntityLabel(item.entity_type)}</Tag>
                        {item.last_error_code ? <Tag>{item.last_error_code}</Tag> : null}
                      </Space>
                      <span className="sync-meta-time">{formatShortDateTime(item.updated_at)}</span>
                    </div>
                    <div className="sync-conflict-msg">
                      {item.last_error_msg || '同步失败'}
                    </div>
                    <Space size={4}>
                      <Button
                        type="link"
                        size="small"
                        onClick={() => void controller.retryFailed(item.id)}
                      >
                        重试
                      </Button>
                      <Popconfirm
                        title="确定丢弃这条失败变更吗？"
                        okText="丢弃"
                        okButtonProps={{ danger: true }}
                        cancelText="取消"
                        onConfirm={() => void controller.discardFailed(item.id)}
                      >
                        <Button type="link" size="small" danger>
                          丢弃
                        </Button>
                      </Popconfirm>
                    </Space>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div>
            <Divider orientationMargin={0} titlePlacement="left" style={{ margin: '8px 0' }}>
              <Space>
                <span>冲突记录{unreadConflicts > 0 ? `（${unreadConflicts} 未读）` : ''}</span>
                {unreadConflicts > 0 ? (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => void controller.markConflictRead('all')}
                  >
                    全部已读
                  </Button>
                ) : null}
              </Space>
            </Divider>
            {controller.conflictsLoading && controller.conflicts.length === 0 ? (
              <div style={{ textAlign: 'center', padding: 16 }}>
                <Spin size="small" />
              </div>
            ) : controller.conflicts.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无冲突记录" />
            ) : (
              <div className="sync-conflict-list">
                {controller.conflicts.map((item) => (
                  <ConflictRow
                    key={item.id}
                    item={item}
                    onNavigate={(c, target) => void controller.navigateConflict(c, target)}
                    onMarkRead={(id) => void controller.markConflictRead(id)}
                  />
                ))}
              </div>
            )}
          </div>
        </Space>
      </Drawer>

      {/* Local password required modal */}
      <Modal
        open={controller.passwordPromptOpen}
        title="请先设置本地密码"
        onCancel={controller.closePasswordPrompt}
        okText="去设置密码"
        cancelText="取消"
        onOk={() => {
          controller.closePasswordPrompt();
          onOpenChangePassword();
        }}
      >
        <p style={{ margin: 0, color: '#334155', lineHeight: 1.7 }}>
          为保护同步数据，登录服务器前须先设置本地密码。设置完成后即可重新点击「登录服务器」。
        </p>
      </Modal>

      {/* Browser OAuth waiting modal */}
      <Modal
        open={controller.loginWaiting && !controller.drawerOpen}
        title={controller.loginIntent === 'rebind' ? '等待浏览器授权（换绑账号）' : '等待浏览器授权'}
        onCancel={() => void controller.cancelLogin()}
        footer={
          <Button onClick={() => void controller.cancelLogin()}>取消登录</Button>
        }
        width={420}
      >
        <div className="sync-waiting-body">
          <Spin />
          <div>
            <div>已在系统浏览器中打开授权页面，请完成登录并确认授权。</div>
            <div className="sync-meta-time" style={{ marginTop: 4 }}>
              授权期间不影响本地使用，也可随时取消。
            </div>
          </div>
        </div>
      </Modal>

      {/* Preflight comparison modal */}
      <Modal
        open={
          controller.preflightOpen &&
          status?.state === 'preflight_pending' &&
          Boolean(formattedPreflight)
        }
        title="首次绑定数据合并确认"
        onCancel={controller.closePreflight}
        maskClosable={false}
        width={580}
        footer={
          <div className="sync-preflight-footer">
            <Button
              disabled={controller.preflightBusy}
              onClick={() => void controller.resolvePreflightCancel()}
            >
              取消绑定
            </Button>
            <Space wrap>
              <Button
                danger
                disabled={controller.preflightBusy}
                onClick={() => void controller.openPreflightServerOnlyConfirm()}
              >
                仅保留服务器数据
              </Button>
              <Button
                type="primary"
                loading={controller.preflightBusy}
                onClick={() => void controller.resolvePreflightMerge()}
              >
                合并双端数据（推荐）
              </Button>
            </Space>
          </div>
        }
      >
        {formattedPreflight ? (
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            <p style={{ margin: 0, color: '#475569', fontSize: 13 }}>
              检测到本机与服务器均有业务数据，请选择处理方式。关闭此窗口仅暂时收起，状态栏仍保留「待确认合并」入口（重启后仍会提示）。
            </p>
            <table className="sync-preflight-table">
              <thead>
                <tr>
                  <th>类型</th>
                  <th>本地</th>
                  <th>服务器</th>
                  <th>仅本地</th>
                  <th>仅服务器</th>
                  <th>同 ID</th>
                </tr>
              </thead>
              <tbody>
                {formattedPreflight.rows.map((row) => (
                  <tr key={row.key}>
                    <td>{row.label}</td>
                    <td>{row.local}</td>
                    <td>{row.server}</td>
                    <td>{row.localOnly}</td>
                    <td>{row.serverOnly}</td>
                    <td>{row.bothSameId}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {formattedPreflight.hasDuplicateWarning ? (
              <Alert
                type="warning"
                showIcon
                title={`发现 ${formattedPreflight.duplicateCount} 位疑似重复患者${
                  formattedPreflight.duplicateSampleText
                    ? `（病历号：${formattedPreflight.duplicateSampleText}）`
                    : ''
                }`}
                description="同病历号但不同记录 ID 的患者不会自动合并，合并后可能需手动处理。"
              />
            ) : null}
          </Space>
        ) : null}
      </Modal>

      {/* Preflight server-only destructive confirmation */}
      <DestructiveConfirmModal
        open={controller.preflightResetOpen && Boolean(preflightResetPrepare)}
        title="确认仅保留服务器数据"
        warningText="此操作将永久清空本地用户在本机上的全部业务数据（含 {n} 条未同步变更），再从服务器拉取最新数据。"
        prepare={preflightResetPrepare}
        busy={controller.preflightBusy}
        okLabel="清空并同步服务器"
        onConfirm={controller.confirmPreflightServerOnly}
        onCancel={controller.closePreflightServerOnlyConfirm}
      />

      {/* Rebind strong confirmation */}
      <DestructiveConfirmModal
        open={controller.rebindOpen && Boolean(rebindPrepare)}
        title="确认换绑服务器账号"
        warningText="换绑将永久清空本地用户在本机上的全部业务数据（含 {n} 条未同步变更），不影响旧账号在服务器上的数据。"
        prepare={rebindPrepare}
        busy={controller.rebindBusy}
        okLabel="清空并换绑"
        accountComparison={
          rebindPrepare ? (
            <div className="sync-rebind-accounts">
              <div className="sync-rebind-box">
                <span className="sync-rebind-label">原绑定账号</span>
                <b>{rebindPrepare.currentAccount.label || '未知账号'}</b>
                <span className="sync-mono">{rebindPrepare.currentAccount.serverOrigin || '—'}</span>
              </div>
              <SwapOutlined className="sync-rebind-arrow" />
              <div className="sync-rebind-box target">
                <span className="sync-rebind-label">新账号</span>
                <b>{rebindPrepare.newAccount.label || rebindPrepare.newAccount.email || '新账号'}</b>
                <span className="sync-mono">{rebindPrepare.newAccount.serverOrigin || '—'}</span>
              </div>
            </div>
          ) : null
        }
        onConfirm={controller.confirmRebind}
        onCancel={controller.discardRebind}
      />
    </>
  );
}

/**
 * Sync binding summary row inside Settings -> 账号与安全 (desktop only).
 */
export function DesktopAccountSyncRow({
  controller,
}: {
  controller: DesktopSyncController;
}) {
  if (!controller.enabled) return null;
  const { status } = controller;
  const summary = getSyncStatusSummary(status);

  return (
    <div className="settings-sync-row">
      <div className="settings-pref-text">
        <div className="settings-pref-title">服务器同步</div>
        <div className="settings-pref-desc">
          {!status?.bound || status.state === 'unbound'
            ? '未绑定（仅本地）'
            : status.state === 'auth_expired'
              ? `需重新登录：${status.serverAccountLabel || '已绑定账号'}`
              : `已绑定：${status.serverAccountLabel || '已绑定账号'}（${summary.shortLabel}）`}
        </div>
      </div>
      <Space wrap>
        {!status?.bound || status.state === 'unbound' ? (
          <Button type="primary" onClick={() => void controller.startLogin('login')}>
            登录服务器
          </Button>
        ) : status.state === 'auth_expired' ? (
          <Button type="primary" danger onClick={() => void controller.startLogin('login')}>
            重新登录
          </Button>
        ) : null}
        <Button onClick={controller.openDrawer}>同步详情</Button>
      </Space>
    </div>
  );
}

/**
 * Developer settings panel for configuring sync server URL (desktop only).
 */
export function DesktopDeveloperSettings({
  controller,
}: {
  controller: DesktopSyncController;
}) {
  const [urlInput, setUrlInput] = useState(controller.serverUrl);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setUrlInput(controller.serverUrl);
  }, [controller.serverUrl]);

  if (!controller.enabled) return null;
  const { status } = controller;
  const summary = getSyncStatusSummary(status);
  const isBound = Boolean(status?.bound && status.state !== 'unbound');
  const lockedDifferent = isBound && Boolean(status?.serverOrigin);

  const handleSave = async () => {
    setSaving(true);
    try {
      await controller.saveServerUrl(urlInput);
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefault = async () => {
    setUrlInput(DEFAULT_SYNC_SERVER_URL);
    setSaving(true);
    try {
      await controller.saveServerUrl(DEFAULT_SYNC_SERVER_URL);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <div className="settings-card">
        <div className="settings-card-title">同步服务器地址</div>
        <p className="settings-about-text" style={{ marginBottom: 12 }}>
          默认服务器为 <span className="sync-mono">{DEFAULT_SYNC_SERVER_URL}</span>。可改为自部署或内网地址（公网须使用 HTTPS，内网/回环允许 HTTP）。
        </p>
        <div className="sync-dev-url-row">
          <Input
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder={DEFAULT_SYNC_SERVER_URL}
            aria-label="服务器地址"
          />
          <Space>
            <Button type="primary" loading={saving} onClick={() => void handleSave()}>
              保存
            </Button>
            <Button disabled={saving} onClick={() => void handleResetDefault()}>
              恢复默认
            </Button>
          </Space>
        </div>
        {lockedDifferent ? (
          <p className="sync-dev-hint">
            <DisconnectOutlined /> 当前账号已绑定服务器（{status?.serverOrigin}），如需切换为其他地址请先解绑。
          </p>
        ) : null}
      </div>

      <div className="settings-card">
        <div className="settings-card-title">当前绑定状态</div>
        <div className="sync-kv-list" style={{ marginTop: 8 }}>
          <div className="sync-kv">
            <span>状态</span>
            <span>{summary.shortLabel}</span>
          </div>
          <div className="sync-kv">
            <span>绑定账号</span>
            <span>{isBound ? status?.serverAccountLabel || '已绑定' : '未绑定'}</span>
          </div>
          <div className="sync-kv">
            <span>服务器地址</span>
            <span className="sync-mono">{status?.serverOrigin || controller.serverUrl}</span>
          </div>
        </div>
        <Space wrap style={{ marginTop: 12 }}>
          {!isBound ? (
            <Button
              type="primary"
              icon={<LoginOutlined />}
              onClick={() => void controller.startLogin('login')}
            >
              登录服务器
            </Button>
          ) : (
            <Popconfirm
              title="退出服务器同步？"
              description="退出后仅解除绑定并暂停同步，本地数据将全部保留。"
              okText="确认退出"
              cancelText="取消"
              onConfirm={() => void controller.logoutSync()}
            >
              <Button icon={<LogoutOutlined />}>解绑 / 退出登录</Button>
            </Popconfirm>
          )}
          <Button onClick={controller.openDrawer}>打开同步面板</Button>
        </Space>
      </div>
    </Space>
  );
}
