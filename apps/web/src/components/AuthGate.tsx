import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  App as AntdApp,
  Button,
  Card,
  Checkbox,
  Divider,
  Dropdown,
  Form,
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
  fetchAdminSettings,
  fetchAdminUsers,
  fetchAuthConfig,
  fetchCaptcha,
  fetchMe,
  fetchSsoStatus,
  hasAuthToken,
  isDesktopApp,
  login,
  logout,
  register,
  sendRegisterCode,
  ssoBindExisting,
  ssoCreateAccount,
  ssoFinish,
  ssoStart,
  updateAdminSettings,
  type AdminSettings,
  type AuthConfig,
  type AuthUser,
  type SsoBindRequired,
} from '../api';
import {
  SSO_AUTO_FLAG,
  isSsoCallbackPath,
  parseSsoCallback,
  shouldAutoStartSso,
  ssoErrorMessage,
} from './ssoHelpers';
import { AdminAuditTabs } from './AdminAudit';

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

function UserMenu({ user, onLogout }: { user: AuthUser; onLogout: () => void }) {
  const { message, modal } = AntdApp.useApp();
  const [adminOpen, setAdminOpen] = useState(false);

  const openChangePassword = () => {
    let current = '';
    let next = '';
    modal.confirm({
      title: '修改密码',
      content: (
        <Space direction="vertical" style={{ width: '100%' }}>
          <Input.Password
            placeholder="当前密码"
            onChange={(e) => {
              current = e.target.value;
            }}
          />
          <Input.Password
            placeholder="新密码（至少 8 位）"
            onChange={(e) => {
              next = e.target.value;
            }}
          />
        </Space>
      ),
      onOk: async () => {
        await changePassword(current, next);
        message.success('密码已修改，其他设备已退出登录');
      },
    });
  };

  return (
    <>
      <Dropdown
        menu={{
          items: [
            { key: 'change', label: '修改密码', onClick: openChangePassword },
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
            { key: 'logout', label: '退出登录', icon: <LogoutOutlined />, onClick: onLogout },
          ],
        }}
      >
        <Button icon={<UserOutlined />}>{user.username}</Button>
      </Dropdown>
      {user.is_admin ? <AdminPanel open={adminOpen} onClose={() => setAdminOpen(false)} /> : null}
    </>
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
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [submitting, setSubmitting] = useState(false);
  const [pendingNotice, setPendingNotice] = useState(false);
  const [ssoEnabled, setSsoEnabled] = useState(false);
  const [ssoStarting, setSsoStarting] = useState(false);

  // Desktop never shows SSO; on web the backend status decides.
  useEffect(() => {
    if (isDesktopApp) return;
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
  const [captcha, setCaptcha] = useState<{ captcha_id: string; image_base64: string } | null>(
    null
  );
  const [codeCooldown, setCodeCooldown] = useState(0);
  const [form] = Form.useForm();

  const refreshCaptcha = useCallback(async () => {
    try {
      setCaptcha(await fetchCaptcha());
    } catch {
      setCaptcha(null);
    }
  }, []);

  const sendCode = async () => {
    const email = form.getFieldValue('email') as string | undefined;
    if (!email) {
      message.warning('请先填写邮箱');
      return;
    }
    try {
      const result = await sendRegisterCode(email);
      message.success('验证码已发送到邮箱');
      setCodeCooldown(result.cooldown || 120);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '发送验证码失败');
    }
  };

  useEffect(() => {
    if (codeCooldown <= 0) return;
    const timer = setTimeout(() => setCodeCooldown((v) => v - 1), 1000);
    return () => clearTimeout(timer);
  }, [codeCooldown]);

  const submit = async (values: {
    username: string;
    email?: string;
    password: string;
    code?: string;
    captcha_code?: string;
  }) => {
    setSubmitting(true);
    try {
      if (mode === 'login') {
        const { user } = await login(
          values.username,
          values.password,
          captcha && values.captcha_code
            ? { captcha_id: captcha.captcha_id, captcha_code: values.captcha_code }
            : undefined
        );
        onAuthed(user);
      } else {
        const result = await register(
          values.username,
          values.email || '',
          values.password,
          values.code || ''
        );
        if (result.pending) {
          setPendingNotice(true);
          setMode('login');
        } else {
          onAuthed(result.user);
        }
      }
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'CAPTCHA_REQUIRED' || code === 'CAPTCHA_INVALID') {
        void refreshCaptcha();
        if (code === 'CAPTCHA_REQUIRED') message.warning('请输入图形验证码');
        else message.error(err instanceof Error ? err.message : '验证码不正确');
      } else {
        message.error(err instanceof Error ? err.message : '操作失败');
      }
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
        {notice ? <p className="auth-notice">{notice}</p> : null}
        {pendingNotice ? (
          <p className="auth-notice">注册已提交，待管理员审批，通过后即可登录。</p>
        ) : null}
        <Tabs
          activeKey={mode}
          onChange={(k) => setMode(k as 'login' | 'register')}
          centered
          items={[
            { key: 'login', label: '登录' },
            ...(config.allowRegister ? [{ key: 'register', label: '注册' }] : []),
          ]}
        />
        <Form form={form} layout="vertical" onFinish={(v) => void submit(v)}>
          <Form.Item
            name="username"
            label="用户名"
            rules={[{ required: true, message: '请输入用户名' }]}
          >
            <Input size="large" autoComplete="username" />
          </Form.Item>
          {mode === 'register' ? (
            <>
              <Form.Item
                name="email"
                label="邮箱"
                rules={[
                  { required: true, message: '请输入邮箱' },
                  { type: 'email', message: '邮箱格式不正确' },
                ]}
              >
                <Input size="large" autoComplete="email" />
              </Form.Item>
              <Form.Item
                name="code"
                label="邮箱验证码"
                rules={[{ required: true, message: '请输入邮箱验证码' }]}
              >
                <Space.Compact style={{ width: '100%' }}>
                  <Input size="large" autoComplete="one-time-code" />
                  <Button
                    size="large"
                    disabled={codeCooldown > 0 || config.emailCodeAvailable === false}
                    onClick={() => void sendCode()}
                  >
                    {codeCooldown > 0 ? `${codeCooldown}s 后重发` : '发送验证码'}
                  </Button>
                </Space.Compact>
              </Form.Item>
              {config.emailCodeAvailable === false ? (
                <p className="auth-notice">服务器未配置邮件发送，暂时无法自助注册，请联系管理员。</p>
              ) : null}
            </>
          ) : null}
          <Form.Item
            name="password"
            label="密码"
            rules={[
              { required: true, message: '请输入密码' },
              ...(mode === 'register'
                ? [{ min: 8, message: '密码至少 8 位，需含字母、数字和特殊字符' }]
                : []),
            ]}
          >
            <Input.Password
              size="large"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            />
          </Form.Item>
          {mode === 'login' && captcha ? (
            <Form.Item
              name="captcha_code"
              label="图形验证码"
              rules={[{ required: true, message: '请输入图形验证码' }]}
            >
              <Space.Compact style={{ width: '100%' }}>
                <Input size="large" autoComplete="off" />
                <img
                  src={`data:image/png;base64,${captcha.image_base64}`}
                  alt="验证码"
                  style={{ height: 40, cursor: 'pointer' }}
                  onClick={() => void refreshCaptcha()}
                />
              </Space.Compact>
            </Form.Item>
          ) : null}
          {mode === 'register' ? (
            <Form.Item
              name="agree"
              valuePropName="checked"
              rules={[
                {
                  validator: (_, value) =>
                    value
                      ? Promise.resolve()
                      : Promise.reject(new Error('请先阅读并同意用户协议与隐私政策')),
                },
              ]}
            >
              <Checkbox className="auth-consent">{CONSENT_TEXT}</Checkbox>
            </Form.Item>
          ) : null}
          <Button type="primary" htmlType="submit" size="large" block loading={submitting}>
            {mode === 'login' ? '登录' : '注册'}
          </Button>
        </Form>
        {!isDesktopApp && ssoEnabled ? (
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
  const [captcha, setCaptcha] = useState<{ captcha_id: string; image_base64: string } | null>(
    null
  );
  const [form] = Form.useForm();

  const refreshCaptcha = useCallback(async () => {
    try {
      setCaptcha(await fetchCaptcha());
    } catch {
      setCaptcha(null);
    }
  }, []);

  const finishWithToken = async () => {
    const me = await fetchMe();
    if (me.user) onAuthed(me.user);
    else message.error('登录状态获取失败，请改用本地账号登录。');
  };

  const handleError = (err: unknown) => {
    const code = (err as { code?: string })?.code;
    if (code === 'CAPTCHA_REQUIRED' || code === 'CAPTCHA_INVALID') {
      void refreshCaptcha();
      message.warning(code === 'CAPTCHA_REQUIRED' ? '请输入图形验证码' : '图形验证码不正确');
      return;
    }
    if (code === 'SSO_EMAIL_CONFLICT' || code === 'EMAIL_TAKEN') {
      setTab('bind');
    }
    message.error(ssoErrorMessage(code, err instanceof Error ? err.message : undefined));
  };

  const submitBind = async (values: {
    username: string;
    password: string;
    captcha_code?: string;
  }) => {
    setSubmitting(true);
    try {
      const result = await ssoBindExisting(
        data.bind_ticket,
        values.username,
        values.password,
        captcha && values.captcha_code
          ? { captcha_id: captcha.captcha_id, captcha_code: values.captcha_code }
          : undefined
      );
      if (result.status === 'pending') onPending();
      else await finishWithToken();
    } catch (err) {
      handleError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const submitCreate = async () => {
    setSubmitting(true);
    try {
      const result = await ssoCreateAccount(data.bind_ticket);
      if (result.status === 'pending') onPending();
      else await finishWithToken();
    } catch (err) {
      handleError(err);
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
          <Form
            form={form}
            layout="vertical"
            initialValues={{ username: data.identity.email }}
            onFinish={(v) => void submitBind(v)}
          >
            <Form.Item
              name="username"
              label="本地账号（用户名或邮箱）"
              rules={[{ required: true, message: '请输入本地账号' }]}
            >
              <Input size="large" autoComplete="username" />
            </Form.Item>
            <Form.Item
              name="password"
              label="本地密码"
              rules={[{ required: true, message: '请输入本地密码' }]}
            >
              <Input.Password size="large" autoComplete="current-password" />
            </Form.Item>
            {captcha ? (
              <Form.Item
                name="captcha_code"
                label="图形验证码"
                rules={[{ required: true, message: '请输入图形验证码' }]}
              >
                <Space.Compact style={{ width: '100%' }}>
                  <Input size="large" autoComplete="off" />
                  <img
                    src={`data:image/png;base64,${captcha.image_base64}`}
                    alt="验证码"
                    style={{ height: 40, cursor: 'pointer' }}
                    onClick={() => void refreshCaptcha()}
                  />
                </Space.Compact>
              </Form.Item>
            ) : null}
            <Button type="primary" htmlType="submit" size="large" block loading={submitting}>
              绑定并登录
            </Button>
          </Form>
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

export default function AuthGate({
  children,
}: {
  children: (headerExtra: React.ReactNode) => React.ReactNode;
}) {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [ready, setReady] = useState(false);
  const [ssoView, setSsoView] = useState<SsoView>({ kind: 'none' });
  const [authNotice, setAuthNotice] = useState<string | undefined>(undefined);
  const ssoCallbackStarted = useRef(false);
  const ssoAutoStarted = useRef(false);

  const onAuthed = useCallback((authed: AuthUser) => {
    sessionStorage.removeItem(SSO_AUTO_FLAG);
    setSsoView({ kind: 'none' });
    setAuthNotice(undefined);
    setUser(authed);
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
        // Backend unreachable: fall through to the workbench, which shows
        // its own connection error (desktop behaviour unchanged).
        if (!cancelled)
          setConfig({ authMode: 'none', allowRegister: false, requireApproval: false });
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
  if (config.authMode === 'none') return <>{children(null)}</>;
  if (!user)
    return <AuthPage config={config} notice={authNotice} onAuthed={onAuthed} />;
  return (
    <>
      {children(
        <UserMenu
          user={user}
          onLogout={() => {
            void logout().finally(() => setUser(null));
          }}
        />
      )}
    </>
  );
}
