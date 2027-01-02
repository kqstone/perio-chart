import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  normalizeChartDisplayMode,
  normalizeDefaultEntryItems,
  savePreferences,
} from '../src/preferences';

describe('display preferences', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaults chartDisplayMode to classic (Decision 2A)', () => {
    expect(DEFAULT_PREFERENCES.chartDisplayMode).toBe('classic');
    expect(normalizeChartDisplayMode('anatomic')).toBe('anatomic');
    expect(normalizeChartDisplayMode('classic')).toBe('classic');
    expect(normalizeChartDisplayMode('unknown')).toBe('classic');
    expect(normalizeChartDisplayMode(undefined)).toBe('classic');
  });

  it('persists chartDisplayMode per user in localStorage without affecting other users', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });

    expect(loadPreferences('user-a').chartDisplayMode).toBe('classic');

    savePreferences('user-a', {
      ...DEFAULT_PREFERENCES,
      chartDisplayMode: 'anatomic',
      invertLingual: true,
    });

    const loadedA = loadPreferences('user-a');
    expect(loadedA.chartDisplayMode).toBe('anatomic');
    expect(loadedA.invertLingual).toBe(true);
    expect(loadPreferences('user-b').chartDisplayMode).toBe('classic');

    // Corrupt or legacy stored preferences without chartDisplayMode fall back to classic
    store.set('perio_display_prefs:user-legacy', JSON.stringify({ invertLingual: true }));
    expect(loadPreferences('user-legacy').chartDisplayMode).toBe('classic');
    expect(loadPreferences('user-legacy').invertLingual).toBe(true);
  });

  it('defaults to the original six indicators', () => {
    expect(DEFAULT_PREFERENCES.defaultEntryItems).toEqual([
      'pd',
      'gm',
      'bop',
      'pi',
      'mob',
      'furc',
    ]);
  });

  it('defaults entryOrder to board-row metric snake', () => {
    expect(DEFAULT_PREFERENCES.entryOrder).toEqual({
      scope: 'metric',
      quadrantOrder: [1, 2, 4, 3],
      sideFlow: 'snake',
      firstSide: 'buccal',
      siteOrder: 'follow-flow',
      toothInternalOrder: 'side-first',
      metricOrder: ['pd', 'gm', 'ktw', 'bop', 'sup', 'pi', 'furc', 'mob'],
      skipFilled: false,
    });
  });

  it('normalizes order, drops unknown items, and never returns empty', () => {
    expect(normalizeDefaultEntryItems(['sup', 'pd', 'nope', 'ktw'])).toEqual([
      'pd',
      'ktw',
      'sup',
    ]);
    expect(normalizeDefaultEntryItems([])).toEqual(DEFAULT_PREFERENCES.defaultEntryItems);
    expect(normalizeDefaultEntryItems(null)).toEqual(DEFAULT_PREFERENCES.defaultEntryItems);
  });
});
