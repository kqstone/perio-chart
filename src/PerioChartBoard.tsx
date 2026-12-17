import React, { memo, useId, useMemo } from 'react';
import { Tooltip } from 'antd';
import { InfoCircleOutlined } from '@ant-design/icons';
import { ToothColumn } from './ToothColumn';
import {
  TOOTH_COL_WIDTH,
  TOOTH_SVG_HEIGHT,
  buildQuadrantDepthLines,
  type DepthPoint,
  type FurcationMarker,
} from './toothDepthLines';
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
    <div style={{ fontWeight: 600 }}>
      <div style={{ height: 19, fontSize: 9, color: primaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '19px' }}>PD</div>
      <div style={{ height: 19, fontSize: 9, color: primaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '19px' }}>REC</div>
      <div style={{ height: 16, fontSize: 9, color: primaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '16px' }}>BOP</div>
      <div style={{ height: 16, fontSize: 9, color: primaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '16px' }}>Plq</div>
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
      <div style={{ height: 16, fontSize: 9, color: secondaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '16px' }}>Plq</div>
      <div style={{ height: 16, fontSize: 9, color: secondaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '16px' }}>BOP</div>
      <div style={{ height: 19, fontSize: 9, color: secondaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '19px' }}>REC</div>
      <div style={{ height: 19, fontSize: 9, color: secondaryColor, textAlign: 'right', paddingRight: 6, lineHeight: '19px' }}>PD</div>
    </div>
  );
});

const TOP_SVG_OFFSET = 92;
const BOTTOM_SVG_OFFSET = 244;

const toPointsAttr = (pts: DepthPoint[]) => pts.map((p) => `${p.x},${p.y}`).join(' ');

const FURCATION_ROMAN: Record<1 | 2 | 3, string> = { 1: 'I', 2: 'II', 3: 'III' };

const furcationTrianglePoints = (m: FurcationMarker): string => {
  const hw = 7.5;
  const hh = 6.5;
  if (m.pointing === 'up') {
    return `${m.x},${m.y - hh} ${m.x - hw},${m.y + hh} ${m.x + hw},${m.y + hh}`;
  }
  return `${m.x - hw},${m.y - hh} ${m.x + hw},${m.y - hh} ${m.x},${m.y + hh}`;
};

