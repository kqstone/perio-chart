import { describe, expect, it } from 'vitest';
import {
  VOICE_BLOCK_TEXT,
  deriveWorkbenchVoiceLock,
  isManualEditable,
  type WorkbenchVoiceLockInput,
} from '../src/voice/workbenchVoiceLock';
import { WorkbenchLockAdapter } from '../src/voice/workbenchLockAdapter';

const bools = [true, false];
const modes: WorkbenchVoiceLockInput['lockMode'][] = ['editor', 'readonly', null];
const all: WorkbenchVoiceLockInput[] = [];
for (const editPermission of bools)
  for (const hasChart of bools)
    for (const isMergedView of bools)
      for (const lockMode of modes)
        for (const lockLost of bools)
          all.push({ editPermission, hasChart, isMergedView, lockMode, lockLost });

describe('deriveWorkbenchVoiceLock', () => {
  it('T9: priority table for every combination', () => {
    for (const i of all) {
      const r = deriveWorkbenchVoiceLock(i);
      let expected: string | null;
      if (!i.editPermission) expected = 'no_permission';
      else if (!i.hasChart) expected = 'no_chart';
      else if (i.isMergedView) expected = 'merged_view';
      else if (i.lockMode === 'readonly') expected = i.lockLost ? 'lock_lost' : 'locked_by_other';
      else expected = null;
      expect(r.reason, JSON.stringify(i)).toBe(expected);
      expect(r.reasonText).toBe(expected ? VOICE_BLOCK_TEXT[expected as keyof typeof VOICE_BLOCK_TEXT] : undefined);
      expect(r.mode === 'editable').toBe(expected === null);
    }
  });

  it('T10: reason texts are distinct; merged view no longer reports no_chart (D1)', () => {
    const texts = Object.values(VOICE_BLOCK_TEXT);
    expect(new Set(texts).size).toBe(texts.length);
    const base = { editPermission: true, hasChart: true, isMergedView: false, lockMode: 'editor' as const, lockLost: false };
    expect(deriveWorkbenchVoiceLock({ ...base, hasChart: false }).reasonText).toBe(VOICE_BLOCK_TEXT.no_chart);
    expect(deriveWorkbenchVoiceLock({ ...base, lockMode: 'readonly' }).reasonText).toBe(VOICE_BLOCK_TEXT.locked_by_other);
    expect(deriveWorkbenchVoiceLock({ ...base, editPermission: false }).reasonText).toBe(VOICE_BLOCK_TEXT.no_permission);
    expect(deriveWorkbenchVoiceLock({ ...base, isMergedView: true }).reasonText).toBe(VOICE_BLOCK_TEXT.merged_view);
    expect(deriveWorkbenchVoiceLock({ ...base, lockMode: 'readonly', lockLost: true }).reasonText).toBe(VOICE_BLOCK_TEXT.lock_lost);
  });

  it('T11: voice canEdit === manual editable && permission for all combinations', () => {
    for (const i of all) {
      expect(deriveWorkbenchVoiceLock(i).canEdit).toBe(isManualEditable(i) && i.editPermission);
    }
  });

  it('T12: lockMode=null with a chart is editable', () => {
    const r = deriveWorkbenchVoiceLock({ editPermission: true, hasChart: true, isMergedView: false, lockMode: null, lockLost: false });
    expect(r.canEdit).toBe(true);
    expect(r.reason).toBeNull();
  });

  it('only lock_lost requests an onLockLost notification', () => {
    for (const i of all) {
      const r = deriveWorkbenchVoiceLock(i);
      expect(r.lost).toBe(r.reason === 'lock_lost');
    }
  });
});

describe('WorkbenchLockAdapter fail-closed', () => {
  it('T13: initial state is readonly_no_chart; first editable sync notifies; initial->lost does not fire onLockLost', () => {
    const lock = new WorkbenchLockAdapter();
    expect(lock.getState()).toMatchObject({ mode: 'readonly_no_chart', canEdit: false });
    const seen: boolean[] = [];
    const lost: string[] = [];
    lock.subscribe((s) => seen.push(s.canEdit));
    lock.onLockLost((s) => lost.push(s.mode));
    lock.syncLock({ canEdit: false, mode: 'readonly_lock_lost', lost: true });
    expect(lost).toEqual([]);
    lock.syncLock({ canEdit: true });
    expect(seen).toEqual([false, true]);
    lock.syncLock({ canEdit: false, mode: 'readonly_lock_lost', lost: true });
    expect(lost).toEqual(['readonly_lock_lost']);
  });
});
