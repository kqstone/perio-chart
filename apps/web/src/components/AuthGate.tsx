import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Card,
  Checkbox,
  Divider,
  Dropdown,
  Input,
  Modal,
  Space,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
} from 'antd';
import { LogoutOutlined, SettingOutlined, UserOutlined } from '@ant-design/icons';
import {
  adminApproveUser,
  adminPatchUser,
  adminRejectUser,
  adminResetPassword,
  changePassword,
  deleteDesktopUser,
  fetchAdminSettings,
  fetchAdminUsers,
  fetchAuthConfig,
  fetchMe,
  fetchSsoStatus,
  hasAuthToken,
  isDesktopApp,
  login,
  logout,
  ssoCreateAccount,
  ssoFinish,
  ssoStart,
  syncGetSetting,
  syncSetSetting,
  updateAdminSettings,
  type AdminSettings,
  type AuthConfig,
  type AuthUser,
  type SsoBindRequired,
  type SyncConflictItem,
  type SyncDataChangedInfo,
} from '../api';
import {
  SSO_AUTO_FLAG,
  isSsoCallbackPath,
  parseSsoCallback,
  shouldAutoStartSso,
  ssoErrorMessage,
} from './ssoHelpers';
import {
  BindExistingAccountForm,
  LoginForm,
  ProfileFields,
  RegisterForm,
  ResetPasswordForm,
  type AccountUser,
} from '@kqstone/account-ui-react';
import { accountClient, getAuthToken, setAuthToken } from '../api/accountClient';
import { AdminAuditTabs } from './AdminAudit';
import DesktopUserGate from './DesktopUserGate';
import SettingsPage from './SettingsPage';
import {
  DesktopAccountSyncRow,
  DesktopDeveloperSettings,
  DesktopSyncOverlay,
  SyncStatusBar,
} from './DesktopSync';
import { useDesktopSync, type DesktopSyncController } from './useDesktopSync';
import { normalizeDisplayPreferences, preferencesEqual } from './desktopSyncHelpers';
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  savePreferences,
  type DisplayPreferences,
} from '../preferences';

export interface DesktopSyncCallbacks {
  onDataChanged?: (info: SyncDataChangedInfo) => void;
  onNavigateConflict?: (
    conflict: SyncConflictItem,
    target: 'original' | 'copy'
  ) => Promise<void> | void;
}

const CONSENT_TEXT = (
  <>
    我已阅读并同意
    <a href="/terms" target="_blank" rel="noreferrer">
      《用户协议》
    </a>
    <a href="/privacy" target="_blank" rel="noreferrer">
      《隐私政策》
    </a>
    ，并确认录入患者数据前已取得患者同意或已脱敏
  </>
);

function LegalLinks() {
  return (
    <p className="auth-legal">
      <a href="/terms" target="_blank" rel="noreferrer">
        用户协议
      </a>
      {' · '}
      <a href="/privacy" target="_blank" rel="noreferrer">
        隐私政策
      </a>
    </p>
  );
}

const STATUS_TAGS: Record<AuthUser['approval_status'], { color: string; label: string }> = {
  pending: { color: 'gold', label: '待审批' },
  approved: { color: 'green', label: '已通过' },
  rejected: { color: 'red', label: '已拒绝' },
};

function AdminPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message, modal } = AntdApp.useApp();
  const [status, setStatus] = useState('pending');
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [settings, setSettings] = useState<AdminSettings | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, cfg] = await Promise.all([fetchAdminUsers(status), fetchAdminSettings()]);
      setUsers(list.items);
      setSettings(cfg);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载用户失败');
    } finally {
      setLoading(false);
    }
  }, [message, status]);

  useEffect(() => {
    if (open) void load();
  }, [load, open]);

  const act = async (fn: () => Promise<unknown>, okText: string) => {
    try {
      await fn();
      message.success(okText);
      await load();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '操作失败');
    }
  };

  const resetPassword = (user: AuthUser) => {
    let password = '';
    modal.confirm({
      title: `重置 ${user.username} 的密码`,
      content: (
        <Input.Password
          placeholder="新密码（至少 8 位）"
          onChange={(e) => {
            password = e.target.value;
          }}
        />
      ),
      onOk: () => act(() => adminResetPassword(user.id, password), '密码已重置'),
    });
  };

  const toggleSetting = async (patch: Partial<AdminSettings>) => {
    try {
      setSettings(await updateAdminSettings(patch));
      message.success('设置已保存');
    } catch (err) {
      message.error(err instanceof Error ? err.message : '保存设置失败');
    }
  };

  return (
    <Modal title="管理" open={open} onCancel={onClose} footer={null} width={960}>
      <Tabs
        items={[
          {
            key: 'users',
            label: '用户管理',
            children: (
              <>
      {settings ? (
        <Space size="large" style={{ marginBottom: 16 }}>
          <span>
            开放注册{' '}
            <Switch
              checked={settings.allowRegister}
              onChange={(v) => void toggleSetting({ allowRegister: v })}
            />
          </span>
          <span>
            新注册需审批{' '}
            <Switch
              checked={settings.requireApproval}
              onChange={(v) => void toggleSetting({ requireApproval: v })}
            />
          </span>
        </Space>
      ) : null}
      <Tabs
        activeKey={status}
        onChange={setStatus}
        items={[
          { key: 'pending', label: '待审批' },
          { key: 'approved', label: '已通过' },
          { key: 'rejected', label: '已拒绝' },
          { key: 'all', label: '全部' },
        ]}
      />
      <Table<AuthUser>
        rowKey="id"
        loading={loading}
        dataSource={users}
        pagination={false}
        columns={[
          { title: '用户名', dataIndex: 'username' },
          { title: '邮箱', dataIndex: 'email' },
          {
            title: '状态',
            render: (_, u) => (
              <Space>
                <Tag color={STATUS_TAGS[u.approval_status].color}>
                  {STATUS_TAGS[u.approval_status].label}
                </Tag>
                {u.is_admin ? <Tag color="teal">管理员</Tag> : null}
                {!u.is_active ? <Tag color="default">已禁用</Tag> : null}
              </Space>
            ),
          },
          {
            title: '操作',
            render: (_, u) => (
              <Space wrap>
                {u.approval_status !== 'approved' ? (
                  <Button
                    size="small"
                    type="primary"
                    onClick={() => void act(() => adminApproveUser(u.id), '已通过审批')}
                  >
                    通过
                  </Button>
                ) : null}
                {u.approval_status === 'pending' ? (
                  <Button
                    size="small"
                    danger
                    onClick={() => void act(() => adminRejectUser(u.id), '已拒绝')}
                  >
                    拒绝
                  </Button>
                ) : null}
                <Button
                  size="small"
                  onClick={() =>
                    void act(
                      () => adminPatchUser(u.id, { is_active: !u.is_active }),
                      u.is_active ? '已禁用' : '已启用'
                    )
                  }
                >
                  {u.is_active ? '禁用' : '启用'}
                </Button>
                <Button size="small" onClick={() => resetPassword(u)}>
                  重置密码
                </Button>
              </Space>
            ),
          },
        ]}
      />
              </>
            ),
          },
          { key: 'audit', label: '审计日志', children: <AdminAuditTabs /> },
        ]}
      />
    </Modal>
  );
}

