import React, { useCallback, useEffect, useState } from 'react';
import { App as AntdApp, Button, Checkbox, Input, Select, Space, Table, Tabs, Tag } from 'antd';
import {
  fetchAccountAuditLogs,
  fetchAdminAudit,
  purgeAdminAudit,
  type AccountAuditItem,
  type AdminAuditEventItem,
} from '../api';

const ACTION_OPTIONS = [
  'patient.create',
  'patient.update',
  'patient.delete',
  'chart.create',
  'chart.update',
  'chart.delete',
  'chart.force_overwrite',
  'lock.takeover',
  'export.qr',
  'print',
  'audit.purge',
].map((a) => ({ value: a, label: a }));

const RISK_ACTIONS = new Set([
  'lock.takeover',
  'chart.force_overwrite',
  'chart.delete',
  'patient.delete',
]);

function BusinessAuditTab() {
  const { message, modal } = AntdApp.useApp();
  const [items, setItems] = useState<AdminAuditEventItem[]>([]);
  const [cursor, setCursor] = useState<{ cursor_at: string; cursor_id: string } | null>(null);
  const [actor, setActor] = useState('');
  const [action, setAction] = useState<string | undefined>(undefined);
  const [riskOnly, setRiskOnly] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (reset: boolean, cur?: { cursor_at: string; cursor_id: string } | null) => {
      setLoading(true);
      try {
        const page = await fetchAdminAudit({
          actor: actor.trim() || undefined,
          action,
          riskOnly,
          cursorAt: reset ? undefined : cur?.cursor_at,
          cursorId: reset ? undefined : cur?.cursor_id,
          limit: 50,
        });
        setItems((prev) => (reset ? page.items : [...prev, ...page.items]));
        setCursor(page.next_cursor);
      } catch (err) {
        message.error(err instanceof Error ? err.message : '加载审计日志失败');
      } finally {
        setLoading(false);
      }
    },
    [actor, action, riskOnly, message]
  );

  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const purge = () => {
    modal.confirm({
      title: '执行审计保留期清理？',
      content:
        '删除超过保留期的审计事件（普通 3 年、接管/覆盖/删除 5 年）与非关键节点快照（1 年）。清理本身会记一条 audit.purge。此操作不可恢复。',
      okText: '清理',
      okButtonProps: { danger: true },
      onOk: async () => {
        const res = await purgeAdminAudit();
        message.success(`已清理事件 ${res.purged_events} 条、快照 ${res.purged_snapshots} 份`);
        await load(true);
      },
    });
  };

  return (
    <div>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input
          placeholder="操作者"
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          style={{ width: 140 }}
          allowClear
        />
        <Select
          placeholder="动作"
          value={action}
          onChange={setAction}
          options={ACTION_OPTIONS}
          style={{ width: 200 }}
          allowClear
        />
        <Checkbox checked={riskOnly} onChange={(e) => setRiskOnly(e.target.checked)}>
          仅看接管/覆盖/删除
        </Checkbox>
        <Button type="primary" onClick={() => void load(true)}>
          查询
        </Button>
        <Button danger onClick={purge}>
          保留期清理
        </Button>
      </Space>
      <Table<AdminAuditEventItem>
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={items}
        pagination={false}
        scroll={{ y: 420 }}
        expandable={{
          expandedRowRender: (e) => (
            <div style={{ fontSize: 12 }}>
              {e.changes.length
                ? e.changes.map((c, i) => (
                    <div key={i}>
                      {c.label}：{String(c.old ?? '空')} → {String(c.new ?? '空')}
                    </div>
                  ))
                : '无字段变化'}
              <div style={{ color: '#64748b', marginTop: 4 }}>
                IP {e.ip ?? '-'} · {e.user_agent ?? '-'}
              </div>
            </div>
          ),
        }}
        columns={[
          {
            title: '时间',
            dataIndex: 'occurred_at',
            width: 150,
            render: (v: string) => new Date(v).toLocaleString('zh-CN', { hour12: false }),
          },
          { title: '操作者', dataIndex: 'actor_name', width: 110 },
          {
            title: '动作',
            dataIndex: 'action',
            width: 170,
            render: (v: string) =>
              RISK_ACTIONS.has(v) ? <Tag color="red">{v}</Tag> : <Tag>{v}</Tag>,
          },
          { title: '摘要', dataIndex: 'summary' },
        ]}
      />
      {cursor ? (
        <Button style={{ marginTop: 12 }} loading={loading} onClick={() => void load(false, cursor)}>
          加载更多
        </Button>
      ) : null}
    </div>
  );
}

function AccountAuditTab() {
  const { message } = AntdApp.useApp();
  const [items, setItems] = useState<AccountAuditItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (p: number) => {
      setLoading(true);
      try {
        const res = await fetchAccountAuditLogs(p);
        setItems(res.items);
        setTotal(res.total);
        setPage(res.page);
      } catch (err) {
        message.error(err instanceof Error ? err.message : '加载账号审计失败');
      } finally {
        setLoading(false);
      }
    },
    [message]
  );

  useEffect(() => {
    void load(1);
  }, [load]);

  return (
    <Table<AccountAuditItem>
      rowKey="id"
      size="small"
      loading={loading}
      dataSource={items}
      scroll={{ y: 460 }}
      pagination={{
        current: page,
        total,
        pageSize: 50,
        showSizeChanger: false,
        onChange: (p) => void load(p),
      }}
      columns={[
        {
          title: '时间',
          dataIndex: 'created_at',
          width: 150,
          render: (v: string) => new Date(v).toLocaleString('zh-CN', { hour12: false }),
        },
        { title: '事件', dataIndex: 'event', width: 200 },
        { title: 'IP', dataIndex: 'ip', width: 130 },
        { title: '设备', dataIndex: 'device_name' },
      ]}
    />
  );
}

export function AdminAuditTabs() {
  return (
    <Tabs
      items={[
        { key: 'business', label: '业务审计', children: <BusinessAuditTab /> },
        { key: 'account', label: '账号安全', children: <AccountAuditTab /> },
      ]}
    />
  );
}