const DepthOverlay = memo(({ teeth, chartData, side, top, midlineGap = 0 }: {
  teeth: number[];
  chartData: ChartData;
  side: 'buccal' | 'lingual';
  top: number;
  midlineGap?: number;
}) => {
  const gradientBaseId = useId();
  const { recSegments, pdSegments, depthFills, bopDots, plaqueDots, furcationMarkers } = useMemo(
    () => buildQuadrantDepthLines(teeth, chartData, side, midlineGap),
    [teeth, chartData, side, midlineGap],
  );
  if (
    recSegments.length === 0 &&
    pdSegments.length === 0 &&
    bopDots.length === 0 &&
    plaqueDots.length === 0 &&
    furcationMarkers.length === 0
  ) {
    return null;
  }

  const width = teeth.length * TOOTH_COL_WIDTH + midlineGap;
  return (
    <svg
      className="depth-line-overlay"
      width={width}
      height={TOOTH_SVG_HEIGHT}
      viewBox={`0 0 ${width} ${TOOTH_SVG_HEIGHT}`}
      style={{ top }}
    >
      <defs>
        {depthFills.map((fill, i) => (
          <linearGradient
            key={`grad-${i}`}
            id={`${gradientBaseId}-fill-${i}`}
            x1="0%"
            y1="0%"
            x2="100%"
            y2="0%"
          >
            {fill.stops.map((stop, j) => (
              <stop
                key={j}
                offset={`${stop.offset * 100}%`}
                stopColor={stop.color}
                stopOpacity={stop.opacity}
              />
            ))}
          </linearGradient>
        ))}
      </defs>
      {depthFills.map((fill, i) => (
        <polygon
          key={`fill-${i}`}
          points={toPointsAttr(fill.points)}
          fill={`url(#${gradientBaseId}-fill-${i})`}
        />
      ))}
      {recSegments.map((seg, i) => (
        <polyline
          key={`rec-${i}`}
          points={toPointsAttr(seg)}
          className="depth-line-rec"
        />
      ))}
      {pdSegments.map((seg, i) => (
        <polyline
          key={`pd-${i}`}
          points={toPointsAttr(seg)}
          className="depth-line-pd"
        />
      ))}
      {bopDots.map((pt, i) => (
        <circle key={`bop-${i}`} cx={pt.x} cy={pt.y} r={3.4} className="tooth-dot-bop" />
      ))}
      {plaqueDots.map((pt, i) => (
        <circle key={`plq-${i}`} cx={pt.x} cy={pt.y} r={3.4} className="tooth-dot-plaque" />
      ))}
      {furcationMarkers.map((m, i) => (
        <g key={`furc-${i}`} className={`furcation-marker grade-${m.grade}`}>
          <polygon points={furcationTrianglePoints(m)} className="furcation-marker-triangle" />
          <text
            x={m.x}
            y={m.pointing === 'up' ? m.y + 2 : m.y - 2}
            className="furcation-marker-text"
          >
            {FURCATION_ROMAN[m.grade]}
          </text>
        </g>
      ))}
    </svg>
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

const ArchRow = memo(({ rightTeeth, leftTeeth, chartData, isUpper, uncertainByTooth, onToothChange }: {
  rightTeeth: number[];
  leftTeeth: number[];
  chartData: ChartData;
  isUpper: boolean;
  uncertainByTooth: ReturnType<typeof groupUncertainByTooth>;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
}) => {
  const archTeeth = useMemo(() => [...rightTeeth, ...leftTeeth], [rightTeeth, leftTeeth]);
  return (
    <div style={{ display: 'flex', position: 'relative' }}>
      <Quadrant teeth={rightTeeth} chartData={chartData} isUpper={isUpper} uncertainByTooth={uncertainByTooth} onToothChange={onToothChange} />
      <div className="perio-midline" style={{ height: 'auto', alignSelf: 'stretch', margin: 0 }} />
      <Quadrant teeth={leftTeeth} chartData={chartData} isUpper={isUpper} uncertainByTooth={uncertainByTooth} onToothChange={onToothChange} />
      <DepthOverlay
        teeth={archTeeth}
        chartData={chartData}
        side={isUpper ? 'buccal' : 'lingual'}
        top={TOP_SVG_OFFSET}
        midlineGap={1}
      />
      <DepthOverlay
        teeth={archTeeth}
        chartData={chartData}
        side={isUpper ? 'lingual' : 'buccal'}
        top={BOTTOM_SVG_OFFSET}
        midlineGap={1}
      />
    </div>
  );
});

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
        <div className="legend-item"><div style={{ width: 16, height: 2, background: '#f472b6' }} /> 龈缘线 (REC)</div>
        <div className="legend-item"><div style={{ width: 16, height: 2, background: '#2563eb' }} /> 探诊深度线 (PD)</div>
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

        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflowX: 'auto', paddingBottom: 16 }}>
          <ArchRow
            rightTeeth={UPPER_RIGHT_TEETH}
            leftTeeth={UPPER_LEFT_TEETH}
            chartData={chartData}
            isUpper={true}
            uncertainByTooth={uncertainByTooth}
            onToothChange={onToothChange}
          />
          <div style={{ height: 2, background: '#1677ff', margin: '16px 0' }} />
          <ArchRow
            rightTeeth={LOWER_RIGHT_TEETH}
            leftTeeth={LOWER_LEFT_TEETH}
            chartData={chartData}
            isUpper={false}
            uncertainByTooth={uncertainByTooth}
            onToothChange={onToothChange}
          />
        </div>
      </div>
    </div>
  </>
);
