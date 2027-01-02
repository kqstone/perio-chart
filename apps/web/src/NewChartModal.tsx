import React, { useEffect, useMemo, useState } from 'react';
import { Button, Checkbox, Form, Input, Modal, Radio, Select } from 'antd';
import type { ChartSummary } from './api';
import { getLocalTodayDate } from './chartGuards';
import { PraInputsForm } from './components/PraInputsForm';
import {
  buildNewChartPraPayload,
  countCorePraInputs,
  EMPTY_PRA_INPUTS,
  extractPraInputsFromChart,
  formatPraSummaryRows,
  type ExplicitPraPayload,
} from './newChartPra';
import type { PraInputs } from './pra';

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
    carry_pra: boolean;
    pra: ExplicitPraPayload;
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
  const [carryPra, setCarryPra] = useState(true);
  const [praDraft, setPraDraft] = useState<PraInputs>(EMPTY_PRA_INPUTS);

  const latestChart = existingCharts[0] ?? null;
  const hasExisting = latestChart !== null;

  useEffect(() => {
    if (!open) return;
    setChartDate(getLocalTodayDate());
    if (existingCharts.length > 0) {
      setMode('copy');
      setSourceChartId(existingCharts[0].id);
      setCarryPra(true);
      setPraDraft(EMPTY_PRA_INPUTS);
    } else {
      setMode('blank');
      setSourceChartId(undefined);
      setCarryPra(false);
      setPraDraft(EMPTY_PRA_INPUTS);
    }
  }, [open, existingCharts]);

  const latestPraInputs = useMemo(
    () => (latestChart ? extractPraInputsFromChart(latestChart) : EMPTY_PRA_INPUTS),
    [latestChart],
  );
  const latestSummaryRows = useMemo(
    () => formatPraSummaryRows(latestPraInputs),
    [latestPraInputs],
  );

  const showDirectInputs = !hasExisting || !carryPra;
  const showIncompleteLatestNotice =
    hasExisting && !carryPra && countCorePraInputs(praDraft) < 3;

  const handleCarryChange = (checked: boolean) => {
    setCarryPra(checked);
    if (!checked) {
      setPraDraft(EMPTY_PRA_INPUTS);
    }
  };

  const handleEditCurrentFromLatest = () => {
    setPraDraft(latestPraInputs);
    setCarryPra(false);
  };

  const handleOk = () => {
    if (!chartDate) return;
    const pra = buildNewChartPraPayload({
      hasExisting,
      latestChart,
      carryPra: hasExisting && carryPra,
      praDraft,
    });
    onSubmit({
      chart_date: chartDate,
      copy_from_chart_id: mode === 'copy' ? sourceChartId : undefined,
      inherit_tooth_types: mode === 'blank' && hasExisting,
      carry_pra: hasExisting && carryPra,
      pra,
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
      centered
      width={showDirectInputs ? 480 : 440}
      className="new-chart-modal"
    >
      <Form layout="vertical" style={{ marginTop: 8 }}>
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
              {hasExisting
                ? '新建检查表（仅带入最近一次牙齿类型）'
                : '新建空白检查表'}
            </Radio>
            <Radio value="copy" disabled={!hasExisting}>
              基于历史检查复制（保留缺失牙/种植体/基线数据）
            </Radio>
          </Radio.Group>
        </Form.Item>

        {mode === 'copy' && hasExisting ? (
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

        <div className="new-chart-pra-section">
          {hasExisting && latestChart ? (
            <div className="new-chart-pra-toggle-row">
              <Checkbox
                checked={carryPra}
                onChange={(e) => handleCarryChange(e.target.checked)}
              >
                带上上次牙周风险指标（{latestChart.chart_date}）
              </Checkbox>
              {carryPra ? (
                <Button
                  type="link"
                  size="small"
                  className="new-chart-pra-edit-link"
                  onClick={handleEditCurrentFromLatest}
                >
                  修改本次
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="new-chart-pra-heading">牙周风险指标（可选）</div>
          )}

          {hasExisting && carryPra ? (
            <div className="new-chart-pra-summary" role="region" aria-label="上次牙周风险指标摘要">
              {latestSummaryRows.map((row) => (
                <div key={row.label} className="new-chart-pra-summary-row">
                  <span>{row.label}</span>
                  <strong className={row.empty ? 'is-empty' : undefined}>{row.value}</strong>
                </div>
              ))}
            </div>
          ) : (
            <div className="new-chart-pra-editor">
              <p className="new-chart-pra-hint">
                留空表示未记录（≠ 0 / 不吸烟 / 无），不影响建表，也可建表后补充。
              </p>
              <PraInputsForm
                layout="modal"
                value={praDraft}
                onChange={(next) => setPraDraft(next)}
              />
              {showIncompleteLatestNotice ? (
                <div className="new-chart-pra-notice" role="note">
                  未填项将保存为「未记录」；若本次为最新日期，患者基本信息页将同步显示该次快照。
                </div>
              ) : null}
            </div>
          )}
        </div>
      </Form>
    </Modal>
  );
};
