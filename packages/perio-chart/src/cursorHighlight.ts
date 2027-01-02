import type { ChartDisplayMode } from './types';

export type PerioCursorRowKind = 'pd' | 'rec' | 'ktw' | 'bop' | 'sup' | 'plq' | 'furc' | 'mob';

export interface PerioCursorPosition {
  /** FDI tooth number (e.g. 16). */
  fdi: number;
  /** Row kind from ArchRowSpec. */
  row: PerioCursorRowKind;
  /** Side of the arch for side-scoped rows; omitted for 'mob'. */
  side?: 'buccal' | 'lingual';
  /** Storage site index (0/1/2 for 3-site rows; 0/1 for upper molar palatal furc; 0 for single-cell rows). */
  siteIndex?: number;
}

export interface CursorTarget {
  /** FDI tooth number (e.g. 16). */
  fdi: number;
  /** Row key from ArchRowSpec (e.g. 'top-pd', 'bottom-bop', 'mob'). */
  rowKey: string;
  /** Row kind from ArchRowSpec (e.g. 'pd', 'rec', 'ktw', 'bop', 'sup', 'plq', 'furc', 'mob'). */
  row: string;
  /** Side of the arch for side-scoped rows; undefined for tooth-level rows like 'mob'. */
  side?: 'buccal' | 'lingual';
  /** Storage site index parsed from data-site-index when present. */
  siteIndex?: number;
}

export interface CursorColumnSpan {
  startRowIndex: number;
  endRowIndex: number;
  startRowKey: string;
  endRowKey: string;
  includesFdi: boolean;
}

export interface CursorGeometryInput {
  startRowTop: number;
  endRowTop: number;
  endRowHeight: number;
  teethOffsetLeft: number;
  cellOffsetLeft: number;
  cellOffsetWidth: number;
}

export interface CursorBoxRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface CursorRowMeta {
  key: string;
  row: string;
  side?: 'buccal' | 'lingual';
}

/**
 * Derive the vertical row span for the active tooth's column outline.
 * - Classic mode: the blue frame wraps the whole tooth — every row of the
 *   arch, buccal and lingual/palatal alike (entry rows, both tooth-chart
 *   SVG rows, FDI and mobility).
 * - Anatomic mode (Decision 1丙): tooth-chart rows are unequal-width while
 *   input rows stay equal-width, so the cursor frame covers only the input
 *   grid rows of the active side (buccal OR lingual/palatal), never the SVG
 *   rows and never both sides at once. For tooth-level rows like 'mob', it
 *   covers only that input row.
 * Non-entry rows ('svg', 'fdi') or unknown keys return null.
 */
export function computeCursorColumnSpan(
  rows: readonly CursorRowMeta[],
  activeRowKey: string,
  chartDisplayMode: ChartDisplayMode = 'classic',
): CursorColumnSpan | null {
  const activeIdx = rows.findIndex((r) => r.key === activeRowKey);
  if (activeIdx < 0) return null;

  const active = rows[activeIdx];
  if (active.row === 'svg' || active.row === 'fdi') return null;

  if (chartDisplayMode === 'anatomic') {
    if (active.side === 'buccal' || active.side === 'lingual') {
      let startRowIndex = -1;
      let endRowIndex = -1;
      for (let i = 0; i < rows.length; i += 1) {
        const candidate = rows[i];
        if (candidate.side === active.side && candidate.row !== 'svg') {
          if (startRowIndex < 0) startRowIndex = i;
          endRowIndex = i;
        }
      }
      if (startRowIndex < 0 || endRowIndex < 0) return null;
      return {
        startRowIndex,
        endRowIndex,
        startRowKey: rows[startRowIndex].key,
        endRowKey: rows[endRowIndex].key,
        includesFdi: false,
      };
    }
    return {
      startRowIndex: activeIdx,
      endRowIndex: activeIdx,
      startRowKey: active.key,
      endRowKey: active.key,
      includesFdi: false,
    };
  }

  return {
    startRowIndex: 0,
    endRowIndex: rows.length - 1,
    startRowKey: rows[0].key,
    endRowKey: rows[rows.length - 1].key,
    includesFdi: rows.some((r) => r.row === 'fdi'),
  };
}

