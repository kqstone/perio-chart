/**
 * Debounced chart auto-saver with maxWait, forced flush, monotonic revision
 * conflict detection, and exponential backoff retries (Android voice app only).
 *
 * Uses `perio_mobile_chart_v1` unchanged for ChartData compatibility with the
 * standard app, and stores revision metadata separately in `perio_mobile_chart_meta_v1`.
 */
import type { ChartData } from '@kqstone/perio-chart';

export const CHART_DATA_KEY = 'perio_mobile_chart_v1';
export const CHART_META_KEY = 'perio_mobile_chart_meta_v1';
export const AUTO_SAVE_DEBOUNCE_MS = 1_500;
export const AUTO_SAVE_MAX_WAIT_MS = 8_000;
export const AUTO_SAVE_RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000, 8_000];

export interface ChartStorageMeta {
  revision: number;
  updatedAt: number;
  chartSessionKey: string;
}

export interface ChartSaveStatus {
  state: 'idle' | 'pending' | 'saving' | 'saved' | 'retrying' | 'error' | 'conflict';
  savedAt?: number;
  revision: number;
  retryCount: number;
  message?: string;
}

export interface ChartAutoSaverStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ChartAutoSaverOptions {
  storage?: ChartStorageAdapter;
  debounceMs?: number;
  maxWaitMs?: number;
  retryDelaysMs?: readonly number[];
  onStatusChange?: (status: ChartSaveStatus) => void;
  onConflict?: (externalMeta: ChartStorageMeta, localRevision: number) => void;
  onSaveErrorExhausted?: (message: string) => void;
  nowFn?: () => number;
}

type ChartStorageAdapter = ChartAutoSaverStorage;

