import React, { memo, useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { ToothRowCell, ToothTypePickerHost } from './ToothColumn';
import { applyToothTypeChange, useToothTypePicker } from './toothTypePickerContext';
import { getArchRowSpecs, type ArchRowSpec } from './boardRows';
import {
  ANATOMIC_DEFAULT_SVG_HEIGHT,
  buildAnatomicArchGeometry,
} from './anatomicGeometry';
import { getAnatomicToothSideSvg } from './anatomicToothSvgPaths';
import {
  computeCursorColumnSpan,
  cursorOutlineCacheKey,
  ensureCursorToothVisible,
  findCursorElement,
  findCursorRowFallback,
  hideCursorOutline,
  measureArchColumn,
  paintCursorOutline,
  readArchRowMetas,
  resolveCursorTargetFromElement,
  shouldClearCursorOnFocusOut,
  type CursorBoxRect,
  type CursorColumnSpan,
  type CursorTarget,
  type PerioCursorPosition,
} from './cursorHighlight';
import { CursorOutlineOverlay } from './CursorOutline';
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
  type ChartDisplayMode,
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

const ANATOMIC_CONNECTOR_BAND_HEIGHT = 12;

const AnatomicArchSvgRow = memo(({
  teeth,
  chartData,
  side,
  midlineGap = 0,
  invertLingual = false,
  visibleItems,
  readOnly = false,
  selectedTooth,
  onToothSelect,
  onToothChange,
  connectTop,
  connectBottom,
}: {
  teeth: number[];
  chartData: ChartData;
  side: 'buccal' | 'lingual';
  midlineGap?: number;
  invertLingual?: boolean;
  visibleItems?: readonly PerioItem[] | null;
  readOnly?: boolean;
  selectedTooth?: number | null;
  onToothSelect?: (fdi: number) => void;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
  connectTop: boolean;
  connectBottom: boolean;
}) => {
  const gradientBaseId = useId();
  const { messages: m } = usePerioI18n();
  const typePicker = useToothTypePicker();
  const rowWidth = teeth.length * TOOTH_COL_WIDTH + midlineGap;
  const svgHeight = ANATOMIC_DEFAULT_SVG_HEIGHT;

  const geometry = useMemo(
    () =>
      buildAnatomicArchGeometry(teeth, chartData, side, {
        rowWidth,
        svgHeight,
        midlineGap,
        invertLingual,
        visibleItems,
      }),
    [teeth, chartData, side, rowWidth, svgHeight, midlineGap, invertLingual, visibleItems],
  );

  const hasInternalSeparators = teeth.length > 1;
  const topBandH = hasInternalSeparators && connectTop ? ANATOMIC_CONNECTOR_BAND_HEIGHT : 0;
  const bottomBandH = hasInternalSeparators && connectBottom ? ANATOMIC_CONNECTOR_BAND_HEIGHT : 0;
  const totalHeight = topBandH + svgHeight + bottomBandH;
  const interactive = Boolean(onToothSelect) || !readOnly;

  const {
    layout,
    gmSegments,
    bridgeGmSegments,
    pdSegments,
    depthFills,
    ktwSegments,
    bopDots,
    supDots,
    plaqueDots,
    furcationMarkers,
  } = geometry;

  const internalSeparators = layout.separators.filter(
    (sep) => sep.index > 0 && sep.index < teeth.length,
  );

  return (
    <svg
      className="anatomic-arch-svg"
      width={rowWidth}
      height={totalHeight}
      viewBox={`0 0 ${rowWidth} ${totalHeight}`}
      data-anatomic-side={side}
    >
      <defs>
        {depthFills.map((fill, i) => (
          <linearGradient
            key={`grad-${i}`}
            id={`${gradientBaseId}-anatomic-fill-${i}`}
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

      {/* Layer 0: subtle slot backgrounds for prosthetic / selected teeth */}
      {layout.placements.map((pl, idx) => {
        const sepLeft = layout.separators[idx];
        const sepRight = layout.separators[idx + 1];
        if (!sepLeft || !sepRight) return null;
        const isSelected = selectedTooth === pl.fdi;
        const bgClass = isSelected
          ? 'anatomic-tooth-bg-selected'
          : pl.toothType === 'bridge'
            ? 'anatomic-tooth-bg-bridge'
            : pl.toothType === 'removable'
              ? 'anatomic-tooth-bg-removable'
              : null;
        if (!bgClass) return null;
        return (
          <rect
            key={`bg-${pl.fdi}`}
            x={sepLeft.toothX}
            y={topBandH}
            width={Math.max(1, sepRight.toothX - sepLeft.toothX)}
            height={svgHeight}
            className={bgClass}
          />
        );
      })}

      {/* Layer 1: Decision 1丙 inter-tooth separators & diagonal dashed connectors */}
      <g className="anatomic-separators" aria-hidden="true">
        {internalSeparators.map((sep) => {
          const lineClass = sep.isMidline ? 'anatomic-sep-midline' : 'anatomic-sep-diag';
          const toothLineClass = sep.isMidline ? 'anatomic-sep-midline' : 'anatomic-sep-tooth';
          return (
            <g key={`sep-${sep.index}`} data-midline={sep.isMidline ? 'true' : undefined}>
              {topBandH > 0 && (
                <line
                  x1={sep.gridX}
                  y1={0}
                  x2={sep.toothX}
                  y2={topBandH}
                  className={lineClass}
                />
              )}
              <line
                x1={sep.toothX}
                y1={topBandH}
                x2={sep.toothX}
                y2={topBandH + svgHeight}
                className={toothLineClass}
              />
              {bottomBandH > 0 && (
                <line
                  x1={sep.toothX}
                  y1={topBandH + svgHeight}
                  x2={sep.gridX}
                  y2={totalHeight}
                  className={lineClass}
                />
              )}
            </g>
          );
        })}
      </g>

      {/* Layer 2: Anatomic tooth shapes (unequal width, zero-gap contact) */}
      <g transform={topBandH ? `translate(0, ${topBandH})` : undefined}>
        {layout.placements.map((pl) => {
          const spec = getAnatomicToothSideSvg(pl.fdi, side, pl.toothType, invertLingual);
          if (!spec) return null;
          const isMissing = pl.toothType === 'missing';
          const isSelected = selectedTooth === pl.fdi;
          return (
            <g key={`tooth-${pl.fdi}`}>
              <g
                className={`anatomic-tooth tooth-svg-${side} ${pl.toothType}${isSelected ? ' is-selected' : ''}`}
                data-fdi={pl.fdi}
                data-side={side}
                data-tooth-type={pl.toothType}
                transform={`translate(${pl.translateX}, ${pl.translateY}) scale(${pl.scale})`}
              >
                {spec.basePath && <path d={spec.basePath} className="tooth-svg-base" />}
                {spec.behindPaths.map((d, idx) => (
                  <path key={`b-${idx}`} d={d} className="tooth-svg-behind" />
                ))}
                <path
                  d={spec.outline}
                  className="tooth-svg-outline"
                  strokeDasharray={isMissing ? '2.5 2' : undefined}
                />
                {spec.crownTint && <path d={spec.crownTint} className="tooth-svg-crown-tint" />}
                {spec.cejPath && <path d={spec.cejPath} className="tooth-svg-cej" />}
                {spec.frontPaths.map((d, idx) => (
                  <path key={`f-${idx}`} d={d} className="tooth-svg-detail" />
                ))}
              </g>
              {isMissing && (
                <text
                  x={pl.centerX}
                  y={pl.translateY + 55 * pl.scale}
                  className="anatomic-tooth-missing-x"
                >
                  ✕
                </text>
              )}
            </g>
          );
        })}
      </g>

      {/* Layer 3: Clinical overlays (depthFills, GM/bridge/PD curves, BOP/SUP/PI, KTW, FURC) */}
      <g
        className="anatomic-depth-overlay"
        transform={topBandH ? `translate(0, ${topBandH})` : undefined}
      >
        {depthFills.map((fill, i) => (
          <polygon
            key={`fill-${i}`}
            points={toPointsAttr(fill.points)}
            fill={`url(#${gradientBaseId}-anatomic-fill-${i})`}
          />
        ))}
        {bridgeGmSegments.map((seg, i) => (
          <polyline
            key={`bridge-gm-${i}`}
            points={toPointsAttr(seg)}
            className="depth-line-rec depth-line-rec-bridge"
          />
        ))}
        {gmSegments.map((seg, i) => (
          <polyline
            key={`gm-${i}`}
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
        {furcationMarkers.map((fm, i) => (
          <g key={`furc-${i}`} className={`furcation-marker grade-${fm.grade}`}>
            <polygon points={furcationTrianglePoints(fm)} className="furcation-marker-triangle" />
            <text
              x={fm.x}
              y={fm.pointing === 'up' ? fm.y + 2 : fm.y - 2}
              className="furcation-marker-text"
            >
              {FURCATION_ROMAN[fm.grade]}
            </text>
          </g>
        ))}
      </g>

      {/* Layer 4: Interactive per-tooth hit targets (tooth type picker / single-tooth select) */}
      {interactive && (
        <g className="anatomic-tooth-hits">
          {layout.placements.map((pl, idx) => {
            const sepLeft = layout.separators[idx];
            const sepRight = layout.separators[idx + 1];
            if (!sepLeft || !sepRight) return null;
            return (
              <rect
                key={`hit-${pl.fdi}`}
                x={sepLeft.toothX}
                y={topBandH}
                width={Math.max(1, sepRight.toothX - sepLeft.toothX)}
                height={svgHeight}
                className={`anatomic-tooth-hit${onToothSelect ? ' perio-tooth-selectable' : ''}`}
                data-fdi={pl.fdi}
                data-perio-type-trigger={!onToothSelect && !readOnly ? 'true' : undefined}
                onClick={(e) => {
                  if (onToothSelect) {
                    onToothSelect(pl.fdi);
                  } else if (!readOnly && typePicker.hasHost) {
                    typePicker.toggle({
                      fdi: pl.fdi,
                      current: pl.toothType,
                      onChange: (nextType) => applyToothTypeChange(pl.fdi, nextType, onToothChange),
                      anchorEl: e.currentTarget,
                    });
                  }
                }}
              >
                {onToothSelect ? <title>{`${pl.fdi} ${m.historyCompare}`}</title> : null}
              </rect>
            );
          })}
        </g>
      )}
    </svg>
  );
}, (prev, next) => {
  if (
    prev.side !== next.side ||
    prev.midlineGap !== next.midlineGap ||
    prev.invertLingual !== next.invertLingual ||
    prev.readOnly !== next.readOnly ||
    prev.selectedTooth !== next.selectedTooth ||
    prev.onToothSelect !== next.onToothSelect ||
    prev.onToothChange !== next.onToothChange ||
    prev.connectTop !== next.connectTop ||
    prev.connectBottom !== next.connectBottom ||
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

const ArchRow = memo(({ rightTeeth, leftTeeth, chartData, isUpper, hideRowLabels, showCalRow, readOnly, invertLingual, chartDisplayMode, hideToothChart, visibleItems, chartOnly, cursorEnabled, selectedTooth, onToothSelect, uncertainByTooth, onToothChange }: {
  rightTeeth: number[];
  leftTeeth: number[];
  chartData: ChartData;
  isUpper: boolean;
  hideRowLabels: boolean;
  showCalRow: boolean;
  readOnly: boolean;
  invertLingual: boolean;
  chartDisplayMode: ChartDisplayMode;
  hideToothChart: boolean;
  visibleItems: PerioItem[];
  chartOnly: boolean;
  cursorEnabled: boolean;
  selectedTooth?: number | null;
  onToothSelect?: (fdi: number) => void;
  uncertainByTooth: ReturnType<typeof groupUncertainByTooth>;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
}) => {
  const { messages } = usePerioI18n();
  const archRef = useRef<HTMLDivElement | null>(null);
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

  // Selected-tooth indicator (history / single-tooth compare): same
  // frame + outer-shadow overlay as the entry cursor, column only.
  // Never painted on editable boards (single-cursor invariant).
  useEffect(() => {
    const archEl = archRef.current;
    if (!archEl) return undefined;
    const overlay = archEl.querySelector<HTMLElement>('[data-selected-outline="true"]');
    if (cursorEnabled) {
      hideCursorOutline(overlay);
      return undefined;
    }
    const fdiCell = archEl.querySelector<HTMLElement>(
      `.perio-arch-row[data-row-kind="fdi"] .perio-tooth-cell[data-fdi="${selectedTooth}"]`,
    );
    const paint = () => {
      if (selectedTooth == null || !overlay || rows.length === 0) {
        hideCursorOutline(overlay);
        return;
      }
      let startKey = rows[0].key;
      let endKey = rows[rows.length - 1].key;
      if (chartDisplayMode === 'anatomic') {
        const midRows = rows.filter((r) => r.row === 'fdi' || r.row === 'mob');
        if (midRows.length === 0) {
          hideCursorOutline(overlay);
          return;
        }
        startKey = midRows[0].key;
        endKey = midRows[midRows.length - 1].key;
      }
      const measured = measureArchColumn(archEl, selectedTooth, startKey, endKey);
      if (!measured) {
        hideCursorOutline(overlay);
        return;
      }
      paintCursorOutline(overlay, measured.colRect, null, archEl.offsetWidth, archEl.offsetHeight);
    };
    paint();
    fdiCell?.classList.add('perio-cursor-active-fdi');
    window.addEventListener('resize', paint);
    return () => {
      window.removeEventListener('resize', paint);
      hideCursorOutline(overlay);
      fdiCell?.classList.remove('perio-cursor-active-fdi');
    };
  }, [cursorEnabled, selectedTooth, rows, hideRowLabels, chartDisplayMode]);

  return (
    <div ref={archRef} className="perio-arch-block" data-arch={isUpper ? 'upper' : 'lower'} style={{ display: 'flex', flexDirection: 'column', position: 'relative' }}>
      {rows.map((spec, rowIdx) => {
        const isAnatomicSvg =
          chartDisplayMode === 'anatomic' && spec.row === 'svg' && spec.side != null;
        return (
        <div
          key={spec.key}
          className="perio-arch-row"
          data-row-key={spec.key}
          data-row-kind={spec.row}
          data-row-side={spec.side}
        >
          {!hideRowLabels && (
            <div
              className={`perio-arch-row-label${spec.hint ? ' perio-index-label' : ''}`}
              style={{ color: getLabelColor(spec.colorRole) }}
              data-tooltip={spec.hint}
            >
              {spec.label ? (
                <span className="perio-arch-row-label-text">{spec.label}</span>
              ) : null}
            </div>
          )}
          <div className="perio-arch-row-teeth">
            {isAnatomicSvg && spec.side ? (
              <AnatomicArchSvgRow
                teeth={archTeeth}
                chartData={chartData}
                side={spec.side}
                midlineGap={rightTeeth.length > 0 && leftTeeth.length > 0 ? 1 : 0}
                invertLingual={invertLingual}
                visibleItems={visibleItems}
                readOnly={readOnly}
                selectedTooth={selectedTooth}
                onToothSelect={onToothSelect}
                onToothChange={onToothChange}
                connectTop={rowIdx > 0}
                connectBottom={rowIdx < rows.length - 1}
              />
            ) : (
              <>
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
                {rightTeeth.length > 0 && leftTeeth.length > 0 && <div className="perio-midline" style={{ height: 'auto', alignSelf: 'stretch', margin: 0 }} />}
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
                    midlineGap={rightTeeth.length > 0 && leftTeeth.length > 0 ? 1 : 0}
                    invertLingual={invertLingual}
                    visibleItems={visibleItems}
                  />
                )}
              </>
            )}
          </div>
        </div>
        );
      })}
      {cursorEnabled && <CursorOutlineOverlay dataAttr="data-cursor-outline" />}
      {selectedTooth != null && !cursorEnabled && <CursorOutlineOverlay dataAttr="data-selected-outline" />}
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
  /**
   * Chart rendering style:
   * - 'classic' (default): equal-width columns, straight CEJ, classic tooth shapes.
   * - 'anatomic': proportional contacting tooth chart with curved CEJ/GM/PD and
   *   diagonal dashed separators bridging to equal-width input rows.
   */
  chartDisplayMode?: ChartDisplayMode;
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
  /** Highlighted tooth column (chart-only selection). Ignored on editable boards to preserve single-cursor invariant. */
  selectedTooth?: number | null;
  /** Click on any tooth cell (chart-only selection). */
  onToothSelect?: (fdi: number) => void;
  /**
   * Optional controlled cursor position (e.g. voice dictation session).
   * Rendered through the same cross-outline overlay as manual entry so the
   * board never shows two vertical cursors.
   */
  externalCursor?: PerioCursorPosition | null;
  /**
   * Fired when the user manually moves the cursor to a cell (focus / touch keypad).
   * Not fired for programmatic updates driven by `externalCursor`.
   */
  onManualCursorChange?: (target: CursorTarget) => void;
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
}> = ({ chartData, locale, messages, hideRowLabels = false, showCalRow = false, readOnly = false, invertLingual = false, chartDisplayMode = 'classic', hideToothChart = false, visibleItems, entryOrder, chartOnly = false, teeth, selectedTooth, onToothSelect, externalCursor = null, onManualCursorChange, uncertainByTooth = {}, onToothChange }) => {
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
  const cursorEnabled = !readOnly && !chartOnly;
  const boardRef = useRef<HTMLDivElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const touchKeypadCloseRef = useRef<(() => void) | null>(null);
  const suppressingExternalRef = useRef(false);
  const externalCursorRef = useRef<PerioCursorPosition | null>(externalCursor);
  const onManualCursorChangeRef = useRef(onManualCursorChange);
  const lastManualKeyRef = useRef<string | null>(null);
  useEffect(() => {
    externalCursorRef.current = externalCursor;
  }, [externalCursor]);
  useEffect(() => {
    onManualCursorChangeRef.current = onManualCursorChange;
  }, [onManualCursorChange]);
  const cursorStateRef = useRef<{
    activeEl: HTMLElement | null;
    activeRowEl: HTMLElement | null;
    activeFdiEl: HTMLElement | null;
    activeOutlineEl: HTMLElement | null;
    archEl: HTMLElement | null;
    archIndex: number;
    fdi: number | null;
    rowKey: string | null;
    span: CursorColumnSpan | null;
    outlineKey: string | null;
    touchActiveEl: HTMLElement | null;
    archMetasCache: Map<HTMLElement, ReturnType<typeof readArchRowMetas>>;
  }>({
    activeEl: null,
    activeRowEl: null,
    activeFdiEl: null,
    activeOutlineEl: null,
    archEl: null,
    archIndex: -1,
    fdi: null,
    rowKey: null,
    span: null,
    outlineKey: null,
    touchActiveEl: null,
    archMetasCache: new Map(),
  });

  const clearCursor = useCallback(() => {
    const st = cursorStateRef.current;
    st.activeEl?.classList.remove('perio-cursor-active-cell');
    st.activeRowEl?.classList.remove('perio-cursor-active-row');
    st.activeFdiEl?.classList.remove('perio-cursor-active-fdi');
    if (st.activeOutlineEl) {
      st.activeOutlineEl.classList.remove('is-visible');
    }
    st.activeEl = null;
    st.activeRowEl = null;
    st.activeFdiEl = null;
    st.activeOutlineEl = null;
    st.archEl = null;
    st.archIndex = -1;
    st.fdi = null;
    st.rowKey = null;
    st.span = null;
    st.outlineKey = null;
    lastManualKeyRef.current = null;
  }, []);

  const applyCursor = useCallback((el: Element | null, forceMeasure = false, fromExternal = false) => {
    const boardEl = boardRef.current;
    if (!cursorEnabled || !boardEl) {
      clearCursor();
      return;
    }
    const target = resolveCursorTargetFromElement(el, boardEl);
    if (!target || !(el instanceof HTMLElement)) {
      clearCursor();
      return;
    }

    const st = cursorStateRef.current;
    const manualKey = `${target.fdi}|${target.rowKey}|${target.siteIndex ?? ''}`;
    if (!fromExternal && manualKey !== lastManualKeyRef.current) {
      lastManualKeyRef.current = manualKey;
      onManualCursorChangeRef.current?.(target);
    } else if (fromExternal) {
      lastManualKeyRef.current = manualKey;
    }
    if (!forceMeasure && st.activeEl === el) return;

    const rowEl = el.closest<HTMLElement>('.perio-arch-row[data-row-key]');
    const archEl = rowEl?.closest<HTMLElement>('.perio-arch-block');
    if (!rowEl || !archEl) {
      clearCursor();
      return;
    }

    // 1. Active site cell highlight (O(1) toggle)
    if (st.activeEl !== el) {
      st.activeEl?.classList.remove('perio-cursor-active-cell');
      el.classList.add('perio-cursor-active-cell');
      st.activeEl = el;
    }

    // 2. Active metric row soft blue band + pill label (O(1) toggle)
    if (st.activeRowEl !== rowEl) {
      st.activeRowEl?.classList.remove('perio-cursor-active-row');
      rowEl.classList.add('perio-cursor-active-row');
      st.activeRowEl = rowEl;
    }

    const archChanged = st.archEl !== archEl;
    const fdiChanged = st.fdi !== target.fdi;
    const rowKeyChanged = st.rowKey !== target.rowKey;

    // 3. Active FDI badge (O(1) toggle, only queried when arch or FDI changes)
    if (forceMeasure || archChanged || fdiChanged) {
      const fdiRow = archEl.querySelector<HTMLElement>('.perio-arch-row[data-row-kind="fdi"]');
      const nextFdiEl = fdiRow?.querySelector<HTMLElement>(`.perio-tooth-cell[data-fdi="${target.fdi}"]`) ?? null;
      if (st.activeFdiEl !== nextFdiEl) {
        st.activeFdiEl?.classList.remove('perio-cursor-active-fdi');
        nextFdiEl?.classList.add('perio-cursor-active-fdi');
        st.activeFdiEl = nextFdiEl;
      }
    }

    // 4. Column outline (cached by arch + FDI + row span so intra-tooth / same-side moves do 0 layout reads)
    const archIndex = archEl.getAttribute('data-arch') === 'lower' ? 1 : 0;
    let span = st.span;
    if (forceMeasure || archChanged || rowKeyChanged) {
      let metas = st.archMetasCache.get(archEl);
      if (!metas || forceMeasure) {
        metas = readArchRowMetas(archEl);
        st.archMetasCache.set(archEl, metas);
      }
      span = computeCursorColumnSpan(metas, target.rowKey, chartDisplayMode);
      st.span = span;
    }

    const nextOutlineEl = archChanged || !st.activeOutlineEl
      ? archEl.querySelector<HTMLElement>('[data-cursor-outline="true"]')
      : st.activeOutlineEl;
    if (st.activeOutlineEl && st.activeOutlineEl !== nextOutlineEl) {
      st.activeOutlineEl.classList.remove('is-visible');
    }
    st.activeOutlineEl = nextOutlineEl;
    st.archEl = archEl;
    st.archIndex = archIndex;
    st.fdi = target.fdi;
    st.rowKey = target.rowKey;

    if (!forceMeasure) {
      ensureCursorToothVisible(scrollerRef.current, rowEl, target.fdi, hideRowLabels);
    }

    if (!nextOutlineEl || !span) {
      nextOutlineEl?.classList.remove('is-visible');
      st.outlineKey = null;
      return;
    }

    const nextOutlineKey = cursorOutlineCacheKey(archIndex, target.fdi, span, target.rowKey);
    if (!forceMeasure && st.outlineKey === nextOutlineKey) {
      return;
    }

    const measured = measureArchColumn(archEl, target.fdi, span.startRowKey, span.endRowKey);
    if (!measured) {
      nextOutlineEl.classList.remove('is-visible');
      st.outlineKey = null;
      return;
    }
    const { colRect, teethEl } = measured;
    const archWidth = archEl.offsetWidth;
    const rowRect: CursorBoxRect = {
      top: rowEl.offsetTop,
      left: 0,
      // Row band ends at the last tooth, not the (possibly wider) container.
      width: teethEl.offsetLeft + teethEl.offsetWidth,
      height: rowEl.offsetHeight,
    };
    paintCursorOutline(nextOutlineEl, colRect, rowRect, archWidth, archEl.offsetHeight);
    st.outlineKey = nextOutlineKey;
  }, [chartDisplayMode, clearCursor, cursorEnabled, hideRowLabels]);

  const applyExternalCursor = useCallback((pos: PerioCursorPosition | null, forceMeasure = false) => {
    const boardEl = boardRef.current;
    if (!cursorEnabled || !boardEl) {
      clearCursor();
      return;
    }
    if (!pos) {
      const st = cursorStateRef.current;
      const touchEl = st.touchActiveEl;
      if (touchEl && touchEl.isConnected && boardEl.contains(touchEl)) {
        applyCursor(touchEl, forceMeasure, true);
      } else if (document.activeElement && boardEl.contains(document.activeElement)) {
        applyCursor(document.activeElement, forceMeasure, true);
      } else {
        clearCursor();
      }
      return;
    }

    const el = findCursorElement(boardEl, pos);
    const st = cursorStateRef.current;
    if (el) {
      if (el !== st.activeEl) {
        suppressingExternalRef.current = true;
        try {
          touchKeypadCloseRef.current?.();
          if (
            document.activeElement instanceof HTMLElement &&
            boardEl.contains(document.activeElement) &&
            document.activeElement !== el
          ) {
            document.activeElement.blur();
          }
        } finally {
          suppressingExternalRef.current = false;
        }
      }
      applyCursor(el, forceMeasure, true);
      return;
    }

    const fallback = findCursorRowFallback(boardEl, pos);
    if (!fallback) {
      clearCursor();
      return;
    }

    suppressingExternalRef.current = true;
    try {
      touchKeypadCloseRef.current?.();
      if (document.activeElement instanceof HTMLElement && boardEl.contains(document.activeElement)) {
        document.activeElement.blur();
      }
    } finally {
      suppressingExternalRef.current = false;
    }
    st.activeEl?.classList.remove('perio-cursor-active-cell');
    st.activeEl = null;

    const { archEl, rowEl } = fallback;
    const rowKey = rowEl.getAttribute('data-row-key');
    if (!rowKey) {
      clearCursor();
      return;
    }
    if (st.activeRowEl !== rowEl) {
      st.activeRowEl?.classList.remove('perio-cursor-active-row');
      rowEl.classList.add('perio-cursor-active-row');
      st.activeRowEl = rowEl;
    }
    const fdiRow = archEl.querySelector<HTMLElement>('.perio-arch-row[data-row-kind="fdi"]');
    const nextFdiEl = fdiRow?.querySelector<HTMLElement>(`.perio-tooth-cell[data-fdi="${pos.fdi}"]`) ?? null;
    if (st.activeFdiEl !== nextFdiEl) {
      st.activeFdiEl?.classList.remove('perio-cursor-active-fdi');
      nextFdiEl?.classList.add('perio-cursor-active-fdi');
      st.activeFdiEl = nextFdiEl;
    }

    const archIndex = archEl.getAttribute('data-arch') === 'lower' ? 1 : 0;
    let metas = st.archMetasCache.get(archEl);
    if (!metas || forceMeasure) {
      metas = readArchRowMetas(archEl);
      st.archMetasCache.set(archEl, metas);
    }
    const span = computeCursorColumnSpan(metas, rowKey, chartDisplayMode);
    const nextOutlineEl = archEl.querySelector<HTMLElement>('[data-cursor-outline="true"]');
    if (st.activeOutlineEl && st.activeOutlineEl !== nextOutlineEl) {
      st.activeOutlineEl.classList.remove('is-visible');
    }
    st.activeOutlineEl = nextOutlineEl;
    st.archEl = archEl;
    st.archIndex = archIndex;
    st.fdi = pos.fdi;
    st.rowKey = rowKey;
    st.span = span;
    lastManualKeyRef.current = `${pos.fdi}|${rowKey}|${pos.siteIndex ?? ''}`;

    if (!forceMeasure) {
      ensureCursorToothVisible(scrollerRef.current, rowEl, pos.fdi, hideRowLabels);
    }

    if (!nextOutlineEl || !span) {
      nextOutlineEl?.classList.remove('is-visible');
      st.outlineKey = null;
      return;
    }
    const measured = measureArchColumn(archEl, pos.fdi, span.startRowKey, span.endRowKey);
    if (!measured) {
      nextOutlineEl.classList.remove('is-visible');
      st.outlineKey = null;
      return;
    }
    const { colRect, teethEl } = measured;
    const rowRect: CursorBoxRect = {
      top: rowEl.offsetTop,
      left: 0,
      width: teethEl.offsetLeft + teethEl.offsetWidth,
      height: rowEl.offsetHeight,
    };
    paintCursorOutline(nextOutlineEl, colRect, rowRect, archEl.offsetWidth, archEl.offsetHeight);
    st.outlineKey = cursorOutlineCacheKey(archIndex, pos.fdi, span, rowKey);
  }, [applyCursor, chartDisplayMode, clearCursor, cursorEnabled, hideRowLabels]);

  const handleTouchActiveElement = useCallback((el: HTMLElement | null) => {
    if (suppressingExternalRef.current) return;
    const st = cursorStateRef.current;
    st.touchActiveEl = el;
    if (el) {
      applyCursor(el);
    } else if (externalCursorRef.current) {
      applyExternalCursor(externalCursorRef.current, false);
    } else if (document.activeElement && boardRef.current?.contains(document.activeElement)) {
      applyCursor(document.activeElement);
    } else {
      clearCursor();
    }
  }, [applyCursor, applyExternalCursor, clearCursor]);

  const layoutSig = `${chartDisplayMode}|${items.join(',')}|${hideToothChart ? 1 : 0}|${invertLingual ? 1 : 0}|${showCalRow ? 1 : 0}|${hideRowLabels ? 1 : 0}|${upperRight.join(',')}|${upperLeft.join(',')}|${lowerRight.join(',')}|${lowerLeft.join(',')}`;
  const externalCursorKey = externalCursor
    ? `${externalCursor.fdi}|${externalCursor.row}|${externalCursor.side ?? ''}|${externalCursor.siteIndex ?? ''}`
    : '';

  useEffect(() => {
    const boardEl = boardRef.current;
    if (!cursorEnabled || !boardEl) {
      clearCursor();
      return undefined;
    }

    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof Element) applyCursor(e.target);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (suppressingExternalRef.current) return;
      if (!shouldClearCursorOnFocusOut(e.relatedTarget, boardEl)) return;
      const touchEl = cursorStateRef.current.touchActiveEl;
      if (touchEl && touchEl.isConnected && boardEl.contains(touchEl)) {
        applyCursor(touchEl);
        return;
      }
      if (externalCursorRef.current) {
        applyExternalCursor(externalCursorRef.current, false);
        return;
      }
      clearCursor();
    };
    let raf = 0;
    const onResize = () => {
      const current = cursorStateRef.current.activeEl;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (externalCursorRef.current) {
          applyExternalCursor(externalCursorRef.current, true);
        } else if (current && current.isConnected) {
          applyCursor(current, true);
        } else {
          clearCursor();
        }
      });
    };

    boardEl.addEventListener('focusin', onFocusIn);
    boardEl.addEventListener('focusout', onFocusOut);
    window.addEventListener('resize', onResize);

    if (externalCursorRef.current) {
      applyExternalCursor(externalCursorRef.current, true);
    } else if (document.activeElement && boardEl.contains(document.activeElement)) {
      applyCursor(document.activeElement, true);
    }

    return () => {
      cancelAnimationFrame(raf);
      boardEl.removeEventListener('focusin', onFocusIn);
      boardEl.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('resize', onResize);
      clearCursor();
    };
  }, [applyCursor, applyExternalCursor, clearCursor, cursorEnabled]);

  useEffect(() => {
    const st = cursorStateRef.current;
    st.archMetasCache.clear();
    st.outlineKey = null;
    if (!cursorEnabled) {
      clearCursor();
      return;
    }
    if (externalCursorRef.current) {
      applyExternalCursor(externalCursorRef.current, true);
      return;
    }
    const candidate = st.activeEl && st.activeEl.isConnected
      ? st.activeEl
      : st.touchActiveEl && st.touchActiveEl.isConnected
        ? st.touchActiveEl
        : document.activeElement;
    if (candidate && boardRef.current?.contains(candidate)) {
      applyCursor(candidate, true);
    } else {
      clearCursor();
    }
  }, [applyCursor, applyExternalCursor, clearCursor, cursorEnabled, layoutSig]);

  useEffect(() => {
    if (!cursorEnabled) return;
    if (externalCursorRef.current) {
      applyExternalCursor(externalCursorRef.current, false);
    } else {
      const st = cursorStateRef.current;
      const touchEl = st.touchActiveEl;
      if (touchEl && touchEl.isConnected && boardRef.current?.contains(touchEl)) {
        applyCursor(touchEl, false, true);
      } else if (document.activeElement && boardRef.current?.contains(document.activeElement)) {
        applyCursor(document.activeElement, false, true);
      } else {
        clearCursor();
      }
    }
  }, [applyCursor, applyExternalCursor, clearCursor, cursorEnabled, externalCursorKey]);

  return (
  <PerioI18nProvider locale={locale ?? outer.locale} messages={locale || messages ? messages : outer.messages}>
  <EntryOrderProvider entryOrder={entryOrder} visibleItems={items}>
  <TouchKeypadProvider
    key={readOnly ? 'readonly' : 'editable'}
    enabled={!readOnly}
    onActiveElementChange={cursorEnabled ? handleTouchActiveElement : undefined}
    closeRef={touchKeypadCloseRef}
  >
    <ToothTypePickerHost enabled={!readOnly}>
    <div
      ref={boardRef}
      className={`perio-section${chartDisplayMode === 'anatomic' ? ' perio-display-anatomic' : ''}${chartOnly ? ' perio-chart-only' : ''}${cursorEnabled ? ' perio-cursor-enabled' : ''}`}
    >
      <div
        ref={scrollerRef}
        style={{
          overflowX: hideRowLabels ? 'visible' : 'auto',
          paddingTop: 2,
          paddingBottom: 16,
          scrollPaddingLeft: hideRowLabels ? undefined : 'calc(var(--perio-row-label-width, 80px) + 8px)',
          scrollPaddingRight: hideRowLabels ? undefined : 8,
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
          chartDisplayMode={chartDisplayMode}
          hideToothChart={hideToothChart}
          visibleItems={items}
          chartOnly={chartOnly}
          cursorEnabled={cursorEnabled}
          selectedTooth={selectedTooth}
          onToothSelect={onToothSelect}
          uncertainByTooth={uncertainByTooth}
          onToothChange={onToothChange}
        />
        )}
        {showUpper && showLower && (
        <div
          className={`perio-arch-divider${hideRowLabels ? ' no-labels' : ''}`}
          style={{ width: (upperRight.length + upperLeft.length) * TOOTH_COL_WIDTH + (upperLeft.length > 0 ? 1 : 0) }}
        />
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
          chartDisplayMode={chartDisplayMode}
          hideToothChart={hideToothChart}
          visibleItems={items}
          chartOnly={chartOnly}
          cursorEnabled={cursorEnabled}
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
