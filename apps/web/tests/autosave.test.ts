import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoSaveController } from '../src/hooks/useAutoSave';

interface Snap {
  data: string;
  smoking: string;
}

function buildDiff(baseline: Snap, current: Snap) {
  const diff: Partial<Snap> = {};
  if (baseline.data !== current.data) diff.data = current.data;
  if (baseline.smoking !== current.smoking) diff.smoking = current.smoking;
  return Object.keys(diff).length > 0 ? diff : null;
}

describe('AutoSaveController', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('debounces and only sends changed columns', async () => {
    const save = vi.fn(async () => ({}));
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'a', smoking: '' });
    c.update({ data: 'a', smoking: 'light' });
    c.update({ data: 'a', smoking: 'heavy' });
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(800);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ smoking: 'heavy' });
    expect(c.state.status).toBe('saved');
    expect(c.hasUnsavedChanges()).toBe(false);
  });

  it('maxWait forces a save during continuous editing', async () => {
    const save = vi.fn(async () => ({}));
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: '0', smoking: '' });
    for (let i = 1; i <= 6; i += 1) {
      c.update({ data: String(i), smoking: '' });
      await vi.advanceTimersByTimeAsync(600);
    }
    expect(save).toHaveBeenCalled();
  });

  it('single-flight: edits during save are merged into a follow-up', async () => {
    let release: (() => void) | null = null;
    const save = vi.fn(
      () =>
        new Promise<Partial<Snap>>((resolve) => {
          release = () => resolve({});
        })
    );
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'a', smoking: '' });
    c.update({ data: 'b', smoking: '' });
    const flushing = c.flush();
    c.update({ data: 'c', smoking: 'light' });
    release!();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({ data: 'c', smoking: 'light' });
    release!();
    await expect(flushing).resolves.toBe(true);
    expect(c.hasUnsavedChanges()).toBe(false);
  });

  it('retries transient failures with backoff, then succeeds', async () => {
    const err = Object.assign(new Error('boom'), { status: 503 });
    const save = vi
      .fn()
      .mockRejectedValueOnce(err)
      .mockResolvedValue({});
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'a', smoking: '' });
    c.update({ data: 'b', smoking: '' });
    const flushing = c.flush();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(flushing).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(c.state.status).toBe('saved');
  });

  it('409 goes to conflict without retry; flush returns false', async () => {
    const err = Object.assign(new Error('conflict'), { status: 409, code: 'VERSION_CONFLICT' });
    const save = vi.fn(async () => {
      throw err;
    });
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'a', smoking: '' });
    c.update({ data: 'b', smoking: '' });
    await expect(c.flush()).resolves.toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
    expect(c.state.status).toBe('conflict');
    // Further updates do not auto-save while in conflict.
    c.update({ data: 'c', smoking: '' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('no diff means no request and flush resolves true', async () => {
    const save = vi.fn(async () => ({}));
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'a', smoking: '' });
    c.update({ data: 'a', smoking: '' });
    await expect(c.flush()).resolves.toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it('resetBaseline discards pending timers (resource switch)', async () => {
    const save = vi.fn(async () => ({}));
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'a', smoking: '' });
    c.update({ data: 'b', smoking: '' });
    c.resetBaseline({ data: 'x', smoking: '' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).not.toHaveBeenCalled();
    expect(c.hasUnsavedChanges()).toBe(false);
  });

  it('undo during debounce cancels pending QR overwrite without saving stale data', async () => {
    const save = vi.fn(async () => ({}));
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'orig', smoking: '' });
    c.update({ data: 'qr', smoking: '' });
    await vi.advanceTimersByTimeAsync(300);
    c.update({ data: 'orig', smoking: '' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).not.toHaveBeenCalled();
    expect(c.state.status).toBe('idle');
    expect(c.hasUnsavedChanges()).toBe(false);
  });

  it('undo while save is in flight immediately follows up to persist reverted state', async () => {
    const resolvers: Array<() => void> = [];
    const save = vi.fn(
      () =>
        new Promise<Partial<Snap>>((resolve) => {
          resolvers.push(() => resolve({}));
        })
    );
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'orig', smoking: '' });
    c.update({ data: 'qr', smoking: '' });
    const flushing = c.flush();
    // User undoes back to 'orig' while 'qr' is in flight.
    c.update({ data: 'orig', smoking: '' });
    resolvers[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenNthCalledWith(1, { data: 'qr' });
    expect(save).toHaveBeenNthCalledWith(2, { data: 'orig' });
    resolvers[1]();
    await expect(flushing).resolves.toBe(true);
    expect(c.hasUnsavedChanges()).toBe(false);
  });

  it('clear discards timers and resets status to idle', async () => {
    const save = vi.fn(async () => ({}));
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'a', smoking: '' });
    c.update({ data: 'b', smoking: '' });
    c.clear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).not.toHaveBeenCalled();
    expect(c.state.status).toBe('idle');
    expect(c.hasUnsavedChanges()).toBe(false);
  });

  it('in-flight save without any real edit does not trigger a second flush', async () => {
    let release: (() => void) | null = null;
    const save = vi.fn(
      () =>
        new Promise<Partial<Snap>>((resolve) => {
          release = () => resolve({});
        })
    );
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'v0', smoking: '' });
    c.update({ data: 'v1', smoking: '' });
    const flushing = c.flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ data: 'v1' });
    // Simulate host ignoring spurious mount onDirtyChange(false, v0)
    const dirty = false;
    if (dirty) c.update({ data: 'v0', smoking: '' });
    release!();
    await vi.advanceTimersByTimeAsync(5000);
    await expect(flushing).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(c.state.status).toBe('saved');
    expect(c.hasUnsavedChanges()).toBe(false);
  });

  it('409 conflict force-overwrite still persists v1 when stale dirty=false echo is ignored', async () => {
    const err = Object.assign(new Error('conflict'), { status: 409, code: 'VERSION_CONFLICT' });
    const save = vi
      .fn<((diff: Partial<Snap>) => Promise<Partial<Snap>>)>()
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce({});
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'v0', smoking: '' });
    c.update({ data: 'v1', smoking: '' });
    await expect(c.flush()).resolves.toBe(false);
    expect(c.state.status).toBe('conflict');
    // Spurious mount onDirtyChange(false, v0) is ignored by host
    const dirty = false;
    if (dirty) c.update({ data: 'v0', smoking: '' });
    // Force overwrite resolves conflict and flushes the real v1 draft
    c.clearConflict();
    await expect(c.flush()).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenNthCalledWith(2, { data: 'v1' });
    expect(c.state.status).toBe('saved');
  });

  it('saved state followed by ignored dirty=false echo emits no further PUT', async () => {
    const save = vi.fn(async () => ({}));
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'v0', smoking: '' });
    c.update({ data: 'v1', smoking: '' });
    await vi.advanceTimersByTimeAsync(800);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ data: 'v1' });
    expect(c.state.status).toBe('saved');
    // Spurious mount onDirtyChange(false, v0) is ignored by host
    const dirty = false;
    if (dirty) c.update({ data: 'v0', smoking: '' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(c.state.status).toBe('saved');
  });

  it('debounce period with ignored dirty=false echo keeps v1 scheduled and saves once', async () => {
    const save = vi.fn(async () => ({}));
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'v0', smoking: '' });
    c.update({ data: 'v1', smoking: '' });
    await vi.advanceTimersByTimeAsync(200);
    const dirty = false;
    if (dirty) c.update({ data: 'v0', smoking: '' });
    await vi.advanceTimersByTimeAsync(600);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ data: 'v1' });
    expect(c.state.status).toBe('saved');
  });

  it('in-flight save with real follow-up edit v2 persists v2 immediately after v1', async () => {
    const resolvers: Array<() => void> = [];
    const save = vi.fn(
      () =>
        new Promise<Partial<Snap>>((resolve) => {
          resolvers.push(() => resolve({}));
        })
    );
    const c = new AutoSaveController<Snap, Partial<Snap>>({ buildDiff, save });
    c.resetBaseline({ data: 'v0', smoking: '' });
    c.update({ data: 'v1', smoking: '' });
    const flushing = c.flush();
    c.update({ data: 'v2', smoking: '' });
    resolvers[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenNthCalledWith(1, { data: 'v1' });
    expect(save).toHaveBeenNthCalledWith(2, { data: 'v2' });
    resolvers[1]();
    await expect(flushing).resolves.toBe(true);
    expect(c.hasUnsavedChanges()).toBe(false);
  });
});
