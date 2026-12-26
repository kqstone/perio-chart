import {
  isMolar,
  isRightSideTooth,
  isUpperMolar,
  siteDisplayOrder,
} from './types';
import {
  ALL_PERIO_ITEMS,
  normalizeVisibleItems,
  type PerioItem,
} from './visibleItems';

export type EntryScope = 'metric' | 'arch' | 'quadrant' | 'tooth';
export type EntrySideFlow = 'snake' | 'same';
export type EntryQuadrantCode = 1 | 2 | 3 | 4;
export type EntrySide = 'buccal' | 'lingual';
export type EntrySiteOrder = 'follow-flow' | 'distal-to-mesial' | 'mesial-to-distal';
export type EntryToothInternalOrder = 'side-first' | 'metric-first';
export type EntryScreenDir = 'ltr' | 'rtl';

export interface EntryOrderConfig {
  /** Progression granularity: metric / arch / quadrant / tooth. */
  scope: EntryScope;
  /** Traversal order of the four FDI quadrants (permutation of 1,2,3,4). */
  quadrantOrder: [
    EntryQuadrantCode,
    EntryQuadrantCode,
    EntryQuadrantCode,
    EntryQuadrantCode,
  ];
  /** Opposite-side direction: snake (reverse) or same (reset to start). */
  sideFlow: EntrySideFlow;
  /** Side entered first: buccal (default) or lingual/palatal. */
  firstSide: EntrySide;
  /** Within-tooth site order: follow travel direction, D->M, or M->D. */
  siteOrder: EntrySiteOrder;
  /** Within-tooth metric/side grouping (only applies when scope === 'tooth'). */
  toothInternalOrder: EntryToothInternalOrder;
  /** Preferred metric order (filtered by chart visibleItems). */
  metricOrder: PerioItem[];
  /** Skip already-recorded / examined cells while auto-advancing. */
  skipFilled: boolean;
}

export type EntryOrderPresetId =
  | 'metric-snake'
  | 'arch-snake'
  | 'quadrant-clockwise'
  | 'tooth-continuous'
  | 'same-dir';

export interface EntryOrderPreset {
  id: EntryOrderPresetId;
  label: string;
  description: string;
  config: Omit<EntryOrderConfig, 'skipFilled'>;
}

/**
 * Default metric entry order matches the board row order (top to bottom on upper
 * buccal, followed by tooth-level mobility): PD -> GM -> KTW -> BOP -> SUP -> PI -> FURC -> MOB.
 */
export const DEFAULT_ENTRY_METRIC_ORDER: readonly PerioItem[] = [
  'pd',
  'gm',
  'ktw',
  'bop',
  'sup',
  'pi',
  'furc',
  'mob',
];

export const DEFAULT_ENTRY_ORDER: EntryOrderConfig = {
  scope: 'metric',
  quadrantOrder: [1, 2, 4, 3],
  sideFlow: 'snake',
  firstSide: 'buccal',
  siteOrder: 'follow-flow',
  toothInternalOrder: 'side-first',
  metricOrder: [...DEFAULT_ENTRY_METRIC_ORDER],
  skipFilled: false,
};

