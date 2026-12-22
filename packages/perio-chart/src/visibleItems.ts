/**
 * Entry items that can be shown/hidden per chart. Hiding an item removes
 * its entry rows, its tooth-chart markers and its print rows; the recorded
 * data is kept and reappears when the item is shown again.
 */
export type PerioItem = 'pd' | 'gm' | 'bop' | 'pi' | 'mob' | 'furc';

export const ALL_PERIO_ITEMS: readonly PerioItem[] = ['pd', 'gm', 'bop', 'pi', 'mob', 'furc'];

export const PERIO_ITEM_LABELS: Record<PerioItem, string> = {
  pd: 'PD',
  gm: 'GM',
  bop: 'BOP',
  pi: 'PI',
  mob: 'MOB',
  furc: 'FURC',
};

/**
 * Normalize a host-supplied visible-items value (e.g. from storage):
 * unknown entries are dropped, order follows ALL_PERIO_ITEMS, and an
 * empty/missing value means "show everything" so a chart can never end
 * up with no entry rows at all.
 */
export function normalizeVisibleItems(
  items?: readonly string[] | null,
): PerioItem[] {
  if (!items || items.length === 0) return [...ALL_PERIO_ITEMS];
  const wanted = new Set(items);
  const normalized = ALL_PERIO_ITEMS.filter((item) => wanted.has(item));
  return normalized.length > 0 ? normalized : [...ALL_PERIO_ITEMS];
}
