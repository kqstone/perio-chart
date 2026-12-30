import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Divider,
  Drawer,
  Flex,
  Input,
  Segmented,
  Space,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import { CheckOutlined, ReloadOutlined, RobotOutlined, ThunderboltOutlined } from '@ant-design/icons';
import {
  ALL_PERIO_DSL_FIELDS,
  applyPerioDsl,
  parseToothSpec,
  type ApplyDslResult,
  type DslExtension,
  type PerioDslField,
} from '@kqstone/perio-chart/dsl';
import { convertTextToPerioDsl } from '../llm/llmClient';
import { guardDefaultCommands, resolveEntryMode } from '../llm/applyVoiceEntry';
import {
  buildChartStructureSummary,
  getPreviousRound,
  hasContinuationCue,
  setPreviousRound,
} from '../llm/entryContext';
import type { ChartData } from '@kqstone/perio-chart';
import type { LlmConfig } from '../storage/localStore';

const { Text } = Typography;
const { TextArea } = Input;

interface AiEntryDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Transcript handed in from the main screen's hold-to-talk button. */
  initialText?: string;
  /** Bump to deliver a new initialText even if the text is unchanged. */
  initialTextKey?: number;
  currentChart: ChartData;
  config: LlmConfig;
  activeExtensions?: readonly DslExtension[];
  versionChanges?: ReadonlyArray<{ id: string; name: string; from: string; to: string }>;
  onOpenSettings?: () => void;
  onSaveConfig: (next: LlmConfig) => void;
  onApplyChart: (nextChart: ChartData, summaryText: string) => void;
}

type ToothScopeMode = 'auto' | 'upper' | 'lower' | 'custom';

const FIELD_LABELS: Record<PerioDslField, string> = {
  PD: 'PD 探诊',
  GM: 'GM 龈缘',
  BOP: 'BOP 出血',
  PI: 'PI 菌斑',
  MOB: 'MOB 松动度',
  FURC: 'FURC 根分叉',
  KTW: 'KTW 角化组织',
  SUP: 'SUP 溢脓',
  TYPE: '牙型/缺失',
};

