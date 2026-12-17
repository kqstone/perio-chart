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
import {
  AudioMutedOutlined,
  AudioOutlined,
  CheckOutlined,
  ReloadOutlined,
  RobotOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import {
  ALL_PERIO_DSL_FIELDS,
  applyPerioRuleDsl,
  parseToothSpec,
  type ApplyDslResult,
  type PerioDslField,
} from '../llm/perioRuleDsl';
import { convertTextToPerioDsl } from '../llm/llmClient';
import { SherpaAsr, type AsrStatusResult } from '../native/sherpaAsr';
import type { ChartData } from '../../../../src/types';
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
  asrStatus: AsrStatusResult;
  onOpenSettings: () => void;
  onApplyChart: (nextChart: ChartData, summaryText: string) => void;
}

type ToothScopeMode = 'auto' | 'upper' | 'lower' | 'custom';

const FIELD_LABELS: Record<PerioDslField, string> = {
  PD: 'PD 探诊',
  REC: 'REC 退缩',
  BOP: 'BOP 出血',
  PLQ: 'Plq 菌斑',
  TM: 'Mob 松动度',
  FI: 'Furc 根分叉',
  TYPE: '牙型/缺失',
};

const EXAMPLE_TEXT =
  '右上1、3到6邻面牙周袋5-8mm，左上4/6/7邻面5-9mm，余牙及余位点2-4mm，右上8、2缺失';

