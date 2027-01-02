import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Modal, Typography } from 'antd';

import { PerioRecognizeCompare } from '../PerioRecognizeCompare';
import { buildChartData } from '../types';
import type { ChartData, ChartDisplayMode, ToothData, ToothFieldValue } from '../types';
import { normalizeLayout } from './perioTemplateLayout';
import { PerioLayoutOverlay } from './PerioLayoutOverlay';
import { CHART_TYPE_LABEL, type PerioLayoutRow, type PerioTryRecognizeResult } from './templateTypes';
import './PerioTemplateEditor.css';

const { Text } = Typography;

const jpegSrc = (value?: string): string => {
  if (!value) return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('data:')
    || trimmed.startsWith('blob:')
    || trimmed.startsWith('http://')
    || trimmed.startsWith('https://')
  ) {
    return trimmed;
  }
  const raw = trimmed.includes(',') ? trimmed.slice(trimmed.indexOf(',') + 1) : trimmed;
  return `data:image/jpeg;base64,${raw}`;
};

const cropOneRow = (
  src: string,
  row: PerioLayoutRow,
  roi: [number, number, number, number],
) => new Promise<string>((resolve) => {
  const img = new Image();
  img.onload = () => {
    const x0 = Math.max(0, Math.floor(roi[0] * img.naturalWidth));
    const x1 = Math.min(img.naturalWidth, Math.ceil(roi[2] * img.naturalWidth));
    const y0 = Math.max(0, Math.floor(row.y * img.naturalHeight));
    const y1 = Math.min(img.naturalHeight, Math.ceil((row.y + row.h) * img.naturalHeight));
    const width = Math.max(1, x1 - x0);
    const height = Math.max(1, y1 - y0);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      resolve('');
      return;
    }
    ctx.drawImage(img, x0, y0, width, height, 0, 0, width, height);
    resolve(canvas.toDataURL('image/jpeg', 0.9));
  };
  img.onerror = () => resolve('');
  img.src = src;
});

export const PerioTryRecognizeModal: React.FC<{
  open: boolean;
  result: PerioTryRecognizeResult | null;
  sourceUrl?: string;
  chartDisplayMode?: ChartDisplayMode;
  onClose: () => void;
}> = ({ open, result, sourceUrl, chartDisplayMode = 'classic', onClose }) => {
  const layout = useMemo(
    () => (result?.layout ? normalizeLayout(result.layout) : null),
    [result],
  );
  const [chartData, setChartData] = useState<ChartData>(() => buildChartData());
  const [cellConfidence, setCellConfidence] = useState<Record<string, number>>({});
  const [activeRow, setActiveRow] = useState<string | null>(null);
  const [brokenPreview, setBrokenPreview] = useState(false);
  const [strip, setStrip] = useState('');
  const alignedSrc = jpegSrc(result?.preview_image);
  const src = (!brokenPreview && alignedSrc) || sourceUrl || '';

  useEffect(() => {
    if (!result) return;
    setChartData(buildChartData(result.chart_data as ChartData));
    setCellConfidence(result.cell_confidence || {});
    setActiveRow(null);
    setStrip('');
    setBrokenPreview(false);
  }, [result]);

  useEffect(() => {
    if (!src || !layout || !activeRow) {
      setStrip('');
      return;
    }
    const row = layout.rows.find((item) => item.id === activeRow);
    if (!row) {
      setStrip('');
      return;
    }
    let cancelled = false;
    void cropOneRow(src, row, layout.roi.box).then((next) => {
      if (!cancelled) setStrip(next);
    });
    return () => {
      cancelled = true;
    };
  }, [src, layout, activeRow]);

  const handleToothChange = useCallback((
    fdi: number,
    field: keyof ToothData,
    value: ToothFieldValue,
  ) => {
    const prefix = `${fdi}.${field}`;
    setChartData((prev) => ({
      ...prev,
      [String(fdi)]: {
        ...prev[String(fdi)],
        [field]: value,
      },
    }));
    setCellConfidence((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((key) => {
        if (key === prefix || key.startsWith(`${prefix}.`)) delete next[key];
      });
      return next;
    });
  }, []);

  const roi = result?.debug?.roi;
  const detect = result?.debug?.detect;
  const selected = layout?.rows.find((row) => row.id === activeRow);
  const sourcePane = (
    <div>
      <div
        className="perio-try-preview"
        style={src ? { backgroundImage: `url("${src.replace(/"/g, '%22')}")` } : undefined}
      >
        {src ? (
          <img
            src={src}
            alt="导入的检查表"
            draggable={false}
            onError={() => {
              if (alignedSrc && src === alignedSrc) setBrokenPreview(true);
            }}
          />
        ) : (
          <div className="perio-try-preview-empty">无预览图</div>
        )}
        {src && layout ? (
          <PerioLayoutOverlay
            layout={layout}
            activeRow={activeRow}
            onRowClick={(rowId) => setActiveRow(rowId || null)}
          />
        ) : null}
      </div>
      {selected && strip ? (
        <div className="perio-try-row-crop">
          <Text type="secondary">{selected.label}</Text>
          <img src={strip} alt={selected.label} />
        </div>
      ) : (
        <Text type="secondary">点击图上的一行查看该行裁切</Text>
      )}
    </div>
  );

  return (
    <Modal
      open={open}
      title="试识别结果"
      width={1280}
      onCancel={onClose}
      footer={[
        <Button key="close" onClick={onClose}>关闭</Button>,
      ]}
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        title="左侧为导入检查表，叠 ROI 与各行。点击一行加载该行裁切。右侧为系统牙周检查表，不写回模板。"
      />
      {result ? (
        <PerioRecognizeCompare
          chartData={chartData}
          cellConfidence={cellConfidence}
          onToothChange={handleToothChange}
          sourcePane={sourcePane}
          sourceLabel="导入的检查表"
          boardLabel="识别结果"
          compact
          chartDisplayMode={chartDisplayMode}
          warnings={result.warnings}
          footer={(
            <Text type="secondary">
              {result.usage?.path || 'ocr_template'}
              {result.chart_type ? ` · ${CHART_TYPE_LABEL[result.chart_type] || result.chart_type}` : ''}
              {detect?.chart_type ? ` · 探测 ${CHART_TYPE_LABEL[detect.chart_type] || detect.chart_type}` : ''}
              {detect?.rotation ? ` · 页旋转 ${detect.rotation}°` : ''}
              {roi ? ` · ROI ${roi.method || ''} score=${Number(roi.score || 0).toFixed(2)} angle=${Number(roi.angle || 0).toFixed(1)}°` : ''}
              {roi?.used_fallback ? ' · 回退探测框' : ''}
            </Text>
          )}
        />
      ) : null}
    </Modal>
  );
};
