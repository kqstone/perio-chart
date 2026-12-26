import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ENTRY_METRIC_ORDER,
  DEFAULT_ENTRY_ORDER,
  ENTRY_ORDER_PRESETS,
  buildEntryRankMap,
  buildEntrySequence,
  entryCellKey,
  entryOrderEqual,
  findAdjacentEntry,
  findNextSideEntry,
  findNextToothEntry,
  getOrderedQuadrantRunsPreview,
  matchEntryOrderPreset,
  normalizeEntryOrder,
  normalizeMetricOrder,
} from '../src/entrySequence';
import { ALL_PERIO_ITEMS, DEFAULT_PERIO_ITEMS } from '../src/visibleItems';

const keyOf = (part: { fdi: number; metric: string; side?: string; siteIdx: number }) =>
  `${part.fdi}:${part.metric}:${part.side ?? ''}:${part.siteIdx}`;

describe('DEFAULT_ENTRY_ORDER and normalization', () => {
  it('uses board row order by default (PD -> GM -> KTW -> BOP -> SUP -> PI -> FURC -> MOB)', () => {
    expect(DEFAULT_ENTRY_METRIC_ORDER).toEqual([
      'pd',
      'gm',
      'ktw',
      'bop',
      'sup',
      'pi',
      'furc',
      'mob',
    ]);
    expect(DEFAULT_ENTRY_ORDER.scope).toBe('metric');
    expect(DEFAULT_ENTRY_ORDER.sideFlow).toBe('snake');
    expect(DEFAULT_ENTRY_ORDER.quadrantOrder).toEqual([1, 2, 4, 3]);
    expect(DEFAULT_ENTRY_ORDER.skipFilled).toBe(false);
  });

  it('normalizes partial/invalid configs safely', () => {
    const normalized = normalizeEntryOrder({
      scope: 'bad' as never,
      quadrantOrder: [3, 3, 9, 1] as never,
      metricOrder: ['mob', 'invalid', 'pd'] as never,
      skipFilled: true,
    });
    expect(normalized.scope).toBe('metric');
    expect(normalized.quadrantOrder).toEqual([3, 1, 2, 4]);
    expect(normalized.metricOrder).toEqual([
      'mob',
      'pd',
      'gm',
      'ktw',
      'bop',
      'sup',
      'pi',
      'furc',
    ]);
    expect(normalized.skipFilled).toBe(true);
    expect(normalizeMetricOrder(null)).toEqual([...DEFAULT_ENTRY_METRIC_ORDER]);
  });

  it('matches presets while ignoring skipFilled toggle', () => {
    for (const preset of ENTRY_ORDER_PRESETS) {
      expect(matchEntryOrderPreset({ ...preset.config, skipFilled: false })).toBe(preset.id);
      expect(matchEntryOrderPreset({ ...preset.config, skipFilled: true })).toBe(preset.id);
    }
    const custom = normalizeEntryOrder({ firstSide: 'lingual' });
    expect(matchEntryOrderPreset(custom)).toBe('custom');
    expect(entryOrderEqual(DEFAULT_ENTRY_ORDER, { ...DEFAULT_ENTRY_ORDER, skipFilled: true })).toBe(false);
  });
});

describe('buildEntrySequence completeness invariant', () => {
  it('visits every editable cell for ALL_PERIO_ITEMS exactly once across all presets', () => {
    const expectedCount =
      32 * 6 // PD
      + 32 * 6 // GM
      + 32 * 1 // KTW (buccal only)
      + 32 * 6 // BOP
      + 32 * 6 // SUP
      + 32 * 4 // PI (3 buccal + 1 lingual)
      + (6 * (1 + 2) + 6 * (1 + 1)) // FURC (upper molars 3, lower molars 2)
      + 32 * 1; // MOB

    for (const preset of ENTRY_ORDER_PRESETS) {
      const seq = buildEntrySequence(preset.config, ALL_PERIO_ITEMS);
      const unique = new Set(seq.map(keyOf));
      expect(seq.length, preset.id).toBe(expectedCount);
      expect(unique.size, preset.id).toBe(expectedCount);
    }
  });

  it('filters out hidden metrics using visibleItems', () => {
    const seq = buildEntrySequence(DEFAULT_ENTRY_ORDER, DEFAULT_PERIO_ITEMS);
    expect(seq.some((c) => c.metric === 'ktw')).toBe(false);
    expect(seq.some((c) => c.metric === 'sup')).toBe(false);
    const rankMap = buildEntryRankMap(DEFAULT_ENTRY_ORDER, DEFAULT_PERIO_ITEMS);
    expect(rankMap.get(entryCellKey(18, 'pd', 'buccal', 2))).toBe(1);
    expect(rankMap.size).toBe(seq.length);
  });
});