/**
 * Pure geometry helper computing the absolute column-outline rect within an ArchRow.
 * Uses static layout offsets so horizontal scrolling and sticky row labels never skew it.
 */
export function computeCursorColumnRect(input: CursorGeometryInput): CursorBoxRect {
  const top = input.startRowTop;
  const bottom = input.endRowTop + input.endRowHeight;
  return {
    top,
    left: input.teethOffsetLeft + input.cellOffsetLeft,
    width: Math.max(0, input.cellOffsetWidth),
    height: Math.max(0, bottom - top),
  };
}

/**
 * Build a stable cache key for the union outline geometry. The column span is
 * identical across metrics/sides of the same tooth, but the active row band
 * moves with the metric, so the row key is part of the key: moving between
 * sites of the same row needs no DOM layout reads, switching row/tooth does.
 */
export function cursorOutlineCacheKey(
  archIndex: number,
  fdi: number,
  span: CursorColumnSpan,
  rowKey?: string,
): string {
  return `${archIndex}|${fdi}|${span.startRowKey}|${span.endRowKey}|${rowKey ?? ''}`;
}

/**
 * SVG path for the union (cross) outline of the active tooth column and the
 * active metric row. The perimeter traces only the outside of the union:
 * there are no internal edges where row and column intersect, so a shadow
 * cast from this shape (clipped to outside the union) never falls into the
 * intersection or inside the frame. Assumes the column lies within the row
 * horizontally and the row within the column vertically (always true here:
 * the column spans the whole arch height, the row the whole arch width);
 * degenerate cases (row at the very top/bottom) still produce a valid path.
 */
export function computeCursorUnionPath(col: CursorBoxRect, row: CursorBoxRect): string {
  const cx0 = col.left;
  const cx1 = col.left + col.width;
  const cy0 = col.top;
  const cy1 = col.top + col.height;
  const rx0 = row.left;
  const rx1 = row.left + row.width;
  const ry0 = row.top;
  const ry1 = row.top + row.height;
  const pts: Array<[number, number]> = [
    [cx0, cy0],
    [cx1, cy0],
    [cx1, ry0],
    [rx1, ry0],
    [rx1, ry1],
    [cx1, ry1],
    [cx1, cy1],
    [cx0, cy1],
    [cx0, ry1],
    [rx0, ry1],
    [rx0, ry0],
    [cx0, ry0],
  ];
  return `${pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ')} Z`;
}

/**
 * SVG path for the visible frame: the column rect and the row rect drawn as
 * two full rectangles, so the edges where row and column intersect stay
 * visible (unlike the union perimeter used for the shadow, which has no
 * internal edges). Shadow/clip still use computeCursorUnionPath, so no
 * shadow falls into the intersection.
 */
/** SVG path for a single rectangle (selected-tooth column outline). */
export function computeCursorRectPath(r: CursorBoxRect): string {
  return `M${r.left},${r.top} H${r.left + r.width} V${r.top + r.height} H${r.left} Z`;
}

export function computeCursorFramePath(col: CursorBoxRect, row: CursorBoxRect): string {
  return `${computeCursorRectPath(col)} ${computeCursorRectPath(row)}`;
}

/**
 * Resolve a cursor target from a focused/activated DOM element inside the board.
 * Returns null if the element is outside the board, not an entry cell, disabled,
 * or lacks required arch-row / FDI metadata.
 */
