import { describe, expect, it } from 'vitest';
import { getArchRowSpecs } from '../src/boardRows';
import { buildQuadrantDepthLines } from '../src/toothDepthLines';
import { ALL_PERIO_ITEMS, DEFAULT_PERIO_ITEMS, autoRevealDataItems, normalizeVisibleItems } from '../src/visibleItems';
import { createDefaultChartData } from '../src/types';

describe('normalizeVisibleItems', () => {
  it('defaults to the 6 core items (excluding ktw/sup) for zero regression', () => {
    expect(DEFAULT_PERIO_ITEMS).toEqual(['pd', 'gm', 'bop', 'pi', 'mob', 'furc']);
    expect(ALL_PERIO_ITEMS).toEqual(['pd', 'gm', 'bop', 'pi', 'mob', 'furc', 'ktw', 'sup']);
    expect(normalizeVisibleItems()).toEqual([...DEFAULT_PERIO_ITEMS]);
    expect(normalizeVisibleItems(null)).toEqual([...DEFAULT_PERIO_ITEMS]);
    expect(normalizeVisibleItems([])).toEqual([...DEFAULT_PERIO_ITEMS]);
  });

  it('filters unknown entries and keeps canonical order', () => {
    expect(normalizeVisibleItems(['sup', 'furc', 'ktw', 'pd', 'nope', 'pd'])).toEqual(['pd', 'furc', 'ktw', 'sup']);
    expect(normalizeVisibleItems(['nope'])).toEqual([...DEFAULT_PERIO_ITEMS]);
  });

  it('autoRevealDataItems reveals ktw/sup when data exists', () => {
    const empty = createDefaultChartData();
    expect(autoRevealDataItems(null, empty)).toEqual([...DEFAULT_PERIO_ITEMS]);

    const withKtwZero = createDefaultChartData();
    withKtwZero['16'].keratinized_tissue_width = 0;
    expect(autoRevealDataItems(null, withKtwZero)).toContain('ktw');
    expect(autoRevealDataItems(null, withKtwZero)).not.toContain('sup');

    const withSupNeg = createDefaultChartData();
    withSupNeg['16'].suppuration_buccal = [false, false, false];
    withSupNeg['16'].suppuration_lingual = [false, false, false];
    expect(autoRevealDataItems(['pd'], withSupNeg)).toEqual(['pd', 'sup']);
  });
});

describe('getArchRowSpecs visibleItems', () => {
  it('hides entry rows of unchecked items, keeps svg/fdi', () => {
    const rows = getArchRowSpecs(true, true, false, false, ['pd', 'bop']);
    const kinds = rows.map((r) => r.row);
    expect(kinds).not.toContain('rec');
    expect(kinds).not.toContain('plq');
    expect(kinds).not.toContain('furc');
    expect(kinds).not.toContain('mob');
    // CAL needs both PD and GM.
    expect(kinds).not.toContain('cal');
    expect(kinds.filter((k) => k === 'pd')).toHaveLength(2);
    expect(kinds.filter((k) => k === 'svg')).toHaveLength(2);
    expect(kinds).toContain('fdi');
  });

  it('ALL_PERIO_ITEMS shows ktw/sup entry rows (voice package passes all items)', () => {
    for (const isUpper of [true, false]) {
      const kinds = getArchRowSpecs(isUpper, false, false, false, ALL_PERIO_ITEMS).map((r) => r.row);
      expect(kinds).toContain('ktw');
      expect(kinds.filter((k) => k === 'sup')).toHaveLength(2);
    }
    // Board default (no visibleItems) hides them — the build.48 voice bug.
    const kinds = getArchRowSpecs(true, false, false, false).map((r) => r.row);
    expect(kinds).not.toContain('ktw');
    expect(kinds).not.toContain('sup');
  });

  it('shows CAL only when pd and gm both visible', () => {
    const kinds = getArchRowSpecs(true, true, false, false, ['pd', 'gm']).map((r) => r.row);
    expect(kinds.filter((k) => k === 'cal')).toHaveLength(2);
  });

  it('chartOnly keeps buccal/lingual svg + fdi + mob, no entry rows', () => {
    for (const isUpper of [true, false]) {
      const rows = getArchRowSpecs(isUpper, true, false, false, ['pd'], true);
      expect(rows.map((r) => r.row)).toEqual(['svg', 'fdi', 'mob', 'svg']);
      expect(rows.filter((r) => r.row === 'svg').map((r) => r.side).sort()).toEqual(['buccal', 'lingual']);
    }
  });
});

describe('buildQuadrantDepthLines visibleItems', () => {
  const chart = () => {
    const data = createDefaultChartData();
    data['16'] = {
      ...data['16'],
      probing_depth_buccal: [5, 4, 3],
      recession_buccal: [1, 1, 1],
      bleeding_buccal: [true, false, false],
      plaque: [true, false, false, false],
      furcation_buccal: [2],
    };
    return data;
  };

  it('draws all markers by default', () => {
    const lines = buildQuadrantDepthLines([16], chart(), 'buccal');
    expect(lines.bopDots.length).toBeGreaterThan(0);
    expect(lines.plaqueDots.length).toBeGreaterThan(0);
    expect(lines.furcationMarkers.length).toBeGreaterThan(0);
    expect(lines.pdSegments.length).toBeGreaterThan(0);
    expect(lines.recSegments.length).toBeGreaterThan(0);
  });

  it('hidden items draw no markers or lines', () => {
    const lines = buildQuadrantDepthLines([16], chart(), 'buccal', 0, false, ['pd']);
    expect(lines.bopDots).toHaveLength(0);
    expect(lines.plaqueDots).toHaveLength(0);
    expect(lines.furcationMarkers).toHaveLength(0);
    expect(lines.recSegments).toHaveLength(0);
    expect(lines.pdSegments.length).toBeGreaterThan(0);
  });

  it('gm only: rec line without pd line/fill', () => {
    const lines = buildQuadrantDepthLines([16], chart(), 'buccal', 0, false, ['gm']);
    expect(lines.recSegments.length).toBeGreaterThan(0);
    expect(lines.pdSegments).toHaveLength(0);
    expect(lines.depthFills).toHaveLength(0);
  });
});
