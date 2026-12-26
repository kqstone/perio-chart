import React, { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Flex,
  Input,
  Modal,
  Segmented,
  Space,
  Tag,
  Typography,
} from 'antd';
import { CheckOutlined, CopyOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { ChartData } from '@kqstone/perio-chart';
import {
  applyPerioRuleDsl,
  serializeChartToDsl,
  type ApplyDslResult,
} from '@kqstone/perio-chart/dsl';

const { Text } = Typography;
const { TextArea } = Input;

export interface DslEntryModalProps {
  open: boolean;
  onClose: () => void;
  currentChart: ChartData;
  onApply: (nextChart: ChartData, result: ApplyDslResult) => void;
}

type DslMode = 'incremental' | 'overwrite';

/**
 * Clinical-mode DSL entry modal for web and desktop.
 * Intentionally imports only `@kqstone/perio-chart/dsl` (never `/dsl-random`)
 * so random range generation and `~s`/`~t`/`~adj` cannot enter clinical bundles.
 */
export const DslEntryModal: React.FC<DslEntryModalProps> = ({
  open,
  onClose,
  currentChart,
  onApply,
}) => {
  const [dslText, setDslText] = useState('');
  const [mode, setMode] = useState<DslMode>('incremental');

  const preview = useMemo<ApplyDslResult | null>(() => {
    if (!open || !dslText.trim()) return null;
    return applyPerioRuleDsl(dslText, {
      baseChart: currentChart,
      resetScopedFields: mode === 'overwrite',
      defaultWriteMode: mode === 'incremental' ? 'keep' : 'ovr',
      autoFillMentionedSites: false,
      autoFillUnmentionedTeeth: false,
    });
  }, [open, dslText, currentChart, mode]);

  const errors = preview?.diagnostics.filter((d) => d.severity === 'error') ?? [];
  const warnings = preview?.diagnostics.filter((d) => d.severity === 'warning') ?? [];
  const canApply = Boolean(preview && errors.length === 0 && preview.patches.length > 0);

  const handleLoadCurrent = () => {
    setDslText(serializeChartToDsl(currentChart));
  };

  const resetAndClose = () => {
    setDslText('');
    setMode('incremental');
    onClose();
  };

  const handleApply = () => {
    if (!preview || !canApply) return;
    onApply(preview.chartData, preview);
    resetAndClose();
  };

  return (
    <Modal
      open={open}
      onCancel={resetAndClose}
      title={(
        <Space size={6}>
          <ThunderboltOutlined />
          <span>DSL 快速录入（临床确定性模式）</span>
        </Space>
      )}
      width={680}
      destroyOnHidden
      footer={[
        <Button key="load" icon={<CopyOutlined />} onClick={handleLoadCurrent}>
          导出当前表为 DSL
        </Button>,
        <Button key="cancel" onClick={resetAndClose}>
          取消
        </Button>,
        <Button
          key="apply"
          type="primary"
          icon={<CheckOutlined />}
          disabled={!canApply}
          onClick={handleApply}
        >
          应用变更（{preview?.patches.length ?? 0} 处）
        </Button>,
      ]}
    >
      <Flex vertical gap={10}>
        <Flex align="center" justify="space-between" wrap="wrap" gap={8}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            仅支持确定性数值（PD 0–19、GM -19–19、MOB 0–3、FURC 0–4、KTW 0–15）；区间随机与 ~s/~t/~adj 已硬禁用。
          </Text>
          <Segmented
            size="small"
            value={mode}
            onChange={(v) => setMode(v as DslMode)}
            options={[
              { label: '增量（默认 @KEEP）', value: 'incremental' },
              { label: '整表覆盖（@OVR）', value: 'overwrite' },
            ]}
          />
        </Flex>

        <TextArea
          rows={8}
          value={dslText}
          onChange={(e) => setDslText(e.target.value)}
          placeholder={[
            '示例：',
            'MISSING: 18',
            'SEQ PD 16-14 B: 323 334 546',
            'BOP: ALL WHERE PD>=4 = +',
            'PD_DEFAULT: 2',
            'GM_DEFAULT: 0',
            'HEALTH',
            'PD_HEALTH: 3,2,3',
            'GM_HEALTH: -3,-2,-3',
            '16 PD:B=4,3,5;KTW:2;SUP:+DL;FURC:B=4',
          ].join('\n')}
          style={{ fontFamily: 'monospace', fontSize: 13 }}
          autoFocus
        />

        {errors.length > 0 ? (
          <Alert
            type="error"
            showIcon
            title={`发现 ${errors.length} 处错误，已阻止应用`}
            description={(
              <div style={{ maxHeight: 120, overflowY: 'auto', fontSize: 12 }}>
                {errors.map((d, idx) => (
                  <div key={`${d.line}-${d.code}-${idx}`}>
                    第 {d.line} 行 [{d.code}]：{d.message}
                    {d.hint ? `（${d.hint}）` : ''}
                  </div>
                ))}
              </div>
            )}
          />
        ) : null}

        {warnings.length > 0 ? (
          <Alert
            type="warning"
            showIcon
            title={`提示 ${warnings.length} 项`}
            description={(
              <div style={{ maxHeight: 96, overflowY: 'auto', fontSize: 12 }}>
                {warnings.slice(0, 10).map((d, idx) => (
                  <div key={`${d.line}-${d.code}-${idx}`}>
                    第 {d.line} 行：{d.message}
                  </div>
                ))}
                {warnings.length > 10 ? <div>…其余 {warnings.length - 10} 项已省略</div> : null}
              </div>
            )}
          />
        ) : null}

        {preview ? (
          <Space wrap size={[6, 6]}>
            <Tag color="blue">影响牙位: {preview.affectedTeeth.length} 颗</Tag>
            <Tag color="cyan">变更项: {preview.patches.length} 处</Tag>
            {preview.summaryLines.map((line) => (
              <Tag key={line}>{line}</Tag>
            ))}
          </Space>
        ) : null}
      </Flex>
    </Modal>
  );
};
