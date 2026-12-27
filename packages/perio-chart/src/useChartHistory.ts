import { useCallback, useState, useSyncExternalStore } from 'react';
import { deepClone } from './deepClone';

/**
 * Undo/redo history for chart editing.
 *
 * The history core lives in the package so every host (web workbench,
 * desktop, dental, mobile) shares one implementation. It is snapshot based:
 * the host feeds whole-state snapshots (chart data, optionally bundled with
 * host-side inputs such as PRA fields) and applies the snapshot returned by
 * undo()/redo() back to its own state. Persistence, edit locks and toolbar
 * UI stay with the host.
 *
 * - push(next, { coalesceKey }): consecutive pushes with the same
 *   coalesceKey inside the coalesce window merge into one step (e.g. typing
 *   in the same site). A different key, or an expired window, starts a new
 *   step.
 * - push(next, { transaction: true }): batch changes (QR scan import, voice
 *   entry) always form exactly one step and break any coalescing run.
 * - Snapshots are deep-cloned on entry; treat `present` as immutable.
 */

export interface ChartHistoryOptions {
  /** Maximum number of undo steps kept. Default 50. */
  limit?: number;
  /** Same-key pushes within this window merge into one step. Default 1200ms. */
  coalesceWindowMs?: number;
}

export interface ChartHistoryPushOptions {
  /** Identifies the edit source for coalescing, e.g. "16.pd_buccal.0". */
  coalesceKey?: string;
  /** Batch change: always a single independent step. */
  transaction?: boolean;
  /** Injectable clock for tests. */
  now?: number;
}

export interface ChartHistoryState<T> {
  present: T;
  canUndo: boolean;
  canRedo: boolean;
  undoDepth: number;
  redoDepth: number;
}

function clone<T>(value: T): T {
  return deepClone(value);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b || Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!sameValue(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  let definedA = 0;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (objA[key] === undefined) continue;
    definedA += 1;
    if (!sameValue(objA[key], objB[key])) return false;
  }
  const keysB = Object.keys(objB);
  let definedB = 0;
  for (let i = 0; i < keysB.length; i += 1) {
    if (objB[keysB[i]] !== undefined) definedB += 1;
  }
  return definedA === definedB;
}

function sameSnapshot(a: unknown, b: unknown): boolean {
  return sameValue(a, b);
}

/** Framework-free history controller; the React hook below wraps it. */
export class ChartHistoryController<T> {
  private past: T[] = [];
  private future: T[] = [];
  private present: T;
  private readonly limit: number;
  private readonly coalesceWindowMs: number;
  private lastCoalesceKey: string | null = null;
  private lastPushAt = 0;
  private listeners = new Set<() => void>();
  private state: ChartHistoryState<T>;

  constructor(initial: T, options: ChartHistoryOptions = {}) {
    this.present = clone(initial);
    this.limit = options.limit ?? 50;
    this.coalesceWindowMs = options.coalesceWindowMs ?? 1200;
    this.state = this.buildState();
  }

  private buildState(): ChartHistoryState<T> {
    return {
      present: this.present,
      canUndo: this.past.length > 0,
      canRedo: this.future.length > 0,
      undoDepth: this.past.length,
      redoDepth: this.future.length,
    };
  }

  private emit() {
    this.state = this.buildState();
    this.listeners.forEach((listener) => listener());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getState = (): ChartHistoryState<T> => this.state;

  get presentSnapshot(): T {
    return this.present;
  }

  /**
   * Record a new state. Returns false when `next` equals the current
   * snapshot (echo/no-op), true when history changed.
   */
  push(next: T, options: ChartHistoryPushOptions = {}): boolean {
    if (sameSnapshot(this.present, next)) return false;
    const now = options.now ?? Date.now();
    const coalesceKey = options.transaction ? null : options.coalesceKey ?? null;
    const merge =
      coalesceKey !== null &&
      coalesceKey === this.lastCoalesceKey &&
      now - this.lastPushAt <= this.coalesceWindowMs &&
      this.future.length === 0;
    if (!merge) {
      this.past.push(this.present);
      if (this.past.length > this.limit) {
        this.past.splice(0, this.past.length - this.limit);
      }
    }
    this.present = clone(next);
    this.future = [];
    this.lastCoalesceKey = coalesceKey;
    this.lastPushAt = now;
    this.emit();
    return true;
  }

  undo(): T | null {
    const previous = this.past.pop();
    if (previous === undefined) return null;
    this.future.push(this.present);
    this.present = previous;
    this.lastCoalesceKey = null;
    this.emit();
    return clone(this.present);
  }

  redo(): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(this.present);
    this.present = next;
    this.lastCoalesceKey = null;
    this.emit();
    return clone(this.present);
  }

  /** Drop all history; optionally reset the present snapshot (chart switch). */
  clear(next?: T): void {
    this.past = [];
    this.future = [];
    if (next !== undefined) this.present = clone(next);
    this.lastCoalesceKey = null;
    this.emit();
  }
}

export interface UseChartHistoryResult<T> extends ChartHistoryState<T> {
  push: (next: T, options?: ChartHistoryPushOptions) => boolean;
  undo: () => T | null;
  redo: () => T | null;
  clear: (next?: T) => void;
  controller: ChartHistoryController<T>;
}

export function useChartHistory<T>(
  initial: T,
  options: ChartHistoryOptions = {}
): UseChartHistoryResult<T> {
  const [controller] = useState(() => new ChartHistoryController<T>(initial, options));
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);

  const push = useCallback(
    (next: T, pushOptions?: ChartHistoryPushOptions) => controller.push(next, pushOptions),
    [controller]
  );
  const undo = useCallback(() => controller.undo(), [controller]);
  const redo = useCallback(() => controller.redo(), [controller]);
  const clear = useCallback((next?: T) => controller.clear(next), [controller]);

  return { ...state, push, undo, redo, clear, controller };
}
