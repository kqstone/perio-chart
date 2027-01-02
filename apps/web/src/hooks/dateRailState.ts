export interface DateRailState {
  collapsed: boolean;
  collapsedByDock: boolean;
  manualExpandedInSession: boolean;
}

export interface DateRailTransitionInput {
  dockOpen: boolean;
  isWide: boolean;
  selectMode: boolean;
}

export const INITIAL_DATE_RAIL_STATE: DateRailState = {
  collapsed: false,
  collapsedByDock: false,
  manualExpandedInSession: false,
};

export function reduceDateRailSync(
  prev: DateRailState,
  next: DateRailTransitionInput,
  prevInput: DateRailTransitionInput,
): DateRailState {
  if (!next.dockOpen) {
    if (prev.collapsedByDock) {
      return {
        collapsed: false,
        collapsedByDock: false,
        manualExpandedInSession: false,
      };
    }
    if (prev.manualExpandedInSession) {
      return {
        ...prev,
        manualExpandedInSession: false,
      };
    }
    return prev;
  }

  const shouldAutoDock = next.dockOpen && next.isWide && !next.selectMode;
  const wasAutoDock = prevInput.dockOpen && prevInput.isWide && !prevInput.selectMode;

  if (!shouldAutoDock) {
    // Narrow viewport or multi-select merge temporarily suspends auto-collapsed rail,
    // while keeping manualExpandedInSession and collapsedByDock intent intact.
    if (prev.collapsedByDock && prev.collapsed) {
      return {
        ...prev,
        collapsed: false,
      };
    }
    return prev;
  }

  // Entering auto-dock (or returning from narrow/selectMode) auto-collapses unless
  // the user manually expanded in the current dock session or already collapsed it.
  if ((!wasAutoDock || !prev.collapsed) && !prev.manualExpandedInSession && !prev.collapsed) {
    return {
      collapsed: true,
      collapsedByDock: true,
      manualExpandedInSession: false,
    };
  }

  return prev;
}

export function reduceDateRailManualExpand(prev: DateRailState): DateRailState {
  if (!prev.collapsed && !prev.collapsedByDock && prev.manualExpandedInSession) {
    return prev;
  }
  return {
    collapsed: false,
    collapsedByDock: false,
    manualExpandedInSession: true,
  };
}

export interface ShortDateForRail {
  primary: string;
  secondary: string;
  isIso: boolean;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function formatShortDateForRail(raw: string): ShortDateForRail {
  const trimmed = (raw ?? '').trim();
  const match = ISO_DATE_RE.exec(trimmed);
  if (match) {
    const [, yyyy, mm, dd] = match;
    return {
      primary: `${mm}-${dd}`,
      secondary: `${yyyy.slice(2)}年`,
      isIso: true,
    };
  }
  if (!trimmed) {
    return { primary: '—', secondary: '', isIso: false };
  }
  const withoutYear = trimmed.replace(/^\d{4}[-/年]?/, '').trim();
  const source = withoutYear || trimmed;
  const chars = Array.from(source);
  return {
    primary: chars.length > 5 ? chars.slice(0, 5).join('') : source,
    secondary: '',
    isIso: false,
  };
}

export function buildDateRailTooltip(
  chartDate: string,
  opts?: { isLatest?: boolean; isConflict?: boolean; isMerged?: boolean },
): string {
  const label = (chartDate ?? '').trim() || '未标注日期';
  const tags: string[] = [];
  if (opts?.isMerged) tags.push('合并视图');
  if (opts?.isLatest) tags.push('最新');
  if (opts?.isConflict) tags.push('冲突副本');
  if (tags.length === 0) return label;
  return `${label}（${tags.join(' · ')}）`;
}
