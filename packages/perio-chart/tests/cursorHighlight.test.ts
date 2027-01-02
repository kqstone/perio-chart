import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getArchRowSpecs } from '../src/boardRows';
import {
  computeCursorColumnRect,
  computeCursorColumnSpan,
  computeCursorFramePath,
  computeCursorRectPath,
  computeCursorUnionPath,
  computeHorizontalScrollTarget,
  cursorOutlineCacheKey,
  ensureCursorToothVisible,
  resolveCursorTargetFromElement,
  shouldClearCursorOnFocusOut,
} from '../src/cursorHighlight';

describe('computeCursorColumnSpan', () => {
  it('wraps the whole tooth (buccal + lingual) for any entry row, upper arch', () => {
    const rows = getArchRowSpecs(true, true, false, false);
    for (const row of rows.filter((r) => r.row !== 'svg' && r.row !== 'fdi')) {
      const span = computeCursorColumnSpan(rows, row.key);
      expect(span).not.toBeNull();
      expect(span?.startRowIndex).toBe(0);
      expect(span?.endRowIndex).toBe(rows.length - 1);
      expect(span?.startRowKey).toBe(rows[0].key);
      expect(span?.endRowKey).toBe(rows[rows.length - 1].key);
      expect(span?.includesFdi).toBe(true);
      // Both tooth-chart rows are inside the frame.
      const covered = rows.slice(span!.startRowIndex, span!.endRowIndex + 1);
      expect(covered.filter((r) => r.row === 'svg')).toHaveLength(2);
      expect(covered.some((r) => r.side === 'buccal')).toBe(true);
      expect(covered.some((r) => r.side === 'lingual')).toBe(true);
    }
  });

  it('wraps the whole tooth for any entry row, lower arch (incl. mob)', () => {
    const rows = getArchRowSpecs(false, true, false, false);
    for (const key of [rows[0].key, 'mob', rows[rows.length - 1].key]) {
      const span = computeCursorColumnSpan(rows, key);
      expect(span?.startRowKey).toBe(rows[0].key);
      expect(span?.endRowKey).toBe(rows[rows.length - 1].key);
      expect(span?.includesFdi).toBe(true);
    }
  });

  it('span is identical across sides/metrics of the same tooth (stable outline)', () => {
    const rows = getArchRowSpecs(true, false, false, false);
    const buccal = computeCursorColumnSpan(rows, 'top-pd');
    const palatal = computeCursorColumnSpan(rows, 'bottom-pd');
    const mob = computeCursorColumnSpan(rows, 'mob');
    expect(palatal).toEqual(buccal);
    expect(mob).toEqual(buccal);
  });

  it('supports invertLingual, hideToothChart and visibleItems filtering', () => {
    for (const rows of [
      getArchRowSpecs(true, true, true, false),
      getArchRowSpecs(false, true, true, false),
      getArchRowSpecs(true, false, false, true),
      getArchRowSpecs(true, false, false, false, ['pd', 'gm', 'ktw']),
      getArchRowSpecs(true, true, false, false, ['pd', 'gm']),
    ]) {
      const entry = rows.find((r) => r.row !== 'svg' && r.row !== 'fdi')!;
      const span = computeCursorColumnSpan(rows, entry.key);
      expect(span?.startRowIndex).toBe(0);
      expect(span?.endRowIndex).toBe(rows.length - 1);
    }
    const noChart = getArchRowSpecs(true, false, false, true);
    expect(noChart.some((r) => r.row === 'svg')).toBe(false);
  });

  it('returns null for non-entry rows (svg, fdi), chartOnly non-entry rows, or unknown keys', () => {
    const rows = getArchRowSpecs(true, false, false, false);
    expect(computeCursorColumnSpan(rows, 'top-svg')).toBeNull();
    expect(computeCursorColumnSpan(rows, 'fdi')).toBeNull();
    expect(computeCursorColumnSpan(rows, 'does-not-exist')).toBeNull();
    expect(computeCursorColumnSpan(rows, 'top-svg', 'anatomic')).toBeNull();
    expect(computeCursorColumnSpan(rows, 'fdi', 'anatomic')).toBeNull();

    const chartOnlyRows = getArchRowSpecs(true, false, false, false, undefined, true);
    expect(computeCursorColumnSpan(chartOnlyRows, 'top-svg')).toBeNull();
    expect(computeCursorColumnSpan(chartOnlyRows, 'bottom-svg')).toBeNull();
  });

  it('anatomic mode (Decision 1丙) wraps only active-side input rows, never SVG or opposite side', () => {
    // Upper arch: top = buccal, bottom = lingual
    const upperRows = getArchRowSpecs(true, true, false, false);
    const buccalRows = upperRows.filter((r) => r.side === 'buccal' && r.row !== 'svg');
    const lingualRows = upperRows.filter((r) => r.side === 'lingual' && r.row !== 'svg');

    for (const row of buccalRows) {
      const span = computeCursorColumnSpan(upperRows, row.key, 'anatomic');
      expect(span).not.toBeNull();
      const covered = upperRows.slice(span!.startRowIndex, span!.endRowIndex + 1);
      expect(covered.map((r) => r.key)).toEqual(buccalRows.map((r) => r.key));
      expect(covered.some((r) => r.row === 'svg')).toBe(false);
      expect(covered.some((r) => r.side === 'lingual')).toBe(false);
      expect(span?.includesFdi).toBe(false);
    }

    for (const row of lingualRows) {
      const span = computeCursorColumnSpan(upperRows, row.key, 'anatomic');
      expect(span).not.toBeNull();
      const covered = upperRows.slice(span!.startRowIndex, span!.endRowIndex + 1);
      expect(covered.map((r) => r.key)).toEqual(lingualRows.map((r) => r.key));
      expect(covered.some((r) => r.row === 'svg')).toBe(false);
      expect(covered.some((r) => r.side === 'buccal')).toBe(false);
      expect(span?.includesFdi).toBe(false);
    }

    // Mobility row sits between SVGs: wraps only 'mob', never crosses into SVG rows
    const mobSpan = computeCursorColumnSpan(upperRows, 'mob', 'anatomic');
    expect(mobSpan).not.toBeNull();
    expect(mobSpan?.startRowKey).toBe('mob');
    expect(mobSpan?.endRowKey).toBe('mob');
    expect(mobSpan?.includesFdi).toBe(false);

    // Lower arch (top = lingual, bottom = buccal) + invertLingual + subset visibleItems
    for (const rows of [
      getArchRowSpecs(false, true, false, false),
      getArchRowSpecs(false, false, true, false),
      getArchRowSpecs(true, false, false, true),
      getArchRowSpecs(true, false, false, false, ['pd', 'gm', 'ktw']),
    ]) {
      for (const side of ['buccal', 'lingual'] as const) {
        const sideEntry = rows.filter((r) => r.side === side && r.row !== 'svg');
        for (const r of sideEntry) {
          const span = computeCursorColumnSpan(rows, r.key, 'anatomic');
          expect(span).not.toBeNull();
          const covered = rows.slice(span!.startRowIndex, span!.endRowIndex + 1);
          expect(covered.every((c) => c.side === side && c.row !== 'svg')).toBe(true);
          expect(covered).toHaveLength(sideEntry.length);
        }
      }
    }

    // Classic explicit matches classic default
    expect(computeCursorColumnSpan(upperRows, 'top-pd', 'classic')).toEqual(
      computeCursorColumnSpan(upperRows, 'top-pd'),
    );
  });
});