export const ENTRY_ORDER_PRESETS: readonly EntryOrderPreset[] = [
  {
    id: 'metric-snake',
    label: '按指标 · 蛇形',
    description: '按表格行顺序逐项全口录入，颊侧左→右、舌腭侧折返',
    config: {
      scope: 'metric',
      quadrantOrder: [1, 2, 4, 3],
      sideFlow: 'snake',
      firstSide: 'buccal',
      siteOrder: 'follow-flow',
      toothInternalOrder: 'side-first',
      metricOrder: [...DEFAULT_ENTRY_METRIC_ORDER],
    },
  },
  {
    id: 'arch-snake',
    label: '按颌 · 蛇形',
    description: '先完成上颌全部指标，再完成下颌全部指标',
    config: {
      scope: 'arch',
      quadrantOrder: [1, 2, 4, 3],
      sideFlow: 'snake',
      firstSide: 'buccal',
      siteOrder: 'follow-flow',
      toothInternalOrder: 'side-first',
      metricOrder: [...DEFAULT_ENTRY_METRIC_ORDER],
    },
  },
  {
    id: 'quadrant-clockwise',
    label: '按象限 · 顺时针',
    description: '按 1→2→3→4 口内环绕顺序，逐象限完成全部指标',
    config: {
      scope: 'quadrant',
      quadrantOrder: [1, 2, 3, 4],
      sideFlow: 'snake',
      firstSide: 'buccal',
      siteOrder: 'follow-flow',
      toothInternalOrder: 'side-first',
      metricOrder: [...DEFAULT_ENTRY_METRIC_ORDER],
    },
  },
  {
    id: 'tooth-continuous',
    label: '按牙 · 连续',
    description: '按 1→2→3→4 顺时针逐牙录完该牙全部已选指标',
    config: {
      scope: 'tooth',
      quadrantOrder: [1, 2, 3, 4],
      sideFlow: 'snake',
      firstSide: 'buccal',
      siteOrder: 'follow-flow',
      toothInternalOrder: 'side-first',
      metricOrder: [...DEFAULT_ENTRY_METRIC_ORDER],
    },
  },
  {
    id: 'same-dir',
    label: '同向抄表',
    description: '按指标全口录入，颊侧与舌腭侧均保持左→右不折返',
    config: {
      scope: 'metric',
      quadrantOrder: [1, 2, 4, 3],
      sideFlow: 'same',
      firstSide: 'buccal',
      siteOrder: 'follow-flow',
      toothInternalOrder: 'side-first',
      metricOrder: [...DEFAULT_ENTRY_METRIC_ORDER],
    },
  },
];

const VALID_SCOPES = new Set<EntryScope>(['metric', 'arch', 'quadrant', 'tooth']);
const VALID_SIDE_FLOWS = new Set<EntrySideFlow>(['snake', 'same']);
const VALID_SIDES = new Set<EntrySide>(['buccal', 'lingual']);
const VALID_SITE_ORDERS = new Set<EntrySiteOrder>([
  'follow-flow',
  'distal-to-mesial',
  'mesial-to-distal',
]);
const VALID_TOOTH_INTERNAL_ORDERS = new Set<EntryToothInternalOrder>([
  'side-first',
  'metric-first',
]);
const VALID_QUADRANTS: readonly EntryQuadrantCode[] = [1, 2, 3, 4];

/** Canonical quadrant arrays ordered from screen left to screen right. */
const QUADRANT_TEETH_LTR: Record<EntryQuadrantCode, readonly number[]> = {
  1: [18, 17, 16, 15, 14, 13, 12, 11],
  2: [21, 22, 23, 24, 25, 26, 27, 28],
  3: [31, 32, 33, 34, 35, 36, 37, 38],
  4: [48, 47, 46, 45, 44, 43, 42, 41],
};

function isUpperQuadrant(q: EntryQuadrantCode): boolean {
  return q === 1 || q === 2;
}

function normalizeQuadrantOrder(
  raw?: readonly number[] | null,
): [EntryQuadrantCode, EntryQuadrantCode, EntryQuadrantCode, EntryQuadrantCode] {
  const result: EntryQuadrantCode[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        (item === 1 || item === 2 || item === 3 || item === 4)
        && !result.includes(item)
      ) {
        result.push(item);
      }
    }
  }
  for (const fallback of DEFAULT_ENTRY_ORDER.quadrantOrder) {
    if (!result.includes(fallback)) result.push(fallback);
  }
  if (result.length !== 4) {
    for (const q of VALID_QUADRANTS) {
      if (!result.includes(q)) result.push(q);
    }
  }
  return [result[0], result[1], result[2], result[3]];
}

export function normalizeMetricOrder(raw?: readonly string[] | null): PerioItem[] {
  const allowed = new Set<string>(ALL_PERIO_ITEMS);
  const result: PerioItem[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (allowed.has(item) && !result.includes(item as PerioItem)) {
        result.push(item as PerioItem);
      }
    }
  }
  for (const fallback of DEFAULT_ENTRY_METRIC_ORDER) {
    if (!result.includes(fallback)) result.push(fallback);
  }
  return result;
}

