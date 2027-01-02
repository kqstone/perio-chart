/**
 * Edit-lock port abstraction aligned with docs/voice-interaction-plan.md §7.3.
 *
 * Mobile is currently a standalone single-device local chart app without a
 * backend lease-lock service; `LocalChartLockAdapter` provides P9A local
 * read-only locking and simulated/cross-tab lock-loss handling so future
 * desktop/server sync can swap in a lease-lock adapter without changing UI code.
 */
export type EditLockMode =
  | 'editable'
  | 'readonly_manual'
  | 'readonly_locked_by_other'
  | 'readonly_lock_lost'
  | 'readonly_archived'
  | 'readonly_no_chart'
  | 'readonly_no_permission';

export interface EditLockState {
  mode: EditLockMode;
  canEdit: boolean;
  reasonText?: string;
  /** Machine-readable block reason (e.g. VoiceBlockReason) used for audit. */
  reasonCode?: string;
  lockToken?: string;
  holderLabel?: string;
}

export interface VoiceEditLockPort {
  getState(): EditLockState;
  acquire(): Promise<EditLockState>;
  renew(): Promise<EditLockState>;
  release(): Promise<EditLockState>;
  subscribe(listener: (state: EditLockState) => void): () => void;
  onLockLost(listener: (state: EditLockState) => void): () => void;
}

const EDITABLE_STATE: EditLockState = {
  mode: 'editable',
  canEdit: true,
};

export class LocalChartLockAdapter implements VoiceEditLockPort {
  private state: EditLockState = { ...EDITABLE_STATE };
  private subscribers = new Set<(state: EditLockState) => void>();
  private lockLostHandlers = new Set<(state: EditLockState) => void>();
  private storageListener: ((ev: StorageEvent) => void) | null = null;

  constructor(options?: { watchStorageKey?: string }) {
    const key = options?.watchStorageKey;
    if (key && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this.storageListener = (ev: StorageEvent) => {
        if (ev.key === key && ev.newValue && this.state.canEdit) {
          this.simulateLockLost('其他窗口/实例已更新');
        }
      };
      window.addEventListener('storage', this.storageListener);
    }
  }

  getState(): EditLockState {
    return { ...this.state };
  }

  private updateState(next: EditLockState): EditLockState {
    this.state = next;
    for (const cb of this.subscribers) cb(this.getState());
    return this.getState();
  }

  async acquire(): Promise<EditLockState> {
    return this.updateState({
      mode: 'editable',
      canEdit: true,
      lockToken: `local-${Date.now().toString(36)}`,
    });
  }

  async renew(): Promise<EditLockState> {
    return this.getState();
  }

  async release(): Promise<EditLockState> {
    return this.updateState({
      mode: 'readonly_manual',
      canEdit: false,
      reasonText: '已手动锁定只读（防误触/防误录）',
    });
  }

  /** Convenience synchronous toggle for local manual lock/unlock button (P9A). */
  setManualLock(locked: boolean): EditLockState {
    if (locked) {
      return this.updateState({
        mode: 'readonly_manual',
        canEdit: false,
        reasonText: '已手动锁定只读（防误触/防误录）',
      });
    }
    return this.updateState({
      mode: 'editable',
      canEdit: true,
      lockToken: `local-${Date.now().toString(36)}`,
    });
  }

  /** Trigger lock-loss path (also usable by fault-injection unit tests). */
  simulateLockLost(holderLabel = '其他设备'): EditLockState {
    const next: EditLockState = {
      mode: 'readonly_lock_lost',
      canEdit: false,
      holderLabel,
      reasonText: `编辑锁已失效（${holderLabel}）`,
    };
    this.updateState(next);
    for (const cb of this.lockLostHandlers) cb(this.getState());
    return this.getState();
  }

  subscribe(listener: (state: EditLockState) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  onLockLost(listener: (state: EditLockState) => void): () => void {
    this.lockLostHandlers.add(listener);
    return () => {
      this.lockLostHandlers.delete(listener);
    };
  }

  dispose(): void {
    if (this.storageListener && typeof window !== 'undefined') {
      window.removeEventListener('storage', this.storageListener);
      this.storageListener = null;
    }
    this.subscribers.clear();
    this.lockLostHandlers.clear();
  }
}
