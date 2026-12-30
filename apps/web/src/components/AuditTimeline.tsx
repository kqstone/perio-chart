import React, { useState } from 'react';
import { Button, Empty, Spin, Tag } from 'antd';
import type { AuditEventItem } from '../api';

const ACTION_TAGS: Record<string, { label: string; color: string }> = {
  'patient.create': { label: '新建患者', color: 'green' },
  'patient.update': { label: '基本信息', color: 'blue' },
  'patient.delete': { label: '删除患者', color: 'red' },
  'chart.create': { label: '新建检查表', color: 'green' },
  'chart.update': { label: '编辑', color: 'blue' },
  'chart.delete': { label: '删除检查表', color: 'red' },
  'chart.force_overwrite': { label: '强制覆盖', color: 'volcano' },
  'chart.dsl_apply': { label: 'DSL 录入', color: 'cyan' },
  'lock.takeover': { label: '接管编辑', color: 'orange' },
  'export.qr': { label: '导出', color: 'purple' },
  print: { label: '打印', color: 'purple' },
};

function fmtValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '空';
  return String(value);
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { hour12: false });
}

export function AuditTimeline({
  items,
  loading,
}: {
  items: AuditEventItem[];
  loading: boolean;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  if (loading) {
    return (
      <div style={{ textAlign: 'center', padding: 24 }}>
        <Spin />
      </div>
    );
  }
  if (!items.length) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无历史记录" />;
  }
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <div className="audit-timeline">
      {items.map((item) => {
        const tag = ACTION_TAGS[item.action] ?? { label: item.action, color: 'default' };
        const open = expanded.has(item.id);
        return (
          <div key={item.id} className="audit-item">
            <div className="audit-item-head">
              <Tag color={tag.color}>{tag.label}</Tag>
              <span className="audit-summary">{item.summary}</span>
            </div>
            <div className="audit-meta">
              {fmtTime(item.occurred_at)} · {item.actor_name || '未知'}
              {item.metadata?.source === 'qr_scan' ? ' · 扫码导入' : ''}
              {item.metadata?.source === 'dsl'
                ? ` · DSL${item.metadata?.dsl_version ? ` v${String(item.metadata.dsl_version)}` : ''}`
                : ''}
              {item.metadata?.synthetic_data ? (
                <Tag color="orange" style={{ marginInlineStart: 6 }}>
                  含非临床扩展数据
                </Tag>
              ) : null}
              {Array.isArray(item.metadata?.extensions_used) &&
              item.metadata.extensions_used.length > 0 ? (
                <span style={{ marginInlineStart: 4 }}>
                  · 扩展：
                  {(item.metadata.extensions_used as Array<{ id?: string; version?: string }>)
                    .map((e) => `${e.id ?? '?'} v${e.version ?? '?'}`)
                    .join('、')}
                </span>
              ) : null}
              {item.changes.length > 0 ? (
                <Button type="link" size="small" onClick={() => toggle(item.id)}>
                  {open ? '收起' : `${item.changes.length} 处变化`}
                </Button>
              ) : null}
            </div>
            {open ? (
              <ul className="audit-changes">
                {item.changes.map((change, i) => (
                  <li key={`${change.path}-${i}`}>
                    {change.label}：{fmtValue(change.old)} → {fmtValue(change.new)}
                  </li>
                ))}
                {item.metadata?.truncated ? <li>…变化过多，已截断展示</li> : null}
              </ul>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
