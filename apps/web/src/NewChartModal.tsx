import React, { useEffect, useState } from 'react';
import { Form, Input, Modal, Radio, Select } from 'antd';
import type { ChartSummary } from './api';
import { getLocalTodayDate } from './chartGuards';

interface NewChartModalProps {
  open: boolean;
  patientName: string;
  existingCharts: ChartSummary[];
  submitting: boolean;
  onCancel: () => void;
  onSubmit: (values: {
    chart_date: string;
    copy_from_chart_id?: string;
    inherit_tooth_types: boolean;
  }) => void;
}

export const NewChartModal: React.FC<NewChartModalProps> = ({
  open,
  patientName,
  existingCharts,
  submitting,
  onCancel,
  onSubmit,
}) => {
  const [chartDate, setChartDate] = useState(() => getLocalTodayDate());
  const [mode, setMode] = useState<'blank' | 'copy'>('blank');
  const [sourceChartId, setSourceChartId] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!open) return;
    setChartDate(getLocalTodayDate());
    if (existingCharts.length > 0) {
      setMode('copy');
      setSourceChartId(existingCharts[0].id);
    } else {
      setMode('blank');
      setSourceChartId(undefined);
    }
  }, [open, existingCharts]);

  const handleOk = () => {
    if (!chartDate) return;
    const hasExisting = existingCharts.length > 0;
    onSubmit({
      chart_date: chartDate,
      copy_from_chart_id: mode === 'copy' ? sourceChartId : undefined,
      inherit_tooth_types: mode === 'blank' && hasExisting,
    });
  };

  return (
    <Modal
      open={open}
      title={`新建检查表 — ${patientName}`}
      okText="创建检查表"
      cancelText="取消"
      confirmLoading={submitting}
      onCancel={onCancel}
      onOk={handleOk}
      destroyOnHidden
      width={440}
    >
      <Form layout="vertical" style={{ marginTop: 12 }}>
        <Form.Item label="检查日期" required>
          <Input
            type="date"
            value={chartDate}
            onChange={(e) => setChartDate(e.target.value)}
          />
        </Form.Item>

        <Form.Item label="初始数据">
          <Radio.Group
            value={mode}
            onChange={(e) => setMode(e.target.value)}
            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            <Radio value="blank">
              {existingCharts.length > 0
                ? '新建检查表（仅带入最近一次牙齿类型）'
                : '新建空白检查表'}
            </Radio>
            <Radio value="copy" disabled={existingCharts.length === 0}>
              基于历史检查复制（保留缺失牙/种植体/基线数据）
            </Radio>
          </Radio.Group>
        </Form.Item>

        {mode === 'copy' && existingCharts.length > 0 ? (
          <Form.Item label="选择复制来源">
            <Select
              value={sourceChartId}
              onChange={(val) => setSourceChartId(val)}
              options={existingCharts.map((c, idx) => ({
                value: c.id,
                label: `${c.chart_date}${idx === 0 ? ' (最近一次)' : ''} — 记录 #${c.id}`,
              }))}
            />
          </Form.Item>
        ) : null}
      </Form>
    </Modal>
  );
};
