import { describe, expect, it } from 'vitest';
import { ChartHistoryController } from '../src/useChartHistory';

interface Snap {
  data: Record<string, number | null>;
  pra: string;
}

const snap = (v: number, pra = ''): Snap => ({ data: { '16.pd': v }, pra });

describe('ChartHistoryController', () => {
  it('undo/redo walk the snapshot stack', () => {
    const h = new ChartHistoryController<Snap>(snap(0));
    h.push(snap(1));
    h.push(snap(2));
    expect(h.getState().canUndo).toBe(true);
    expect(h.undo()).toEqual(snap(1));
    expect(h.undo()).toEqual(snap(0));
    expect(h.undo()).toBeNull();
    expect(h.redo()).toEqual(snap(1));
    expect(h.getState().present).toEqual(snap(1));
    expect(h.getState().canRedo).toBe(true);
  });

  it('new edit clears the redo stack', () => {
    const h = new ChartHistoryController<Snap>(snap(0));
    h.push(snap(1));
    h.push(snap(2));
    h.undo();
    h.push(snap(5));
    expect(h.getState().canRedo).toBe(false);
    expect(h.redo()).toBeNull();
    expect(h.undo()).toEqual(snap(1));
  });

  it('same coalesceKey inside the window merges into one step', () => {
    const h = new ChartHistoryController<Snap>(snap(0), { coalesceWindowMs: 1200 });
    h.push(snap(1), { coalesceKey: '16.pd.0', now: 1000 });
    h.push(snap(12), { coalesceKey: '16.pd.0', now: 1500 });
    h.push(snap(123), { coalesceKey: '16.pd.0', now: 2000 });
    expect(h.getState().undoDepth).toBe(1);
    expect(h.undo()).toEqual(snap(0));
    expect(h.redo()).toEqual(snap(123));
  });

  it('different key or expired window starts a new step', () => {
    const h = new ChartHistoryController<Snap>(snap(0), { coalesceWindowMs: 1200 });
    h.push(snap(1), { coalesceKey: '16.pd.0', now: 1000 });
    h.push(snap(2), { coalesceKey: '17.pd.0', now: 1100 });
    h.push(snap(3), { coalesceKey: '17.pd.0', now: 5000 });
    expect(h.getState().undoDepth).toBe(3);
  });

  it('transaction is exactly one step and breaks coalescing', () => {
    const h = new ChartHistoryController<Snap>(snap(0));
    h.push(snap(1), { coalesceKey: '16.pd.0', now: 1000 });
    // QR import overwrites many cells at once.
    h.push(snap(9, 'heavy'), { transaction: true, now: 1100 });
    h.push(snap(8, 'heavy'), { coalesceKey: '16.pd.0', now: 1200 });
    expect(h.getState().undoDepth).toBe(3);
    expect(h.undo()).toEqual(snap(9, 'heavy'));
    // One undo returns to the pre-import state.
    expect(h.undo()).toEqual(snap(1));
    expect(h.undo()).toEqual(snap(0));
  });

  it('caps the stack at the limit, dropping the oldest', () => {
    const h = new ChartHistoryController<Snap>(snap(0), { limit: 3 });
    for (let i = 1; i <= 5; i += 1) h.push(snap(i));
    expect(h.getState().undoDepth).toBe(3);
    expect(h.undo()).toEqual(snap(4));
    expect(h.undo()).toEqual(snap(3));
    expect(h.undo()).toEqual(snap(2));
    expect(h.undo()).toBeNull();
  });

  it('clear drops history and can reset present (chart switch)', () => {
    const h = new ChartHistoryController<Snap>(snap(0));
    h.push(snap(1));
    h.undo();
    h.clear(snap(7, 'light'));
    expect(h.getState().canUndo).toBe(false);
    expect(h.getState().canRedo).toBe(false);
    expect(h.getState().present).toEqual(snap(7, 'light'));
  });

  it('no-op push is skipped (echo from controlled components)', () => {
    const h = new ChartHistoryController<Snap>(snap(1));
    expect(h.push(snap(1))).toBe(false);
    expect(h.getState().undoDepth).toBe(0);
  });

  it('snapshots are isolated from later mutation', () => {
    const h = new ChartHistoryController<Snap>(snap(0));
    const next = snap(1);
    h.push(next);
    next.data['16.pd'] = 99;
    expect(h.getState().present).toEqual(snap(1));
    const undone = h.undo();
    undone!.data['16.pd'] = 42;
    expect(h.redo()).toEqual(snap(1));
  });
});
