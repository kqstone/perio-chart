import React, { useMemo, type ReactNode } from 'react';
import { Typography } from 'antd';
import { PerioChartBoard } from './PerioChartBoard';
import { groupUncertainByTooth } from './types';
import type { ChartData, ToothData, ToothFieldValue } from './types';
import type { PerioItem } from './visibleItems';
import './PerioChart.css';

const { Text } = Typography;

const isPdfName = (fileName?: string, fileType?: string | null) => {
  const type = (fileType || '').toLowerCase();
  const name = (fileName || '').toLowerCase();
  return type.includes('pdf') || name.endsWith('.pdf');
};

const DefaultSourcePane: React.FC<{
  objectUrl?: string | null;
  fileName?: string;
  fileType?: string | null;
}> = ({ objectUrl, fileName, fileType }) => {
  if (objectUrl && isPdfName(fileName, fileType)) {
    return (
      <iframe
        title={fileName || '牙周检查表原件'}
        src={objectUrl}
        style={{ width: '100%', height: '70vh', border: 0, background: '#fff' }}
      />
    );
  }
  if (objectUrl) {
    return (
      <img
        src={objectUrl}
        alt={fileName || '牙周检查表原件'}
        style={{ width: '100%', display: 'block' }}
      />
    );
  }
  return <Text type="secondary">未提供原图{fileName ? `：${fileName}` : ''}</Text>;
};

export const PerioRecognizeCompare: React.FC<{
  chartData: ChartData;
  cellConfidence?: Record<string, number>;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
  sourcePane?: ReactNode;
  objectUrl?: string | null;
  fileName?: string;
  fileType?: string | null;
  compact?: boolean;
  invertLingual?: boolean;
  visibleItems?: readonly PerioItem[] | null;
  warnings?: string[];
  footer?: React.ReactNode;
  sourceLabel?: string;
  boardLabel?: string;
}> = ({
  chartData,
  cellConfidence,
  onToothChange,
  sourcePane,
  objectUrl,
  fileName,
  fileType,
  compact,
  invertLingual = false,
  visibleItems,
  warnings,
  footer,
  sourceLabel = '原图',
  boardLabel = '识别草稿（可改）',
}) => {
  const uncertainByTooth = useMemo(
    () => groupUncertainByTooth(cellConfidence || {}),
    [cellConfidence],
  );

  return (
    <div>
      <div className="perio-compare">
        <div className="perio-compare-source">
          <div className="perio-compare-source-label">{sourceLabel}</div>
          {sourcePane ?? (
            <DefaultSourcePane objectUrl={objectUrl} fileName={fileName} fileType={fileType} />
          )}
        </div>
        <div className="perio-compare-board">
          <div className="perio-compare-source-label">{boardLabel}</div>
          <PerioChartBoard
            chartData={chartData}
            compact={compact}
            invertLingual={invertLingual}
            visibleItems={visibleItems}
            uncertainByTooth={uncertainByTooth}
            onToothChange={onToothChange}
          />
        </div>
      </div>
      {warnings?.length ? (
        <ul style={{ margin: '12px 0 0', paddingLeft: 18 }}>
          {warnings.map((warning) => (
            <li key={warning}><Text>{warning}</Text></li>
          ))}
        </ul>
      ) : null}
      {footer ? <div style={{ marginTop: 8 }}>{footer}</div> : null}
    </div>
  );
};