export function normalizeEntryOrder(
  raw?: Partial<EntryOrderConfig> | null,
): EntryOrderConfig {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_ENTRY_ORDER,
      quadrantOrder: [...DEFAULT_ENTRY_ORDER.quadrantOrder],
      metricOrder: [...DEFAULT_ENTRY_METRIC_ORDER],
    };
  }
  return {
    scope: raw.scope && VALID_SCOPES.has(raw.scope) ? raw.scope : DEFAULT_ENTRY_ORDER.scope,
    quadrantOrder: normalizeQuadrantOrder(raw.quadrantOrder),
    sideFlow: raw.sideFlow && VALID_SIDE_FLOWS.has(raw.sideFlow)
      ? raw.sideFlow
      : DEFAULT_ENTRY_ORDER.sideFlow,
    firstSide: raw.firstSide && VALID_SIDES.has(raw.firstSide)
      ? raw.firstSide
      : DEFAULT_ENTRY_ORDER.firstSide,
    siteOrder: raw.siteOrder && VALID_SITE_ORDERS.has(raw.siteOrder)
      ? raw.siteOrder
      : DEFAULT_ENTRY_ORDER.siteOrder,
    toothInternalOrder:
      raw.toothInternalOrder && VALID_TOOTH_INTERNAL_ORDERS.has(raw.toothInternalOrder)
        ? raw.toothInternalOrder
        : DEFAULT_ENTRY_ORDER.toothInternalOrder,
    metricOrder: normalizeMetricOrder(raw.metricOrder),
    skipFilled: raw.skipFilled === true,
  };
}

export function entryOrderEqual(a: EntryOrderConfig, b: EntryOrderConfig): boolean {
  return (
    a.scope === b.scope
    && a.sideFlow === b.sideFlow
    && a.firstSide === b.firstSide
    && a.siteOrder === b.siteOrder
    && a.toothInternalOrder === b.toothInternalOrder
    && a.skipFilled === b.skipFilled
    && a.quadrantOrder.every((q, idx) => q === b.quadrantOrder[idx])
    && a.metricOrder.length === b.metricOrder.length
    && a.metricOrder.every((m, idx) => m === b.metricOrder[idx])
  );
}

/**
 * Matches only traversal fields so toggling `skipFilled` keeps the selected
 * preset highlighted.
 */
export function matchEntryOrderPreset(
  config: EntryOrderConfig,
): EntryOrderPresetId | 'custom' {
  for (const preset of ENTRY_ORDER_PRESETS) {
    const p = preset.config;
    if (
      config.scope === p.scope
      && config.sideFlow === p.sideFlow
      && config.firstSide === p.firstSide
      && config.siteOrder === p.siteOrder
      && config.toothInternalOrder === p.toothInternalOrder
      && config.quadrantOrder.every((q, idx) => q === p.quadrantOrder[idx])
      && config.metricOrder.length === p.metricOrder.length
      && config.metricOrder.every((m, idx) => m === p.metricOrder[idx])
    ) {
      return preset.id;
    }
  }
  return 'custom';
}

export interface EntryCellKeyParts {
  fdi: number;
  metric: PerioItem;
  side?: EntrySide;
  siteIdx: number;
}

/** Stable identifier for any single editable entry cell. */
export function entryCellKey(
  fdi: number,
  metric: PerioItem,
  side?: EntrySide,
  siteIdx = 0,
): string {
  return `${fdi}:${metric}:${side ?? ''}:${siteIdx}`;
}

interface QuadrantRun {
  isUpper: boolean;
  quadrants: EntryQuadrantCode[];
  dir: EntryScreenDir;
}

/**
 * Groups consecutive same-arch quadrants into continuous runs so arches like
 * [1,2,3,4] travel smoothly 18->11->21->28 then 38->31->41->48 instead of
 * jumping back to the midline.
 */
