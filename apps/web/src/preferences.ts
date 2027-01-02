/**
 * Per-user display preferences, persisted in localStorage keyed by user id
 * (web account id / desktop local user id), so accounts sharing one device
 * keep separate settings. Defaults: normal lingual display, tooth chart
 * shown on the entry page.
 */
import {
  DEFAULT_ENTRY_ORDER,
  DEFAULT_PERIO_ITEMS,
  normalizeEntryOrder,
  normalizeVisibleItems,
  type ChartDisplayMode,
  type EntryOrderConfig,
  type PerioItem,
} from '@kqstone/perio-chart';

export interface DisplayPreferences {
  /** Chart display style: 'classic' (default) or 'anatomic' (curved CEJ/GM/PD). */
  chartDisplayMode: ChartDisplayMode;
  /** Legacy inverted lingual tooth chart + mirrored lingual entry rows. */
  invertLingual: boolean;
  /** Hide tooth-chart rows on the entry page only (print unaffected). */
  hideToothChart: boolean;
  /** Hide the entry-items selector float; saved visibleItems still apply. */
  hideEntryItemsPanel: boolean;
  /** Indicators preselected on every newly created chart. */
  defaultEntryItems: PerioItem[];
  /** Custom entry progression habit (scope, quadrant order, flow, metric order). */
  entryOrder: EntryOrderConfig;
}

export const DEFAULT_PREFERENCES: DisplayPreferences = {
  chartDisplayMode: 'classic',
  invertLingual: false,
  hideToothChart: false,
  hideEntryItemsPanel: false,
  defaultEntryItems: [...DEFAULT_PERIO_ITEMS],
  entryOrder: normalizeEntryOrder(DEFAULT_ENTRY_ORDER),
};

export function normalizeChartDisplayMode(mode: unknown): ChartDisplayMode {
  return mode === 'anatomic' ? 'anatomic' : 'classic';
}

export function normalizeDefaultEntryItems(items?: readonly string[] | null): PerioItem[] {
  return normalizeVisibleItems(items);
}

const keyFor = (userId: string) => `perio_display_prefs:${userId}`;

export function loadPreferences(userId: string | null | undefined): DisplayPreferences {
  if (!userId) return DEFAULT_PREFERENCES;
  try {
    const raw = localStorage.getItem(keyFor(userId));
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<DisplayPreferences>;
    return {
      chartDisplayMode: normalizeChartDisplayMode(parsed.chartDisplayMode),
      invertLingual: parsed.invertLingual === true,
      hideToothChart: parsed.hideToothChart === true,
      hideEntryItemsPanel: parsed.hideEntryItemsPanel === true,
      defaultEntryItems: normalizeDefaultEntryItems(parsed.defaultEntryItems),
      entryOrder: normalizeEntryOrder(parsed.entryOrder),
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(userId: string, prefs: DisplayPreferences): void {
  try {
    localStorage.setItem(keyFor(userId), JSON.stringify(prefs));
  } catch {
    // Storage unavailable (private mode etc.): preferences just won't persist.
  }
}