function UserMenu({
  user,
  preferences,
  onPreferencesChange,
  onLogout,
  onUserChange,
  onRequestChangePassword,
  desktopSync,
}: {
  user: AuthUser;
  preferences: DisplayPreferences;
  onPreferencesChange: (prefs: DisplayPreferences) => void;
  onLogout: () => void;
  onUserChange: (user: AuthUser) => void;
  onRequestChangePassword?: () => void;
  desktopSync?: DesktopSyncController;
}) {
  const { message, modal } = AntdApp.useApp();
  const [adminOpen, setAdminOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const openChangePassword = () => {
    if (onRequestChangePassword) {
      onRequestChangePassword();
      return;
    }
    let current = '';
    let next = '';
    let confirm = '';
    modal.confirm({
      title: isDesktopApp
        ? user.has_password
          ? '修改密码（新密码留空则清空为无密码）'
          : '设置密码（留空保持无密码）'
        : '修改密码',
      content: (
        <Space direction="vertical" style={{ width: '100%' }}>
          {!isDesktopApp || user.has_password ? (
            <Input.Password
              placeholder="当前密码"
              autoComplete="current-password"
              onChange={(e) => {
                current = e.target.value;
              }}
            />
          ) : null}
          <Input.Password
            placeholder={isDesktopApp ? '新密码（至少 8 位，可留空）' : '新密码（至少 8 位）'}
            autoComplete="new-password"
            onChange={(e) => {
              next = e.target.value;
            }}
          />
          <Input.Password
            placeholder="确认新密码"
            autoComplete="new-password"
            onChange={(e) => {
              confirm = e.target.value;
            }}
          />
        </Space>
      ),
      onOk: async () => {
        if (next !== confirm) throw new Error('两次输入的新密码不一致');
        if (isDesktopApp && !next && user.has_password) {
          // Clearing the password: explicit security warning first.
          await new Promise<void>((resolve, reject) => {
            modal.confirm({
              title: '安全警告：清空密码',
              content:
                '清空后任何人都能点击该用户直接登录，该用户的患者数据没有任何保护。确定清空吗？',
              okText: '确定清空',
              cancelText: '取消',
              okButtonProps: { danger: true },
              onOk: () => resolve(),
              onCancel: () => reject(new Error('已取消')),
            });
          });
        }
        await changePassword(current, next);
        message.success(
          isDesktopApp
            ? next
              ? '密码已设置'
              : '密码已清空'
            : '密码已修改，其他设备已退出登录'
        );
        if (isDesktopApp) window.location.reload();
      },
    });
  };

  return (
    <>
      <Dropdown
        menu={{
          items: [
            {
              key: 'settings',
              label: '设置',
              icon: <SettingOutlined />,
              onClick: () => setSettingsOpen(true),
            },
            ...(isDesktopApp
              ? [
                  {
                    key: 'switch',
                    label: '切换用户',
                    onClick: onLogout,
                  },
                  {
                    key: 'delete-user',
                    label: '删除当前用户',
                    danger: true,
                    onClick: () => {
                      let pwd = '';
                      modal.confirm({
                        title: `删除用户「${user.username}」？`,
                        content: (
                          <Space direction="vertical" style={{ width: '100%' }}>
                            <span>
                              该用户的全部患者与检查表将一并删除（软删除），且不能删除最后一个用户。
                              此操作不可恢复，请先导出需要保留的数据。
                            </span>
                            {user.has_password ? (
                              <Input.Password
                                placeholder="输入当前密码确认"
                                autoComplete="current-password"
                                onChange={(e) => {
                                  pwd = e.target.value;
                                }}
                              />
                            ) : null}
                          </Space>
                        ),
                        okText: '确认删除',
                        okButtonProps: { danger: true },
                        onOk: async () => {
                          await deleteDesktopUser(pwd);
                          message.success('用户已删除');
                          onLogout();
                        },
                      });
                    },
                  },
                ]
              : []),
            ...(user.is_admin
              ? [
                  {
                    key: 'admin',
                    label: '用户管理',
                    icon: <SettingOutlined />,
                    onClick: () => setAdminOpen(true),
                  },
                ]
              : []),
            ...(isDesktopApp
              ? []
              : [
                  {
                    key: 'logout',
                    label: '退出登录',
                    icon: <LogoutOutlined />,
                    onClick: onLogout,
                  },
                ]),
          ],
        }}
      >
        <Button icon={<UserOutlined />}>{user.username}</Button>
      </Dropdown>
      {user.is_admin ? <AdminPanel open={adminOpen} onClose={() => setAdminOpen(false)} /> : null}
      {settingsOpen ? (
        <SettingsPage
          username={user.username}
          preferences={preferences}
          onPreferencesChange={onPreferencesChange}
          onClose={() => setSettingsOpen(false)}
          developerContent={
            desktopSync ? <DesktopDeveloperSettings controller={desktopSync} /> : undefined
          }
          accountContent={
            isDesktopApp ? (
              <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                <span style={{ color: '#475569', fontSize: 13 }}>
                  本地用户「{user.username}」
                  {user.has_password ? '已设置密码，登录时需输入密码。' : '未设置密码，点击即可登录。'}
                </span>
                <Button onClick={openChangePassword}>
                  {user.has_password ? '修改密码' : '设置密码'}
                </Button>
                {desktopSync ? (
                  <>
                    <Divider style={{ margin: '4px 0' }} />
                    <DesktopAccountSyncRow controller={desktopSync} />
                  </>
                ) : null}
              </Space>
            ) : (
              <ProfileFields
                client={accountClient}
                token={getAuthToken() || ''}
                user={user as unknown as AccountUser}
                language="zh-CN"
                onSaved={(result) => {
                  if (result.access_token) setAuthToken(result.access_token);
                  onUserChange({
                    ...user,
                    ...result.user,
                    approval_status: result.user.approval_status as AuthUser['approval_status'],
                  });
                }}
                onPasswordChanged={() => message.success('密码已修改，其他设备已退出登录')}
              />
            )
          }
        />
      ) : null}
    </>
  );
}

function ConsentGate({ children }: { children: React.ReactNode }) {
  const [agree, setAgree] = useState(false);
  return (
    <div>
      <Checkbox
        className="auth-consent"
        checked={agree}
        onChange={(e) => setAgree(e.target.checked)}
        style={{ marginBottom: 12 }}
      >
        {CONSENT_TEXT}
      </Checkbox>
      <div className="auth-consent-wrap">
        {agree ? null : <div className="auth-consent-overlay">请先阅读并勾选同意后再注册</div>}
        <div style={{ pointerEvents: agree ? 'auto' : 'none' }} aria-hidden={!agree}>
          {children}
        </div>
      </div>
    </div>
  );
}

function AuthPage({
  config,
  notice,
  onAuthed,
}: {
  config: AuthConfig;
  notice?: string;
  onAuthed: (user: AuthUser) => void;
}) {
  const { message } = AntdApp.useApp();
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [pendingNotice, setPendingNotice] = useState(false);
  const [ssoEnabled, setSsoEnabled] = useState(false);
  const [ssoStarting, setSsoStarting] = useState(false);
  // Captured by the register wrapper so an immediately-approved account
  // can log straight in, as before the account-ui switch.
  const registerPassword = useRef('');

  useEffect(() => {
    let cancelled = false;
    fetchSsoStatus()
      .then((status) => {
        if (!cancelled) setSsoEnabled(status.enabled);
      })
      .catch(() => {
        if (!cancelled) setSsoEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const startSso = async () => {
    setSsoStarting(true);
    try {
      const { url } = await ssoStart();
      window.location.assign(url);
    } catch (err) {
      setSsoStarting(false);
      const code = (err as { code?: string })?.code;
      message.error(ssoErrorMessage(code, err instanceof Error ? err.message : undefined));
    }
  };

  const finishLogin = async (token: string) => {
    setAuthToken(token);
    const me = await fetchMe();
    if (me.user) onAuthed(me.user);
    else message.error('登录状态获取失败，请重试。');
  };

  const registerClient = useMemo(
    () =>
      ({
        ...accountClient,
        register: (payload: Record<string, unknown>) => {
          registerPassword.current = String(payload.password || '');
          return accountClient.register(payload);
        },
        roles: () => accountClient.roles(),
        sendCode: (...args: Parameters<typeof accountClient.sendCode>) =>
          accountClient.sendCode(...args),
      }) as typeof accountClient,
    []
  );

  return (
    <div className="auth-page">
      <Card className="auth-card">
        <h1 className="logo" style={{ justifyContent: 'center' }}>
          <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" />牙周<span>检查</span>工作台
        </h1>
        {notice ? <p className="auth-notice">{notice}</p> : null}
        {pendingNotice ? (
          <p className="auth-notice">注册已提交，待管理员审批，通过后即可登录。</p>
        ) : null}
        <Tabs
          activeKey={mode === 'reset' ? 'login' : mode}
          onChange={(k) => setMode(k as 'login' | 'register')}
          centered
          items={[
            { key: 'login', label: '登录' },
            ...(config.allowRegister ? [{ key: 'register', label: '注册' }] : []),
          ]}
        />
        {mode === 'login' ? (
          <>
            <LoginForm
              client={accountClient}
              language="zh-CN"
              onSuccess={(token) => void finishLogin(token)}
            />
            <Button type="link" block onClick={() => setMode('reset')}>
              忘记密码
            </Button>
          </>
        ) : mode === 'reset' ? (
          <>
            <ResetPasswordForm
              client={accountClient}
              language="zh-CN"
              onSuccess={() => {
                message.success('密码已重置，请登录');
                setMode('login');
              }}
            />
            <Button type="link" block onClick={() => setMode('login')}>
              返回登录
            </Button>
          </>
        ) : (
          <>
            {config.emailCodeRequired !== false && config.emailCodeAvailable === false ? (
              <p className="auth-notice">服务器未配置邮件发送，暂时无法自助注册，请联系管理员。</p>
            ) : null}
            <ConsentGate>
              <RegisterForm
                client={registerClient}
                language="zh-CN"
                emailCodeRequired={config.emailCodeRequired !== false}
                onSuccess={(user) => {
                  if (user.approval_status === 'pending') {
                    setPendingNotice(true);
                    setMode('login');
                  } else {
                    void login(user.username, registerPassword.current)
                      .then(({ user: loggedIn }) => onAuthed(loggedIn))
                      .catch(() => {
                        message.success('注册成功，请登录');
                        setMode('login');
                      });
                  }
                }}
              />
            </ConsentGate>
          </>
        )}
        {ssoEnabled ? (
          <>
            <Divider plain>或</Divider>
            <Button size="large" block loading={ssoStarting} onClick={() => void startSso()}>
              使用 Gingiva 账号登录
            </Button>
          </>
        ) : null}
        <LegalLinks />
      </Card>
    </div>
  );
}

function SsoBindPage({
  data,
  onAuthed,
  onPending,
  onCancel,
}: {
  data: SsoBindRequired;
  onAuthed: (user: AuthUser) => void;
  onPending: () => void;
  onCancel: () => void;
}) {
  const { message } = AntdApp.useApp();
  // Same-email local account: default to binding it (email prefilled).
  const [tab, setTab] = useState<'bind' | 'create'>(
    data.has_email_conflict ? 'bind' : 'create'
  );
  const [submitting, setSubmitting] = useState(false);
  const [agree, setAgree] = useState(false);

  const finishWithToken = async (token: string) => {
    setAuthToken(token);
    const me = await fetchMe();
    if (me.user) onAuthed(me.user);
    else message.error('登录状态获取失败，请改用本地账号登录。');
  };

  const submitCreate = async () => {
    setSubmitting(true);
    try {
      const result = await ssoCreateAccount(data.bind_ticket);
      if (result.status === 'pending') onPending();
      else await finishWithToken(result.access_token);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'SSO_EMAIL_CONFLICT' || code === 'EMAIL_TAKEN') setTab('bind');
      message.error(ssoErrorMessage(code, err instanceof Error ? err.message : undefined));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-page">
      <Card className="auth-card">
        <h1 className="logo" style={{ justifyContent: 'center' }}>
          <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" />牙周<span>检查</span>工作台
        </h1>
        <p className="auth-notice">
          Gingiva 账号 {data.identity.email}
          {data.identity.name ? `（${data.identity.name}）` : ''}
          尚未与本地账号绑定，请选择绑定已有账号或创建新账号。
          {data.has_email_conflict ? '该邮箱已有本地账号，绑定时需输入本地密码。' : ''}
        </p>
        <Tabs
          activeKey={tab}
          onChange={(k) => setTab(k as 'bind' | 'create')}
          centered
          items={[
            { key: 'bind', label: '绑定已有账号' },
            { key: 'create', label: '创建新账号' },
          ]}
        />
        {tab === 'bind' ? (
          <BindExistingAccountForm
            client={accountClient}
            bindTicket={data.bind_ticket}
            bindExisting={(payload) => accountClient.ssoBindExisting(payload)}
            language="zh-CN"
            defaultUsername={data.identity.email}
            usernameLabel="本地账号（用户名或邮箱）"
            submitLabel="绑定并登录"
            onSuccess={(token) => void finishWithToken(token)}
            onConflict={(err) => {
              const code = (err as { code?: string })?.code;
              if (code === 'SSO_EMAIL_CONFLICT' || code === 'EMAIL_TAKEN') setTab('bind');
            }}
          />
        ) : (
          <>
            <p style={{ color: '#475569', fontSize: 13 }}>
              将以 {data.identity.email} 创建本地账号并与 Gingiva
              账号绑定，无需邮箱验证码；若开启注册审批，需管理员通过后才能登录。
            </p>
            <Checkbox
              className="auth-consent"
              checked={agree}
              onChange={(e) => setAgree(e.target.checked)}
              style={{ marginBottom: 12 }}
            >
              {CONSENT_TEXT}
            </Checkbox>
            <Button
              type="primary"
              size="large"
              block
              loading={submitting}
              disabled={!agree}
              onClick={() => void submitCreate()}
            >
              创建新账号并登录
            </Button>
          </>
        )}
        <Button type="link" block onClick={onCancel} style={{ marginTop: 8 }}>
          返回本地账号登录
        </Button>
        <LegalLinks />
      </Card>
    </div>
  );
}

function SsoNoticePage({
  text,
  onBack,
}: {
  text: string;
  onBack: () => void;
}) {
  return (
    <div className="auth-page">
      <Card className="auth-card">
        <h1 className="logo" style={{ justifyContent: 'center' }}>
          <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" />牙周<span>检查</span>工作台
        </h1>
        <p className="auth-notice">{text}</p>
        <Button type="primary" size="large" block onClick={onBack}>
          返回登录
        </Button>
      </Card>
    </div>
  );
}

type SsoView =
  | { kind: 'none' }
  | { kind: 'processing' }
  | { kind: 'bind'; data: SsoBindRequired }
  | { kind: 'pending' }
  | { kind: 'error'; message: string };

function DesktopAuthShell({
  user,
  preferences,
  onPreferencesChange,
  onApplyRemotePreferences,
  onLogout,
  onUserChange,
  children,
}: {
  user: AuthUser;
  preferences: DisplayPreferences;
  onPreferencesChange: (prefs: DisplayPreferences) => void;
  onApplyRemotePreferences: (prefs: DisplayPreferences) => void;
  onLogout: () => void;
  onUserChange: (user: AuthUser) => void;
  children: (
    headerExtra: React.ReactNode,
    preferences: DisplayPreferences,
    registerSyncCallbacks?: (callbacks: DesktopSyncCallbacks | null) => void
  ) => React.ReactNode;
}) {
  const { message, modal } = AntdApp.useApp();
  const [syncCallbacks, setSyncCallbacks] = useState<DesktopSyncCallbacks | null>(null);

  const registerSyncCallbacks = useCallback((callbacks: DesktopSyncCallbacks | null) => {
    setSyncCallbacks(callbacks);
  }, []);

  const refreshRemotePreferences = useCallback(async () => {
    try {
      const row = await syncGetSetting<DisplayPreferences>('display_preferences');
      const normalized = normalizeDisplayPreferences(row?.value);
      if (normalized) onApplyRemotePreferences(normalized);
    } catch {
      // Keep local preferences untouched on read failure.
    }
  }, [onApplyRemotePreferences]);

  const handleDataChanged = useCallback(
    (info: SyncDataChangedInfo) => {
      syncCallbacks?.onDataChanged?.(info);
    },
    [syncCallbacks]
  );

  const handleNavigateConflict = useCallback(
    (conflict: SyncConflictItem, target: 'original' | 'copy') =>
      syncCallbacks?.onNavigateConflict?.(conflict, target),
    [syncCallbacks]
  );

  const syncController = useDesktopSync({
    userId: user.id,
    hasLocalPassword: Boolean(user.has_password),
    onDataChanged: handleDataChanged,
    onNavigateConflict: handleNavigateConflict,
    onPreferencesRefresh: refreshRemotePreferences,
  });

  const openChangePassword = useCallback(() => {
    let current = '';
    let next = '';
    let confirm = '';
    modal.confirm({
      title: user.has_password
        ? '修改密码（新密码留空则清空为无密码）'
        : '设置密码（留空保持无密码）',
      content: (
        <Space direction="vertical" style={{ width: '100%' }}>
          {user.has_password ? (
            <Input.Password
              placeholder="当前密码"
              autoComplete="current-password"
              onChange={(e) => {
                current = e.target.value;
              }}
            />
          ) : null}
          <Input.Password
            placeholder="新密码（至少 8 位，可留空）"
            autoComplete="new-password"
            onChange={(e) => {
              next = e.target.value;
            }}
          />
          <Input.Password
            placeholder="确认新密码"
            autoComplete="new-password"
            onChange={(e) => {
              confirm = e.target.value;
            }}
          />
        </Space>
      ),
      onOk: async () => {
        if (next !== confirm) throw new Error('两次输入的新密码不一致');
        if (!next && user.has_password) {
          await new Promise<void>((resolve, reject) => {
            modal.confirm({
              title: '安全警告：清空密码',
              content:
                '清空后任何人都能点击该用户直接登录，该用户的患者数据没有任何保护。确定清空吗？',
              okText: '确定清空',
              cancelText: '取消',
              okButtonProps: { danger: true },
              onOk: () => resolve(),
              onCancel: () => reject(new Error('已取消')),
            });
          });
        }
        await changePassword(current, next);
        message.success(next ? '密码已设置' : '密码已清空');
        window.location.reload();
      },
    });
  }, [message, modal, user.has_password]);

  return (
    <>
      {children(
        <>
          <SyncStatusBar controller={syncController} />
          <UserMenu
            user={user}
            preferences={preferences}
            onPreferencesChange={onPreferencesChange}
            onUserChange={onUserChange}
            onLogout={onLogout}
            onRequestChangePassword={openChangePassword}
            desktopSync={syncController}
          />
        </>,
        preferences,
        registerSyncCallbacks
      )}
      <DesktopSyncOverlay
        controller={syncController}
        onOpenChangePassword={openChangePassword}
      />
    </>
  );
}

export default function AuthGate({
  children,
}: {
  children: (
    headerExtra: React.ReactNode,
    preferences: DisplayPreferences,
    registerSyncCallbacks?: (callbacks: DesktopSyncCallbacks | null) => void
  ) => React.ReactNode;
}) {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [ready, setReady] = useState(false);
  const [ssoView, setSsoView] = useState<SsoView>({ kind: 'none' });
  const [authNotice, setAuthNotice] = useState<string | undefined>(undefined);
  // Display preferences are per user (web account / desktop local user):
  // loaded from storage for the current user, overrides kept per user id.
  const [prefOverride, setPrefOverride] = useState<{
    userId: string;
    prefs: DisplayPreferences;
  } | null>(null);
  const preferences = useMemo(
    () =>
      user && prefOverride?.userId === user.id
        ? prefOverride.prefs
        : loadPreferences(user?.id),
    [user, prefOverride],
  );

  const updatePreferences = useCallback(
    (prefs: DisplayPreferences) => {
      if (!user) return;
      setPrefOverride({ userId: user.id, prefs });
      savePreferences(user.id, prefs);
      if (isDesktopApp) {
        void syncSetSetting('display_preferences', prefs).catch(() => undefined);
      }
    },
    [user],
  );

  const applyRemotePreferences = useCallback(
    (prefs: DisplayPreferences) => {
      if (!user) return;
      setPrefOverride((prev) => {
        const current = prev?.userId === user.id ? prev.prefs : loadPreferences(user.id);
        if (preferencesEqual(current, prefs)) return prev;
        savePreferences(user.id, prefs);
        return { userId: user.id, prefs };
      });
    },
    [user],
  );
  const ssoCallbackStarted = useRef(false);
  const ssoAutoStarted = useRef(false);

  const onAuthed = useCallback((authed: AuthUser) => {
    sessionStorage.removeItem(SSO_AUTO_FLAG);
    setSsoView({ kind: 'none' });
    setAuthNotice(undefined);
    setUser(authed);
    if (isDesktopApp) {
      setConfig((prev) => (prev ? { ...prev, hasUser: true } : prev));
    }
  }, []);

  // SSO callback: /app/sso/callback?code=..&state=.. (or ?error=..).
  // Params are scrubbed from the URL before any async work; the state is
  // one-shot server-side, so this must run exactly once.
  useEffect(() => {
    if (isDesktopApp || ssoCallbackStarted.current) return;
    if (!isSsoCallbackPath(window.location.pathname)) return;
    ssoCallbackStarted.current = true;
    const { code, state, error } = parseSsoCallback(window.location.search);
    window.history.replaceState(null, '', import.meta.env.BASE_URL);
    if (error) {
      setSsoView({ kind: 'error', message: ssoErrorMessage(error) });
      return;
    }
    if (!code || !state) {
      setSsoView({ kind: 'error', message: ssoErrorMessage('SSO_STATE_INVALID') });
      return;
    }
    setSsoView({ kind: 'processing' });
    (async () => {
      try {
        const result = await ssoFinish(code, state);
        if (result.status === 'bind_required') {
          setSsoView({ kind: 'bind', data: result });
          return;
        }
        const me = await fetchMe();
        if (me.user) onAuthed(me.user);
        else setSsoView({ kind: 'error', message: ssoErrorMessage(undefined) });
      } catch (err) {
        const errCode = (err as { code?: string })?.code;
        if (errCode === 'ACCOUNT_PENDING') setSsoView({ kind: 'pending' });
        else {
          setSsoView({
            kind: 'error',
            message: ssoErrorMessage(
              errCode,
              err instanceof Error ? err.message : undefined
            ),
          });
        }
      }
    })();
  }, [onAuthed]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const cfg = await fetchAuthConfig();
        if (cancelled) return;
        setConfig(cfg);
        if (cfg.authMode === 'local') {
          const me = await fetchMe().catch(() => null);
          if (!cancelled && me?.user) setUser(me.user);
        }
      } catch {
        if (!cancelled) {
          if (isDesktopApp) {
            // Never fall through to the workbench on desktop: stay on the
            // login page (business IPC is gated in the main process too).
            setConfig({
              authMode: 'local',
              allowRegister: false,
              requireApproval: false,
              desktop: true,
            });
            setAuthNotice('无法读取本机账号状态，请重启应用后重试。');
          } else {
            // Backend unreachable: fall through to the workbench, which
            // shows its own connection error.
            setConfig({ authMode: 'none', allowRegister: false, requireApproval: false });
          }
        }
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    const onUnauthorized = () => setUser(null);
    window.addEventListener('perio:unauthorized', onUnauthorized);
    return () => {
      cancelled = true;
      window.removeEventListener('perio:unauthorized', onUnauthorized);
    };
  }, []);

  // Portal entry /app/?sso=auto: no local token -> start SSO once.
  // The sessionStorage flag (plus scrubbing the query) prevents loops
  // when the IdP round-trip lands back here unauthenticated.
  useEffect(() => {
    if (!ready || !config || config.authMode !== 'local' || user) return;
    if (ssoView.kind !== 'none' || ssoAutoStarted.current) return;
    const tried = sessionStorage.getItem(SSO_AUTO_FLAG) === '1';
    if (
      !shouldAutoStartSso({
        isDesktop: isDesktopApp,
        hasToken: hasAuthToken(),
        search: window.location.search,
        alreadyTried: tried,
      })
    ) {
      return;
    }
    ssoAutoStarted.current = true;
    sessionStorage.setItem(SSO_AUTO_FLAG, '1');
    window.history.replaceState(null, '', window.location.pathname);
    (async () => {
      try {
        const status = await fetchSsoStatus();
        if (!status.enabled) return;
        const { url } = await ssoStart();
        window.location.assign(url);
      } catch {
        // Stay on the local login page; the button remains available.
      }
    })();
  }, [ready, config, user, ssoView.kind]);

  if (ssoView.kind === 'processing') {
    return (
      <div className="auth-page">
        <Spin size="large" tip="正在使用 Gingiva 账号登录…" />
      </div>
    );
  }
  if (ssoView.kind === 'bind') {
    return (
      <SsoBindPage
        data={ssoView.data}
        onAuthed={onAuthed}
        onPending={() => setSsoView({ kind: 'pending' })}
        onCancel={() => setSsoView({ kind: 'none' })}
      />
    );
  }
  if (ssoView.kind === 'pending') {
    return (
      <SsoNoticePage
        text="账号已创建并与 Gingiva 账号绑定，待管理员审批，通过后即可使用 Gingiva 账号登录。"
        onBack={() => setSsoView({ kind: 'none' })}
      />
    );
  }
  if (ssoView.kind === 'error') {
    return (
      <SsoNoticePage
        text={ssoView.message}
        onBack={() => {
          setAuthNotice(ssoView.message);
          setSsoView({ kind: 'none' });
        }}
      />
    );
  }
  if (!ready || !config) {
    return (
      <div className="auth-page">
        <Spin size="large" />
      </div>
    );
  }
  if (config.authMode === 'none') return <>{children(null, DEFAULT_PREFERENCES)}</>;
  if (!user) {
    if (isDesktopApp) {
      return <DesktopUserGate config={config} notice={authNotice} onAuthed={onAuthed} />;
    }
    return <AuthPage config={config} notice={authNotice} onAuthed={onAuthed} />;
  }
  if (isDesktopApp) {
    return (
      <DesktopAuthShell
        user={user}
        preferences={preferences}
        onPreferencesChange={updatePreferences}
        onApplyRemotePreferences={applyRemotePreferences}
        onUserChange={setUser}
        onLogout={() => {
          void logout().finally(() => setUser(null));
        }}
      >
        {children}
      </DesktopAuthShell>
    );
  }
  return (
    <>
      {children(
        <UserMenu
          user={user}
          preferences={preferences}
          onPreferencesChange={updatePreferences}
          onUserChange={setUser}
          onLogout={() => {
            void logout().finally(() => setUser(null));
          }}
        />,
        preferences,
      )}
    </>
  );
}