export function buildQuadrantRuns(
  quadrantOrder: readonly EntryQuadrantCode[],
): QuadrantRun[] {
  const runs: QuadrantRun[] = [];
  for (const q of quadrantOrder) {
    const isUpper = isUpperQuadrant(q);
    const last = runs[runs.length - 1];
    if (last && last.isUpper === isUpper) {
      last.quadrants.push(q);
    } else {
      runs.push({
        isUpper,
        quadrants: [q],
        dir: 'ltr',
      });
    }
  }
  for (const run of runs) {
    if (run.quadrants.length === 2) {
      const [first] = run.quadrants;
      // Right quadrant first (1->2 or 4->3) walks screen left->right.
      run.dir = first === 1 || first === 4 ? 'ltr' : 'rtl';
    } else {
      // Single quadrant walks distal->mesial by default.
      const q = run.quadrants[0];
      run.dir = q === 1 || q === 4 ? 'ltr' : 'rtl';
    }
  }
  return runs;
}

function teethForRun(run: QuadrantRun, dir: EntryScreenDir): number[] {
  const list: number[] = [];
  const orderedQuadrants = dir === 'ltr'
    ? [...run.quadrants].sort((a, b) => {
        const rank = (q: EntryQuadrantCode) => (q === 1 || q === 4 ? 0 : 1);
        return rank(a) - rank(b);
      })
    : [...run.quadrants].sort((a, b) => {
        const rank = (q: EntryQuadrantCode) => (q === 2 || q === 3 ? 0 : 1);
        return rank(a) - rank(b);
      });
  for (const q of orderedQuadrants) {
    const ltr = QUADRANT_TEETH_LTR[q];
    if (dir === 'ltr') list.push(...ltr);
    else {
      for (let i = ltr.length - 1; i >= 0; i -= 1) {
        list.push(ltr[i]);
      }
    }
  }
  return list;
}

function flipDir(dir: EntryScreenDir): EntryScreenDir {
  return dir === 'ltr' ? 'rtl' : 'ltr';
}

function siteIndicesFor(
  fdi: number,
  count: number,
  dir: EntryScreenDir,
  siteOrder: EntrySiteOrder,
): number[] {
  if (count <= 1) return [0];
  if (siteOrder === 'distal-to-mesial') {
    return count === 2 ? [1, 0] : [2, 1, 0];
  }
  if (siteOrder === 'mesial-to-distal') {
    return count === 2 ? [0, 1] : [0, 1, 2];
  }
  // follow-flow: walk sites in screen travel order.
  if (count === 3) {
    const screen = siteDisplayOrder(fdi);
    return dir === 'ltr' ? [...screen] : [screen[2], screen[1], screen[0]];
  }
  // Upper palatal furcation has 2 sites: [mesial, distal].
  const screenTwo = isRightSideTooth(fdi) ? [1, 0] : [0, 1];
  return dir === 'ltr' ? screenTwo : [screenTwo[1], screenTwo[0]];
}

function sideCellsForTooth(
  fdi: number,
  metric: PerioItem,
  side: EntrySide,
  dir: EntryScreenDir,
  siteOrder: EntrySiteOrder,
): EntryCellKeyParts[] {
  switch (metric) {
    case 'pd':
    case 'gm':
    case 'bop':
    case 'sup':
      return siteIndicesFor(fdi, 3, dir, siteOrder).map((siteIdx) => ({
        fdi,
        metric,
        side,
        siteIdx,
      }));
    case 'pi':
      if (side === 'buccal') {
        return siteIndicesFor(fdi, 3, dir, siteOrder).map((siteIdx) => ({
          fdi,
          metric,
          side,
          siteIdx,
        }));
      }
      return [{ fdi, metric, side, siteIdx: 0 }];
    case 'furc': {
      if (!isMolar(fdi)) return [];
      const count = side === 'lingual' && isUpperMolar(fdi) ? 2 : 1;
      return siteIndicesFor(fdi, count, dir, siteOrder).map((siteIdx) => ({
        fdi,
        metric,
        side,
        siteIdx,
      }));
    }
    case 'ktw':
      return side === 'buccal' ? [{ fdi, metric, side: 'buccal', siteIdx: 0 }] : [];
    case 'mob':
      return [{ fdi, metric, side: undefined, siteIdx: 0 }];
  }
}

