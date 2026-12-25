import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREFERENCES,
  normalizeDefaultEntryItems,
} from '../src/preferences';

describe('default entry items preference', () => {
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
