import { describe, expect, it } from 'vitest';
import { getArchRowSpecs } from '../src/boardRows';
import { buildQuadrantDepthLines } from '../src/toothDepthLines';
import { ALL_PERIO_ITEMS, normalizeVisibleItems } from '../src/visibleItems';
import { createDefaultChartData } from '../src/types';

describe('normalizeVisibleItems', () => {
  it('defaults to all items', () => {
    expect(normalizeVisibleItems()).toEqual([...ALL_PERIO_ITEMS]);
    expect(normalizeVisibleItems(null)).toEqual([...ALL_PERIO_ITEMS]);
    expect(normalizeVisibleItems([])).toEqual([...ALL_PERIO_ITEMS]);
  });

  it('filters unknown entries and keeps canonical order', () => {
    expect(normalizeVisibleItems(['furc', 'pd', 'nope', 'pd'])).toEqual(['pd', 'furc']);
    expect(normalizeVisibleItems(['nope'])).toEqual([...ALL_PERIO_ITEMS]);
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