function isSingleValueMetric(metric: PerioItem): boolean {
  return metric === 'ktw' || metric === 'mob';
}

function pushMetricForRun(
  out: EntryCellKeyParts[],
  metric: PerioItem,
  run: QuadrantRun,
  config: EntryOrderConfig,
): void {
  const firstSide = config.firstSide;
  const secondSide: EntrySide = firstSide === 'buccal' ? 'lingual' : 'buccal';
  const secondDir = config.sideFlow === 'snake' ? flipDir(run.dir) : run.dir;

  if (metric === 'ktw') {
    for (const fdi of teethForRun(run, run.dir)) {
      out.push({ fdi, metric: 'ktw', side: 'buccal', siteIdx: 0 });
    }
    return;
  }
  if (metric === 'mob') {
    for (const fdi of teethForRun(run, run.dir)) {
      out.push({ fdi, metric: 'mob', side: undefined, siteIdx: 0 });
    }
    return;
  }
  for (const fdi of teethForRun(run, run.dir)) {
    out.push(...sideCellsForTooth(fdi, metric, firstSide, run.dir, config.siteOrder));
  }
  for (const fdi of teethForRun(run, secondDir)) {
    out.push(...sideCellsForTooth(fdi, metric, secondSide, secondDir, config.siteOrder));
  }
}

function pushToothCells(
  out: EntryCellKeyParts[],
  fdi: number,
  metrics: readonly PerioItem[],
  dir: EntryScreenDir,
  config: EntryOrderConfig,
): void {
  const firstSide = config.firstSide;
  const secondSide: EntrySide = firstSide === 'buccal' ? 'lingual' : 'buccal';
  const secondDir = config.sideFlow === 'snake' ? flipDir(dir) : dir;
  const hasMob = metrics.includes('mob');

  if (config.toothInternalOrder === 'metric-first') {
    for (const metric of metrics) {
      if (isSingleValueMetric(metric)) {
        out.push(...sideCellsForTooth(fdi, metric, 'buccal', dir, config.siteOrder));
        continue;
      }
      out.push(...sideCellsForTooth(fdi, metric, firstSide, dir, config.siteOrder));
      out.push(...sideCellsForTooth(fdi, metric, secondSide, secondDir, config.siteOrder));
    }
    return;
  }

  // side-first: complete first side metrics, then opposite side, then tooth-level mob.
  for (const metric of metrics) {
    if (metric === 'mob') continue;
    if (metric === 'ktw') {
      if (firstSide === 'buccal') {
        out.push({ fdi, metric: 'ktw', side: 'buccal', siteIdx: 0 });
      }
      continue;
    }
    out.push(...sideCellsForTooth(fdi, metric, firstSide, dir, config.siteOrder));
  }
  for (const metric of metrics) {
    if (metric === 'mob') continue;
    if (metric === 'ktw') {
      if (secondSide === 'buccal') {
        out.push({ fdi, metric: 'ktw', side: 'buccal', siteIdx: 0 });
      }
      continue;
    }
    out.push(...sideCellsForTooth(fdi, metric, secondSide, secondDir, config.siteOrder));
  }
  if (hasMob) {
    out.push({ fdi, metric: 'mob', side: undefined, siteIdx: 0 });
  }
}

/**
 * Generates the ordered sequence of all editable entry cells for the given
 * configuration and visible indicator list.
 */