export const AiEntryDrawer: React.FC<AiEntryDrawerProps> = ({
  open,
  onClose,
  initialText,
  initialTextKey = 0,
  currentChart,
  config,
  asrStatus,
  onOpenSettings,
  onApplyChart,
}) => {
  const [speechText, setSpeechText] = useState('');
  const [partialText, setPartialText] = useState('');
  const [listening, setListening] = useState(false);

  const [toothScopeMode, setToothScopeMode] = useState<ToothScopeMode>('auto');
  const [customToothScope, setCustomToothScope] = useState('');
  const [limitFields, setLimitFields] = useState(false);
  const [selectedFields, setSelectedFields] = useState<PerioDslField[]>(['PD']);
  const [autoFillPd, setAutoFillPd] = useState(config.autoFillDefaultPd);

  const [loadingLlm, setLoadingLlm] = useState(false);
  const [dslText, setDslText] = useState('');
  const [seed, setSeed] = useState(1);

  useEffect(() => {
    setAutoFillPd(config.autoFillDefaultPd);
  }, [config.autoFillDefaultPd]);

  const deliveredTextKeyRef = useRef(0);
  useEffect(() => {
    if (!open || !initialText?.trim() || deliveredTextKeyRef.current === initialTextKey) return;
    deliveredTextKeyRef.current = initialTextKey;
    const incoming = initialText.trim();
    setSpeechText((prev) => (prev.trim() ? `${prev.trim()}，${incoming}` : incoming));
    // Only react to a newly delivered transcript, not to open/text identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTextKey]);

  useEffect(() => {
    if (!open) return;
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = [];

    handles.push(
      SherpaAsr.addListener('partialResult', (ev) => {
        setPartialText(ev.text);
      }),
    );
    handles.push(
      SherpaAsr.addListener('finalResult', (ev) => {
        setPartialText('');
        if (ev.text.trim()) {
          setSpeechText((prev) => (prev.trim() ? `${prev.trim()}，${ev.text.trim()}` : ev.text.trim()));
        }
      }),
    );
    handles.push(
      SherpaAsr.addListener('stateChange', (ev) => {
        setListening(ev.listening);
        if (!ev.listening) setPartialText('');
      }),
    );
    handles.push(
      SherpaAsr.addListener('asrError', (ev) => {
        setListening(false);
        setPartialText('');
        message.error(ev.message || '离线语音识别出错');
      }),
    );

    return () => {
      handles.forEach((p) => {
        void p.then((h) => h.remove());
      });
    };
  }, [open]);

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

  const previewResult = useMemo<ApplyDslResult | null>(() => {
    if (!dslText.trim()) return null;
    return applyPerioRuleDsl(dslText, {
      baseChart: currentChart,
      autoFillDefaultPd: autoFillPd,
      uiScopeTeeth: resolvedUiScopeTeeth,
      uiScopeFields: resolvedUiScopeFields,
      seed,
    });
  }, [dslText, currentChart, autoFillPd, resolvedUiScopeTeeth, resolvedUiScopeFields, seed]);

  const handleToggleVoice = async () => {
    if (listening) {
      try {
        await SherpaAsr.stopListening();
        setListening(false);
        setPartialText('');
      } catch (err) {
        setListening(false);
        message.error(err instanceof Error ? err.message : '停止语音识别失败');
      }
      return;
    }

    if (!asrStatus.nativeSupported) {
      message.info('浏览器预览模式请直接使用键盘输入或点击下方示例填充');
      return;
    }
    if (!asrStatus.modelReady) {
      message.warning('尚未下载离线语音模型，请先在设置中下载（或直接用系统输入法语音输入）');
      onOpenSettings();
      return;
    }

    try {
      setPartialText('');
      await SherpaAsr.startListening();
      setListening(true);
    } catch (err) {
      setListening(false);
      message.error(err instanceof Error ? err.message : '启动语音识别失败');
    }
  };

  const handleConvertWithLlm = async () => {
    setLoadingLlm(true);
    try {
      const output = await convertTextToPerioDsl({
        inputText: speechText,
        config,
        uiScopeTeeth: resolvedUiScopeTeeth,
        uiScopeFields: resolvedUiScopeFields,
      });
      setDslText(output);
      setSeed((s) => s + 1);
      message.success('已生成紧凑规则文本，请核对后应用');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'LLM 解析失败');
    } finally {
      setLoadingLlm(false);
    }
  };

  const handleApply = () => {
    if (!previewResult) return;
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
      extra={
        <Button size="small" icon={<SettingOutlined />} onClick={onOpenSettings}>
          设置
        </Button>
      }
    >
      <Flex vertical gap={12}>
        <Flex gap={8} wrap="wrap" align="center">
          <Button
            type={listening ? 'primary' : 'default'}
            danger={listening}
            icon={listening ? <AudioMutedOutlined /> : <AudioOutlined />}
            onClick={() => void handleToggleVoice()}
          >
            {listening ? '停止口述' : asrStatus.modelReady ? '离线语音口述' : '语音输入'}
          </Button>
          <Button size="small" onClick={() => setSpeechText(EXAMPLE_TEXT)}>
            填入示例描述
          </Button>
          {!asrStatus.modelReady && asrStatus.nativeSupported ? (
            <Button size="small" type="link" onClick={onOpenSettings}>
              下载离线语音模型
            </Button>
          ) : null}
        </Flex>

        {listening || partialText ? (
          <Alert
            type="info"
            showIcon
            title={partialText ? `正在识别：${partialText}` : '正在聆听，请连续口述牙周检查结果...'}
          />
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
            <Text style={{ fontSize: 12 }}>未提及在位牙位点自动随机填入 PD 1-3mm</Text>
            <Switch size="small" checked={autoFillPd} onChange={setAutoFillPd} />
          </Flex>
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
          {dslText.trim() ? (
            <Button size="small" icon={<ReloadOutlined />} onClick={() => setSeed((s) => s + 1)}>
              重随区间值
            </Button>
          ) : null}
        </Flex>

        <TextArea
          rows={5}
          value={dslText}
          onChange={(e) => setDslText(e.target.value)}
          placeholder={'云端返回的规则文本会显示在这里，也可直接手写，例如：\nMISSING: 18, 12\nPD: 11, 13-16 PROX = 5-8\nPD_DEFAULT: 2-4'}
          style={{ fontFamily: 'monospace', fontSize: 12 }}
        />

        {previewResult ? (
          <Flex vertical gap={6}>
            {previewResult.warnings.length > 0 ? (
              <Alert type="warning" showIcon title={previewResult.warnings.join('；')} />
            ) : null}
            <Space wrap size={[6, 6]}>
              <Tag color="blue">影响牙位: {previewResult.affectedTeeth.length} 颗</Tag>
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
