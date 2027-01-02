import { useCallback, useState } from 'react';
import {
  INITIAL_DATE_RAIL_STATE,
  reduceDateRailManualExpand,
  reduceDateRailSync,
  type DateRailState,
  type DateRailTransitionInput,
} from './dateRailState';

export interface UseDateListAutoCollapseOptions {
  dockOpen: boolean;
  isWide: boolean;
  selectMode: boolean;
}

export interface UseDateListAutoCollapseResult {
  collapsed: boolean;
  expandManually: () => void;
}

interface DateListHookState {
  rail: DateRailState;
  prevInput: DateRailTransitionInput;
}

/**
 * Session-scoped auto-collapse state for the left exam-date list.
 * Never persists to localStorage or user preferences.
 */
export function useDateListAutoCollapse(
  opts: UseDateListAutoCollapseOptions,
): UseDateListAutoCollapseResult {
  const nextInput: DateRailTransitionInput = {
    dockOpen: opts.dockOpen,
    isWide: opts.isWide,
    selectMode: opts.selectMode,
  };

  const [state, setState] = useState<DateListHookState>(() => ({
    rail: reduceDateRailSync(INITIAL_DATE_RAIL_STATE, nextInput, {
      dockOpen: false,
      isWide: opts.isWide,
      selectMode: false,
    }),
    prevInput: nextInput,
  }));

  if (
    state.prevInput.dockOpen !== nextInput.dockOpen ||
    state.prevInput.isWide !== nextInput.isWide ||
    state.prevInput.selectMode !== nextInput.selectMode
  ) {
    setState({
      rail: reduceDateRailSync(state.rail, nextInput, state.prevInput),
      prevInput: nextInput,
    });
  }

  const expandManually = useCallback(() => {
    setState((prev) => ({
      rail: reduceDateRailManualExpand(prev.rail),
      prevInput: prev.prevInput,
    }));
  }, []);

  // Final render gate guarantees narrow viewports and multi-select mode never show the narrow rail.
  const collapsed = Boolean(state.rail.collapsed && opts.isWide && !opts.selectMode);

  return { collapsed, expandManually };
}
