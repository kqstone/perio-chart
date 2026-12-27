import { useEffect, useRef, useState } from 'react';

// Reusable auto-save: debounce + maxWait throttle + single-flight merge,
// column-level diff against the last synced baseline, backoff retry on
// transient failures, no retry on 409 conflicts.
//
// The core is a framework-free controller so it can be unit-tested with
// fake timers; useAutoSave is the thin React wrapper.

export type AutoSaveStatus =
  | 'idle'
  | 'dirty'
  | 'saving'
  | 'retrying'
  | 'saved'
  | 'error'
  | 'conflict';

export interface AutoSaveState {
  status: AutoSaveStatus;
  lastSavedAt: Date | null;
  error: Error | null;
}

export interface AutoSaveOptions<TSnapshot, TDiff> {
  /** Build the changed-fields subset vs baseline; null/empty = no change. */
  buildDiff: (baseline: TSnapshot, current: TSnapshot) => TDiff | null;
  /** Persist one diff. Resolve with the new baseline fields to merge. */
  save: (diff: TDiff) => Promise<Partial<TSnapshot>>;
  debounceMs?: number;
  maxWaitMs?: number;
  retryDelaysMs?: number[];
  onStateChange?: (state: AutoSaveState) => void;
}

function errorStatus(err: unknown): number | null {
  const status = (err as { status?: unknown })?.status;
  return typeof status === 'number' ? status : null;
}

function isConflict(err: unknown): boolean {
  return errorStatus(err) === 409;
}

function isRetryable(err: unknown): boolean {
  const status = errorStatus(err);
  // Network errors carry no status; 5xx and 429 are transient.
  return status === null || status >= 500 || status === 429;
}

export class AutoSaveController<TSnapshot, TDiff> {
  private readonly options: Required<
    Pick<AutoSaveOptions<TSnapshot, TDiff>, 'debounceMs' | 'maxWaitMs' | 'retryDelaysMs'>
  > &
    AutoSaveOptions<TSnapshot, TDiff>;
  private baseline: TSnapshot | null = null;
  private current: TSnapshot | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<boolean> | null = null;
  private pendingDirty = false;
  private generation = 0;
  state: AutoSaveState = { status: 'idle', lastSavedAt: null, error: null };

  constructor(options: AutoSaveOptions<TSnapshot, TDiff>) {
    this.options = {
      debounceMs: 800,
      maxWaitMs: 3000,
      retryDelaysMs: [1000, 3000],
      ...options,
    };
  }

  private setState(patch: Partial<AutoSaveState>) {
    this.state = { ...this.state, ...patch };
    this.options.onStateChange?.(this.state);
  }

  /** Point the controller at a (new) resource snapshot, discarding timers. */
  resetBaseline(snapshot: TSnapshot) {
    this.generation += 1;
    this.clearTimers();
    this.inFlight = null;
    this.pendingDirty = false;
    this.baseline = snapshot;
    this.current = snapshot;
    this.setState({ status: 'idle', error: null });
  }

