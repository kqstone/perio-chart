import React, { memo, useId, useMemo } from 'react';
import { ToothRowCell, type ToothRowKind } from './ToothColumn';
import { TouchKeypadProvider } from './TouchKeypad';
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

interface ArchRowSpec {
  key: string;
  label: string;
  hint?: string;
  row: ToothRowKind;
  side?: 'buccal' | 'lingual';
  colorRole: 'primary' | 'secondary' | 'neutral';
}

// Display labels only; underlying data fields keep their original names
// (recession_* / plaque / mobility / furcation_*).
const INDEX_HINTS = {
  PD: 'Probing Depth',
  GM: 'Gingival Margin',
  CAL: 'Clinical Attachment Level',
  BOP: 'Bleeding on Probing',
  PI: 'Plaque Index',
  MOB: 'Mobility',
  FURC: 'Furcation Involvement',
} as const;

function getArchRowSpecs(isUpper: boolean, showCalRow: boolean): ArchRowSpec[] {
  const topSide: 'buccal' | 'lingual' = isUpper ? 'buccal' : 'lingual';
  const bottomSide: 'buccal' | 'lingual' = isUpper ? 'lingual' : 'buccal';
  const topCal: ArchRowSpec[] = showCalRow
    ? [{ key: 'top-cal', label: 'CAL', hint: INDEX_HINTS.CAL, row: 'cal', side: topSide, colorRole: 'primary' }]
    : [];
  const bottomCal: ArchRowSpec[] = showCalRow
    ? [{ key: 'bottom-cal', label: 'CAL', hint: INDEX_HINTS.CAL, row: 'cal', side: bottomSide, colorRole: 'secondary' }]
    : [];
  return [
    { key: 'top-pd', label: 'PD', hint: INDEX_HINTS.PD, row: 'pd', side: topSide, colorRole: 'primary' },
    { key: 'top-rec', label: 'GM', hint: INDEX_HINTS.GM, row: 'rec', side: topSide, colorRole: 'primary' },
    ...topCal,
    { key: 'top-bop', label: 'BOP', hint: INDEX_HINTS.BOP, row: 'bop', side: topSide, colorRole: 'primary' },
    { key: 'top-plq', label: 'PI', hint: INDEX_HINTS.PI, row: 'plq', side: topSide, colorRole: 'primary' },
    { key: 'top-furc', label: 'FURC', hint: INDEX_HINTS.FURC, row: 'furc', side: topSide, colorRole: 'primary' },
    { key: 'top-svg', label: isUpper ? 'Buccal' : 'Lingual', row: 'svg', side: topSide, colorRole: 'primary' },
    { key: 'fdi', label: '', row: 'fdi', colorRole: 'neutral' },
    { key: 'mob', label: 'MOB', hint: INDEX_HINTS.MOB, row: 'mob', colorRole: 'neutral' },
    { key: 'bottom-svg', label: isUpper ? 'Lingual' : 'Buccal', row: 'svg', side: bottomSide, colorRole: 'secondary' },
    { key: 'bottom-furc', label: 'FURC', hint: INDEX_HINTS.FURC, row: 'furc', side: bottomSide, colorRole: 'secondary' },
    { key: 'bottom-plq', label: 'PI', hint: INDEX_HINTS.PI, row: 'plq', side: bottomSide, colorRole: 'secondary' },
    { key: 'bottom-bop', label: 'BOP', hint: INDEX_HINTS.BOP, row: 'bop', side: bottomSide, colorRole: 'secondary' },
    ...bottomCal,
    { key: 'bottom-rec', label: 'GM', hint: INDEX_HINTS.GM, row: 'rec', side: bottomSide, colorRole: 'secondary' },
    { key: 'bottom-pd', label: 'PD', hint: INDEX_HINTS.PD, row: 'pd', side: bottomSide, colorRole: 'secondary' },
  ];
}

const toPointsAttr = (pts: DepthPoint[]) => pts.map((p) => `${p.x},${p.y}`).join(' ');

const FURCATION_ROMAN: Record<1 | 2 | 3 | 4, string> = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV' };

const furcationTrianglePoints = (m: FurcationMarker): string => {
  const hw = 7.5;
  const hh = 6.5;
  if (m.pointing === 'up') {
    return `${m.x},${m.y - hh} ${m.x - hw},${m.y + hh} ${m.x + hw},${m.y + hh}`;
  }
  return `${m.x - hw},${m.y - hh} ${m.x + hw},${m.y - hh} ${m.x},${m.y + hh}`;
};

