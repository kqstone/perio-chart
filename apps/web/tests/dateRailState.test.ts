import { describe, expect, it } from 'vitest';
import { DOCK_WIDE_BREAKPOINT, isWideDockWidth } from '../src/hooks/useIsWideViewport';
import {
  INITIAL_DATE_RAIL_STATE,
  buildDateRailTooltip,
  formatShortDateForRail,
  reduceDateRailManualExpand,
  reduceDateRailSync,
  type DateRailState,
  type DateRailTransitionInput,
} from '../src/hooks/dateRailState';

function step(
  state: DateRailState,
  prevInput: DateRailTransitionInput,
  nextInput: DateRailTransitionInput,
): { state: DateRailState; input: DateRailTransitionInput } {
  return {
    state: reduceDateRailSync(state, nextInput, prevInput),
    input: nextInput,
  };
}

describe('isWideDockWidth', () => {
  it('uses 1200px as the shared default breakpoint', () => {
    expect(DOCK_WIDE_BREAKPOINT).toBe(1200);
    expect(isWideDockWidth(1199)).toBe(false);
    expect(isWideDockWidth(1200)).toBe(true);
    expect(isWideDockWidth(1024)).toBe(false);
    expect(isWideDockWidth(1280)).toBe(true);
  });

  it('handles non-finite or zero widths defensively', () => {
    expect(isWideDockWidth(0)).toBe(false);
    expect(isWideDockWidth(-1200)).toBe(false);
    expect(isWideDockWidth(Number.NaN)).toBe(false);
    expect(isWideDockWidth(Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('reduceDateRailSync & reduceDateRailManualExpand', () => {
  const closedWide: DateRailTransitionInput = { dockOpen: false, isWide: true, selectMode: false };
  const openWide: DateRailTransitionInput = { dockOpen: true, isWide: true, selectMode: false };
  const openNarrow: DateRailTransitionInput = { dockOpen: true, isWide: false, selectMode: false };
  const openSelect: DateRailTransitionInput = { dockOpen: true, isWide: true, selectMode: true };

  it('auto-collapses on wide open and restores on close', () => {
    const opened = step(INITIAL_DATE_RAIL_STATE, closedWide, openWide);
    expect(opened.state).toEqual({
      collapsed: true,
      collapsedByDock: true,
      manualExpandedInSession: false,
    });

    const closed = step(opened.state, opened.input, closedWide);
    expect(closed.state).toEqual({
      collapsed: false,
      collapsedByDock: false,
      manualExpandedInSession: false,
    });
  });

  it('remembers manual expand for the whole dock session and resets after close', () => {
    const opened = step(INITIAL_DATE_RAIL_STATE, closedWide, openWide);
    const expanded = reduceDateRailManualExpand(opened.state);
    expect(expanded).toEqual({
      collapsed: false,
      collapsedByDock: false,
      manualExpandedInSession: true,
    });

    // Switching voice <-> DSL keeps dockOpen=true: stays expanded
    const switched = step(expanded, openWide, openWide);
    expect(switched.state.collapsed).toBe(false);
    expect(switched.state.manualExpandedInSession).toBe(true);

    // Resizing narrow then back to wide within same session: stays expanded
    const narrowed = step(switched.state, switched.input, openNarrow);
    const widened = step(narrowed.state, narrowed.input, openWide);
    expect(widened.state.collapsed).toBe(false);
    expect(widened.state.manualExpandedInSession).toBe(true);

    // Closing ends the session and resets manualExpandedInSession
    const closed = step(widened.state, widened.input, closedWide);
    expect(closed.state).toEqual({
      collapsed: false,
      collapsedByDock: false,
      manualExpandedInSession: false,
    });

    // Next open auto-collapses again
    const reopened = step(closed.state, closed.input, openWide);
    expect(reopened.state.collapsed).toBe(true);
    expect(reopened.state.collapsedByDock).toBe(true);
  });

  it('does not collapse on narrow viewport (<1200px)', () => {
    const opened = step(INITIAL_DATE_RAIL_STATE, { ...closedWide, isWide: false }, openNarrow);
    expect(opened.state.collapsed).toBe(false);
    expect(opened.state.collapsedByDock).toBe(false);
  });

  it('suspends collapse when shrinking wide -> narrow and resumes when widening back', () => {
    const opened = step(INITIAL_DATE_RAIL_STATE, closedWide, openWide);
    expect(opened.state.collapsed).toBe(true);

    const narrowed = step(opened.state, opened.input, openNarrow);
    expect(narrowed.state.collapsed).toBe(false);
    expect(narrowed.state.collapsedByDock).toBe(true);

    const widened = step(narrowed.state, narrowed.input, openWide);
    expect(widened.state.collapsed).toBe(true);
    expect(widened.state.collapsedByDock).toBe(true);

    // Closing while narrow still clears collapsedByDock cleanly
    const narrowedAgain = step(widened.state, widened.input, openNarrow);
    const closedNarrow = step(narrowedAgain.state, narrowedAgain.input, {
      ...closedWide,
      isWide: false,
    });
    expect(closedNarrow.state).toEqual(INITIAL_DATE_RAIL_STATE);
  });

  it('pauses narrow rail during multi-select merge and restores on exit', () => {
    const opened = step(INITIAL_DATE_RAIL_STATE, closedWide, openWide);
    expect(opened.state.collapsed).toBe(true);

    const inSelect = step(opened.state, opened.input, openSelect);
    expect(inSelect.state.collapsed).toBe(false);
    expect(inSelect.state.manualExpandedInSession).toBe(false);

    const outSelect = step(inSelect.state, inSelect.input, openWide);
    expect(outSelect.state.collapsed).toBe(true);
    expect(outSelect.state.collapsedByDock).toBe(true);
  });

  it('does not force-expand on close if rail was already manually collapsed before dock opened', () => {
    const preCollapsed: DateRailState = {
      collapsed: true,
      collapsedByDock: false,
      manualExpandedInSession: false,
    };
    const opened = step(preCollapsed, closedWide, openWide);
    expect(opened.state.collapsed).toBe(true);
    expect(opened.state.collapsedByDock).toBe(false);

    const closed = step(opened.state, opened.input, closedWide);
    expect(closed.state.collapsed).toBe(true);
    expect(closed.state.collapsedByDock).toBe(false);
  });
});

describe('formatShortDateForRail', () => {
  it('formats standard ISO dates into MM-DD and YY年', () => {
    expect(formatShortDateForRail('2027-01-02')).toEqual({
      primary: '01-02',
      secondary: '27年',
      isIso: true,
    });
    expect(formatShortDateForRail('2026-10-18')).toEqual({
      primary: '10-18',
      secondary: '26年',
      isIso: true,
    });
  });

  it('falls back safely for non-ISO, Chinese, or empty strings', () => {
    expect(formatShortDateForRail('2026-07~10')).toEqual({
      primary: '07~10',
      secondary: '',
      isIso: false,
    });
    expect(formatShortDateForRail('2026上半年')).toEqual({
      primary: '上半年',
      secondary: '',
      isIso: false,
    });
    expect(formatShortDateForRail('合并检查记录非常长')).toEqual({
      primary: '合并检查记',
      secondary: '',
      isIso: false,
    });
    expect(formatShortDateForRail('')).toEqual({
      primary: '—',
      secondary: '',
      isIso: false,
    });
  });
});

describe('buildDateRailTooltip', () => {
  it('builds readable tooltips for regular, latest, conflict, and merged items', () => {
    expect(buildDateRailTooltip('2027-01-02')).toBe('2027-01-02');
    expect(buildDateRailTooltip('2027-01-02', { isLatest: true })).toBe('2027-01-02（最新）');
    expect(buildDateRailTooltip('2026-10-18', { isConflict: true })).toBe('2026-10-18（冲突副本）');
    expect(buildDateRailTooltip('2026-07-05', { isMerged: true })).toBe('2026-07-05（合并视图）');
    expect(buildDateRailTooltip('2027-01-02', { isLatest: true, isConflict: true })).toBe(
      '2027-01-02（最新 · 冲突副本）',
    );
    expect(buildDateRailTooltip('')).toBe('未标注日期');
  });
});
