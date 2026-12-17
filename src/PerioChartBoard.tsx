import React, { memo } from 'react';
import { Tooltip } from 'antd';
import { InfoCircleOutlined } from '@ant-design/icons';
import { ToothColumn } from './ToothColumn';
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  createDefaultToothData,
  groupUncertainByTooth,
  type ChartData,
  type ToothData,
  type ToothFieldValue,
} from './types';
import './PerioChart.css';

const UPPER_RIGHT_TEETH = UPPER_TEETH_LEFT_TO_RIGHT.slice(0, 8);
const UPPER_LEFT_TEETH = UPPER_TEETH_LEFT_TO_RIGHT.slice(8);
const LOWER_RIGHT_TEETH = LOWER_TEETH_LEFT_TO_RIGHT.slice(0, 8);
const LOWER_LEFT_TEETH = LOWER_TEETH_LEFT_TO_RIGHT.slice(8);

const RowLabels = memo(({ isUpper }: { isUpper: boolean }) => {
  const primaryColor = isUpper ? '#1677ff' : '#722ed1';
  const secondaryColor = isUpper ? '#722ed1' : '#1677ff';

  return (
    <>
      <div style={{ height: 22, fontSize: 9, color: primaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '22px', fontWeight: 600 }}>PD</div>
      <div style={{ height: 20, fontSize: 9, color: primaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '20px' }}>BOP</div>
      <div style={{ height: 20, fontSize: 9, color: primaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '20px' }}>Plq</div>
      <div style={{ height: 22, fontSize: 9, color: primaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '22px' }}>REC</div>
      <div style={{ height: 22, fontSize: 9, color: primaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '22px' }}>Furc</div>
      <div style={{ height: 112, fontSize: 9, color: primaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '112px' }}>
        {isUpper ? 'Buccal' : 'Lingual'}
      </div>
      <div style={{ height: 20, fontSize: 9, color: '#888', textAlign: 'right', paddingRight: 6, lineHeight: '20px' }}>FDI</div>
      <div style={{ height: 18, fontSize: 9, color: '#888', textAlign: 'right', paddingRight: 6, lineHeight: '18px' }}>Mob</div>
      <div style={{ height: 112, fontSize: 9, color: secondaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '112px' }}>
        {isUpper ? 'Lingual' : 'Buccal'}
      </div>
      <div style={{ height: 22, fontSize: 9, color: secondaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '22px' }}>Furc</div>
      <div style={{ height: 22, fontSize: 9, color: secondaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '22px' }}>REC</div>
      <div style={{ height: 20, fontSize: 9, color: secondaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '20px' }}>Plq</div>
      <div style={{ height: 20, fontSize: 9, color: secondaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '20px' }}>BOP</div>
      <div style={{ height: 22, fontSize: 9, color: secondaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '22px', fontWeight: 600 }}>PD</div>
    </>
  );
});

const Quadrant = memo(({ teeth, chartData, isUpper, uncertainByTooth, onToothChange }: {
  teeth: number[];
  chartData: ChartData;
  isUpper: boolean;
  uncertainByTooth: ReturnType<typeof groupUncertainByTooth>;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
}) => (
  <div style={{ display: 'flex' }}>
    {teeth.map((fdi) => (
      <ToothColumn
        key={fdi}
        fdi={fdi}
        data={chartData[String(fdi)] ?? createDefaultToothData()}
        isUpper={isUpper}
        uncertain={uncertainByTooth[String(fdi)]}
        onChange={onToothChange}
      />
    ))}
  </div>
));

export const PerioChartBoard: React.FC<{
  chartData: ChartData;
  compact?: boolean;
  uncertainByTooth?: ReturnType<typeof groupUncertainByTooth>;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
}> = ({ chartData, compact, uncertainByTooth = {}, onToothChange }) => (
  <>
    {!compact ? (
      <div className="perio-legend">
        <div className="legend-item"><div style={{ width: 14, height: 14, borderRadius: '50%', background: '#ff4d4f' }} /> BOP positive</div>
        <div className="legend-item"><div style={{ width: 14, height: 14, borderRadius: 2, background: '#f59e0b' }} /> 菌斑 / PCR</div>
        <div className="legend-item"><div style={{ width: 14, height: 14, background: '#fff2f0', border: '1px solid #ff7875', borderRadius: 2 }} /> PD &gt;= 4mm</div>
        <div className="legend-item"><div style={{ width: 14, height: 14, background: '#fffbe6', border: '1px solid #fadb14', borderRadius: 2 }} /> 低置信（请核对）</div>
        <div className="legend-item"><span style={{ fontSize: 14 }}>N</span> Natural</div>
        <div className="legend-item"><span style={{ fontSize: 14 }}>I</span> Implant</div>
        <div className="legend-item"><span>X</span> Missing tooth</div>
        <div className="legend-item">
          <Tooltip title="BOP：颊侧 MB/B/DB，舌侧 ML/L/DL。菌斑：颊侧近中/颊/远中，舌侧仅正中。">
            <InfoCircleOutlined /> Site order
          </Tooltip>
        </div>
      </div>
    ) : null}

    <div className="perio-section">
      <div style={{ display: 'flex', marginBottom: 4, paddingLeft: 80 }}>
        <div style={{ width: 8 * 56, textAlign: 'center', fontSize: 11, color: '#1677ff', fontWeight: 600 }}>Right</div>
        <div style={{ width: 6 }} />
        <div style={{ width: 8 * 56, textAlign: 'center', fontSize: 11, color: '#1677ff', fontWeight: 600 }}>Left</div>
      </div>

      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 0 }}>
        <div style={{ width: 80, flexShrink: 0, display: 'flex', flexDirection: 'column', paddingTop: 1 }}>
          <RowLabels isUpper={true} />
          <div style={{ height: 34 }} />
          <RowLabels isUpper={false} />
        </div>

        <div style={{ display: 'flex', flex: 1, overflowX: 'auto', paddingBottom: 16 }}>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <Quadrant teeth={UPPER_RIGHT_TEETH} chartData={chartData} isUpper={true} uncertainByTooth={uncertainByTooth} onToothChange={onToothChange} />
            <div style={{ height: 2, background: '#1677ff', margin: '16px 0' }} />
            <Quadrant teeth={LOWER_RIGHT_TEETH} chartData={chartData} isUpper={false} uncertainByTooth={uncertainByTooth} onToothChange={onToothChange} />
          </div>

          <div className="perio-midline" style={{ height: 'auto', alignSelf: 'stretch', margin: 0 }} />

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <Quadrant teeth={UPPER_LEFT_TEETH} chartData={chartData} isUpper={true} uncertainByTooth={uncertainByTooth} onToothChange={onToothChange} />
            <div style={{ height: 2, background: '#1677ff', margin: '16px 0' }} />
            <Quadrant teeth={LOWER_LEFT_TEETH} chartData={chartData} isUpper={false} uncertainByTooth={uncertainByTooth} onToothChange={onToothChange} />
          </div>
        </div>
      </div>
    </div>
  </>
);
