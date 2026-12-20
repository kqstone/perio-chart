import React, { useCallback, useEffect, useState } from 'react';
import { App as AntdApp, Button, Form, Input, Modal, Spin } from 'antd';
import {
  LockOutlined,
  PlusOutlined,
  UnlockOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  createDesktopUser,
  fetchDesktopUsers,
  loginDesktopUser,
  type AuthConfig,
  type AuthUser,
  type DesktopLocalUser,
} from '../api';

// Desktop startup: pick a local user (click; password prompt only when
// the user set one) or create a new one. No users yet -> creation form
// directly. Empty password is allowed but always behind an explicit
// security warning confirmation.

const AVATAR_GRADIENTS = [
  'linear-gradient(135deg,#14B8A6,#0D8280)',
  'linear-gradient(135deg,#0EA5E9,#0369A1)',
  'linear-gradient(135deg,#8B5CF6,#6D28D9)',
  'linear-gradient(135deg,#F59E0B,#D97706)',
  'linear-gradient(135deg,#EC4899,#BE185D)',
  'linear-gradient(135deg,#22C55E,#15803D)',
];

function avatarGradient(username: string): string {
  let hash = 0;
  for (const ch of username) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length];
}

function initial(username: string): string {
  return [...username.trim()][0]?.toUpperCase() ?? '?';
}

