export interface RightDockState {
  /** Voice dock open state (backed by voice.panelOpen on voice-enabled builds). */
  voiceOpen: boolean;
  /** DSL dock open state (occupies dock slot when dslDockMode=true). */
  dslOpen: boolean;
  /** Stats dock card visibility. */
  statsOpen: boolean;
  /** PRA risk evaluation dock card visibility. */
  praOpen: boolean;
}

export interface RightDockOptions {
  /** Whether voice feature is available in the current environment/account. */
  voiceAvailable?: boolean;
  /**
   * True when DSL renders inside the right-hand dock (feat/voice-phase1 / feat/ui-toolbar-pra).
   * False when DSL renders as a modal dialog orthogonal to the right dock (main baseline).
   */
  dslDockMode?: boolean;
}

export const INITIAL_RIGHT_DOCK_STATE: RightDockState = {
  voiceOpen: false,
  dslOpen: false,
  statsOpen: false,
  praOpen: false,
};

function resolveOpts(options?: RightDockOptions): Required<RightDockOptions> {
  return {
    voiceAvailable: options?.voiceAvailable ?? true,
    dslDockMode: options?.dslDockMode ?? true,
  };
}

export function isRightDockValid(state: RightDockState, options?: RightDockOptions): boolean {
  const { voiceAvailable, dslDockMode } = resolveOpts(options);
  if (!voiceAvailable && state.voiceOpen) return false;
  const dslDockActive = dslDockMode && state.dslOpen;
  if (state.voiceOpen && dslDockActive) return false;
  if ((state.voiceOpen || dslDockActive) && (state.statsOpen || state.praOpen)) return false;
  return true;
}

export function openVoiceDock(
  state: RightDockState,
  options?: RightDockOptions,
): RightDockState {
  const { voiceAvailable, dslDockMode } = resolveOpts(options);
  if (!voiceAvailable) return state;
  if (state.voiceOpen && !state.statsOpen && !state.praOpen && (!dslDockMode || !state.dslOpen)) {
    return state;
  }
  return {
    voiceOpen: true,
    dslOpen: dslDockMode ? false : state.dslOpen,
    statsOpen: false,
    praOpen: false,
  };
}

export function closeVoiceDock(state: RightDockState): RightDockState {
  if (!state.voiceOpen) return state;
  return { ...state, voiceOpen: false };
}

export function toggleVoiceDock(
  state: RightDockState,
  options?: RightDockOptions,
): RightDockState {
  return state.voiceOpen ? closeVoiceDock(state) : openVoiceDock(state, options);
}

export function openDslDockState(
  state: RightDockState,
  options?: RightDockOptions,
): RightDockState {
  const { dslDockMode } = resolveOpts(options);
  if (!dslDockMode) {
    if (state.dslOpen) return state;
    return { ...state, dslOpen: true };
  }
  if (state.dslOpen && !state.voiceOpen && !state.statsOpen && !state.praOpen) {
    return state;
  }
  return {
    voiceOpen: false,
    dslOpen: true,
    statsOpen: false,
    praOpen: false,
  };
}

export function closeDslDockState(state: RightDockState): RightDockState {
  if (!state.dslOpen) return state;
  return { ...state, dslOpen: false };
}

export function toggleDslDockState(
  state: RightDockState,
  options?: RightDockOptions,
): RightDockState {
  return state.dslOpen ? closeDslDockState(state) : openDslDockState(state, options);
}

export function openStatsDock(
  state: RightDockState,
  options?: RightDockOptions,
): RightDockState {
  const { dslDockMode } = resolveOpts(options);
  if (state.statsOpen && !state.voiceOpen && (!dslDockMode || !state.dslOpen)) {
    return state;
  }
  return {
    voiceOpen: false,
    dslOpen: dslDockMode ? false : state.dslOpen,
    statsOpen: true,
    praOpen: state.praOpen,
  };
}

export function closeStatsDock(state: RightDockState): RightDockState {
  if (!state.statsOpen) return state;
  return { ...state, statsOpen: false };
}

export function toggleStatsDock(
  state: RightDockState,
  options?: RightDockOptions,
): RightDockState {
  return state.statsOpen ? closeStatsDock(state) : openStatsDock(state, options);
}

export function openPraDock(
  state: RightDockState,
  options?: RightDockOptions,
): RightDockState {
  const { dslDockMode } = resolveOpts(options);
  if (state.praOpen && !state.voiceOpen && (!dslDockMode || !state.dslOpen)) {
    return state;
  }
  return {
    voiceOpen: false,
    dslOpen: dslDockMode ? false : state.dslOpen,
    statsOpen: state.statsOpen,
    praOpen: true,
  };
}

export function closePraDock(state: RightDockState): RightDockState {
  if (!state.praOpen) return state;
  return { ...state, praOpen: false };
}

export function togglePraDock(
  state: RightDockState,
  options?: RightDockOptions,
): RightDockState {
  return state.praOpen ? closePraDock(state) : openPraDock(state, options);
}

export function prepareDocksForMergedView(state: RightDockState): RightDockState {
  if (!state.voiceOpen && !state.dslOpen) return state;
  return {
    ...state,
    voiceOpen: false,
    dslOpen: false,
  };
}

export function hasInsightsDockOpen(state: Pick<RightDockState, 'statsOpen' | 'praOpen'>): boolean {
  return state.statsOpen || state.praOpen;
}
