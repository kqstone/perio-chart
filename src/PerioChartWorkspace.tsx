import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, App, Button, Modal, Space, Typography } from 'antd';
import { SaveOutlined, ScanOutlined } from '@ant-design/icons';
import { PerioChartBoard } from './PerioChartBoard';
import { PerioRecognizeCompare } from './PerioRecognizeCompare';
import {
  buildChartData,
  chartHasMeaningfulData,
  groupUncertainByTooth,
  mergeChartFillEmpty,
  normalizePlaque,
} from './types';
import type { ChartData, ToothData, ToothFieldValue } from './types';
import { CHART_TYPE_LABEL } from './templates/templateTypes';
import { formatShortDateTime } from './dateFormat';
import './PerioChart.css';

const { Text } = Typography;

export type PerioRecognizeResult = {
  is_periodontal_chart: boolean;
  chart_type?: string | null;
  site_scheme?: string | null;
  chart_data: ChartData;
  cell_confidence: Record<string, number>;
  warnings: string[];
  source_file_id?: string | null;
  recognition_id?: string | null;
  usage?: {
    calls?: number;
    input_tokens?: number;
    output_tokens?: number;
    path?: string;
  };
};

export type PerioRecognitionRecord = PerioRecognizeResult & {
  id: string;
  status: 'draft' | 'applied' | 'discarded' | string;
  created_at?: string | null;
};

export type PerioSourcePreview = {
  url?: string;
  fileName?: string;
  fileType?: string;
  fileId?: string | null;
};