describe('computeCursorColumnRect & cursorOutlineCacheKey', () => {
  it('computes column outline rect relative to ArchRow with and without row labels', () => {
    expect(
      computeCursorColumnRect({
        startRowTop: 0,
        endRowTop: 210,
        endRowHeight: 20,
        teethOffsetLeft: 80,
        cellOffsetLeft: 50,
        cellOffsetWidth: 50,
      }),
    ).toEqual({ top: 0, left: 130, width: 50, height: 230 });

    // Left quadrant tooth after 1px midline, hideRowLabels = true
    expect(
      computeCursorColumnRect({
        startRowTop: 210,
        endRowTop: 340,
        endRowHeight: 18,
        teethOffsetLeft: 0,
        cellOffsetLeft: 401,
        cellOffsetWidth: 50,
      }),
    ).toEqual({ top: 210, left: 401, width: 50, height: 148 });
  });

  it('clamps negative height/width to 0', () => {
    expect(
      computeCursorColumnRect({
        startRowTop: 100,
        endRowTop: 50,
        endRowHeight: 10,
        teethOffsetLeft: 0,
        cellOffsetLeft: 0,
        cellOffsetWidth: -5,
      }),
    ).toEqual({ top: 100, left: 0, width: 0, height: 0 });
  });

  it('cache key stable within same arch/tooth/row, changes on row/tooth/arch switch', () => {
    const rows = getArchRowSpecs(true, false, false, false);
    const span = computeCursorColumnSpan(rows, 'top-pd')!;

    expect(cursorOutlineCacheKey(0, 16, span, 'top-pd')).toBe(cursorOutlineCacheKey(0, 16, span, 'top-pd'));
    // Union band moves with the metric row, so row switch must re-measure.
    expect(cursorOutlineCacheKey(0, 16, span, 'top-pd')).not.toBe(cursorOutlineCacheKey(0, 16, span, 'top-rec'));
    expect(cursorOutlineCacheKey(0, 16, span, 'top-pd')).not.toBe(cursorOutlineCacheKey(0, 16, span, 'bottom-pd'));
    expect(cursorOutlineCacheKey(0, 16, span, 'top-pd')).not.toBe(cursorOutlineCacheKey(0, 15, span, 'top-pd'));
    expect(cursorOutlineCacheKey(0, 16, span, 'top-pd')).not.toBe(cursorOutlineCacheKey(1, 16, span, 'top-pd'));
  });

  it('union path traces only the cross perimeter, no internal intersection edges', () => {
    // Column x 130–180 full height 0–500, row y 40–60 full width 0–880.
    const d = computeCursorUnionPath(
      { top: 0, left: 130, width: 50, height: 500 },
      { top: 40, left: 0, width: 880, height: 20 },
    );
    expect(d).toBe(
      'M130,0 L180,0 L180,40 L880,40 L880,60 L180,60 L180,500 L130,500 L130,60 L0,60 L0,40 L130,40 Z',
    );
    // Row at the very top (first metric row) stays a valid simple polygon.
    const top = computeCursorUnionPath(
      { top: 0, left: 130, width: 50, height: 500 },
      { top: 0, left: 0, width: 880, height: 20 },
    );
    expect(top).toContain('M130,0 L180,0 L180,0 L880,0');
    expect(top.endsWith('Z')).toBe(true);
  });

  it('frame path keeps both rectangles so intersection edges stay visible', () => {
    const d = computeCursorFramePath(
      { top: 0, left: 130, width: 50, height: 500 },
      { top: 40, left: 0, width: 880, height: 20 },
    );
    // Column rect (incl. segments crossing the row) + full row rect.
    expect(d).toBe('M130,0 H180 V500 H130 Z M0,40 H880 V60 H0 Z');
  });

  it('rect path is the single column outline for the selected tooth', () => {
    expect(computeCursorRectPath({ top: 0, left: 130, width: 50, height: 500 }))
      .toBe('M130,0 H180 V500 H130 Z');
  });
});

