import React, { useMemo, type ReactNode } from 'react';
import { Typography } from 'antd';
import { PerioChartBoard } from './PerioChartBoard';
import { groupUncertainByTooth } from './types';
import type { ChartData, ChartDisplayMode, ToothData, ToothFieldValue } from './types';
import type { PerioItem } from './visibleItems';
import { PerioI18nProvider, resolvePerioMessages, usePerioI18n, type PerioLocale, type PerioMessages } from './i18n';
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
  const { messages: m } = usePerioI18n();
  if (objectUrl && isPdfName(fileName, fileType)) {
    return (
      <iframe
        title={fileName || m.originalChart}
        src={objectUrl}
        style={{ width: '100%', height: '70vh', border: 0, background: '#fff' }}
      />
    );
  }
  if (objectUrl) {
    return (
      <img
        src={objectUrl}
        alt={fileName || m.originalChart}
        style={{ width: '100%', display: 'block' }}
      />
    );
  }
  return <Text type="secondary">{m.noOriginal}{fileName ? `：${fileName}` : ''}</Text>;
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
  chartDisplayMode?: ChartDisplayMode;
  visibleItems?: readonly PerioItem[] | null;
  warnings?: string[];
  footer?: React.ReactNode;
  sourceLabel?: string;
  boardLabel?: string;
  locale?: PerioLocale;
  messages?: Partial<PerioMessages>;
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
  chartDisplayMode = 'classic',
  visibleItems,
  warnings,
  footer,
  sourceLabel,
  boardLabel,
  locale,
  messages,
}) => {
  const outer = usePerioI18n();
  const m = locale || messages ? resolvePerioMessages(locale ?? outer.locale, messages) : outer.messages;
  const uncertainByTooth = useMemo(
    () => groupUncertainByTooth(cellConfidence || {}),
    [cellConfidence],
  );

  return (
    <PerioI18nProvider locale={locale ?? outer.locale} messages={messages}>
    <div>
      <div className="perio-compare">
        <div className="perio-compare-source">
          <div className="perio-compare-source-label">{sourceLabel ?? m.originalImage}</div>
          {sourcePane ?? (
            <DefaultSourcePane objectUrl={objectUrl} fileName={fileName} fileType={fileType} />
          )}
        </div>
        <div className="perio-compare-board">
          <div className="perio-compare-source-label">{boardLabel ?? m.recognitionDraft}</div>
          <PerioChartBoard
            chartData={chartData}
            compact={compact}
            invertLingual={invertLingual}
            chartDisplayMode={chartDisplayMode}
            visibleItems={visibleItems}
            locale={locale ?? outer.locale}
            messages={messages}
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
    </PerioI18nProvider>
  );
};
