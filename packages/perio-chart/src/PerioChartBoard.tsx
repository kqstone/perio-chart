import React, { memo, useId, useMemo } from 'react';
import { ToothRowCell, ToothTypePickerHost } from './ToothColumn';
import { getArchRowSpecs, type ArchRowSpec } from './boardRows';
import { TouchKeypadProvider } from './TouchKeypad';
import { EntryOrderProvider } from './EntryOrderContext';
import type { EntryOrderConfig } from './entrySequence';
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
import { normalizeVisibleItems, type PerioItem } from './visibleItems';
import { PerioI18nProvider, usePerioI18n, type PerioLocale, type PerioMessages } from './i18n';
import './PerioChart.css';

const UPPER_RIGHT_TEETH = UPPER_TEETH_LEFT_TO_RIGHT.slice(0, 8);
const UPPER_LEFT_TEETH = UPPER_TEETH_LEFT_TO_RIGHT.slice(8);
const LOWER_RIGHT_TEETH = LOWER_TEETH_LEFT_TO_RIGHT.slice(0, 8);
const LOWER_LEFT_TEETH = LOWER_TEETH_LEFT_TO_RIGHT.slice(8);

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

const sideToothFieldsEqual = (
  a: ToothData | undefined,
  b: ToothData | undefined,
  side: 'buccal' | 'lingual',
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.tooth_type !== b.tooth_type) return false;
  if (side === 'buccal') {
    return (
      a.probing_depth_buccal === b.probing_depth_buccal &&
      a.recession_buccal === b.recession_buccal &&
      a.bleeding_buccal === b.bleeding_buccal &&
      a.suppuration_buccal === b.suppuration_buccal &&
      a.furcation_buccal === b.furcation_buccal &&
      a.plaque === b.plaque &&
      a.keratinized_tissue_width === b.keratinized_tissue_width
    );
  }
  return (
    a.probing_depth_lingual === b.probing_depth_lingual &&
    a.recession_lingual === b.recession_lingual &&
    a.bleeding_lingual === b.bleeding_lingual &&
    a.suppuration_lingual === b.suppuration_lingual &&
    a.furcation_lingual === b.furcation_lingual &&
    a.plaque === b.plaque
  );
};