describe('resolveCursorTargetFromElement & shouldClearCursorOnFocusOut', () => {
  function makeMockElement(opts: {
    inBoard?: boolean;
    isEntry?: boolean;
    ariaDisabled?: string | null;
    tabIndex?: string | null;
    fdi?: string | null;
    rowKey?: string | null;
    rowKind?: string | null;
    rowSide?: string | null;
    inKeypad?: boolean;
  }) {
    const rowAttrs: Record<string, string | null> = {
      'data-row-key': opts.rowKey ?? null,
      'data-row-kind': opts.rowKind ?? null,
      'data-row-side': opts.rowSide ?? null,
    };
    const rowEl = opts.rowKey != null ? { getAttribute: (k: string) => rowAttrs[k] ?? null } : null;
    const cellEl = opts.fdi != null ? { getAttribute: (k: string) => (k === 'data-fdi' ? opts.fdi! : null) } : null;
    const el = {
      nodeType: 1,
      matches: (sel: string) => sel === '[data-perio-entry="true"]' && Boolean(opts.isEntry),
      getAttribute: (k: string) => {
        if (k === 'aria-disabled') return opts.ariaDisabled ?? null;
        if (k === 'tabindex') return opts.tabIndex ?? null;
        return null;
      },
      closest: (sel: string) => {
        if (sel === '.perio-tooth-cell[data-fdi]') return cellEl;
        if (sel === '.perio-arch-row[data-row-key]') return rowEl;
        if (sel === '.perio-touch-keypad') return opts.inKeypad ? {} : null;
        return null;
      },
    } as unknown as Element;
    const boardEl = {
      contains: (node: Node | null) => Boolean(opts.inBoard && node === (el as unknown as Node)),
    } as unknown as Element;
    return { el, boardEl };
  }

  it('resolves valid buccal/lingual/mob entry cells', () => {
    const { el, boardEl } = makeMockElement({
      inBoard: true,
      isEntry: true,
      fdi: '16',
      rowKey: 'top-pd',
      rowKind: 'pd',
      rowSide: 'buccal',
    });
    expect(resolveCursorTargetFromElement(el, boardEl)).toEqual({
      fdi: 16,
      rowKey: 'top-pd',
      row: 'pd',
      side: 'buccal',
    });

    const mob = makeMockElement({
      inBoard: true,
      isEntry: true,
      fdi: '46',
      rowKey: 'mob',
      rowKind: 'mob',
    });
    expect(resolveCursorTargetFromElement(mob.el, mob.boardEl)).toEqual({
      fdi: 46,
      rowKey: 'mob',
      row: 'mob',
      side: undefined,
    });
  });

  it('returns null for disabled, non-entry, outside-board, or incomplete elements', () => {
    expect(
      resolveCursorTargetFromElement(
        ...Object.values(makeMockElement({ inBoard: false, isEntry: true, fdi: '16', rowKey: 'top-pd', rowKind: 'pd' })) as [Element, Element],
      ),
    ).toBeNull();

    const ariaDisabled = makeMockElement({
      inBoard: true,
      isEntry: true,
      ariaDisabled: 'true',
      fdi: '16',
      rowKey: 'top-pd',
      rowKind: 'pd',
    });
    expect(resolveCursorTargetFromElement(ariaDisabled.el, ariaDisabled.boardEl)).toBeNull();

    const negTab = makeMockElement({
      inBoard: true,
      isEntry: true,
      tabIndex: '-1',
      fdi: '16',
      rowKey: 'top-bop',
      rowKind: 'bop',
    });
    expect(resolveCursorTargetFromElement(negTab.el, negTab.boardEl)).toBeNull();

    const badFdi = makeMockElement({
      inBoard: true,
      isEntry: true,
      fdi: '0',
      rowKey: 'top-pd',
      rowKind: 'pd',
    });
    expect(resolveCursorTargetFromElement(badFdi.el, badFdi.boardEl)).toBeNull();
  });

  it('keeps cursor active when focus moves inside board or keypad, clears otherwise', () => {
    const inside = makeMockElement({ inBoard: true });
    expect(shouldClearCursorOnFocusOut(inside.el, inside.boardEl)).toBe(false);

    const outside = makeMockElement({ inBoard: false });
    expect(shouldClearCursorOnFocusOut(outside.el, outside.boardEl)).toBe(true);
    expect(shouldClearCursorOnFocusOut(null, outside.boardEl)).toBe(true);
  });
});