export const AiEntryDrawer: React.FC<AiEntryDrawerProps> = ({
  open,
  onClose,
  initialText,
  initialTextKey = 0,
  currentChart,
  config,
  activeExtensions = [],
  versionChanges = [],
  onOpenSettings,
  onSaveConfig,
  onApplyChart,
}) => {
  const [speechText, setSpeechText] = useState('');

  const [toothScopeMode, setToothScopeMode] = useState<ToothScopeMode>('auto');
  const [customToothScope, setCustomToothScope] = useState('');
  const [limitFields, setLimitFields] = useState(false);
  const [selectedFields, setSelectedFields] = useState<PerioDslField[]>(['PD']);
  const [autoFillUnmentionedTeeth, setAutoFillUnmentionedTeeth] = useState(
    config.autoFillUnmentionedTeeth,
  );
  const [autoFillMentionedSites, setAutoFillMentionedSites] = useState(
    config.autoFillMentionedSites,
  );
  const hasSeedableExtension = useMemo(
    () => activeExtensions.some((ext) => ext.manifest.deterministicSeedable === true),
    [activeExtensions],
  );
  const activeExtPrompts = useMemo(
    () =>
      activeExtensions.map((ext) => ({
        id: ext.manifest.id,
        name: ext.manifest.name.zh,
        promptHints: ext.manifest.promptHints?.zh,
      })),
    [activeExtensions],
  );

  const [loadingLlm, setLoadingLlm] = useState(false);
  const [dslText, setDslText] = useState('');
  const [seed, setSeed] = useState(1);

  useEffect(() => {
    setAutoFillUnmentionedTeeth(config.autoFillUnmentionedTeeth);
    setAutoFillMentionedSites(config.autoFillMentionedSites);
  }, [config.autoFillUnmentionedTeeth, config.autoFillMentionedSites]);

  // Persist immediately so hold-to-talk direct release uses the same choices.
  const handleAutoFillChange = (patch: Partial<LlmConfig>) => {
    if (patch.autoFillUnmentionedTeeth !== undefined) {
      setAutoFillUnmentionedTeeth(patch.autoFillUnmentionedTeeth);
    }
    if (patch.autoFillMentionedSites !== undefined) {
      setAutoFillMentionedSites(patch.autoFillMentionedSites);
    }
    onSaveConfig({ ...config, ...patch });
  };

  const deliveredTextKeyRef = useRef(0);
  useEffect(() => {
    if (!open || deliveredTextKeyRef.current === initialTextKey) return;
    deliveredTextKeyRef.current = initialTextKey;
    // Each entry starts fresh: only the current dictation, no appending to
    // the previous text and no stale rule preview.
    setSpeechText((initialText ?? '').trim());
    setDslText('');
    // Only react to a newly delivered transcript, not to open/text identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTextKey]);

  const resolvedUiScopeTeeth = useMemo<number[] | null>(() => {
    if (toothScopeMode === 'auto') return null;
    const warnings: string[] = [];
    if (toothScopeMode === 'upper') return parseToothSpec('UPPER', warnings);
    if (toothScopeMode === 'lower') return parseToothSpec('LOWER', warnings);
    const parsed = parseToothSpec(customToothScope, warnings);
    return parsed.length > 0 ? parsed : null;
  }, [toothScopeMode, customToothScope]);

  const resolvedUiScopeFields = useMemo<PerioDslField[] | null>(() => {
    if (!limitFields || selectedFields.length === 0) return null;
    return selectedFields;
  }, [limitFields, selectedFields]);

  const entryMode = useMemo(
    () =>
      resolveEntryMode(currentChart, { autoFillUnmentionedTeeth, autoFillMentionedSites }),
    [currentChart, autoFillUnmentionedTeeth, autoFillMentionedSites],
  );

  const previewResult = useMemo<ApplyDslResult | null>(() => {
    if (!dslText.trim()) return null;
    return applyPerioDsl(dslText, {
      mode: 'lenient',
      atomic: true,
      policy: 'allow-ovr',
      baseChart: currentChart,
      autoFillUnmentionedTeeth: entryMode.autoFillUnmentionedTeeth,
      autoFillMentionedSites: entryMode.autoFillMentionedSites,
      resetScopedFields: entryMode.resetScopedFields,
      uiScopeTeeth: resolvedUiScopeTeeth,
      uiScopeFields: resolvedUiScopeFields,
      extensions: activeExtensions,
      seed,
    });
  }, [dslText, currentChart, entryMode, resolvedUiScopeTeeth, resolvedUiScopeFields, activeExtensions, seed]);

  const handleConvertWithLlm = async () => {
    setLoadingLlm(true);
    try {
      const previousRound = getPreviousRound();
      const carriedOver = Boolean(previousRound) && hasContinuationCue(speechText);
      const output = await convertTextToPerioDsl({
        inputText: speechText,
        config,
        uiScopeTeeth: resolvedUiScopeTeeth,
        uiScopeFields: resolvedUiScopeFields,
        currentChart,
        incremental: entryMode.incremental,
        activeExtensions: activeExtPrompts,
        previousRound: carriedOver && previousRound ? previousRound : undefined,
        chartStructureSummary: buildChartStructureSummary(currentChart),
      });
      const guarded = guardDefaultCommands(output, speechText, entryMode.incremental);
      setDslText(guarded.dslText);
      setSeed((s) => s + 1);
      setPreviousRound({ inputText: speechText, dslText: guarded.dslText });
      if (guarded.stripped) {
        message.info('增量录入：未明确提及余牙，已忽略默认规则');
      } else {
        message.success('已生成紧凑规则文本，请核对后应用');
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'LLM 解析失败');
    } finally {
      setLoadingLlm(false);
    }
  };

  const handleApply = () => {
    if (!previewResult) return;
    if (speechText.trim() && dslText.trim()) {
      setPreviousRound({ inputText: speechText, dslText });
    }
    onApplyChart(
      previewResult.chartData,
      previewResult.summaryLines.join('；') || `已更新 ${previewResult.affectedTeeth.length} 颗牙`,
    );
    onClose();
  };

  return (
    <Drawer
      title="语音 / 文字 AI 录入"
      placement="bottom"
      height="88vh"
      open={open}
      onClose={onClose}
      destroyOnHidden
    >
      <Flex vertical gap={12}>
        {entryMode.incremental ? (
          <Alert type="info" showIcon title="增量录入：默认 @KEEP 仅填空位点，明确改/重测时使用 @OVR 覆盖" />
        ) : null}

        <TextArea
          rows={3}
          value={speechText}
          onChange={(e) => setSpeechText(e.target.value)}
          placeholder="口述或输入描述（也可直接用手机输入法自带语音）。例如：右上1、3到6邻面牙周袋5-8mm，余牙2-4mm，右上8、2缺失"
        />

        <Flex vertical gap={8} style={{ background: '#f8fafc', padding: 10, borderRadius: 8 }}>
          <Flex align="center" justify="space-between" wrap="wrap" gap={6}>
            <Text strong style={{ fontSize: 12 }}>
              修改牙位作用域
            </Text>
            <Segmented
              size="small"
              value={toothScopeMode}
              onChange={(v) => setToothScopeMode(v as ToothScopeMode)}
              options={[
                { label: '自动/全口', value: 'auto' },
                { label: '上颌', value: 'upper' },
                { label: '下颌', value: 'lower' },
                { label: '指定牙位', value: 'custom' },
              ]}
            />
          </Flex>
          {toothScopeMode === 'custom' ? (
            <Input
              size="small"
              value={customToothScope}
              onChange={(e) => setCustomToothScope(e.target.value)}
              placeholder="输入 FDI 牙位或区间，如: 11-17 或 16, 26, 36"
            />
          ) : null}

          <Flex align="center" justify="space-between">
            <Text strong style={{ fontSize: 12 }}>
              仅修改指定指数（未选指数保持原样）
            </Text>
            <Switch size="small" checked={limitFields} onChange={setLimitFields} />
          </Flex>
          {limitFields ? (
            <Checkbox.Group
              value={selectedFields}
              onChange={(vals) => setSelectedFields(vals as PerioDslField[])}
              options={ALL_PERIO_DSL_FIELDS.map((f) => ({ label: FIELD_LABELS[f], value: f }))}
            />
          ) : null}

          <Flex align="center" justify="space-between">
            <Text style={{ fontSize: 12 }}>
              提及牙位未提及位点按健康默认填（当次录入指数）
            </Text>
            <Switch
              size="small"
              checked={autoFillMentionedSites}
              onChange={(checked) => handleAutoFillChange({ autoFillMentionedSites: checked })}
            />
          </Flex>
          <Flex align="center" justify="space-between">
            <Text style={{ fontSize: 12 }}>
              未提及牙位按健康默认填（当次涉及指数）
              {entryMode.incremental ? '（增量录入强制关闭）' : ''}
            </Text>
            <Switch
              size="small"
              checked={entryMode.autoFillUnmentionedTeeth}
              disabled={entryMode.incremental}
              onChange={(checked) =>
                handleAutoFillChange({ autoFillUnmentionedTeeth: checked })
              }
            />
          </Flex>
          {activeExtensions.length > 0 ? (
            <Alert
              type="warning"
              showIcon
              title={(
                <Flex justify="space-between" align="center" gap={6} wrap="wrap">
                  <span>
                    已启用 DSL 扩展：
                    {activeExtensions.map((e) => `${e.manifest.name.zh} v${e.manifest.version}`).join('、')}
                  </span>
                  {onOpenSettings ? (
                    <Button size="small" type="link" onClick={onOpenSettings}>
                      管理扩展
                    </Button>
                  ) : null}
                </Flex>
              )}
              description={
                versionChanges.length > 0
                  ? versionChanges.map((vc) => `${vc.name} 版本已变更：v${vc.from} → v${vc.to}`).join('；')
                  : undefined
              }
            />
          ) : onOpenSettings ? (
            <Button size="small" type="link" style={{ alignSelf: 'flex-start', paddingInline: 0 }} onClick={onOpenSettings}>
              前往设置管理 DSL 扩展
            </Button>
          ) : null}
        </Flex>

        <Button
          type="primary"
          icon={<RobotOutlined />}
          loading={loadingLlm}
          disabled={!speechText.trim()}
          onClick={() => void handleConvertWithLlm()}
        >
          LLM 生成紧凑规则
        </Button>

        <Divider style={{ margin: '4px 0' }} />

        <Flex align="center" justify="space-between">
          <Space>
            <ThunderboltOutlined />
            <Text strong style={{ fontSize: 13 }}>
              规则文本（可直接编辑并本地实时展开）
            </Text>
          </Space>
          {hasSeedableExtension && dslText.trim() ? (
            <Button size="small" icon={<ReloadOutlined />} onClick={() => setSeed((s) => s + 1)}>
              换种子重算
            </Button>
          ) : null}
        </Flex>

        <TextArea
          rows={5}
          value={dslText}
          onChange={(e) => setDslText(e.target.value)}
          placeholder={'云端返回的 PerioDSL 2.0 规则会显示在这里，也可直接手写，例如：\n18,12 missing\nseq pd 18-16 b @d2m: 323 334 546\nall where pd>=4 bop=+\npreset normal\ndefault ktw=4'}
          style={{ fontFamily: 'monospace', fontSize: 12 }}
        />

        {previewResult ? (
          <Flex vertical gap={6}>
            {previewResult.diagnostics?.some((d) => d.severity === 'error') ? (
              <Alert
                type="error"
                showIcon
                title={previewResult.diagnostics
                  .filter((d) => d.severity === 'error')
                  .map((d) => `第${d.line}行第${d.column}列：${d.message}`)
                  .join('；')}
              />
            ) : null}
            {previewResult.diagnostics
              ? previewResult.diagnostics.some((d) => d.severity === 'warning') && (
                  <Alert
                    type="warning"
                    showIcon
                    title={previewResult.diagnostics
                      .filter((d) => d.severity === 'warning')
                      .map((d) => d.message)
                      .join('；')}
                  />
                )
              : previewResult.warnings.length > 0 && (
                  <Alert type="warning" showIcon title={previewResult.warnings.join('；')} />
                )}
            <Space wrap size={[6, 6]}>
              <Tag color="blue">影响牙位: {previewResult.affectedTeeth.length} 颗</Tag>
              <Tag color="cyan">变更项: {previewResult.patches.length} 处</Tag>
              {previewResult.summaryLines.map((line) => (
                <Tag key={line}>{line}</Tag>
              ))}
            </Space>
            <Button
              type="primary"
              icon={<CheckOutlined />}
              size="large"
              onClick={handleApply}
            >
              确认填入检查表
            </Button>
          </Flex>
        ) : null}
      </Flex>
    </Drawer>
  );
};
