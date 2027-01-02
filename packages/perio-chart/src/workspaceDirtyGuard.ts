export interface WorkspaceDirtyGuardState<TData> {
  initial: { chartData: TData; isDirty: boolean } | null;
  hasEmitted: boolean;
}

/**
 * Guard for PerioChartWorkspace's onDirtyChange effect:
 * - Always skips the initial mount invocation (including React StrictMode's
 *   simulated remount and pre-edit re-renders with a new callback reference).
 * - Still emits subsequent transitions, including isDirty=false after
 *   savedToken/onSave completes once an edit has occurred.
 */
export function evaluateWorkspaceDirtyEmit<TData>(
  state: WorkspaceDirtyGuardState<TData>,
  isDirty: boolean,
  chartData: TData,
): boolean {
  if (state.initial === null) {
    state.initial = { chartData, isDirty };
    return false;
  }
  if (
    !state.hasEmitted &&
    !isDirty &&
    state.initial.isDirty === isDirty &&
    state.initial.chartData === chartData
  ) {
    return false;
  }
  state.hasEmitted = true;
  return true;
}