export function resolveCursorTargetFromElement(
  el: Element | null,
  boardEl: Element | null,
): CursorTarget | null {
  if (!el || !boardEl || !boardEl.contains(el)) return null;
  if (!el.matches('[data-perio-entry="true"]')) return null;
  if (el.getAttribute('aria-disabled') === 'true' || el.getAttribute('tabindex') === '-1') {
    return null;
  }

  const toothCell = el.closest('.perio-tooth-cell[data-fdi]');
  const rowEl = el.closest('.perio-arch-row[data-row-key]');
  if (!toothCell || !rowEl) return null;

  const fdiRaw = toothCell.getAttribute('data-fdi');
  const fdi = fdiRaw ? Number(fdiRaw) : NaN;
  const rowKey = rowEl.getAttribute('data-row-key');
  const row = rowEl.getAttribute('data-row-kind');
  if (!Number.isInteger(fdi) || fdi <= 0 || !rowKey || !row) return null;

  const sideRaw = rowEl.getAttribute('data-row-side');
  const side: 'buccal' | 'lingual' | undefined =
    sideRaw === 'buccal' || sideRaw === 'lingual' ? sideRaw : undefined;

  const siteRaw = el.getAttribute('data-site-index');
  if (siteRaw !== null && /^\d+$/.test(siteRaw)) {
    const siteIndex = Number(siteRaw);
    return { fdi, rowKey, row, side, siteIndex };
  }

  return { fdi, rowKey, row, side };
}

function isEnabledEntryElement(el: Element | null): el is HTMLElement {
  if (!el || typeof (el as HTMLElement).getAttribute !== 'function') return false;
  if (el.getAttribute('aria-disabled') === 'true' || el.getAttribute('tabindex') === '-1') {
    return false;
  }
  return true;
}

/**
 * Locate the arch block + row element for an external cursor position.
 * Used both by findCursorElement and as a fallback outline anchor when a
 * tooth's cell is disabled/non-focusable.
 */
export function findCursorRowFallback(
  boardEl: Element | null,
  pos: PerioCursorPosition | null,
): { archEl: HTMLElement; rowEl: HTMLElement } | null {
  if (!boardEl || !pos || !Number.isInteger(pos.fdi) || pos.fdi <= 0) return null;
  const arch = pos.fdi < 30 ? 'upper' : 'lower';
  const archEl = boardEl.querySelector<HTMLElement>(`.perio-arch-block[data-arch="${arch}"]`);
  if (!archEl) return null;
  const rowSelector =
    pos.row !== 'mob' && pos.side
      ? `.perio-arch-row[data-row-kind="${pos.row}"][data-row-side="${pos.side}"]`
      : `.perio-arch-row[data-row-kind="${pos.row}"]`;
  const rowEl = archEl.querySelector<HTMLElement>(rowSelector);
  if (!rowEl) return null;
  return { archEl, rowEl };
}

/**
 * Locate the DOM entry element matching a controlled cursor position.
 * Prefers the exact data-site-index cell when enabled; falls back to the
 * first enabled entry cell inside the tooth cell (e.g. lingual PI / KTW /
 * single-cell FURC).
 */
export function findCursorElement(
  boardEl: Element | null,
  pos: PerioCursorPosition | null,
): HTMLElement | null {
  const rowHit = findCursorRowFallback(boardEl, pos);
  if (!rowHit || !pos) return null;
  const toothCell = rowHit.rowEl.querySelector<HTMLElement>(`.perio-tooth-cell[data-fdi="${pos.fdi}"]`);
  if (!toothCell) return null;

  if (pos.siteIndex !== undefined && Number.isInteger(pos.siteIndex) && pos.siteIndex >= 0) {
    const exact = toothCell.querySelector<HTMLElement>(
      `[data-perio-entry="true"][data-site-index="${pos.siteIndex}"]`,
    );
    if (isEnabledEntryElement(exact)) return exact;
  }

  const all = toothCell.querySelectorAll<HTMLElement>('[data-perio-entry="true"]');
  for (let i = 0; i < all.length; i += 1) {
    if (isEnabledEntryElement(all[i])) return all[i];
  }
  return null;
}