function extractCssRule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  return match ? match[1] : '';
}

describe('classic depth overlay layering (Bug 1 regression)', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(resolve(here, '../src/PerioChart.css'), 'utf8');

  it('keeps .depth-line-overlay below sticky row labels without altering cursor/focus z-index', () => {
    const overlayRule = extractCssRule(css, '.depth-line-overlay');
    const labelRule = extractCssRule(css, '.perio-arch-row-label');
    const unionRule = extractCssRule(css, '.perio-cursor-union');

    const overlayZ = Number(overlayRule.match(/z-index:\s*(\d+)/)?.[1]);
    const labelZ = Number(labelRule.match(/z-index:\s*(\d+)/)?.[1]);
    const unionZ = Number(unionRule.match(/z-index:\s*(\d+)/)?.[1]);

    expect(overlayZ).toBe(1);
    expect(labelZ).toBe(3);
    expect(overlayZ).toBeLessThan(labelZ);
    expect(overlayRule).toMatch(/overflow:\s*visible/);
    expect(unionZ).toBe(3);
    expect(css).toMatch(/\.perio-cursor-active-cell[\s\S]*?z-index:\s*4;/);
  });
});

describe('computeHorizontalScrollTarget (Bug 2 regression)', () => {
  it('returns null when container does not overflow horizontally', () => {
    expect(
      computeHorizontalScrollTarget({
        cellLeft: 80,
        cellWidth: 50,
        scrollLeft: 0,
        clientWidth: 900,
        scrollWidth: 880,
        labelWidth: 80,
      }),
    ).toBeNull();
  });

  it('returns null when full tooth column is already inside the safe area', () => {
    // visibleLeft = 100 + 80 + 8 = 188, visibleRight = 100 + 500 - 8 = 592
    expect(
      computeHorizontalScrollTarget({
        cellLeft: 200,
        cellWidth: 50,
        scrollLeft: 100,
        clientWidth: 500,
        scrollWidth: 900,
        labelWidth: 80,
      }),
    ).toBeNull();
  });

  it('scrolls left to clear desktop sticky label width (80px) plus padding', () => {
    // cellLeft = 180 is inside [scrollLeft=150, scrollLeft+label=230] (occluded by label)
    // target = 180 - 80 - 8 = 92
    expect(
      computeHorizontalScrollTarget({
        cellLeft: 180,
        cellWidth: 50,
        scrollLeft: 150,
        clientWidth: 500,
        scrollWidth: 900,
        labelWidth: 80,
      }),
    ).toBe(92);
  });

  it('scrolls left using dynamic mobile label width (48px)', () => {
    // target = 180 - 48 - 8 = 124
    expect(
      computeHorizontalScrollTarget({
        cellLeft: 180,
        cellWidth: 50,
        scrollLeft: 150,
        clientWidth: 400,
        scrollWidth: 850,
        labelWidth: 48,
      }),
    ).toBe(124);
  });

  it('does not deduct label width when hideRowLabels (labelWidth=0)', () => {
    // visibleLeft = 150 + 0 + 8 = 158; cellLeft = 180 is already visible
    expect(
      computeHorizontalScrollTarget({
        cellLeft: 180,
        cellWidth: 50,
        scrollLeft: 150,
        clientWidth: 500,
        scrollWidth: 900,
        labelWidth: 0,
      }),
    ).toBeNull();
  });

  it('scrolls right when full tooth column overflows past the right edge', () => {
    // visibleRight = 0 + 400 - 8 = 392; cellRight = 430 -> target = 430 - 400 + 8 = 38
    expect(
      computeHorizontalScrollTarget({
        cellLeft: 380,
        cellWidth: 50,
        scrollLeft: 0,
        clientWidth: 400,
        scrollWidth: 900,
        labelWidth: 80,
      }),
    ).toBe(38);
  });

  it('clamps target to [0, scrollWidth - clientWidth] and ignores sub-pixel deltas', () => {
    expect(
      computeHorizontalScrollTarget({
        cellLeft: 80,
        cellWidth: 50,
        scrollLeft: 20,
        clientWidth: 400,
        scrollWidth: 900,
        labelWidth: 80,
      }),
    ).toBe(0);
    expect(
      computeHorizontalScrollTarget({
        cellLeft: 850,
        cellWidth: 50,
        scrollLeft: 400,
        clientWidth: 400,
        scrollWidth: 900,
        labelWidth: 80,
      }),
    ).toBe(500);
    expect(
      computeHorizontalScrollTarget({
        cellLeft: 88,
        cellWidth: 50,
        scrollLeft: 0.4,
        clientWidth: 400,
        scrollWidth: 900,
        labelWidth: 80,
      }),
    ).toBeNull();
  });

  it('drops padding on ultra-narrow viewports and left-aligns without bouncing', () => {
    // availWidth = 120 - 80 = 40 < 50 -> effPad = 0, target = 180 - 80 = 100
    expect(
      computeHorizontalScrollTarget({
        cellLeft: 180,
        cellWidth: 50,
        scrollLeft: 150,
        clientWidth: 120,
        scrollWidth: 900,
        labelWidth: 80,
      }),
    ).toBe(100);
  });
});

