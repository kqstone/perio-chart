import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Collapse,
  Flex,
  Input,
  Modal,
  Segmented,
  Space,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import {
  CheckOutlined,
  CopyOutlined,
  ReloadOutlined,
  SwapOutlined,
  ThunderboltOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import type { ChartData } from '@kqstone/perio-chart';
import {
  applyPerioDsl,
  serializeChartToDsl,
  type ApplyDslResult,
  type ChartMeta,
  type DslExtension,
  type DslWritePolicy,
} from '@kqstone/perio-chart/dsl';
import { decodeSingleChartPerio } from '@kqstone/perio-chart/package';
import { sha256Hex } from '@kqstone/dsl-ext-runtime';
import {
  buildAuditExtensionMeta,
  listHostExtensions,
  loadVerifiedHostExtension,
  recordHostExtensionConsent,
  type AvailableDslExtensionItem,
  type DslExtensionAuditEntry,
} from '../dslExtensions';
import { DslExtensionConsentModal } from './DslExtensionConsentModal';

const { Text } = Typography;
const { TextArea } = Input;

export interface DslApplyMeta {
  dslText: string;
  dslSha256?: string;
  extensionsUsed?: DslExtensionAuditEntry[];
  syntheticData?: boolean;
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

/**
 * Clinical-mode PerioDSL 2.0 entry modal for web and desktop.
 * Imports only `@kqstone/perio-chart/dsl` core; verified extensions are
 * attached explicitly via the host extension manager.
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
  const [availableExts, setAvailableExts] = useState<AvailableDslExtensionItem[]>([]);
  const [loadedExts, setLoadedExts] = useState<DslExtension[]>([]);
  const [loadErrors, setLoadErrors] = useState<Array<{ id: string; name: string; reason: string }>>([]);
  const [sessionPaused, setSessionPaused] = useState(false);
  const [seed, setSeed] = useState(1);
  const [consentTarget, setConsentTarget] = useState<AvailableDslExtensionItem | null>(null);
  const [consentSaving, setConsentSaving] = useState(false);
  const perioFileRef = useRef<HTMLInputElement | null>(null);

  const handleImportPerioFile = async (file: File) => {
    try {
      const text = await file.text();
      const decoded = decodeSingleChartPerio(text, { fileName: file.name });
      if (!decoded.ok) {
        const firstErr = decoded.diagnostics.find((d) => d.severity === 'error');
        message.error(firstErr ? `${firstErr.message}（第 ${firstErr.fileLine} 行）` : '导入 .perio 文件失败');
        return;
      }
      setDslText(text);
      message.success(`已载入 ${file.name}，请核对预览后应用`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : '读取 .perio 文件失败');
    }
  };

  const loadAuthorizedExtensions = useCallback(async () => {
    try {
      const items = await listHostExtensions();
      // Desktop returns all installed packages (filter to enabled); Web returns authorized & enabled.
      const eligible = items.filter((item) => item.enabled !== false);
      setAvailableExts(eligible);
      const nextLoaded: DslExtension[] = [];
      const nextErrors: Array<{ id: string; name: string; reason: string }> = [];
      for (const item of eligible) {
        if (!item.consented) continue;
        try {
          nextLoaded.push(await loadVerifiedHostExtension(item.extension_id, {}, item.version, item.package_sha256));
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          nextErrors.push({
            id: item.extension_id,
            name: item.manifest?.name?.zh ?? item.extension_id,
            reason,
          });
          message.warning(`扩展 ${item.extension_id} 验签或加载失败，已忽略：${reason}`);
        }
      }
      setLoadedExts(nextLoaded);
      setLoadErrors(nextErrors);
    } catch {
      setAvailableExts([]);
      setLoadedExts([]);
      setLoadErrors([]);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadAuthorizedExtensions();
    } else {
      setSessionPaused(false);
    }
  }, [open, loadAuthorizedExtensions]);

  const activeExts = useMemo(
    () => (sessionPaused ? [] : loadedExts),
    [sessionPaused, loadedExts],
  );
  const hasSeedableExt = useMemo(
    () => activeExts.some((ext) => ext.manifest.deterministicSeedable === true),
    [activeExts],
  );

  const handleConfirmUserConsent = async (consentTextSha256: string) => {
    if (!consentTarget) return;
    setConsentSaving(true);
    try {
      await recordHostExtensionConsent(consentTarget.extension_id, consentTextSha256);
      setConsentTarget(null);
      await loadAuthorizedExtensions();
    } catch (err) {
      message.error(err instanceof Error ? err.message : '知情同意记录失败');
    } finally {
      setConsentSaving(false);
    }
  };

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
      extensions: activeExts,
      seed,
    });
  }, [open, dslText, currentChart, chartMeta, mode, activeExts, seed]);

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
    setSessionPaused(false);
    onClose();
  };

  const handleApply = () => {
    if (!preview || !canApply) return;
    const capturedText = dslText;
    const capturedResult = preview;
    const extMeta = buildAuditExtensionMeta(capturedResult.extensionProvenance, activeExts);
    const dslSha256 = sha256Hex(capturedText);
    onApply(capturedResult.chartData, capturedResult, {
      dslText: capturedText,
      dslSha256,
      ...(extMeta ? { extensionsUsed: extMeta.extensions_used, syntheticData: extMeta.synthetic_data } : {}),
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
          <Button icon={<UploadOutlined />} onClick={() => perioFileRef.current?.click()}>
            导入 .perio
          </Button>
          <input
            ref={perioFileRef}
            type="file"
            accept=".perio,.txt,text/plain"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void handleImportPerioFile(file);
            }}
          />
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
        {loadErrors.length > 0 ? (
          <Alert
            type="error"
            showIcon
            title="部分已授权扩展验签或加载失败（已自动停用）"
            description={(
              <Flex vertical gap={4}>
                {loadErrors.map((e) => (
                  <span key={e.id} style={{ fontSize: 12 }}>
                    {e.name}（{e.id}）：{e.reason}；请联系管理员检查或重新发布扩展包。
                  </span>
                ))}
              </Flex>
            )}
          />
        ) : null}
        {availableExts.length > 0 ? (
          <Alert
            type="warning"
            showIcon
            title={(
              <Flex align="center" justify="space-between" wrap="wrap" gap={6}>
                <span>
                  已授权扩展：
                  {availableExts
                    .map((e) => `${e.manifest?.name?.zh ?? e.extension_id} v${e.version}`)
                    .join('、')}
                </span>
                <Space size={8}>
                  {hasSeedableExt && dslText.trim() ? (
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      onClick={() => setSeed((s) => s + 1)}
                    >
                      换种子重算
                    </Button>
                  ) : null}
                  {loadedExts.length > 0 ? (
                    <Space size={4}>
                      <Text style={{ fontSize: 12 }}>本次暂停</Text>
                      <Switch
                        size="small"
                        checked={sessionPaused}
                        onChange={setSessionPaused}
                      />
                    </Space>
                  ) : null}
                </Space>
              </Flex>
            )}
            description={(
              <Flex vertical gap={4}>
                {availableExts.map((ext) => (
                  <Flex key={ext.extension_id} align="center" justify="space-between" gap={8}>
                    <span style={{ fontSize: 12 }}>
                      {ext.manifest?.name?.zh ?? ext.extension_id} v{ext.version}
                      {ext.trust_level === 'custom' ? '（机构自定义密钥）' : ''}
                      {ext.version_changed && ext.consented_version
                        ? ` · 版本已变更：v${ext.consented_version} → v${ext.version}`
                        : ''}
                      {!ext.consented ? '（首次使用须确认风险告知）' : ''}
                    </span>
                    {!ext.consented ? (
                      <Button
                        size="small"
                        type="primary"
                        onClick={() => setConsentTarget(ext)}
                      >
                        阅读并确认
                      </Button>
                    ) : null}
                  </Flex>
                ))}
              </Flex>
            )}
          />
        ) : null}

        <Flex align="center" justify="space-between" wrap="wrap" gap={8}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            PD 0–19、GM -19–19、MOB 0–3、FURC 0–4、KTW 0–15；默认临床确定性模式，旧别名已移除。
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
                  <div><strong>1. 指令头：</strong>@perio 2 | @meta date=2026-12-30 bl=35 smoking=light cigs=12 systemic=present hba1c=6.5 | @scope teeth=11-17 fields=pd | @mode ovr</div>
                  <div><strong>2. 牙位主体句：</strong>18,28 missing | 26 implant | 16 pd=536/435 gm=-2,-1,-2/0,0,0 bop=+-+/- sup=- pi=+-_- mob=1 furc=2/1,_ ktw=2</div>
                  <div><strong>3. 例外清单 / 默认 / 预设：</strong>bop + 16.mb,db | default bop=- ktw=4 | preset normal（默认 pd=212 gm=-2,-1,-2，不含 ktw）</div>
                  <div><strong>4. 顺序流：</strong>seq pd 18-11 b @d2m: 345 234 ...（支持全部 8 项指标；显式牙句写死解剖序 [M,C,D]，右侧抄表连录用 @d2m）</div>
                  <div><strong>语义提醒：</strong>_ = 未录/未查，0 = 实测零；bop.b=+-+ 不初始化舌侧；bop.l=_ 退回未查；条件：all where pd&gt;=4 bop=+</div>
                </div>
              ),
            },
            ...availableExts
              .filter((ext) => ext.consented)
              .map((ext) => {
                const sheet =
                  ext.manifest?.cheatSheet?.zh
                  || ext.manifest?.promptHints?.zh
                  || '';
                const loaded = loadedExts.some((l) => l.manifest.id === ext.extension_id);
                return {
                  key: `cheatsheet-${ext.extension_id}`,
                  label: `扩展速查：${ext.manifest?.name?.zh ?? ext.extension_id} v${ext.version}${sessionPaused ? '（本次已暂停）' : loaded ? '' : '（未加载）'}`,
                  children: sheet ? (
                    <div style={{ fontFamily: 'monospace', fontSize: 12, lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>
                      {sheet.split('\n').map((line, i) =>
                        line.startsWith('示例：') ? (
                          <div key={i}>
                            示例：
                            <Button
                              type="link"
                              size="small"
                              style={{ fontFamily: 'monospace', fontSize: 12, padding: 0, height: 'auto' }}
                              onClick={() => setDslText(line.slice(3).trim())}
                            >
                              {line.slice(3).trim()}
                            </Button>
                            （点击填入，不自动执行）
                          </div>
                        ) : (
                          <div key={i}>{line}</div>
                        ),
                      )}
                    </div>
                  ) : (
                    <Text type="secondary" style={{ fontSize: 12 }}>该扩展未提供速查说明。</Text>
                  ),
                };
              }),
          ]}
        />
        <DslExtensionConsentModal
          open={Boolean(consentTarget)}
          extensionName={consentTarget?.manifest?.name?.zh || consentTarget?.extension_id || ''}
          extensionVersion={consentTarget?.version || ''}
          riskSummary={consentTarget?.manifest?.riskSummary?.zh}
          previousConsentedVersion={consentTarget?.consented_version}
          confirming={consentSaving}
          onCancel={() => setConsentTarget(null)}
          onConfirm={(hash) => void handleConfirmUserConsent(hash)}
        />
      </Flex>
    </Modal>
  );
};