/** Compare a resolved DOM cursor target against an external cursor position. */
export function isSameCursorTarget(
  a: CursorTarget | null,
  b: PerioCursorPosition | null,
): boolean {
  if (!a || !b) return false;
  if (a.fdi !== b.fdi || a.row !== b.row) return false;
  if (b.row !== 'mob' && b.side && a.side !== b.side) return false;
  if (b.siteIndex !== undefined && a.siteIndex !== undefined && a.siteIndex !== b.siteIndex) {
    return false;
  }
  return true;
}

/**
 * Decide whether a focusout event should clear the cursor highlight.
 * Keep the cursor active when focus moves to another element inside the board
 * (prevents flicker before focusin) or into the floating touch keypad.
 */
export function shouldClearCursorOnFocusOut(
  nextFocused: EventTarget | null,
  boardEl: Element | null,
): boolean {
  if (nextFocused && typeof (nextFocused as Node).nodeType === 'number') {
    const node = nextFocused as Node;
    if (boardEl?.contains(node)) return false;
    if (typeof Element !== 'undefined' && node instanceof Element && node.closest('.perio-touch-keypad')) {
      return false;
    }
  }
  return true;
}

/**
 * Read ArchRowSpec metadata from a single ArchRow's direct child row elements.
 * Avoids scanning entry cells across the whole table.
 */
export function readArchRowMetas(archEl: Element): CursorRowMeta[] {
  const metas: CursorRowMeta[] = [];
  const children = archEl.children;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const key = child.getAttribute('data-row-key');
    const row = child.getAttribute('data-row-kind');
    if (!key || !row) continue;
    const sideRaw = child.getAttribute('data-row-side');
    metas.push({
      key,
      row,
      side: sideRaw === 'buccal' || sideRaw === 'lingual' ? sideRaw : undefined,
    });
  }
  return metas;
}

/**
 * Paint the outline into an overlay element. With a rowRect the shape is
 * the column ∪ row cross (entry cursor): the frame draws both rectangles
 * in full so intersection edges stay visible, while shadow/clip use the
 * union perimeter so no shadow falls into the intersection. Without a
 * rowRect the shape is the tooth column alone (selected-tooth indicator).
 */
export const paintCursorOutline = (
  el: HTMLElement,
  colRect: CursorBoxRect,
  rowRect: CursorBoxRect | null,
  archWidth: number,
  archHeight: number,
) => {
  const d = rowRect ? computeCursorUnionPath(colRect, rowRect) : computeCursorRectPath(colRect);
  el.setAttribute('width', String(archWidth));
  el.setAttribute('height', String(archHeight));
  el.querySelectorAll('[data-cursor-shadow]').forEach((p) => p.setAttribute('d', d));
  el.querySelector('[data-cursor-frame]')
    ?.setAttribute('d', rowRect ? computeCursorFramePath(colRect, rowRect) : d);
  // Even-odd clip: huge rect minus the shape = outside only.
  el.querySelector('[data-cursor-clip]')
    ?.setAttribute('d', `M-400,-400 H${archWidth + 400} V${archHeight + 400} H-400 Z ${d}`);
  el.classList.add('is-visible');
};

export const hideCursorOutline = (el: HTMLElement | null | undefined) => {
  el?.classList.remove('is-visible');
};

/**
 * Measure a tooth column rect within an arch block, spanning startRowKey
 * → endRowKey (whole arch for both the entry cursor and the selected
 * tooth). Returns the rect plus the teeth container (for row width), or
 * null when the tooth/rows are not rendered in this arch.
 */