export function buildEntrySequence(
  configInput?: Partial<EntryOrderConfig> | null,
  visibleItems?: readonly PerioItem[] | null,
): EntryCellKeyParts[] {
  const config = normalizeEntryOrder(configInput);
  const visible = new Set(normalizeVisibleItems(visibleItems));
  const metrics = config.metricOrder.filter((item) => visible.has(item));
  const runs = buildQuadrantRuns(config.quadrantOrder);
  const out: EntryCellKeyParts[] = [];

  if (metrics.length === 0) return out;

  if (config.scope === 'metric') {
    for (const metric of metrics) {
      for (const run of runs) {
        pushMetricForRun(out, metric, run, config);
      }
    }
    return out;
  }

  if (config.scope === 'arch') {
    const firstIsUpper = isUpperQuadrant(config.quadrantOrder[0]);
    const archFlags = firstIsUpper ? [true, false] : [false, true];
    for (const upper of archFlags) {
      const archRuns = runs.filter((r) => r.isUpper === upper);
      for (const metric of metrics) {
        for (const run of archRuns) {
          pushMetricForRun(out, metric, run, config);
        }
      }
    }
    return out;
  }

  if (config.scope === 'quadrant') {
    for (const run of runs) {
      const orderedQuadrants = run.dir === 'ltr'
        ? [...run.quadrants].sort((a, b) => ((a === 1 || a === 4 ? 0 : 1) - (b === 1 || b === 4 ? 0 : 1)))
        : [...run.quadrants].sort((a, b) => ((a === 2 || a === 3 ? 0 : 1) - (b === 2 || b === 3 ? 0 : 1)));
      for (const q of orderedQuadrants) {
        const singleRun: QuadrantRun = { isUpper: run.isUpper, quadrants: [q], dir: run.dir };
        for (const metric of metrics) {
          pushMetricForRun(out, metric, singleRun, config);
        }
      }
    }
    return out;
  }

  // scope === 'tooth'
  for (const run of runs) {
    for (const fdi of teethForRun(run, run.dir)) {
      pushToothCells(out, fdi, metrics, run.dir, config);
    }
  }
  return out;
}

/**
 * Builds a Map from entryCellKey -> 1-based tabIndex / progression rank.
 */
export function buildEntryRankMap(
  configInput?: Partial<EntryOrderConfig> | null,
  visibleItems?: readonly PerioItem[] | null,
): Map<string, number> {
  const seq = buildEntrySequence(configInput, visibleItems);
  const map = new Map<string, number>();
  for (let i = 0; i < seq.length; i += 1) {
    const part = seq[i];
    map.set(entryCellKey(part.fdi, part.metric, part.side, part.siteIdx), i + 1);
  }
  return map;
}

/** Returns ordered teeth for a quadrant-order preview (e.g. settings diagram). */
export function getOrderedQuadrantRunsPreview(
  quadrantOrder: readonly EntryQuadrantCode[],
): Array<{ quadrant: EntryQuadrantCode; dir: EntryScreenDir; startFdi: number; endFdi: number }> {
  const runs = buildQuadrantRuns(quadrantOrder);
  const result: Array<{
    quadrant: EntryQuadrantCode;
    dir: EntryScreenDir;
    startFdi: number;
    endFdi: number;
  }> = [];
  for (const run of runs) {
    const orderedQuadrants = run.dir === 'ltr'
      ? [...run.quadrants].sort((a, b) => ((a === 1 || a === 4 ? 0 : 1) - (b === 1 || b === 4 ? 0 : 1)))
      : [...run.quadrants].sort((a, b) => ((a === 2 || a === 3 ? 0 : 1) - (b === 2 || b === 3 ? 0 : 1)));
    for (const q of orderedQuadrants) {
      const teeth = teethForRun({ isUpper: run.isUpper, quadrants: [q], dir: run.dir }, run.dir);
      result.push({
        quadrant: q,
        dir: run.dir,
        startFdi: teeth[0],
        endFdi: teeth[teeth.length - 1],
      });
    }
  }
  return result;
}

// ─── DOM navigation helpers shared by keyboard and touch keypad ──────────────

export function isEntryDisabled(el: HTMLElement): boolean {
  return (el as HTMLInputElement).disabled || el.getAttribute('aria-disabled') === 'true';
}