function defaultStorage(): ChartStorageAdapter | null {
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

export function readStoredChartMeta(storage: ChartStorageAdapter | null = defaultStorage()): ChartStorageMeta {
  if (!storage) return { revision: 0, updatedAt: 0, chartSessionKey: '' };
  try {
    const raw = storage.getItem(CHART_META_KEY);
    if (!raw) return { revision: 0, updatedAt: 0, chartSessionKey: '' };
    const parsed = JSON.parse(raw) as Partial<ChartStorageMeta>;
    return {
      revision: typeof parsed.revision === 'number' && Number.isFinite(parsed.revision) ? parsed.revision : 0,
      updatedAt: typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
      chartSessionKey: typeof parsed.chartSessionKey === 'string' ? parsed.chartSessionKey : '',
    };
  } catch {
    return { revision: 0, updatedAt: 0, chartSessionKey: '' };
  }
}

export class ChartAutoSaver {
  private readonly storage: ChartStorageAdapter | null;
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly retryDelaysMs: readonly number[];
  private readonly nowFn: () => number;
  private readonly onStatusChange?: (status: ChartSaveStatus) => void;
  private readonly onConflict?: (externalMeta: ChartStorageMeta, localRevision: number) => void;
  private readonly onSaveErrorExhausted?: (message: string) => void;

  private expectedRevision: number;
  private chartSessionKey: string;
  private pendingChart: ChartData | null = null;
  private paused = false;
  private retryCount = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private status: ChartSaveStatus;

  constructor(options: ChartAutoSaverOptions = {}) {
    this.storage = options.storage ?? defaultStorage();
    this.debounceMs = options.debounceMs ?? AUTO_SAVE_DEBOUNCE_MS;
    this.maxWaitMs = options.maxWaitMs ?? AUTO_SAVE_MAX_WAIT_MS;
    this.retryDelaysMs = options.retryDelaysMs ?? AUTO_SAVE_RETRY_DELAYS_MS;
    this.nowFn = options.nowFn ?? Date.now;
    this.onStatusChange = options.onStatusChange;
    this.onConflict = options.onConflict;
    this.onSaveErrorExhausted = options.onSaveErrorExhausted;

    const initialMeta = readStoredChartMeta(this.storage);
    this.expectedRevision = initialMeta.revision;
    this.chartSessionKey = initialMeta.chartSessionKey;
    this.status = {
      state: 'idle',
      revision: this.expectedRevision,
      retryCount: 0,
      savedAt: initialMeta.updatedAt || undefined,
    };
  }

  getStatus(): ChartSaveStatus {
    return { ...this.status };
  }

  getRevision(): number {
    return this.expectedRevision;
  }

  setChartSessionKey(key: string): void {
    this.chartSessionKey = key;
  }

  private emit(next: ChartSaveStatus): void {
    this.status = next;
    this.onStatusChange?.({ ...next });
  }

  private clearTimers(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.maxWaitTimer !== null) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /** Pause auto-saving (e.g., on edit-lock loss). Keeps pending snapshot for UI alert. */
  pause(): void {
    this.paused = true;
    this.clearTimers();
  }

  resume(): void {
    this.paused = false;
  }

  hasPendingChanges(): boolean {
    return this.pendingChart !== null;
  }

  /** Schedule a debounced save for a COMMITTED chart snapshot (never call with previewChart!). */
  schedule(chart: ChartData): void {
    if (this.paused) return;
    this.pendingChart = chart;
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryCount = 0;
    this.emit({
      state: 'pending',
      revision: this.expectedRevision,
      retryCount: 0,
      savedAt: this.status.savedAt,
    });
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.commitNow(false);
    }, this.debounceMs);
    if (this.maxWaitTimer === null) {
      this.maxWaitTimer = setTimeout(() => {
        this.maxWaitTimer = null;
        this.commitNow(false);
      }, this.maxWaitMs);
    }
  }

  /** Force an immediate write (pause, auto-pause, standby, background, lock toggle). */
  flush(): boolean {
    if (this.paused || !this.pendingChart) return true;
    return this.commitNow(false);
  }

  /** User chose "保留当前并覆盖" after a revision conflict. */
  forceResolveConflict(chart: ChartData): boolean {
    this.pendingChart = chart;
    this.paused = false;
    return this.commitNow(true);
  }

  /** Sync expected revision after user chose "重新加载最新". */
  syncExternalRevision(): ChartStorageMeta {
    this.clearTimers();
    this.pendingChart = null;
    this.retryCount = 0;
    const meta = readStoredChartMeta(this.storage);
    this.expectedRevision = meta.revision;
    this.chartSessionKey = meta.chartSessionKey;
    this.emit({
      state: 'saved',
      savedAt: meta.updatedAt || this.nowFn(),
      revision: meta.revision,
      retryCount: 0,
    });
    return meta;
  }

  private commitNow(forceOverwrite: boolean): boolean {
    const chart = this.pendingChart;
    if (!chart || !this.storage) return false;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.maxWaitTimer !== null) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = null;
    }

    const storedMeta = readStoredChartMeta(this.storage);
    if (!forceOverwrite && storedMeta.revision > this.expectedRevision) {
      this.emit({
        state: 'conflict',
        revision: this.expectedRevision,
        retryCount: this.retryCount,
        message: '检测到本地数据版本冲突，已拦截覆盖',
      });
      this.onConflict?.(storedMeta, this.expectedRevision);
      return false;
    }

    const nextRevision = Math.max(this.expectedRevision, storedMeta.revision) + 1;
    const now = this.nowFn();
    this.emit({
      state: 'saving',
      revision: this.expectedRevision,
      retryCount: this.retryCount,
      savedAt: this.status.savedAt,
    });

    try {
      this.storage.setItem(CHART_DATA_KEY, JSON.stringify(chart));
      const meta: ChartStorageMeta = {
        revision: nextRevision,
        updatedAt: now,
        chartSessionKey: this.chartSessionKey,
      };
      this.storage.setItem(CHART_META_KEY, JSON.stringify(meta));
      this.expectedRevision = nextRevision;
      this.pendingChart = null;
      this.retryCount = 0;
      this.emit({
        state: 'saved',
        savedAt: now,
        revision: nextRevision,
        retryCount: 0,
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '存储写入失败';
      if (this.retryCount < this.retryDelaysMs.length) {
        const delay = this.retryDelaysMs[this.retryCount];
        this.retryCount += 1;
        this.emit({
          state: 'retrying',
          revision: this.expectedRevision,
          retryCount: this.retryCount,
          message: `保存失败，正在第 ${this.retryCount} 次重试`,
        });
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.commitNow(forceOverwrite);
        }, delay);
      } else {
        this.emit({
          state: 'error',
          revision: this.expectedRevision,
          retryCount: this.retryCount,
          message: `本地保存失败：${msg}`,
        });
        this.onSaveErrorExhausted?.(`本地保存失败：${msg}`);
      }
      return false;
    }
  }

  dispose(): void {
    this.clearTimers();
  }
}
