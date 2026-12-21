/**
 * Per-user display preferences, persisted in localStorage keyed by user id
 * (web account id / desktop local user id), so accounts sharing one device
 * keep separate settings. Defaults: normal lingual display, tooth chart
 * shown on the entry page.
 */
export interface DisplayPreferences {
  /** Legacy inverted lingual tooth chart + mirrored lingual entry rows. */
  invertLingual: boolean;
  /** Hide tooth-chart rows on the entry page only (print unaffected). */
  hideToothChart: boolean;
}

export const DEFAULT_PREFERENCES: DisplayPreferences = {
  invertLingual: false,
  hideToothChart: false,
};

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
