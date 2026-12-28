import React, { memo, useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { ToothRowCell, ToothTypePickerHost } from './ToothColumn';
import { getArchRowSpecs, type ArchRowSpec } from './boardRows';
import {
  computeCursorColumnRect,
  computeCursorColumnSpan,
  computeCursorFramePath,
  computeCursorUnionPath,
  cursorOutlineCacheKey,
  readArchRowMetas,
  resolveCursorTargetFromElement,
  shouldClearCursorOnFocusOut,
  type CursorBoxRect,
  type CursorColumnSpan,
} from './cursorHighlight';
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

/**
 * Paint the union (active column ∪ active row) outline + outer shadow into
 * the arch overlay SVG. The shadow paths are the union shape blurred and
 * clipped to outside the union, so no shadow falls into the intersection or
 * inside the frame; the frame path is the union perimeter only.
 */
const setUnionOutline = (
  el: HTMLElement,
  colRect: CursorBoxRect,
  rowRect: CursorBoxRect,
  archWidth: number,
  archHeight: number,
) => {
  const d = computeCursorUnionPath(colRect, rowRect);
  el.setAttribute('width', String(archWidth));
  el.setAttribute('height', String(archHeight));
  el.querySelectorAll('[data-cursor-shadow]').forEach((p) => p.setAttribute('d', d));
  // Frame = column rect + row rect, so intersection edges stay visible;
  // shadow/clip keep the union shape (no shadow in the intersection).
  el.querySelector('[data-cursor-frame]')
    ?.setAttribute('d', computeCursorFramePath(colRect, rowRect));
  // Even-odd clip: huge rect minus the union = outside only.
  el.querySelector('[data-cursor-clip]')
    ?.setAttribute('d', `M-400,-400 H${archWidth + 400} V${archHeight + 400} H-400 Z ${d}`);
  el.classList.add('is-visible');
};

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

const ArchRow = memo(({ rightTeeth, leftTeeth, chartData, isUpper, hideRowLabels, showCalRow, readOnly, invertLingual, hideToothChart, visibleItems, chartOnly, cursorEnabled, selectedTooth, onToothSelect, uncertainByTooth, onToothChange }: {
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
  cursorEnabled: boolean;
  selectedTooth?: number | null;
  onToothSelect?: (fdi: number) => void;
  uncertainByTooth: ReturnType<typeof groupUncertainByTooth>;
  onToothChange: (fdi: number, field: keyof ToothData, value: ToothFieldValue) => void;
}) => {
  const { messages } = usePerioI18n();
  const cursorUid = useId().replace(/[^a-zA-Z0-9]/g, '');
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
    <div className="perio-arch-block" data-arch={isUpper ? 'upper' : 'lower'} style={{ display: 'flex', flexDirection: 'column', position: 'relative' }}>
      {rows.map((spec) => (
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
      {cursorEnabled && (
        <svg
          className="perio-cursor-union"
          data-cursor-outline="true"
          aria-hidden="true"
        >
          <defs>
            <filter id={`perio-cursor-blur-soft-${cursorUid}`} filterUnits="userSpaceOnUse" x="-120" y="-120" width="4000" height="3000">
              <feGaussianBlur stdDeviation="4.8" />
            </filter>
            <filter id={`perio-cursor-blur-tight-${cursorUid}`} filterUnits="userSpaceOnUse" x="-120" y="-120" width="4000" height="3000">
              <feGaussianBlur stdDeviation="2" />
            </filter>
            <clipPath id={`perio-cursor-clip-${cursorUid}`}>
              <path data-cursor-clip="true" clipRule="evenodd" d="" />
            </clipPath>
          </defs>
          <g clipPath={`url(#perio-cursor-clip-${cursorUid})`}>
            <path
              data-cursor-shadow="soft"
              className="perio-cursor-shadow-soft"
              transform="translate(0,3.25)"
              filter={`url(#perio-cursor-blur-soft-${cursorUid})`}
              d=""
            />
            <path
              data-cursor-shadow="tight"
              className="perio-cursor-shadow-tight"
              transform="translate(0,1.75)"
              filter={`url(#perio-cursor-blur-tight-${cursorUid})`}
              d=""
            />
          </g>
          <path data-cursor-frame="true" className="perio-cursor-frame" d="" />
        </svg>
      )}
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
  const cursorEnabled = !readOnly && !chartOnly;
  const boardRef = useRef<HTMLDivElement | null>(null);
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
  }, []);

  const applyCursor = useCallback((el: Element | null, forceMeasure = false) => {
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
      span = computeCursorColumnSpan(metas, target.rowKey);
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

    if (!nextOutlineEl || !span) {
      nextOutlineEl?.classList.remove('is-visible');
      st.outlineKey = null;
      return;
    }

    const nextOutlineKey = cursorOutlineCacheKey(archIndex, target.fdi, span, target.rowKey);
    if (!forceMeasure && st.outlineKey === nextOutlineKey) {
      return;
    }

    const startRow = archEl.querySelector<HTMLElement>(`.perio-arch-row[data-row-key="${span.startRowKey}"]`);
    const endRow = archEl.querySelector<HTMLElement>(`.perio-arch-row[data-row-key="${span.endRowKey}"]`);
    const teethEl = startRow?.querySelector<HTMLElement>('.perio-arch-row-teeth');
    const colCell = teethEl?.querySelector<HTMLElement>(`.perio-tooth-cell[data-fdi="${target.fdi}"]`);
    if (!startRow || !endRow || !teethEl || !colCell) {
      nextOutlineEl.classList.remove('is-visible');
      st.outlineKey = null;
      return;
    }

    const colRect = computeCursorColumnRect({
      startRowTop: startRow.offsetTop,
      endRowTop: endRow.offsetTop,
      endRowHeight: endRow.offsetHeight,
      teethOffsetLeft: teethEl.offsetLeft,
      cellOffsetLeft: colCell.offsetLeft,
      cellOffsetWidth: colCell.offsetWidth,
    });
    const archWidth = archEl.offsetWidth;
    const rowRect: CursorBoxRect = {
      top: rowEl.offsetTop,
      left: 0,
      // Row band ends at the last tooth, not the (possibly wider) container.
      width: teethEl.offsetLeft + teethEl.offsetWidth,
      height: rowEl.offsetHeight,
    };
    setUnionOutline(nextOutlineEl, colRect, rowRect, archWidth, archEl.offsetHeight);
    st.outlineKey = nextOutlineKey;
  }, [clearCursor, cursorEnabled]);

  const handleTouchActiveElement = useCallback((el: HTMLElement | null) => {
    const st = cursorStateRef.current;
    st.touchActiveEl = el;
    if (el) {
      applyCursor(el);
    } else if (document.activeElement && boardRef.current?.contains(document.activeElement)) {
      applyCursor(document.activeElement);
    } else {
      clearCursor();
    }
  }, [applyCursor, clearCursor]);

  const layoutSig = `${items.join(',')}|${hideToothChart ? 1 : 0}|${invertLingual ? 1 : 0}|${showCalRow ? 1 : 0}|${hideRowLabels ? 1 : 0}|${upperRight.join(',')}|${upperLeft.join(',')}|${lowerRight.join(',')}|${lowerLeft.join(',')}`;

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
      if (!shouldClearCursorOnFocusOut(e.relatedTarget, boardEl)) return;
      const touchEl = cursorStateRef.current.touchActiveEl;
      if (touchEl && touchEl.isConnected && boardEl.contains(touchEl)) {
        applyCursor(touchEl);
        return;
      }
      clearCursor();
    };
    let raf = 0;
    const onResize = () => {
      const current = cursorStateRef.current.activeEl;
      if (!current) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (current.isConnected) applyCursor(current, true);
        else clearCursor();
      });
    };

    boardEl.addEventListener('focusin', onFocusIn);
    boardEl.addEventListener('focusout', onFocusOut);
    window.addEventListener('resize', onResize);

    if (document.activeElement && boardEl.contains(document.activeElement)) {
      applyCursor(document.activeElement, true);
    }

    return () => {
      cancelAnimationFrame(raf);
      boardEl.removeEventListener('focusin', onFocusIn);
      boardEl.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('resize', onResize);
      clearCursor();
    };
  }, [applyCursor, clearCursor, cursorEnabled]);

  useEffect(() => {
    const st = cursorStateRef.current;
    st.archMetasCache.clear();
    st.outlineKey = null;
    if (!cursorEnabled) {
      clearCursor();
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
  }, [applyCursor, clearCursor, cursorEnabled, layoutSig]);

  return (
  <PerioI18nProvider locale={locale ?? outer.locale} messages={locale || messages ? messages : outer.messages}>
  <EntryOrderProvider entryOrder={entryOrder} visibleItems={items}>
  <TouchKeypadProvider
    key={readOnly ? 'readonly' : 'editable'}
    enabled={!readOnly}
    onActiveElementChange={cursorEnabled ? handleTouchActiveElement : undefined}
  >
    <ToothTypePickerHost enabled={!readOnly}>
    <div
      ref={boardRef}
      className={`perio-section${chartOnly ? ' perio-chart-only' : ''}${cursorEnabled ? ' perio-cursor-enabled' : ''}`}
    >
      <div
        style={{
          overflowX: hideRowLabels ? 'visible' : 'auto',
          paddingTop: 2,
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
          cursorEnabled={cursorEnabled}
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