describe('traversal semantics', () => {
  it('metric snake walks upper buccal LTR (distal-first on Q1) then palatal RTL', () => {
    const seq = buildEntrySequence(DEFAULT_ENTRY_ORDER, ['pd', 'gm']);
    // First 4 cells: 18 distal(2), middle(1), mesial(0), then 17 distal(2).
    expect(seq.slice(0, 4).map(keyOf)).toEqual([
      '18:pd:buccal:2',
      '18:pd:buccal:1',
      '18:pd:buccal:0',
      '17:pd:buccal:2',
    ]);
    // After 16*3=48 buccal PD cells, upper palatal snakes back from 28 distal(2).
    expect(seq.slice(48, 51).map(keyOf)).toEqual([
      '28:pd:lingual:2',
      '28:pd:lingual:1',
      '28:pd:lingual:0',
    ]);
    // End of upper PD lands on 18 distal(2) palatal, then lower PD buccal starts at 48.
    expect(keyOf(seq[95])).toBe('18:pd:lingual:2');
    expect(keyOf(seq[96])).toBe('48:pd:buccal:2');
  });

  it('same-direction preset keeps lingual LTR instead of reversing', () => {
    const same = ENTRY_ORDER_PRESETS.find((p) => p.id === 'same-dir')!.config;
    const seq = buildEntrySequence(same, ['pd']);
    expect(keyOf(seq[48])).toBe('18:pd:lingual:2');
    expect(keyOf(seq[95])).toBe('28:pd:lingual:2');
  });

  it('clockwise quadrant order flows continuously 18->11->21->28 then 38->31->41->48', () => {
    const preview = getOrderedQuadrantRunsPreview([1, 2, 3, 4]);
    expect(preview.map((p) => [p.quadrant, p.startFdi, p.endFdi])).toEqual([
      [1, 18, 11],
      [2, 21, 28],
      [3, 38, 31],
      [4, 41, 48],
    ]);

    const cw = ENTRY_ORDER_PRESETS.find((p) => p.id === 'quadrant-clockwise')!.config;
    const seq = buildEntrySequence(cw, ['pd', 'gm']);
    // First quadrant Q1 (18..11) finishes PD (48) + GM (48) = 96 cells before Q2 PD starts.
    expect(keyOf(seq[0])).toBe('18:pd:buccal:2');
    expect(keyOf(seq[48])).toBe('18:gm:buccal:2');
    expect(keyOf(seq[96])).toBe('21:pd:buccal:0');
  });

  it('arch scope finishes upper jaw across all metrics before lower jaw', () => {
    const arch = ENTRY_ORDER_PRESETS.find((p) => p.id === 'arch-snake')!.config;
    const seq = buildEntrySequence(arch, ['pd', 'mob']);
    // Upper PD = 96, Upper MOB = 16 -> lower PD starts at index 112.
    expect(keyOf(seq[0])).toBe('18:pd:buccal:2');
    expect(keyOf(seq[96])).toBe('18:mob::0');
    expect(keyOf(seq[112])).toBe('48:pd:buccal:2');
  });

  it('tooth scope finishes all metrics for one tooth before moving to next', () => {
    const tooth = ENTRY_ORDER_PRESETS.find((p) => p.id === 'tooth-continuous')!.config;
    const seq = buildEntrySequence(tooth, ['pd', 'gm', 'ktw', 'mob']);
    // Tooth 18 side-first: buccal PD(3) + GM(3) + KTW(1) + lingual PD(3) + GM(3) + MOB(1) = 14
    const firstTooth = seq.slice(0, 14).map(keyOf);
    expect(firstTooth).toEqual([
      '18:pd:buccal:2',
      '18:pd:buccal:1',
      '18:pd:buccal:0',
      '18:gm:buccal:2',
      '18:gm:buccal:1',
      '18:gm:buccal:0',
      '18:ktw:buccal:0',
      '18:pd:lingual:0',
      '18:pd:lingual:1',
      '18:pd:lingual:2',
      '18:gm:lingual:0',
      '18:gm:lingual:1',
      '18:gm:lingual:2',
      '18:mob::0',
    ]);
    expect(keyOf(seq[14])).toBe('17:pd:buccal:2');
  });

  it('tooth metric-first interleaves buccal and lingual per metric', () => {
    const seq = buildEntrySequence(
      {
        scope: 'tooth',
        quadrantOrder: [1, 2, 4, 3],
        sideFlow: 'snake',
        toothInternalOrder: 'metric-first',
      },
      ['pd', 'gm', 'mob'],
    );
    expect(seq.slice(0, 13).map(keyOf)).toEqual([
      '18:pd:buccal:2',
      '18:pd:buccal:1',
      '18:pd:buccal:0',
      '18:pd:lingual:0',
      '18:pd:lingual:1',
      '18:pd:lingual:2',
      '18:gm:buccal:2',
      '18:gm:buccal:1',
      '18:gm:buccal:0',
      '18:gm:lingual:0',
      '18:gm:lingual:1',
      '18:gm:lingual:2',
      '18:mob::0',
    ]);
  });

  it('supports fixed anatomical site orders (distal-to-mesial / mesial-to-distal)', () => {
    const dm = buildEntrySequence({ siteOrder: 'distal-to-mesial' }, ['pd']);
    // On Q2 (index 24), still distal(2)->middle(1)->mesial(0).
    expect(dm.slice(24, 27).map(keyOf)).toEqual([
      '21:pd:buccal:2',
      '21:pd:buccal:1',
      '21:pd:buccal:0',
    ]);
    const md = buildEntrySequence({ siteOrder: 'mesial-to-distal' }, ['pd']);
    // On Q1 (index 0), mesial(0)->middle(1)->distal(2).
    expect(md.slice(0, 3).map(keyOf)).toEqual([
      '18:pd:buccal:0',
      '18:pd:buccal:1',
      '18:pd:buccal:2',
    ]);
  });

  it('handles upper molar 2-site palatal furcation ordering', () => {
    const seq = buildEntrySequence({ scope: 'metric', siteOrder: 'follow-flow' }, ['furc']);
    // Upper buccal has 6 molars (18,17,16,26,27,28), 1 site each.
    expect(seq.slice(0, 6).map(keyOf)).toEqual([
      '18:furc:buccal:0',
      '17:furc:buccal:0',
      '16:furc:buccal:0',
      '26:furc:buccal:0',
      '27:furc:buccal:0',
      '28:furc:buccal:0',
    ]);
    // Palatal snakes RTL from 28: distal(1) -> mesial(0).
    expect(seq.slice(6, 8).map(keyOf)).toEqual([
      '28:furc:lingual:1',
      '28:furc:lingual:0',
    ]);
  });
});