const DepthOverlay = memo(({ teeth, chartData, side, midlineGap = 0, invertLingual = false, visibleItems }: {
  teeth: number[];
  chartData: ChartData;
  side: 'buccal' | 'lingual';
  midlineGap?: number;
  invertLingual?: boolean;
  visibleItems?: readonly PerioItem[] | null;
}) => {
  const gradientBaseId = useId();
  const { recSegments, pdSegments, depthFills, bopDots, supDots, plaqueDots, furcationMarkers, ktwSegments } = useMemo(
    () => buildQuadrantDepthLines(teeth, chartData, side, midlineGap, invertLingual, visibleItems),
    [teeth, chartData, side, midlineGap, invertLingual, visibleItems],
  );
  if (
    recSegments.length === 0 &&
    pdSegments.length === 0 &&
    bopDots.length === 0 &&
    supDots.length === 0 &&
    plaqueDots.length === 0 &&
    furcationMarkers.length === 0 &&
    ktwSegments.length === 0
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
      {supDots.map((pt, i) => {
        // Co-positive with BOP: smaller yellow diamond centered inside the
        // red BOP circle (drawn above); SUP-only keeps the full-size diamond.
        const half = pt.coPositiveWithBop ? 2.4 : 3.9;
        return (
          <polygon
            key={`sup-${i}`}
            points={`${pt.x},${pt.y - half} ${pt.x + half},${pt.y} ${pt.x},${pt.y + half} ${pt.x - half},${pt.y}`}
            className={pt.coPositiveWithBop ? 'tooth-dot-sup on-bop' : 'tooth-dot-sup'}
          />
        );
      })}
      {ktwSegments.map((seg, i) => (
        <polyline
          key={`ktw-${i}`}
          points={toPointsAttr(seg)}
          className="depth-line-ktw"
        />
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
}, (prev, next) => {
  if (
    prev.side !== next.side ||
    prev.midlineGap !== next.midlineGap ||
    prev.invertLingual !== next.invertLingual ||
    prev.teeth.length !== next.teeth.length
  ) {
    return false;
  }
  const prevItems = prev.visibleItems;
  const nextItems = next.visibleItems;
  if (prevItems !== nextItems) {
    if (!prevItems || !nextItems || prevItems.length !== nextItems.length) return false;
    for (let i = 0; i < prevItems.length; i += 1) {
      if (prevItems[i] !== nextItems[i]) return false;
    }
  }
  for (let i = 0; i < prev.teeth.length; i += 1) {
    const fdi = prev.teeth[i];
    if (fdi !== next.teeth[i]) return false;
    const key = String(fdi);
    if (!sideToothFieldsEqual(prev.chartData[key], next.chartData[key], prev.side)) {
      return false;
    }
  }
  return true;
});

const ArchRow = memo(({ rightTeeth, leftTeeth, chartData, isUpper, hideRowLabels, showCalRow, readOnly, invertLingual, hideToothChart, visibleItems, chartOnly, selectedTooth, onToothSelect, uncertainByTooth, onToothChange }: {
  rightTeeth: number[];
  leftTeeth: number[];
  chartData: ChartData;
  isUpper: boolean;
  hideRowLabels: boolean;
  showCalRow: boolean;
  readOnly: boolean;
  invertLingual: boolean;
  hideToothChart: boolean;
  visibleItems: PerioItem[];
  chartOnly: boolean;
  selectedTooth?: number | null;
  onToothSelect?: (fdi: number) => void;
  uncertainByTooth: ReturnType<typeof groupUncertainByTooth>;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
}) => {
  const { messages } = usePerioI18n();
  const archTeeth = useMemo(() => [...rightTeeth, ...leftTeeth], [rightTeeth, leftTeeth]);
  const rows = useMemo(
    () => getArchRowSpecs(isUpper, showCalRow, invertLingual, hideToothChart, visibleItems, chartOnly, messages),
    [isUpper, showCalRow, invertLingual, hideToothChart, visibleItems, chartOnly, messages],
  );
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
                  invertLingual={invertLingual}
                  hideToothChart={hideToothChart}
                  bopVisible={visibleItems.includes('bop')}
                  selected={selectedTooth === fdi}
                  onSelect={onToothSelect}
                  uncertain={uncertainByTooth[String(fdi)]}
                  onChange={onToothChange}
                />
              ))}
            </div>
            {leftTeeth.length > 0 && <div className="perio-midline" style={{ height: 'auto', alignSelf: 'stretch', margin: 0 }} />}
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
                  invertLingual={invertLingual}
                  hideToothChart={hideToothChart}
                  bopVisible={visibleItems.includes('bop')}
                  selected={selectedTooth === fdi}
                  onSelect={onToothSelect}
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
                midlineGap={leftTeeth.length > 0 ? 1 : 0}
                invertLingual={invertLingual}
                visibleItems={visibleItems}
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
  /**
   * Legacy inverted lingual display: lingual tooth chart flipped back
   * (upper palatal crown up, lower lingual crown down) and lingual entry
   * rows mirrored. Defaults to false (lingual order matches buccal).
   */
  invertLingual?: boolean;
  /** Hide the tooth-chart (SVG) rows, entry rows only. Defaults to false. */
  hideToothChart?: boolean;
  /**
   * Entry items to show (pd/gm/bop/pi/mob/furc). Hidden items render no
   * entry rows and no tooth-chart markers; recorded data is kept.
   * Defaults to all items.
   */
  visibleItems?: readonly PerioItem[] | null;
  /**
   * Tooth chart only: buccal/lingual chart rows (PD/GM lines, BOP/PI dots,
   * FURC markers) with FDI and mobility between them, no entry rows.
   * Pair with readOnly for history/compare views. Defaults to false.
   */
  chartOnly?: boolean;
  /** Restrict the board to these FDI teeth (e.g. one tooth for compare). */
  teeth?: readonly number[];
  /** Highlighted tooth column (chart-only selection). */
  selectedTooth?: number | null;
  /** Click on any tooth cell (chart-only selection). */
  onToothSelect?: (fdi: number) => void;
  uncertainByTooth?: ReturnType<typeof groupUncertainByTooth>;
  /**
   * Custom entry progression habit (scope, quadrant order, snake/same-dir,
   * metric order, site order, skipFilled). Defaults to board-row metric snake.
   */
  entryOrder?: Partial<EntryOrderConfig> | null;
  /** UI language. Defaults to the enclosing PerioI18nProvider, else 'zh'. */
  locale?: PerioLocale;
  /** Override individual UI strings. */
  messages?: Partial<PerioMessages>;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
}> = ({ chartData, locale, messages, hideRowLabels = false, showCalRow = false, readOnly = false, invertLingual = false, hideToothChart = false, visibleItems, entryOrder, chartOnly = false, teeth, selectedTooth, onToothSelect, uncertainByTooth = {}, onToothChange }) => {
  const outer = usePerioI18n();
  const items = normalizeVisibleItems(visibleItems);
  const only = teeth ? new Set(teeth) : null;
  const pick = (list: number[]) => (only ? list.filter((fdi) => only.has(fdi)) : list);
  const upperRight = pick(UPPER_RIGHT_TEETH);
  const upperLeft = pick(UPPER_LEFT_TEETH);
  const lowerRight = pick(LOWER_RIGHT_TEETH);
  const lowerLeft = pick(LOWER_LEFT_TEETH);
  const showUpper = upperRight.length + upperLeft.length > 0;
  const showLower = lowerRight.length + lowerLeft.length > 0;
  return (
  <PerioI18nProvider locale={locale ?? outer.locale} messages={locale || messages ? messages : outer.messages}>
  <EntryOrderProvider entryOrder={entryOrder} visibleItems={items}>
  <TouchKeypadProvider key={readOnly ? 'readonly' : 'editable'} enabled={!readOnly}>
    <ToothTypePickerHost enabled={!readOnly}>
    <div className={`perio-section${chartOnly ? ' perio-chart-only' : ''}`}>
      <div
        style={{
          overflowX: hideRowLabels ? 'visible' : 'auto',
          paddingBottom: 16,
        }}
      >
        {showUpper && (
        <ArchRow
          rightTeeth={upperRight}
          leftTeeth={upperLeft}
          chartData={chartData}
          isUpper={true}
          hideRowLabels={hideRowLabels}
          showCalRow={showCalRow}
          readOnly={readOnly}
          invertLingual={invertLingual}
          hideToothChart={hideToothChart}
          visibleItems={items}
          chartOnly={chartOnly}
          selectedTooth={selectedTooth}
          onToothSelect={onToothSelect}
          uncertainByTooth={uncertainByTooth}
          onToothChange={onToothChange}
        />
        )}
        {showUpper && showLower && (
        <div style={{ height: 2, background: '#1677ff', margin: '16px 0', marginLeft: hideRowLabels ? 0 : 80, width: (upperRight.length + upperLeft.length) * TOOTH_COL_WIDTH + (upperLeft.length > 0 ? 1 : 0) }} />
        )}
        {showLower && (
        <ArchRow
          rightTeeth={lowerRight}
          leftTeeth={lowerLeft}
          chartData={chartData}
          isUpper={false}
          hideRowLabels={hideRowLabels}
          showCalRow={showCalRow}
          readOnly={readOnly}
          invertLingual={invertLingual}
          hideToothChart={hideToothChart}
          visibleItems={items}
          chartOnly={chartOnly}
          selectedTooth={selectedTooth}
          onToothSelect={onToothSelect}
          uncertainByTooth={uncertainByTooth}
          onToothChange={onToothChange}
        />
        )}
      </div>
    </div>
    </ToothTypePickerHost>
  </TouchKeypadProvider>
  </EntryOrderProvider>
  </PerioI18nProvider>
  );
};