export function isEntryFilled(el: HTMLElement): boolean {
  return el.getAttribute('data-filled') === 'true';
}

export function entryScopeFromEl(el: HTMLElement | null | undefined): ParentNode {
  return el?.closest('.perio-section') ?? document;
}

function sortedEntryNodes(scope: ParentNode): HTMLElement[] {
  const nodes = scope.querySelectorAll<HTMLElement>('[data-perio-entry="true"][tabindex]');
  const list: HTMLElement[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (el.tabIndex > 0) list.push(el);
  }
  list.sort((a, b) => a.tabIndex - b.tabIndex);
  return list;
}

export function findAdjacentEntry(
  currentTabIndex: number | undefined,
  dir: 1 | -1,
  scope?: ParentNode | null,
  options?: { skipFilled?: boolean },
): HTMLElement | null {
  if (currentTabIndex == null || currentTabIndex < 1) return null;
  const root = scope ?? document;
  const nodes = sortedEntryNodes(root);
  const skipFilled = options?.skipFilled === true;
  if (dir === 1) {
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      if (el.tabIndex <= currentTabIndex) continue;
      if (isEntryDisabled(el)) continue;
      if (skipFilled && isEntryFilled(el)) continue;
      return el;
    }
    return null;
  }
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const el = nodes[i];
    if (el.tabIndex >= currentTabIndex) continue;
    if (isEntryDisabled(el)) continue;
    if (skipFilled && isEntryFilled(el)) continue;
    return el;
  }
  return null;
}

export function focusAdjacentEntry(
  currentTabIndex: number | undefined,
  dir: 1 | -1,
  scope?: ParentNode | null,
  options?: { skipFilled?: boolean },
): HTMLElement | null {
  const next = findAdjacentEntry(currentTabIndex, dir, scope, options);
  if (next) next.focus();
  return next;
}

/** Finds the next enabled entry cell belonging to a different tooth (Shift+Enter). */
export function findNextToothEntry(
  currentEl: HTMLElement | null | undefined,
  scope?: ParentNode | null,
): HTMLElement | null {
  if (!currentEl) return null;
  const currentTabIndex = currentEl.tabIndex;
  const currentFdi = currentEl.closest('[data-fdi]')?.getAttribute('data-fdi');
  const root = scope ?? entryScopeFromEl(currentEl);
  const nodes = sortedEntryNodes(root);
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (el.tabIndex <= currentTabIndex) continue;
    if (isEntryDisabled(el)) continue;
    const fdi = el.closest('[data-fdi]')?.getAttribute('data-fdi');
    if (currentFdi && fdi && fdi !== currentFdi) return el;
  }
  return null;
}

/**
 * Finds the next enabled cell for `metric` on a different (fdi, side) pair.
 * Falls back to the immediate next enabled entry when none remains.
 */
export function findNextSideEntry(
  currentTabIndex: number | undefined,
  currentEl: HTMLElement | null,
  metric: PerioItem,
): HTMLElement | null {
  if (currentTabIndex == null || currentTabIndex < 1) return null;
  const scope = entryScopeFromEl(currentEl);
  const current =
    currentEl
    ?? scope.querySelector<HTMLElement>(`[data-perio-entry="true"][tabindex="${currentTabIndex}"]`);
  const currentFdi = current?.closest('[data-fdi]')?.getAttribute('data-fdi');
  const currentSide = current?.getAttribute('data-side');
  const nodes = sortedEntryNodes(scope);
  let fallback: HTMLElement | null = null;
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (el.tabIndex <= currentTabIndex) continue;
    if (isEntryDisabled(el)) continue;
    if (!fallback) fallback = el;
    const elMetric = el.getAttribute('data-metric');
    if (elMetric === metric || (metric === 'sup' && el.classList.contains('sup-dot'))) {
      const fdi = el.closest('[data-fdi]')?.getAttribute('data-fdi');
      const side = el.getAttribute('data-side');
      if ((fdi && fdi !== currentFdi) || (side && side !== currentSide)) {
        return el;
      }
    }
  }
  return fallback;
}