  /** Record the latest draft snapshot and schedule a save. */
  update(snapshot: TSnapshot) {
    if (this.baseline === null) {
      this.resetBaseline(snapshot);
      return;
    }
    this.current = snapshot;
    if (this.state.status === 'conflict') return;
    if (!this.hasDiff()) {
      this.clearTimers();
      if (this.state.status === 'dirty') this.setState({ status: 'idle' });
      return;
    }
    if (this.inFlight) {
      this.pendingDirty = true;
      return;
    }
    if (this.state.status !== 'dirty') {
      this.setState({ status: 'dirty' });
    }
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => void this.flush(), this.options.debounceMs);
    if (!this.maxWaitTimer) {
      this.maxWaitTimer = setTimeout(() => void this.flush(), this.options.maxWaitMs);
    }
  }

  hasUnsavedChanges(): boolean {
    return (
      this.inFlight !== null ||
      this.pendingDirty ||
      (this.baseline !== null && this.current !== null && this.hasDiff())
    );
  }

  private hasDiff(): boolean {
    if (this.baseline === null || this.current === null) return false;
    return this.options.buildDiff(this.baseline, this.current) !== null;
  }

  private clearTimers() {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.maxWaitTimer) clearTimeout(this.maxWaitTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.debounceTimer = null;
    this.maxWaitTimer = null;
    this.retryTimer = null;
  }

  /**
   * Save now. Resolves true when everything is persisted (or nothing to
   * save), false on error/conflict so callers can block navigation.
   */
  async flush(): Promise<boolean> {
    this.clearTimers();
    if (this.inFlight) {
      const ok = await this.inFlight;
      if (!ok) return false;
      return this.hasDiff() ? this.flush() : true;
    }
    if (this.baseline === null || this.current === null) return true;
    const diff = this.options.buildDiff(this.baseline, this.current);
    if (diff === null) {
      if (this.state.status === 'dirty') this.setState({ status: 'idle' });
      return true;
    }
    const generation = this.generation;
    const submitted = this.current;
    this.setState({ status: 'saving', error: null });
    const run = this.saveWithRetry(diff, generation);
    this.inFlight = run;
    const ok = await run;
    if (this.inFlight === run) this.inFlight = null;
    if (generation !== this.generation) return ok; // resource switched mid-flight
    if (!ok) return false;
    // Merge only what was submitted; edits made in flight stay dirty.
    this.baseline = { ...this.baseline, ...submitted } as TSnapshot;
    this.setState({ status: 'saved', lastSavedAt: new Date(), error: null });
    if (this.pendingDirty || this.hasDiff()) {
      this.pendingDirty = false;
      return this.flush();
    }
    return true;
  }

  private async saveWithRetry(diff: TDiff, generation: number): Promise<boolean> {
    const delays = this.options.retryDelaysMs;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const merged = await this.options.save(diff);
        if (generation === this.generation && this.baseline !== null) {
          this.baseline = { ...this.baseline, ...merged } as TSnapshot;
        }
        return true;
      } catch (err) {
        if (generation !== this.generation) return false;
        if (isConflict(err)) {
          this.setState({
            status: 'conflict',
            error: err instanceof Error ? err : new Error(String(err)),
          });
          return false;
        }
        if (isRetryable(err) && attempt < delays.length) {
          this.setState({ status: 'retrying' });
          await new Promise<void>((resolve) => {
            this.retryTimer = setTimeout(resolve, delays[attempt]);
          });
          if (generation !== this.generation) return false;
          this.setState({ status: 'saving' });
          continue;
        }
        this.setState({
          status: 'error',
          error: err instanceof Error ? err : new Error(String(err)),
        });
        return false;
      }
    }
  }

  /** After a conflict is resolved externally, allow saving again. */
  clearConflict() {
    if (this.state.status === 'conflict') {
      this.setState({ status: 'dirty', error: null });
    }
  }

  /** Clear active resource state when no chart is selected. */
  clear() {
    this.generation += 1;
    this.clearTimers();
    this.inFlight = null;
    this.pendingDirty = false;
    this.baseline = null;
    this.current = null;
    this.setState({ status: 'idle', lastSavedAt: null, error: null });
  }

  dispose() {
    this.generation += 1;
    this.clearTimers();
  }
}

export interface UseAutoSaveResult {
  status: AutoSaveStatus;
  lastSavedAt: Date | null;
  error: Error | null;
  /** Feed the latest draft snapshot (call on every change). */
  update: () => void;
  flushNow: () => Promise<boolean>;
  resetBaseline: () => void;
  hasUnsavedChanges: () => boolean;
  clearConflict: () => void;
}

/**
 * React wrapper. getSnapshot must return the current draft; it is read on
 * update()/flushNow() so callers just keep it in a ref.
 */
export function useAutoSave<TSnapshot, TDiff>(options: {
  resourceKey: string | null;
  getSnapshot: () => TSnapshot | null;
  buildDiff: AutoSaveOptions<TSnapshot, TDiff>['buildDiff'];
  save: AutoSaveOptions<TSnapshot, TDiff>['save'];
  debounceMs?: number;
  maxWaitMs?: number;
}): UseAutoSaveResult {
  const [state, setState] = useState<AutoSaveState>({
    status: 'idle',
    lastSavedAt: null,
    error: null,
  });
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });
  // Controller is created once; its callbacks read the latest options
  // through optionsRef at save time, never during render.
  const [controller] = useState(
    // eslint-disable-next-line react-hooks/refs -- callbacks read optionsRef at save time
    () =>
      new AutoSaveController<TSnapshot, TDiff>({
        buildDiff: (b, c) => optionsRef.current.buildDiff(b, c),
        save: (d) => optionsRef.current.save(d),
        debounceMs: options.debounceMs,
        maxWaitMs: options.maxWaitMs,
        onStateChange: setState,
      })
  );
  const resourceKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (resourceKeyRef.current === options.resourceKey) return;
    resourceKeyRef.current = options.resourceKey;
    if (options.resourceKey === null) {
      controller.clear();
      return;
    }
    const snapshot = optionsRef.current.getSnapshot();
    if (snapshot !== null) {
      controller.resetBaseline(snapshot);
    }
  }, [controller, options.resourceKey]);

  useEffect(() => () => controller.dispose(), [controller]);

  return {
    status: state.status,
    lastSavedAt: state.lastSavedAt,
    error: state.error,
    update: () => {
      const snapshot = optionsRef.current.getSnapshot();
      if (snapshot !== null) controller.update(snapshot);
    },
    flushNow: () => controller.flush(),
    resetBaseline: () => {
      const snapshot = optionsRef.current.getSnapshot();
      if (snapshot !== null) controller.resetBaseline(snapshot);
    },
    hasUnsavedChanges: () => controller.hasUnsavedChanges(),
    clearConflict: () => controller.clearConflict(),
  };
}