const DepthOverlay = memo(({ teeth, chartData, side, midlineGap = 0 }: {
  teeth: number[];
  chartData: ChartData;
  side: 'buccal' | 'lingual';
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

const ArchRow = memo(({ rightTeeth, leftTeeth, chartData, isUpper, hideRowLabels, showCalRow, readOnly, uncertainByTooth, onToothChange }: {
  rightTeeth: number[];
  leftTeeth: number[];
  chartData: ChartData;
  isUpper: boolean;
  hideRowLabels: boolean;
  showCalRow: boolean;
  readOnly: boolean;
  uncertainByTooth: ReturnType<typeof groupUncertainByTooth>;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
}) => {
  const archTeeth = useMemo(() => [...rightTeeth, ...leftTeeth], [rightTeeth, leftTeeth]);
  const rows = useMemo(() => getArchRowSpecs(isUpper, showCalRow), [isUpper, showCalRow]);
  const primaryColor = isUpper ? '#1677ff' : '#722ed1';
  const secondaryColor = isUpper ? '#722ed1' : '#1677ff';

  const getLabelColor = (role: ArchRowSpec['colorRole']) => {
    if (role === 'primary') return primaryColor;
    if (role === 'secondary') return secondaryColor;
    return '#888';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {rows.map((spec) => (
        <div key={spec.key} className="perio-arch-row">
          {!hideRowLabels && (
            <div
              className={`perio-arch-row-label${spec.hint ? ' perio-index-label' : ''}`}
              style={{ color: getLabelColor(spec.colorRole) }}
              data-tooltip={spec.hint}
            >
              {spec.label}
            </div>
          )}
          <div className="perio-arch-row-teeth">
            <div style={{ display: 'flex' }}>
              {rightTeeth.map((fdi) => (
                <ToothRowCell
                  key={fdi}
                  fdi={fdi}
                  data={chartData[String(fdi)] ?? createDefaultToothData()}
                  isUpper={isUpper}
                  row={spec.row}
                  side={spec.side}
                  readOnly={readOnly}
                  uncertain={uncertainByTooth[String(fdi)]}
                  onChange={onToothChange}
                />
              ))}
            </div>
            <div className="perio-midline" style={{ height: 'auto', alignSelf: 'stretch', margin: 0 }} />
            <div style={{ display: 'flex' }}>
              {leftTeeth.map((fdi) => (
                <ToothRowCell
                  key={fdi}
                  fdi={fdi}
                  data={chartData[String(fdi)] ?? createDefaultToothData()}
                  isUpper={isUpper}
                  row={spec.row}
                  side={spec.side}
                  readOnly={readOnly}
                  uncertain={uncertainByTooth[String(fdi)]}
                  onChange={onToothChange}
                />
              ))}
            </div>
            {spec.row === 'svg' && spec.side && (
              <DepthOverlay
                teeth={archTeeth}
                chartData={chartData}
                side={spec.side}
                midlineGap={1}
              />
            )}
          </div>
        </div>
      ))}
    </div>
  );
});

export const PerioChartBoard: React.FC<{
  chartData: ChartData;
  compact?: boolean;
  /** Hide the left row-label column (PD/GM/BOP/…). Defaults to false. */
  /** Show derived CAL (= PD + GM) rows. Defaults to false; print sheets opt in. */
  showCalRow?: boolean;
  hideRowLabels?: boolean;
  /** Disable all editing (values still shown). Defaults to false. */
  readOnly?: boolean;
  uncertainByTooth?: ReturnType<typeof groupUncertainByTooth>;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
}> = ({ chartData, hideRowLabels = false, showCalRow = false, readOnly = false, uncertainByTooth = {}, onToothChange }) => (
  <TouchKeypadProvider key={readOnly ? 'readonly' : 'editable'} enabled={!readOnly}>
    <div className="perio-section">
      <div
        style={{
          overflowX: hideRowLabels ? 'visible' : 'auto',
          paddingBottom: 16,
        }}
      >
        {/* Header widths must match the tooth columns (8 per side + 1px
            midline); anything wider stretches the board and leaves a blank
            strip on the right when the whole chart is fit-scaled. */}
        <div style={{ display: 'flex', marginBottom: 4, paddingLeft: hideRowLabels ? 0 : 80 }}>
          <div style={{ width: 8 * TOOTH_COL_WIDTH, textAlign: 'center', fontSize: 11, color: '#1677ff', fontWeight: 600 }}>Right</div>
          <div style={{ width: 1 }} />
          <div style={{ width: 8 * TOOTH_COL_WIDTH, textAlign: 'center', fontSize: 11, color: '#1677ff', fontWeight: 600 }}>Left</div>
        </div>

        <ArchRow
          rightTeeth={UPPER_RIGHT_TEETH}
          leftTeeth={UPPER_LEFT_TEETH}
          chartData={chartData}
          isUpper={true}
          hideRowLabels={hideRowLabels}
          showCalRow={showCalRow}
          readOnly={readOnly}
          uncertainByTooth={uncertainByTooth}
          onToothChange={onToothChange}
        />
        <div style={{ height: 2, background: '#1677ff', margin: '16px 0', marginLeft: hideRowLabels ? 0 : 80, width: 16 * TOOTH_COL_WIDTH + 1 }} />
        <ArchRow
          rightTeeth={LOWER_RIGHT_TEETH}
          leftTeeth={LOWER_LEFT_TEETH}
          chartData={chartData}
          isUpper={false}
          hideRowLabels={hideRowLabels}
          showCalRow={showCalRow}
          readOnly={readOnly}
          uncertainByTooth={uncertainByTooth}
          onToothChange={onToothChange}
        />
      </div>
    </div>
  </TouchKeypadProvider>
);
