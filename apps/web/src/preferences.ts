/**
 * Per-user display preferences, persisted in localStorage keyed by user id
 * (web account id / desktop local user id), so accounts sharing one device
 * keep separate settings. Defaults: normal lingual display, tooth chart
 * shown on the entry page.
 */
import {
  DEFAULT_PERIO_ITEMS,
  normalizeVisibleItems,
  type PerioItem,
} from '@kqstone/perio-chart';

export interface DisplayPreferences {
  /** Legacy inverted lingual tooth chart + mirrored lingual entry rows. */
  invertLingual: boolean;
  /** Hide tooth-chart rows on the entry page only (print unaffected). */
  hideToothChart: boolean;
  /** Hide the entry-items selector float; saved visibleItems still apply. */
  hideEntryItemsPanel: boolean;
  /** Indicators preselected on every newly created chart. */
  defaultEntryItems: PerioItem[];
}

export const DEFAULT_PREFERENCES: DisplayPreferences = {
  invertLingual: false,
  hideToothChart: false,
  hideEntryItemsPanel: false,
  defaultEntryItems: [...DEFAULT_PERIO_ITEMS],
};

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
      invertLingual: parsed.invertLingual === true,
      hideToothChart: parsed.hideToothChart === true,
      hideEntryItemsPanel: parsed.hideEntryItemsPanel === true,
      defaultEntryItems: normalizeDefaultEntryItems(parsed.defaultEntryItems),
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
