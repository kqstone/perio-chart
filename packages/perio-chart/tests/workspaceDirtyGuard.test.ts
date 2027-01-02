import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateWorkspaceDirtyEmit,
  type WorkspaceDirtyGuardState,
} from '../src/workspaceDirtyGuard';

function makeState<T>(): WorkspaceDirtyGuardState<T> {
  return { initial: null, hasEmitted: false };
}

describe('PerioChartWorkspace dirty emit guard', () => {
  it('skips initial mount echo with isDirty=false', () => {
    const v0 = { '11': { pd: [3, 3, 3, 3, 3, 3] } };
    const state = makeState<typeof v0>();
    expect(evaluateWorkspaceDirtyEmit(state, false, v0)).toBe(false);
  });

  it('skips React StrictMode second mount invocation and pre-edit callback identity changes', () => {
    const v0 = { '11': { pd: [3, 3, 3, 3, 3, 3] } };
    const state = makeState<typeof v0>();
    expect(evaluateWorkspaceDirtyEmit(state, false, v0)).toBe(false);
    expect(evaluateWorkspaceDirtyEmit(state, false, v0)).toBe(false);
    expect(evaluateWorkspaceDirtyEmit(state, false, v0)).toBe(false);
  });

  it('emits on real edits and still emits isDirty=false when savedToken clears dirty state', () => {
    const v0 = { '11': { pd: [3, 3, 3, 3, 3, 3] } };
    const v1 = { '11': { pd: [5, 3, 3, 3, 3, 3] } };
    const state = makeState<typeof v0>();
    expect(evaluateWorkspaceDirtyEmit(state, false, v0)).toBe(false);
    expect(evaluateWorkspaceDirtyEmit(state, true, v1)).toBe(true);
    // savedToken increments -> isDirty returns to false while chartData stays v1
    expect(evaluateWorkspaceDirtyEmit(state, false, v1)).toBe(true);
  });

  it('emits isDirty=true even when syncChartData restores the exact initial object reference', () => {
    const v0 = { '11': { pd: [3, 3, 3, 3, 3, 3] } };
    const state = makeState<typeof v0>();
    expect(evaluateWorkspaceDirtyEmit(state, false, v0)).toBe(false);
    expect(evaluateWorkspaceDirtyEmit(state, true, v0)).toBe(true);
    // After a prior emit, savedToken clearing dirty still notifies external hosts
    expect(evaluateWorkspaceDirtyEmit(state, false, v0)).toBe(true);
  });

  it('is wired into PerioChartWorkspace without changing savedToken or syncChartData flow', () => {
    const src = readFileSync(resolve(__dirname, '../src/PerioChartWorkspace.tsx'), 'utf8');
    expect(src).toContain('evaluateWorkspaceDirtyEmit(dirtyGuardRef.current, isDirty, chartData)');
    expect(src).toContain('seenSavedTokenRef.current = savedToken;\n    setIsDirty(false);');
    expect(src).toContain('setChartData(syncChartData.data);\n    setIsDirty(true);');
    expect(src).toContain('onDirtyChange?: (dirty: boolean, data: ChartData) => void;');
  });
});
