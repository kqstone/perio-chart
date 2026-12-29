import React, { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Collapse,
  Flex,
  Input,
  Modal,
  Segmented,
  Space,
  Tag,
  Typography,
} from 'antd';
import {
  CheckOutlined,
  CopyOutlined,
  SwapOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import type { ChartData } from '@kqstone/perio-chart';
import {
  applyPerioDsl,
  serializeChartToDsl,
  type ApplyDslResult,
  type ChartMeta,
  type DslWritePolicy,
} from '@kqstone/perio-chart/dsl';

const { Text } = Typography;
const { TextArea } = Input;

export interface DslApplyMeta {
  dslText: string;
  dslSha256?: string;
}

export interface DslEntryModalProps {
  open: boolean;
  onClose: () => void;
  currentChart: ChartData;
  chartMeta?: ChartMeta;
  onApply: (nextChart: ChartData, result: ApplyDslResult, applyMeta?: DslApplyMeta) => void;
}

type ModalWriteMode = 'keep-only' | 'allow-ovr' | 'replace';
type ExportFormat = 'compact' | 'flat';

const SCENARIO_TEMPLATES: ReadonlyArray<{ label: string; dsl: string }> = [
  {
    label: '健康全口',
    dsl: '@perio 2\n18,28,38,48 missing\npreset normal\ndefault ktw=4',
  },
  {
    label: '局部重度牙周炎',
    dsl: [
      '@perio 2',
      '18,28 missing',
      '16 pd=748/637 gm=202/101 bop=+-+/+-+ sup=--+/- mob=1 furc=2/1,_ ktw=2',
      '26 pd=637/536 gm=102/101 bop=+-+/+-- sup=- mob=1 furc=2/0,1 ktw=3',
      '36 pd=636/535 gm=101/001 bop=--+/--+ sup=- mob=1 furc=2/1 ktw=2',
      '46 pd=847/636 gm=212/101 bop=+/+-+ sup=+--/- mob=2 furc=3/2 ktw=1',
      'preset normal',
    ].join('\n'),
  },
  {
    label: '维护复查相对增减',
    dsl: [
      '@mode ovr',
      '16 pd=425/324 bop=--+/- sup=- mob=0',
      '46 pd.prox-=2 bop=--+/- sup=- mob=1',
      '27 pd.db=7 bop.db=+ sup.db=+',
    ].join('\n'),
  },
  {
    label: 'BOP 例外清单',
    dsl: 'bop + 16.mb,db,ml 26.db 36.db,dl 46.mb,bc,db\ndefault bop=-',
  },
  {
    label: '纠错与退回未查',
    dsl: '@ovr 17 pd.b=455\n@ovr 16 furc.ml=2\n@ovr 14 bop.l=_',
  },
];

async function computeSha256Hex(text: string): Promise<string | undefined> {
  try {
    if (typeof globalThis.crypto?.subtle?.digest !== 'function') return undefined;
    const data = new TextEncoder().encode(text);
    const hash = await globalThis.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hash))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

/**
 * Clinical-mode PerioDSL 2.0 entry modal for web and desktop.
 * Intentionally imports only `@kqstone/perio-chart/dsl` (never `/dsl-random`)
 * so random range generation and `~s`/`~t`/`~adj` cannot enter clinical bundles.
 */
export const DslEntryModal: React.FC<DslEntryModalProps> = ({
  open,
  onClose,
  currentChart,
  chartMeta,
  onApply,
}) => {
  const [dslText, setDslText] = useState('');
  const [mode, setMode] = useState<ModalWriteMode>('keep-only');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('compact');

  const preview = useMemo<ApplyDslResult | null>(() => {
    if (!open || !dslText.trim()) return null;
    const policy: DslWritePolicy = mode === 'keep-only' ? 'keep-only' : 'allow-ovr';
    return applyPerioDsl(dslText, {
      mode: 'strict',
      policy,
      atomic: true,
      baseChart: currentChart,
      baseMeta: chartMeta,
      resetScopedFields: mode === 'replace',
      defaultWriteMode: mode === 'keep-only' ? 'keep' : 'ovr',
      autoFillMentionedSites: false,
      autoFillUnmentionedTeeth: false,
    });
  }, [open, dslText, currentChart, chartMeta, mode]);

  const errors = preview?.diagnostics.filter((d) => d.severity === 'error') ?? [];
  const warnings = preview?.diagnostics.filter((d) => d.severity === 'warning') ?? [];
  const hasModeConflict = errors.some((d) => d.code === 'MODE_CONFLICT');
  const otherErrors = errors.filter((d) => d.code !== 'MODE_CONFLICT');
  const canApply = Boolean(preview && preview.applied && errors.length === 0 && preview.patches.length > 0);

  const handleLoadCurrent = () => {
    setDslText(
      serializeChartToDsl(currentChart, {
        compact: exportFormat === 'compact',
        meta: chartMeta,
      }),
    );
  };

  const resetAndClose = () => {
    setDslText('');
    setMode('keep-only');
    onClose();
  };

  const handleApply = () => {
    if (!preview || !canApply) return;
    const capturedText = dslText;
    const capturedResult = preview;
    void computeSha256Hex(capturedText).then((dslSha256) => {
      onApply(capturedResult.chartData, capturedResult, {
        dslText: capturedText,
        dslSha256,
      });
    });
    resetAndClose();
  };

  return (
    <Modal
      open={open}
      onCancel={resetAndClose}
      title={(
        <Space size={6}>
          <ThunderboltOutlined />
          <span>PerioDSL 2.0 快速录入（临床确定性模式）</span>
        </Space>
      )}
      width={720}
      destroyOnHidden
      footer={[
        <Space key="export-group" size={6} style={{ float: 'left' }}>
          <Segmented
            size="small"
            value={exportFormat}
            onChange={(v) => setExportFormat(v as ExportFormat)}
            options={[
              { label: 'Compact', value: 'compact' },
              { label: 'Flat', value: 'flat' },
            ]}
          />
          <Button icon={<CopyOutlined />} onClick={handleLoadCurrent}>
            导出当前表为 DSL
          </Button>
        </Space>,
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
            PD 0–19、GM -19–19、MOB 0–3、FURC 0–4、KTW 0–15；旧别名与随机区间已硬禁用。
          </Text>
          <Segmented
            size="small"
            value={mode}
            onChange={(v) => setMode(v as ModalWriteMode)}
            options={[
              { label: '仅填空（禁止 @ovr）', value: 'keep-only' },
              { label: '允许覆盖（@ovr）', value: 'allow-ovr' },
              { label: '整表替换', value: 'replace' },
            ]}
          />
        </Flex>

        <Space wrap size={[6, 4]}>
          <Text type="secondary" style={{ fontSize: 12 }}>场景模板：</Text>
          {SCENARIO_TEMPLATES.map((tpl) => (
            <Button
              key={tpl.label}
              size="small"
              type="dashed"
              onClick={() => setDslText(tpl.dsl)}
            >
              {tpl.label}
            </Button>
          ))}
        </Space>

        <TextArea
          rows={8}
          value={dslText}
          onChange={(e) => setDslText(e.target.value)}
          placeholder={[
            '@perio 2',
            '18,28,38,48 missing',
            'seq pd 16-14 b @d2m: 546 334 323',
            '16 pd=536/435 gm=101/000 bop=+-+/- sup=- mob=1 furc=2/1,_ ktw=2',
            'all where pd>=4 bop=+',
            'preset normal',
          ].join('\n')}
          style={{ fontFamily: 'monospace', fontSize: 13 }}
          autoFocus
        />

        {hasModeConflict ? (
          <Alert
            type="error"
            showIcon
            title="写模式冲突（MODE_CONFLICT）：当前为「仅填空」，已原子阻断整份提交"
            description={(
              <Flex vertical gap={6}>
                <div style={{ fontSize: 12 }}>
                  {errors
                    .filter((d) => d.code === 'MODE_CONFLICT')
                    .map((d, idx) => (
                      <div key={`mc-${d.line}-${d.column}-${idx}`}>
                        第 {d.line} 行第 {d.column} 列：{d.message}
                      </div>
                    ))}
                </div>
                <div>
                  <Button
                    size="small"
                    type="primary"
                    danger
                    icon={<SwapOutlined />}
                    onClick={() => setMode('allow-ovr')}
                  >
                    切换为允许覆盖模式
                  </Button>
                </div>
              </Flex>
            )}
          />
        ) : null}

        {otherErrors.length > 0 ? (
          <Alert
            type="error"
            showIcon
            title={`发现 ${otherErrors.length} 处错误，已原子阻止应用`}
            description={(
              <div style={{ maxHeight: 140, overflowY: 'auto', fontSize: 12 }}>
                {otherErrors.map((d, idx) => (
                  <div key={`${d.line}-${d.column}-${d.code}-${idx}`} style={{ marginBottom: 2 }}>
                    <strong>第 {d.line} 行第 {d.column} 列</strong> [{d.code}]：{d.message}
                    {d.actual !== undefined ? `（实际：${d.actual}）` : ''}
                    {d.expected ? `（期望：${d.expected}）` : ''}
                    {d.fixSuggestion ? ` — 建议：${d.fixSuggestion}` : ''}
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
                  <div key={`${d.line}-${d.column}-${d.code}-${idx}`}>
                    第 {d.line} 行第 {d.column} 列：{d.message}
                  </div>
                ))}
                {warnings.length > 10 ? <div>…其余 {warnings.length - 10} 项已省略</div> : null}
              </div>
            )}
          />
        ) : null}

        {preview ? (
          <Space wrap size={[6, 6]}>
            <Tag color={preview.applied ? 'blue' : 'red'}>
              {preview.applied ? `影响牙位: ${preview.affectedTeeth.length} 颗` : '未应用（已阻断）'}
            </Tag>
            <Tag color="cyan">变更项: {preview.patches.length} 处</Tag>
            {preview.blockedOps.length > 0 ? (
              <Tag color="volcano">阻断项: {preview.blockedOps.length}</Tag>
            ) : null}
            {preview.summaryLines.map((line) => (
              <Tag key={line}>{line}</Tag>
            ))}
          </Space>
        ) : null}

        <Collapse
          size="small"
          items={[
            {
              key: 'cheatsheet',
              label: 'PerioDSL 2.0 语法速查卡',
              children: (
                <div style={{ fontFamily: 'monospace', fontSize: 12, lineHeight: 1.7 }}>
                  <div><strong>1. 指令头：</strong>@perio 2 | @meta date=2026-12-30 bl=35 smoking=light | @scope teeth=11-17 fields=pd | @mode ovr</div>
                  <div><strong>2. 牙位主体句：</strong>18,28 missing | 26 implant | 16 pd=536/435 gm=-2,-1,-2/0,0,0 bop=+-+/- sup=- pi=+-_- mob=1 furc=2/1,_ ktw=2</div>
                  <div><strong>3. 例外清单 / 默认 / 预设：</strong>bop + 16.mb,db | default bop=- ktw=4 | preset normal（默认 pd=323 gm=-2,-1,-2，不含 ktw）</div>
                  <div><strong>4. 顺序流：</strong>seq pd 18-11 b @d2m: 345 234 ...（支持全部 8 项指标；显式牙句写死解剖序 [M,C,D]，右侧抄表连录用 @d2m）</div>
                  <div><strong>语义提醒：</strong>_ = 未录/未查，0 = 实测零；bop.b=+-+ 不初始化舌侧；bop.l=_ 退回未查；条件：all where pd&gt;=4 bop=+</div>
                </div>
              ),
            },
          ]}
        />
      </Flex>
    </Modal>
  );
};
