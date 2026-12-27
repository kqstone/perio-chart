import { hasKtwData, hasSupData, type ChartData } from './types';

/**
 * Entry items that can be shown/hidden per chart. Hiding an item removes
 * its entry rows, its tooth-chart markers and its print rows; the recorded
 * data is kept and reappears when the item is shown again.
 */
export type PerioItem = 'pd' | 'gm' | 'bop' | 'pi' | 'mob' | 'furc' | 'ktw' | 'sup';

/**
 * Default visible items when a chart has no saved `visible_items`.
 * Deliberately excludes `ktw` and `sup` so existing charts keep zero layout
 * regression and stay within one A4 print page unless opted in or carrying data.
 */
export const DEFAULT_PERIO_ITEMS: readonly PerioItem[] = ['pd', 'gm', 'bop', 'pi', 'mob', 'furc'];

export const ALL_PERIO_ITEMS: readonly PerioItem[] = [
  'pd',
  'gm',
  'bop',
  'pi',
  'mob',
  'furc',
  'ktw',
  'sup',
];

export const PERIO_ITEM_LABELS: Record<PerioItem, string> = {
  pd: 'PD',
  gm: 'GM',
  bop: 'BOP',
  pi: 'PI',
  mob: 'MOB',
  furc: 'FURC',
  ktw: 'KTW',
  sup: 'SUP',
};

/**
 * Normalize a host-supplied visible-items value (e.g. from storage):
 * unknown entries are dropped, order follows ALL_PERIO_ITEMS, and an
 * empty/missing value falls back to DEFAULT_PERIO_ITEMS so legacy charts
 * without `visible_items` never gain extra rows or overflow A4 print.
 */
export function normalizeVisibleItems(
  items?: readonly string[] | null,
): PerioItem[] {
  if (!items || items.length === 0) return [...DEFAULT_PERIO_ITEMS];
  const wanted = new Set(items);
  const normalized = ALL_PERIO_ITEMS.filter((item) => wanted.has(item));
  return normalized.length > 0 ? normalized : [...DEFAULT_PERIO_ITEMS];
}

/** True when `items` matches DEFAULT_PERIO_ITEMS (can be persisted as `null`). */
export function isDefaultVisibleItems(items?: readonly PerioItem[] | null): boolean {
  const normalized = normalizeVisibleItems(items);
  return (
    normalized.length === DEFAULT_PERIO_ITEMS.length
    && DEFAULT_PERIO_ITEMS.every((item, idx) => normalized[idx] === item)
  );
}

/**
 * Auto-reveal `ktw` and/or `sup` when `chartData` contains recorded KTW
 * (including 0) or examined SUP (including all-false) data, preventing
 * hidden clinical data after load, import, or QR scan.
 */
export function autoRevealDataItems(
  items?: readonly string[] | null,
  chartData?: ChartData | null,
): PerioItem[] {
  const base = normalizeVisibleItems(items);
  if (!chartData) return base;
  const set = new Set<PerioItem>(base);
  if (hasKtwData(chartData)) set.add('ktw');
  if (hasSupData(chartData)) set.add('sup');
  return ALL_PERIO_ITEMS.filter((item) => set.has(item));
}
