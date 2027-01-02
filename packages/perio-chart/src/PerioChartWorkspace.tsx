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
} from './types';
import type { ChartData, ChartDisplayMode, ToothData, ToothFieldValue } from './types';
import { CHART_TYPE_LABEL } from './templates/templateTypes';
import { formatShortDateTime } from './dateFormat';
import { evaluateWorkspaceDirtyEmit, type WorkspaceDirtyGuardState } from './workspaceDirtyGuard';
import type { PerioItem } from './visibleItems';
import type { EntryOrderConfig } from './entrySequence';
import type { CursorTarget, PerioCursorPosition } from './cursorHighlight';
import { PerioI18nProvider, resolvePerioMessages, usePerioI18n, type PerioLocale, type PerioMessages } from './i18n';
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
  /** Disable all editing (e.g. another session holds the edit lock). */
  readOnly?: boolean;
  /** Legacy inverted lingual display. Defaults to false. */
  invertLingual?: boolean;
  /** Chart display style: 'classic' (default) or 'anatomic' (curved CEJ/GM/PD). */
  chartDisplayMode?: ChartDisplayMode;
  /** Hide tooth-chart rows on the entry board. Defaults to false. */
  hideToothChart?: boolean;
  /** Entry items to show; hidden items render no rows/markers. Defaults to all. */
  visibleItems?: readonly PerioItem[] | null;
  /** Custom entry progression habit (scope, quadrant order, snake/same, etc.). */
  entryOrder?: Partial<EntryOrderConfig> | null;
  /** Optional controlled cursor position (e.g. synced from voice engine). */
  externalCursor?: PerioCursorPosition | null;
  /** Fired on user-initiated cursor selection (click/focus/keyboard). */
  onManualCursorChange?: (target: CursorTarget) => void;
  recognitions?: PerioRecognitionRecord[];
  /** 深链：识别记录加载后自动打开该条（如 ?recognitionId=）。 */
  autoOpenRecognitionId?: string | null;
  onSave?: (data: ChartData) => Promise<void> | void;
  onRecognize?: (file: File) => Promise<PerioRecognizeResult>;
  onMarkApplied?: (recognitionId: string) => void;
  onDirtyChange?: (dirty: boolean, data: ChartData) => void;
  /**
   * Host-driven data replacement (undo/redo, QR import): when `token`
   * changes, the workspace adopts `data` without remounting.
   */
  syncChartData?: { data: ChartData; token: number };
  savedToken?: number;
  renderSource?: (preview: PerioSourcePreview) => ReactNode;
  locale?: PerioLocale;
  messages?: Partial<PerioMessages>;
}> = ({
  initialChartData,
  compact,
  hideRecognize,
  hideSave,
  readOnly = false,
  invertLingual = false,
  chartDisplayMode = 'classic',
  hideToothChart = false,
  visibleItems,
  entryOrder,
  externalCursor = null,
  onManualCursorChange,
  recognitions = [],
  autoOpenRecognitionId,
  onSave,
  onRecognize,
  onMarkApplied,
  onDirtyChange,
  syncChartData,
  savedToken = 0,
  renderSource,
  locale,
  messages,
}) => {
  const outer = usePerioI18n();
  const m = locale || messages ? resolvePerioMessages(locale ?? outer.locale, messages) : outer.messages;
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
      message.success(m.recognitionApplied);
    }
  }, [closeRecognition, m, message, onMarkApplied, previewChart, previewConfidence, recognizePreview]);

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
      const nextTooth = { ...prev[String(fdi)] };
      if (value === undefined) {
        delete nextTooth[field];
      } else {
        (nextTooth as Record<string, unknown>)[field] = value;
      }
      return {
        ...prev,
        [String(fdi)]: nextTooth,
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
      const nextTooth = { ...prev[toothKey] };
      if (value === undefined) {
        delete nextTooth[field];
      } else {
        (nextTooth as Record<string, unknown>)[field] = value;
      }
      return {
        ...prev,
        [toothKey]: nextTooth,
      };
    });
    setCellConfidence((prev) => {
      let next: Record<string, number> | null = null;
      for (const key of Object.keys(prev)) {
        if (key === prefix || key.startsWith(`${prefix}.`)) {
          if (!next) {
            next = { ...prev };
          }
          delete next[key];
        }
      }
      return next ?? prev;
    });
    setIsDirty(true);
  }, []);

  const dirtyGuardRef = useRef<WorkspaceDirtyGuardState<ChartData>>({
    initial: null,
    hasEmitted: false,
  });
  useEffect(() => {
    if (!evaluateWorkspaceDirtyEmit(dirtyGuardRef.current, isDirty, chartData)) {
      return;
    }
    onDirtyChange?.(isDirty, chartData);
  }, [chartData, isDirty, onDirtyChange]);

  const seenSyncTokenRef = useRef(syncChartData?.token);
  useEffect(() => {
    if (!syncChartData || seenSyncTokenRef.current === syncChartData.token) {
      return;
    }
    seenSyncTokenRef.current = syncChartData.token;
    setChartData(syncChartData.data);
    setIsDirty(true);
  }, [syncChartData]);

  const seenSavedTokenRef = useRef(savedToken);
  useEffect(() => {
    if (seenSavedTokenRef.current === savedToken) {
      return;
    }
    seenSavedTokenRef.current = savedToken;
    setIsDirty(false);
  }, [savedToken]);

  const handleSave = async () => {
    if (!onSave) {
      return;
    }
    setSaving(true);
    try {
      await onSave(chartData);
      setIsDirty(false);
      message.success(m.saved);
    } catch {
      message.error(m.saveFailedRetry);
    } finally {
      setSaving(false);
    }
  };

  const sourcePane = sourcePreview && renderSource
    ? renderSource(sourcePreview)
    : undefined;

  const showHeaderActions = (!hideRecognize && Boolean(onRecognize)) || (!hideSave && Boolean(onSave));

  return (
    <PerioI18nProvider locale={locale ?? outer.locale} messages={messages}>
    <div className="perio-chart">
      {showHeaderActions ? (
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <Space>
          {isDirty ? (
            <div style={{ fontSize: 11, color: '#fa8c16' }}>{m.unsaved}</div>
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
                        message.warning(result.warnings[0] || m.notRecognized);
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
                      message.error(error.response?.data?.detail || error.message || m.recognitionFailedRetry);
                    })
                    .finally(() => setRecognizing(false));
                }}
              />
              <Button
                icon={<ScanOutlined />}
                loading={recognizing}
                onClick={() => fileInputRef.current?.click()}
              >
                {m.recognizeFromImage}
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
              {m.save}
            </Button>
          )}
        </Space>
      </div>
      ) : null}

      {recognitions.length > 0 ? (
        <div className="perio-history">
          <Text type="secondary">{m.recognitionRecords}</Text>
          {recognitions.map((row) => (
            <Button
              key={row.id}
              size="small"
              type={row.status === 'applied' ? 'primary' : 'default'}
              ghost={row.status === 'applied'}
              onClick={() => openRecognition(row, { fileId: row.source_file_id })}
            >
              {row.created_at ? formatShortDateTime(row.created_at, m.record) : m.record}
              {' · '}
              {CHART_TYPE_LABEL[row.chart_type || ''] || row.chart_type || m.chart}
              {row.status === 'applied' ? m.applied : ''}
            </Button>
          ))}
        </div>
      ) : null}

      <PerioChartBoard
        chartData={chartData}
        compact={compact}
        readOnly={readOnly}
        invertLingual={invertLingual}
        chartDisplayMode={chartDisplayMode}
        hideToothChart={hideToothChart}
        visibleItems={visibleItems}
        entryOrder={entryOrder}
        externalCursor={externalCursor}
        onManualCursorChange={onManualCursorChange}
        locale={locale ?? outer.locale}
        messages={messages}
        uncertainByTooth={uncertainByTooth}
        onToothChange={handleToothChange}
      />

      <Modal
        open={Boolean(recognizePreview && previewChart)}
        title={m.reviewRecognition}
        width={1280}
        onCancel={closeRecognition}
        footer={[
          <Button key="cancel" onClick={closeRecognition}>{m.cancel}</Button>,
          chartHasMeaningfulData(chartData) ? (
            <Button key="empty" onClick={() => applyRecognition('empty')}>{m.fillEmptyOnly}</Button>
          ) : null,
          <Button key="overwrite" type="primary" onClick={() => applyRecognition('overwrite')}>
            {chartHasMeaningfulData(chartData) ? m.overwriteAll : m.fillEditor}
          </Button>,
        ]}
      >
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          title={m.recognitionAssistTitle}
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
            invertLingual={invertLingual}
            chartDisplayMode={chartDisplayMode}
            visibleItems={visibleItems}
            locale={locale ?? outer.locale}
            messages={messages}
            warnings={recognizePreview?.warnings}
            footer={(
              <Text type="secondary">
                {recognizePreview?.usage?.path || 'vision'} · {recognizePreview?.usage?.calls ?? 0} {m.modelCalls}
                {recognizePreview?.chart_type ? ` · ${CHART_TYPE_LABEL[recognizePreview.chart_type] || recognizePreview.chart_type}` : ''}
              </Text>
            )}
          />
        ) : null}
      </Modal>
    </div>
    </PerioI18nProvider>
  );
};