function lastLoginText(iso: string | null): string {
  if (!iso) return '尚未登录';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `上次登录 ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface CreateValues {
  username: string;
  password?: string;
  confirm?: string;
}

function CreateUserForm({
  firstUser,
  onAuthed,
  onCancel,
}: {
  firstUser: boolean;
  onAuthed: (user: AuthUser) => void;
  onCancel?: () => void;
}) {
  const { message, modal } = AntdApp.useApp();
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm<CreateValues>();

  const doCreate = async (values: CreateValues) => {
    setSubmitting(true);
    try {
      const { user } = await createDesktopUser(
        values.username.trim(),
        values.password || ''
      );
      message.success(`欢迎，${user.username}`);
      onAuthed(user);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '创建用户失败');
    } finally {
      setSubmitting(false);
    }
  };

  const submit = (values: CreateValues) => {
    if (!values.password) {
      // Empty password: warn, but do not block once confirmed.
      modal.confirm({
        title: '安全警告：未设置密码',
        icon: <WarningOutlined style={{ color: '#D97706' }} />,
        content:
          '空密码用户任何人都能点击直接登录，该用户的患者数据没有任何保护。' +
          '如果这台电脑有多人共用，建议设置密码。确定仍要创建无密码用户吗？',
        okText: '仍要创建',
        cancelText: '返回设置密码',
        okButtonProps: { danger: true },
        onOk: () => doCreate(values),
      });
      return;
    }
    void doCreate(values);
  };

  return (
    <Form form={form} layout="vertical" onFinish={submit} className="desktop-create-form">
      {firstUser ? (
        <p className="desktop-auth-subtitle">
          首次使用，请创建本机用户。已有患者数据将归入该用户，之后每个用户的数据互相隔离。
        </p>
      ) : null}
      <Form.Item
        name="username"
        label="用户名"
        rules={[
          { required: true, message: '请输入用户名' },
          { max: 64, message: '用户名不能超过 64 个字符' },
        ]}
      >
        <Input size="large" autoComplete="username" placeholder="如：张医生" autoFocus />
      </Form.Item>
      <Form.Item
        name="password"
        label="密码（可留空）"
        rules={[
          {
            validator: (_, value) =>
              !value || value.length >= 8
                ? Promise.resolve()
                : Promise.reject(new Error('密码至少 8 位，或留空表示无密码')),
          },
        ]}
      >
        <Input.Password
          size="large"
          autoComplete="new-password"
          placeholder="留空则点击用户直接登录"
        />
      </Form.Item>
      <Form.Item
        name="confirm"
        label="确认密码"
        dependencies={['password']}
        rules={[
          ({ getFieldValue }) => ({
            validator: (_, value) =>
              (getFieldValue('password') || '') === (value || '')
                ? Promise.resolve()
                : Promise.reject(new Error('两次输入的密码不一致')),
          }),
        ]}
      >
        <Input.Password size="large" autoComplete="new-password" placeholder="再次输入密码" />
      </Form.Item>
      <div className="desktop-create-actions">
        {onCancel ? (
          <Button size="large" onClick={onCancel}>
            取消
          </Button>
        ) : null}
        <Button type="primary" htmlType="submit" size="large" loading={submitting} block={!onCancel}>
          创建并进入
        </Button>
      </div>
    </Form>
  );
}

export default function DesktopUserGate({
  config,
  notice,
  onAuthed,
}: {
  config: AuthConfig;
  notice?: string;
  onAuthed: (user: AuthUser) => void;
}) {
  const { message } = AntdApp.useApp();
  const [users, setUsers] = useState<DesktopLocalUser[] | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [passwordUser, setPasswordUser] = useState<DesktopLocalUser | null>(null);
  const [password, setPassword] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    try {
      setUsers(await fetchDesktopUsers());
    } catch {
      setUsers([]);
      message.error('无法读取本机用户列表，请重启应用后重试。');
    }
  }, [message]);

  useEffect(() => {
    void load();
  }, [load]);

  const login = async (user: DesktopLocalUser, pwd: string) => {
    setBusyId(user.id);
    setSubmitting(true);
    try {
      const { user: authed } = await loginDesktopUser(user.id, pwd);
      setPasswordUser(null);
      setPassword('');
      onAuthed(authed);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '登录失败');
    } finally {
      setBusyId(null);
      setSubmitting(false);
    }
  };

  const pickUser = (user: DesktopLocalUser) => {
    if (user.hasPassword) {
      setPassword('');
      setPasswordUser(user);
    } else {
      void login(user, '');
    }
  };

  return (
    <div className="desktop-auth-page">
      <div className="desktop-auth-panel">
        <div className="desktop-auth-brand">
          <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" />
          <div>
            <h1>
              牙周<span>检查</span>工作台
            </h1>
            <p>PerioChart 桌面版 · 本地多用户</p>
          </div>
        </div>
        {notice ? <p className="auth-notice">{notice}</p> : null}
        {users === null ? (
          <div className="desktop-auth-loading">
            <Spin size="large" />
          </div>
        ) : users.length === 0 ? (
          <CreateUserForm firstUser onAuthed={onAuthed} />
        ) : (
          <>
            <p className="desktop-auth-subtitle">选择用户登录，每个用户的数据互相隔离。</p>
            <div className="desktop-user-grid">
              {users.map((user) => (
                <button
                  key={user.id}
                  type="button"
                  className="desktop-user-card"
                  disabled={busyId !== null}
                  onClick={() => pickUser(user)}
                >
                  <span
                    className="desktop-user-avatar"
                    style={{ background: avatarGradient(user.username) }}
                  >
                    {initial(user.username)}
                  </span>
                  <span className="desktop-user-name">{user.username}</span>
                  <span className={user.hasPassword ? 'desktop-user-lock' : 'desktop-user-open'}>
                    {user.hasPassword ? <LockOutlined /> : <UnlockOutlined />}
                    {user.hasPassword ? '需密码' : '无密码 · 点击登录'}
                  </span>
                  <span className="desktop-user-meta">{lastLoginText(user.lastLoginAt)}</span>
                </button>
              ))}
              <button
                type="button"
                className="desktop-user-card desktop-user-create"
                onClick={() => setCreateOpen(true)}
              >
                <span className="desktop-user-avatar desktop-user-avatar-create">
                  <PlusOutlined />
                </span>
                <span className="desktop-user-name">创建用户</span>
                <span className="desktop-user-meta">新用户数据独立</span>
              </button>
            </div>
            <p className="desktop-auth-footnote">
              忘记密码：本地单机没有找回功能。受控重置：关闭应用后凭文件系统权限打开数据库
              {config.dbPath ? (
                <>
                  {' '}
                  <code>{config.dbPath}</code>
                </>
              ) : null}
              ，将该用户 <code>local_user</code> 记录的 password_salt / password_hash
              置空即可改为无密码登录；患者数据不受影响。
            </p>
          </>
        )}
      </div>

      <Modal
        title="创建用户"
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        footer={null}
        destroyOnClose
      >
        <CreateUserForm
          firstUser={false}
          onCancel={() => setCreateOpen(false)}
          onAuthed={(user) => {
            setCreateOpen(false);
            onAuthed(user);
          }}
        />
      </Modal>

      <Modal
        title={passwordUser ? `登录 ${passwordUser.username}` : '登录'}
        open={passwordUser !== null}
        onCancel={() => setPasswordUser(null)}
        footer={null}
        destroyOnClose
        width={380}
      >
        {passwordUser ? (
          <div className="desktop-password-login">
            <span
              className="desktop-user-avatar desktop-user-avatar-lg"
              style={{ background: avatarGradient(passwordUser.username) }}
            >
              {initial(passwordUser.username)}
            </span>
            <Input.Password
              size="large"
              autoFocus
              autoComplete="current-password"
              placeholder="请输入密码"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onPressEnter={() => void login(passwordUser, password)}
            />
            <Button
              type="primary"
              size="large"
              block
              loading={submitting}
              onClick={() => void login(passwordUser, password)}
            >
              登录
            </Button>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