export const PerioChartWorkspace: React.FC<{
  initialChartData: ChartData;
  compact?: boolean;
  hideRecognize?: boolean;
  hideSave?: boolean;
  recognitions?: PerioRecognitionRecord[];
  /** 深链：识别记录加载后自动打开该条（如 ?recognitionId=）。 */
  autoOpenRecognitionId?: string | null;
  onSave?: (data: ChartData) => Promise<void> | void;
  onRecognize?: (file: File) => Promise<PerioRecognizeResult>;
  onMarkApplied?: (recognitionId: string) => void;
  onDirtyChange?: (dirty: boolean, data: ChartData) => void;
  savedToken?: number;
  renderSource?: (preview: PerioSourcePreview) => ReactNode;
}> = ({
  initialChartData,
  compact,
  hideRecognize,
  hideSave,
  recognitions = [],
  autoOpenRecognitionId,
  onSave,
  onRecognize,
  onMarkApplied,
  onDirtyChange,
  savedToken = 0,
  renderSource,
}) => {
  const { message } = App.useApp();
  const [chartData, setChartData] = useState<ChartData>(initialChartData);
  const [isDirty, setIsDirty] = useState(false);
  const [cellConfidence, setCellConfidence] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [recognizePreview, setRecognizePreview] = useState<PerioRecognizeResult | null>(null);
  const [previewChart, setPreviewChart] = useState<ChartData | null>(null);
  const [previewConfidence, setPreviewConfidence] = useState<Record<string, number>>({});
  const [sourcePreview, setSourcePreview] = useState<PerioSourcePreview | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uncertainByTooth = useMemo(() => groupUncertainByTooth(cellConfidence), [cellConfidence]);

  useEffect(() => () => {
    if (sourcePreview?.url) {
      URL.revokeObjectURL(sourcePreview.url);
    }
  }, [sourcePreview?.url]);

  const openRecognition = useCallback((result: PerioRecognizeResult, source?: PerioSourcePreview) => {
    setRecognizePreview(result);
    setPreviewChart(buildChartData(result.chart_data));
    setPreviewConfidence(result.cell_confidence || {});
    setSourcePreview((prev) => {
      if (prev?.url && prev.url !== source?.url) {
        URL.revokeObjectURL(prev.url);
      }
      return {
        url: source?.url,
        fileName: source?.fileName,
        fileType: source?.fileType,
        fileId: source?.fileId ?? result.source_file_id,
      };
    });
  }, []);

  const autoOpenedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!autoOpenRecognitionId || autoOpenedRef.current === autoOpenRecognitionId) return;
    const row = recognitions.find((item) => item.id === autoOpenRecognitionId);
    if (!row) return;
    autoOpenedRef.current = autoOpenRecognitionId;
    openRecognition(row, { fileId: row.source_file_id });
  }, [autoOpenRecognitionId, openRecognition, recognitions]);

  const closeRecognition = useCallback(() => {
    setRecognizePreview(null);
    setPreviewChart(null);
    setSourcePreview(null);
  }, []);

  const applyRecognition = useCallback((mode: 'overwrite' | 'empty') => {
    if (!recognizePreview || !previewChart) {
      return;
    }
    setChartData((prev) => (mode === 'empty' ? mergeChartFillEmpty(prev, previewChart) : previewChart));
    setCellConfidence(previewConfidence);
    setIsDirty(true);
    if (recognizePreview.recognition_id) {
      onMarkApplied?.(recognizePreview.recognition_id);
    }
    closeRecognition();
    const warningText = (recognizePreview.warnings || []).filter((item) => item !== '原表非六点，颊/舌正中位点已留空');
    if (warningText.length) {
      message.warning(warningText[0]);
    } else {
      message.success('已填入识别结果，请核对黄色格后保存。不会自动保存。');
    }
  }, [closeRecognition, message, onMarkApplied, previewChart, previewConfidence, recognizePreview]);

  const handlePreviewToothChange = useCallback((
    fdi: number,
    field: keyof ToothData,
    value: ToothFieldValue,
  ) => {
    const prefix = `${fdi}.${field}`;
    setPreviewChart((prev) => {
      if (!prev) {
        return prev;
      }
      return {
        ...prev,
        [String(fdi)]: {
          ...prev[String(fdi)],
          [field]: value,
        },
      };
    });
    setPreviewConfidence((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((key) => {
        if (key === prefix || key.startsWith(`${prefix}.`)) {
          delete next[key];
        }
      });
      return next;
    });
  }, []);

  const handleToothChange = useCallback((
    fdi: number,
    field: keyof ToothData,
    value: ToothFieldValue,
  ) => {
    const prefix = `${fdi}.${field}`;
    setChartData((prev) => {
      const toothKey = String(fdi);
      return {
        ...prev,
        [toothKey]: {
          ...prev[toothKey],
          [field]: value,
        },
      };
    });
    setCellConfidence((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((key) => {
        if (key === prefix || key.startsWith(`${prefix}.`)) {
          delete next[key];
        }
      });
      return next;
    });
    setIsDirty(true);
  }, []);

  useEffect(() => {
    onDirtyChange?.(isDirty, chartData);
  }, [chartData, isDirty, onDirtyChange]);

  const seenSavedTokenRef = useRef(savedToken);
  useEffect(() => {
    if (seenSavedTokenRef.current === savedToken) {
      return;
    }
    seenSavedTokenRef.current = savedToken;
    setIsDirty(false);
  }, [savedToken]);

  const stats = useMemo(() => {
    let bleeding = 0;
    let totalSites = 0;
    let deepPockets = 0;
    let plaquePositive = 0;
    let plaqueSites = 0;
    Object.values(chartData).forEach((tooth) => {
      if (tooth.tooth_type === 'missing') {
        return;
      }
      const allBleeding = [...tooth.bleeding_buccal, ...tooth.bleeding_lingual];
      const allProbingDepth = [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual];
      const plaque = normalizePlaque(tooth.plaque);
      bleeding += allBleeding.filter(Boolean).length;
      totalSites += 6;
      deepPockets += allProbingDepth.filter((value) => value >= 4).length;
      plaquePositive += plaque.filter(Boolean).length;
      plaqueSites += 4;
    });
    const plaqueFree = Math.max(0, plaqueSites - plaquePositive);
    return {
      bleeding,
      totalSites,
      deepPockets,
      bopPercent: totalSites > 0 ? Math.round((bleeding / totalSites) * 100) : 0,
      plaquePositive,
      plaqueFree,
      plaqueSites,
      pcrPercent: plaqueSites > 0 ? Math.round((plaqueFree / plaqueSites) * 100) : 0,
    };
  }, [chartData]);

  const handleSave = async () => {
    if (!onSave) {
      return;
    }
    setSaving(true);
    try {
      await onSave(chartData);
      setIsDirty(false);
      message.success('牙周检查表已保存');
    } catch {
      message.error('保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const sourcePane = sourcePreview && renderSource
    ? renderSource(sourcePreview)
    : undefined;

  return (
    <div className="perio-chart">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <Space wrap>
          <div style={{ fontSize: 12, background: '#fff2f0', border: '1px solid #ffccc7', borderRadius: 6, padding: '4px 10px', color: '#cf1322' }}>
            BOP: <b>{stats.bleeding}/{stats.totalSites}</b> ({stats.bopPercent}%)
          </div>
          <div style={{ fontSize: 12, background: '#f6ffed', border: '1px solid #b7eb8f', borderRadius: 6, padding: '4px 10px', color: '#389e0d' }}>
            PCR: <b>{stats.plaqueFree}/{stats.plaqueSites}</b> ({stats.pcrPercent}%)
          </div>
          <div style={{ fontSize: 12, background: '#fff7e6', border: '1px solid #ffd591', borderRadius: 6, padding: '4px 10px', color: '#d46b08' }}>
            PD &gt;= 4mm: <b>{stats.deepPockets}</b>
          </div>
        </Space>

        <Space>
          {isDirty ? (
            <div style={{ fontSize: 11, color: '#fa8c16' }}>未保存</div>
          ) : null}
          {hideRecognize || !onRecognize ? null : (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/tiff,image/bmp,application/pdf,.jpg,.jpeg,.png,.webp,.tif,.tiff,.pdf"
                style={{ display: 'none' }}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file || !onRecognize) {
                    return;
                  }
                  const url = URL.createObjectURL(file);
                  setSourcePreview((prev) => {
                    if (prev?.url) {
                      URL.revokeObjectURL(prev.url);
                    }
                    return { url, fileName: file.name, fileType: file.type };
                  });
                  setRecognizing(true);
                  void onRecognize(file)
                    .then((result) => {
                      if (!result.is_periodontal_chart) {
                        message.warning(result.warnings[0] || '未识别为牙周检查表，请换 Florida / 印刷表照片或 PDF');
                        return;
                      }
                      openRecognition(result, {
                        url,
                        fileName: file.name,
                        fileType: file.type,
                        fileId: result.source_file_id,
                      });
                    })
                    .catch((error: { response?: { data?: { detail?: string } }; message?: string }) => {
                      message.error(error.response?.data?.detail || error.message || '识别失败，请重试');
                    })
                    .finally(() => setRecognizing(false));
                }}
              />
              <Button
                icon={<ScanOutlined />}
                loading={recognizing}
                onClick={() => fileInputRef.current?.click()}
              >
                从图片识别
              </Button>
            </>
          )}
          {hideSave || !onSave ? null : (
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={saving}
              onClick={() => void handleSave()}
            >
              保存
            </Button>
          )}
        </Space>
      </div>

      {recognitions.length > 0 ? (
        <div className="perio-history">
          <Text type="secondary">识别记录</Text>
          {recognitions.map((row) => (
            <Button
              key={row.id}
              size="small"
              type={row.status === 'applied' ? 'primary' : 'default'}
              ghost={row.status === 'applied'}
              onClick={() => openRecognition(row, { fileId: row.source_file_id })}
            >
              {row.created_at ? formatShortDateTime(row.created_at) : '记录'}
              {' · '}
              {CHART_TYPE_LABEL[row.chart_type || ''] || row.chart_type || '表'}
              {row.status === 'applied' ? ' · 已采用' : ''}
            </Button>
          ))}
        </div>
      ) : null}

      <PerioChartBoard
        chartData={chartData}
        compact={compact}
        uncertainByTooth={uncertainByTooth}
        onToothChange={handleToothChange}
      />

      <Modal
        open={Boolean(recognizePreview && previewChart)}
        title="核对识别结果"
        width={1280}
        onCancel={closeRecognition}
        footer={[
          <Button key="cancel" onClick={closeRecognition}>取消</Button>,
          chartHasMeaningfulData(chartData) ? (
            <Button key="empty" onClick={() => applyRecognition('empty')}>只填空白</Button>
          ) : null,
          <Button key="overwrite" type="primary" onClick={() => applyRecognition('overwrite')}>
            {chartHasMeaningfulData(chartData) ? '覆盖全部' : '填入编辑器'}
          </Button>,
        ]}
      >
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          title="辅助录入，不会自动保存。左侧对照原图，黄格为低置信，请核对后再点保存。"
        />
        {previewChart ? (
          <PerioRecognizeCompare
            chartData={previewChart}
            cellConfidence={previewConfidence}
            onToothChange={handlePreviewToothChange}
            sourcePane={sourcePane}
            objectUrl={sourcePreview?.url}
            fileName={sourcePreview?.fileName}
            fileType={sourcePreview?.fileType}
            compact={compact}
            warnings={recognizePreview?.warnings}
            footer={(
              <Text type="secondary">
                识别路径 {recognizePreview?.usage?.path || 'vision'} · {recognizePreview?.usage?.calls ?? 0} 次模型调用
                {recognizePreview?.chart_type ? ` · ${CHART_TYPE_LABEL[recognizePreview.chart_type] || recognizePreview.chart_type}` : ''}
              </Text>
            )}
          />
        ) : null}
      </Modal>
    </div>
  );
};