export const measureArchColumn = (
  archEl: HTMLElement,
  fdi: number,
  startRowKey: string,
  endRowKey: string,
): { colRect: CursorBoxRect; teethEl: HTMLElement } | null => {
  const startRow = archEl.querySelector<HTMLElement>(`.perio-arch-row[data-row-key="${startRowKey}"]`);
  const endRow = archEl.querySelector<HTMLElement>(`.perio-arch-row[data-row-key="${endRowKey}"]`);
  const teethEl = startRow?.querySelector<HTMLElement>('.perio-arch-row-teeth');
  const colCell = teethEl?.querySelector<HTMLElement>(`.perio-tooth-cell[data-fdi="${fdi}"]`);
  if (!startRow || !endRow || !teethEl || !colCell) return null;
  return {
    teethEl,
    colRect: computeCursorColumnRect({
      startRowTop: startRow.offsetTop,
      endRowTop: endRow.offsetTop,
      endRowHeight: endRow.offsetHeight,
      teethOffsetLeft: teethEl.offsetLeft,
      cellOffsetLeft: colCell.offsetLeft,
      cellOffsetWidth: colCell.offsetWidth,
    }),
  };
};

export interface HorizontalScrollTargetInput {
  cellLeft: number;
  cellWidth: number;
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
  labelWidth: number;
  padding?: number;
}

/**
 * Pure static-coordinate helper for keeping a cursor tooth column inside the
 * horizontal scroll container's unobstructed area (right of the sticky label
 * column). Returns the new scrollLeft, or null when no scroll is needed.
 */
export function computeHorizontalScrollTarget(
  input: HorizontalScrollTargetInput,
): number | null {
  const {
    cellLeft,
    cellWidth,
    scrollLeft,
    clientWidth,
    scrollWidth,
    labelWidth,
    padding = 8,
  } = input;

  if (scrollWidth <= clientWidth + 1) return null;

  const safeLabelWidth = Math.max(0, labelWidth);
  const availWidth = clientWidth - safeLabelWidth;
  if (availWidth <= 0) return null;

  const safeCellWidth = Math.max(0, cellWidth);
  const cellRight = cellLeft + safeCellWidth;
  const effPad = availWidth >= safeCellWidth + padding * 2 ? padding : 0;

  const visibleLeft = scrollLeft + safeLabelWidth + effPad;
  const visibleRight = scrollLeft + clientWidth - effPad;

  let target = scrollLeft;
  if (cellLeft < visibleLeft) {
    target = cellLeft - safeLabelWidth - effPad;
  } else if (cellRight > visibleRight) {
    target = cellRight - clientWidth + effPad;
  } else {
    return null;
  }

  const maxScroll = Math.max(0, scrollWidth - clientWidth);
  target = Math.max(0, Math.min(maxScroll, target));
  if (Math.abs(target - scrollLeft) < 1) return null;
  return target;
}

/**
 * Instantly scroll the board's horizontal scroller so the cursor's full tooth
 * column is visible clear of the sticky left label column. Uses static layout
 * offsets (offsetLeft/offsetWidth) to avoid mid-scroll jitter.
 */
export function ensureCursorToothVisible(
  scrollerEl: HTMLElement | null,
  rowEl: HTMLElement | null,
  fdi: number,
  hideRowLabels: boolean,
  padding = 8,
): boolean {
  if (!scrollerEl || !rowEl) return false;
  if (scrollerEl.scrollWidth <= scrollerEl.clientWidth + 1) return false;

  const teethEl = rowEl.querySelector<HTMLElement>('.perio-arch-row-teeth');
  const toothCell = teethEl?.querySelector<HTMLElement>(`.perio-tooth-cell[data-fdi="${fdi}"]`);
  if (!teethEl || !toothCell) return false;

  const labelEl = hideRowLabels ? null : rowEl.querySelector<HTMLElement>('.perio-arch-row-label');
  const labelWidth = labelEl ? labelEl.offsetWidth : 0;

  const target = computeHorizontalScrollTarget({
    cellLeft: teethEl.offsetLeft + toothCell.offsetLeft,
    cellWidth: toothCell.offsetWidth,
    scrollLeft: scrollerEl.scrollLeft,
    clientWidth: scrollerEl.clientWidth,
    scrollWidth: scrollerEl.scrollWidth,
    labelWidth,
    padding,
  });

  if (target === null) return false;
  scrollerEl.scrollLeft = target;
  return true;
}
