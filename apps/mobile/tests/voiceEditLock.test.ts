import { describe, expect, it, vi } from 'vitest';
import { LocalChartLockAdapter } from '../src/voice/editLock';

describe('LocalChartLockAdapter (P9A)', () => {
  it('supports manual lock/unlock and emits lock-lost notifications', async () => {
    const adapter = new LocalChartLockAdapter();
    const states: string[] = [];
    const onLost = vi.fn();
    adapter.subscribe((s) => states.push(s.mode));
    adapter.onLockLost(onLost);

    expect(adapter.getState().canEdit).toBe(true);

    const locked = adapter.setManualLock(true);
    expect(locked.canEdit).toBe(false);
    expect(locked.mode).toBe('readonly_manual');

    const unlocked = adapter.setManualLock(false);
    expect(unlocked.canEdit).toBe(true);
    expect(unlocked.mode).toBe('editable');

    const lost = adapter.simulateLockLost('诊室平板 B');
    expect(lost.canEdit).toBe(false);
    expect(lost.mode).toBe('readonly_lock_lost');
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(states).toEqual(['readonly_manual', 'editable', 'readonly_lock_lost']);

    await adapter.acquire();
    expect(adapter.getState().canEdit).toBe(true);
    adapter.dispose();
  });
});