describe('ensureCursorToothVisible', () => {
  function makeMockScroller(opts: {
    scrollLeft: number;
    clientWidth: number;
    scrollWidth: number;
    labelWidth: number;
    teethOffsetLeft: number;
    toothOffsetLeft: number;
    toothWidth: number;
  }) {
    let scrollWrites = 0;
    let currentScrollLeft = opts.scrollLeft;
    const scrollerEl = {
      get scrollLeft() {
        return currentScrollLeft;
      },
      set scrollLeft(v: number) {
        scrollWrites += 1;
        currentScrollLeft = v;
      },
      clientWidth: opts.clientWidth,
      scrollWidth: opts.scrollWidth,
    } as unknown as HTMLElement;

    const toothCell = {
      offsetLeft: opts.toothOffsetLeft,
      offsetWidth: opts.toothWidth,
    } as unknown as HTMLElement;

    const teethEl = {
      offsetLeft: opts.teethOffsetLeft,
      querySelector: (sel: string) => (sel.includes('data-fdi="16"') ? toothCell : null),
    } as unknown as HTMLElement;

    const labelEl = {
      offsetWidth: opts.labelWidth,
    } as unknown as HTMLElement;

    const rowEl = {
      querySelector: (sel: string) => {
        if (sel === '.perio-arch-row-teeth') return teethEl;
        if (sel === '.perio-arch-row-label') return labelEl;
        return null;
      },
    } as unknown as HTMLElement;

    return {
      scrollerEl,
      rowEl,
      getScrollWrites: () => scrollWrites,
      getScrollLeft: () => currentScrollLeft,
    };
  }

  it('scrolls occluded tooth clear of the sticky label using static offsets', () => {
    const mock = makeMockScroller({
      scrollLeft: 200,
      clientWidth: 500,
      scrollWidth: 900,
      labelWidth: 80,
      teethOffsetLeft: 80,
      toothOffsetLeft: 150, // cellLeft = 230, occluded by [200, 280]
      toothWidth: 50,
    });
    expect(ensureCursorToothVisible(mock.scrollerEl, mock.rowEl, 16, false)).toBe(true);
    expect(mock.getScrollLeft()).toBe(142); // 230 - 80 - 8
    expect(mock.getScrollWrites()).toBe(1);

    // Calling again once visible performs 0 scrollLeft writes (no jitter)
    expect(ensureCursorToothVisible(mock.scrollerEl, mock.rowEl, 16, false)).toBe(false);
    expect(mock.getScrollWrites()).toBe(1);
  });

  it('ignores label width when hideRowLabels is true', () => {
    const mock = makeMockScroller({
      scrollLeft: 200,
      clientWidth: 500,
      scrollWidth: 900,
      labelWidth: 80,
      teethOffsetLeft: 0,
      toothOffsetLeft: 210, // cellLeft = 210 >= 200 + 0 + 8
      toothWidth: 50,
    });
    expect(ensureCursorToothVisible(mock.scrollerEl, mock.rowEl, 16, true)).toBe(false);
    expect(mock.getScrollWrites()).toBe(0);
  });
});