describe('DOM navigation helpers', () => {
  interface MockEl {
    tabIndex: number;
    disabled?: boolean;
    attrs: Record<string, string | undefined>;
    classes: string[];
    getAttribute: (name: string) => string | null;
    closest: (sel: string) => MockEl | null;
    classList: { contains: (c: string) => boolean };
    focus: () => void;
  }

  function makeNode(
    tabIndex: number,
    fdi: string,
    opts?: {
      side?: string;
      metric?: string;
      filled?: boolean;
      disabled?: boolean;
      classes?: string[];
    },
  ): MockEl {
    const attrs: Record<string, string | undefined> = {
      'data-fdi': fdi,
      'data-side': opts?.side,
      'data-metric': opts?.metric,
      'data-filled': opts?.filled ? 'true' : undefined,
      'aria-disabled': opts?.disabled ? 'true' : undefined,
    };
    const node: MockEl = {
      tabIndex,
      disabled: opts?.disabled,
      attrs,
      classes: opts?.classes ?? [],
      getAttribute: (name) => attrs[name] ?? null,
      closest: (sel) => (sel === '[data-fdi]' ? node : null),
      classList: { contains: (c) => (opts?.classes ?? []).includes(c) },
      focus: () => undefined,
    };
    return node;
  }

  function makeScope(nodes: MockEl[]): ParentNode {
    return {
      querySelectorAll: () => nodes,
      querySelector: () => null,
    } as unknown as ParentNode;
  }

  it('skips disabled cells and optionally skips filled cells', () => {
    const n1 = makeNode(1, '18', { metric: 'pd', side: 'buccal', filled: true });
    const n2 = makeNode(2, '18', { metric: 'pd', side: 'buccal', disabled: true });
    const n3 = makeNode(3, '18', { metric: 'pd', side: 'buccal', filled: true });
    const n4 = makeNode(4, '18', { metric: 'pd', side: 'buccal', filled: false });
    const scope = makeScope([n4, n1, n3, n2]);

    expect(findAdjacentEntry(1, 1, scope)).toBe(n3);
    expect(findAdjacentEntry(1, 1, scope, { skipFilled: true })).toBe(n4);
    expect(findAdjacentEntry(4, -1, scope)).toBe(n3);
  });

  it('finds next tooth and next side entry for SUP shortcuts', () => {
    const a = makeNode(1, '18', { metric: 'sup', side: 'buccal' });
    const b = makeNode(2, '18', { metric: 'sup', side: 'buccal' });
    const c = makeNode(3, '18', { metric: 'pd', side: 'buccal' });
    const d = makeNode(4, '18', { metric: 'sup', side: 'lingual', classes: ['sup-dot'] });
    const e = makeNode(5, '17', { metric: 'pd', side: 'buccal' });
    const scope = makeScope([a, b, c, d, e]);
    a.closest = (sel) => (sel === '.perio-section' ? (scope as unknown as MockEl) : sel === '[data-fdi]' ? a : null);

    expect(findNextToothEntry(a as unknown as HTMLElement, scope)).toBe(e);
    expect(findNextSideEntry(1, a as unknown as HTMLElement, 'sup')).toBe(d);
  });
});
