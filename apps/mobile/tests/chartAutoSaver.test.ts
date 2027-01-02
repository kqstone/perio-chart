import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultChartData } from '@kqstone/perio-chart';
import {
  CHART_DATA_KEY,
  CHART_META_KEY,
  ChartAutoSaver,
} from '../src/storage/chartAutoSaver';

function makeMemoryStorage(opts?: { failTimes?: number }) {
  const map = new Map<string, string>();
  let remainingFails = opts?.failTimes ?? 0;
  return {
    map,
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      if (remainingFails > 0) {
        remainingFails -= 1;
        throw new Error('QuotaExceededError');
      }
      map.set(k, v);
    },
  };
}

describe('ChartAutoSaver', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces rapid edits, respects maxWait, and flushes immediately on demand', () => {
    const storage = makeMemoryStorage();
    const saver = new ChartAutoSaver({ storage, debounceMs: 1500, maxWaitMs: 8000 });
    const c1 = createDefaultChartData();
    c1['18'].probing_depth_buccal = [3, 3, 3];

    saver.schedule(c1);
    expect(storage.map.has(CHART_DATA_KEY)).toBe(false);

    vi.advanceTimersByTime(1400);
    expect(storage.map.has(CHART_DATA_KEY)).toBe(false);

    vi.advanceTimersByTime(200);
    expect(storage.map.has(CHART_DATA_KEY)).toBe(true);
    expect(saver.getRevision()).toBe(1);

    // Forced flush writes immediately without waiting for debounce.
    const c2 = createDefaultChartData();
    c2['17'].probing_depth_buccal = [4, 4, 4];
    saver.schedule(c2);
    expect(saver.flush()).toBe(true);
    expect(saver.getRevision()).toBe(2);
    saver.dispose();
  });

  it('retries with exponential backoff on QuotaExceededError and reports exhaustion', () => {
    const exhausted = vi.fn();
    const storage = makeMemoryStorage({ failTimes: 10 });
    const saver = new ChartAutoSaver({
      storage,
      debounceMs: 100,
      maxWaitMs: 10_000,
      retryDelaysMs: [200, 400],
      onSaveErrorExhausted: exhausted,
    });

    saver.schedule(createDefaultChartData());
    vi.advanceTimersByTime(100);
    expect(saver.getStatus().state).toBe('retrying');
    vi.advanceTimersByTime(200);
    expect(saver.getStatus().state).toBe('retrying');
    vi.advanceTimersByTime(400);
    expect(saver.getStatus().state).toBe('error');
    expect(exhausted).toHaveBeenCalledTimes(1);
    saver.dispose();
  });

  it('intercepts external revision conflicts instead of silently overwriting', () => {
    const storage = makeMemoryStorage();
    const onConflict = vi.fn();
    const saver = new ChartAutoSaver({
      storage,
      debounceMs: 100,
      maxWaitMs: 5000,
      onConflict,
    });
    const chart = createDefaultChartData();
    saver.schedule(chart);
    expect(saver.flush()).toBe(true);
    expect(saver.getRevision()).toBe(1);

    // Simulate external write advancing revision to 5.
    storage.map.set(
      CHART_META_KEY,
      JSON.stringify({ revision: 5, updatedAt: Date.now(), chartSessionKey: 'ext' }),
    );
    saver.schedule(chart);
    expect(saver.flush()).toBe(false);
    expect(saver.getStatus().state).toBe('conflict');
    expect(onConflict).toHaveBeenCalledTimes(1);

    // Force overwrite resolves conflict cleanly and advances revision past external.
    expect(saver.forceResolveConflict(chart)).toBe(true);
    expect(saver.getRevision()).toBe(6);
    saver.dispose();
  });
});
