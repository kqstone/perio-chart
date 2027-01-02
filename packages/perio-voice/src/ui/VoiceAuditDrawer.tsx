import React, { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Drawer,
  Empty,
  Flex,
  Modal,
  Segmented,
  Space,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import {
  exportAuditJsonl,
  exportSessionDslTrail,
  type AuditListFilter,
  type VoiceAuditRecord,
  type VoiceAuditStore,
} from '../audit/voiceAuditStore';

const { Text } = Typography;

export interface VoiceAuditDrawerProps {
  open: boolean;
  onClose: () => void;
  auditStore: VoiceAuditStore;
  placement?: 'bottom' | 'right';
  width?: number | string;
}

const EVENT_LABELS: Record<VoiceAuditRecord['eventType'], { label: string; color: string }> = {
  rule_apply: { label: '规则落表', color: 'green' },
  llm_apply: { label: 'AI 落表', color: 'blue' },
  undo: { label: '撤销', color: 'default' },
  redo: { label: '重做', color: 'default' },
  rejected: { label: 'DSL 拒收', color: 'red' },
  low_conf_suspend: { label: '低置信挂起', color: 'orange' },
  confirm_prompt: { label: '高危待确认', color: 'volcano' },
  confirm_accept: { label: '确认执行', color: 'cyan' },
  confirm_reject: { label: '已取消', color: 'default' },
  confirm_timeout: { label: '超时取消', color: 'default' },
  medium_risk_warn: { label: '中风险警示', color: 'gold' },
  llm_fallback_failed: { label: 'AI 兜底失败', color: 'red' },
  readonly_blocked: { label: '只读拦截', color: 'magenta' },
};

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const VoiceAuditDrawer: React.FC<VoiceAuditDrawerProps> = ({
  open,
  onClose,
  auditStore,
  placement = 'bottom',
  width,
}) => {
  const [category, setCategory] = useState<NonNullable<AuditListFilter['category']>>('all');
  const [records, setRecords] = useState<VoiceAuditRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await auditStore.list({ category, limit: 200 });
      setRecords(rows);
    } finally {
      setLoading(false);
    }
  }, [auditStore, category]);

  useEffect(() => {
    if (open) void loadRecords();
  }, [open, loadRecords]);

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      message.success(`已复制${label}`);
    } catch {
      message.warning(`剪贴板不可用，请使用下载`);
    }
  };

  const handleDownloadJson = async () => {
    const all = await auditStore.list({ limit: 2000 });
    const blob = new Blob([exportAuditJsonl(all)], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `perio-voice-audit-${Date.now()}.jsonl`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    message.success(`已导出 ${all.length} 条审计记录`);
  };

  const handleClear = () => {
    Modal.confirm({
      title: '清空全部语音审计日志？',
      content: '清空后无法恢复，不会影响当前牙周检查表数据。',
      okText: '清空',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        await auditStore.clear();
        await loadRecords();
        message.success('已清空语音审计日志');
      },
    });
  };

  return (
    <Drawer
      title="语音审计日志（仅存本机）"
      placement={placement}
      height={placement === 'bottom' ? '84vh' : undefined}
      width={placement === 'right' ? (width ?? 520) : undefined}
      open={open}
      onClose={onClose}
      destroyOnHidden
      extra={
        <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void loadRecords()}>
          刷新
        </Button>
      }
    >
      <Flex vertical gap={10}>
        <Text type="secondary" style={{ fontSize: 12 }}>
          仅保存在本机 IndexedDB（最多 2000 条 / 30 天自动清理）；不保存原始音频、API Key 或患者姓名/病历号。
        </Text>

        <Flex justify="space-between" align="center" wrap="wrap" gap={8}>
          <Segmented
            size="small"
            value={category}
            onChange={(val) => setCategory(val as NonNullable<AuditListFilter['category']>)}
            options={[
              { label: '全部', value: 'all' },
              { label: 'AI 兜底', value: 'llm' },
              { label: '安全确认', value: 'safety' },
              { label: '拒收/异常', value: 'error' },
            ]}
          />
          <Space size={6} wrap>
            <Button
              size="small"
              icon={<CopyOutlined />}
              disabled={records.length === 0}
              onClick={() => void handleCopy(exportAuditJsonl(records), ' JSONL')}
            >
              复制 JSONL
            </Button>
            <Button
              size="small"
              icon={<CopyOutlined />}
              disabled={records.length === 0}
              onClick={() => void handleCopy(exportSessionDslTrail(records), ' DSL 轨迹')}
            >
              复制 DSL
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              onClick={() => void handleDownloadJson()}
            >
              下载 JSONL
            </Button>
            <Button
              size="small"
              danger
              icon={<DeleteOutlined />}
              onClick={handleClear}
            >
              清空
            </Button>
          </Space>
        </Flex>

        {records.length === 0 ? (
          <Empty description="暂无审计记录" style={{ marginTop: 24 }} />
        ) : (
          <Flex vertical gap={8} style={{ maxHeight: '60vh', overflowY: 'auto' }}>
            {records.map((rec) => {
              const meta = EVENT_LABELS[rec.eventType] ?? { label: rec.eventType, color: 'default' };
              return (
                <div
                  key={rec.id}
                  style={{
                    border: '1px solid #e2e8f0',
                    borderRadius: 8,
                    padding: '8px 10px',
                    background: '#fff',
                  }}
                >
                  <Flex justify="space-between" align="center" gap={6} wrap="wrap">
                    <Space size={4} wrap>
                      <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
                        {meta.label}
                      </Tag>
                      <Tag style={{ marginInlineEnd: 0 }}>
                        {rec.asrMode === 'cloud' ? '云端ASR' : '本地ASR'}
                      </Tag>
                      {rec.extensionsUsed.length > 0 && (
                        <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                          扩展:{rec.extensionsUsed.join(',')}
                        </Tag>
                      )}
                      {rec.llmMeta && (
                        <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
                          {rec.llmMeta.model} · {rec.llmMeta.latencyMs}ms
                          {rec.llmMeta.repairAttempted ? ' · 已修复' : ''}
                        </Tag>
                      )}
                    </Space>
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      {formatTime(rec.timestamp)}
                    </Text>
                  </Flex>
                  {rec.calibratedText ? (
                    <div style={{ fontSize: 12, marginTop: 4, color: '#1e293b' }}>
                      口述：{rec.calibratedText}
                    </div>
                  ) : null}
                  {rec.dslText ? (
                    <pre
                      style={{
                        margin: '4px 0 0',
                        padding: '4px 6px',
                        background: '#f8fafc',
                        borderRadius: 4,
                        fontSize: 11,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-all',
                      }}
                    >
                      {rec.dslText}
                    </pre>
                  ) : null}
                  {rec.riskReasons.length > 0 ? (
                    <div style={{ fontSize: 11, marginTop: 4, color: '#b45309' }}>
                      风控：{rec.riskReasons.join('；')}
                    </div>
                  ) : null}
                  {rec.diagnostics && rec.diagnostics.length > 0 ? (
                    <div style={{ fontSize: 11, marginTop: 4, color: '#b91c1c' }}>
                      诊断：{rec.diagnostics.map((d) => `[${d.code}] ${d.message}`).join('；')}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </Flex>
        )}
      </Flex>
    </Drawer>
  );
};
