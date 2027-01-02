import type { EditLockMode, EditLockState, VoiceEditLockPort } from '@kqstone/perio-voice';
import { VOICE_BLOCK_TEXT } from './workbenchVoiceLock';

/**
 * Edit-lock adapter bridging workbench lock state (Web patient lease lock,
 * merged-view readonly, no active chart, or manual desktop lock) into
 * `VoiceSessionController`. When `canEdit` flips from `true` to `false` due
 * to lock takeover/loss, `onLockLost` fires immediately so capture & cloud WS
 * disconnect without delay.
 */
export class WorkbenchLockAdapter implements VoiceEditLockPort {
  // Fail-closed until the workbench pushes its first real state.
  private state: EditLockState = {
    mode: 'readonly_no_chart',
    canEdit: false,
    reasonText: VOICE_BLOCK_TEXT.no_chart,
    reasonCode: 'no_chart',
  };
  private readonly subscribers = new Set<(state: EditLockState) => void>();
  private readonly lockLostHandlers = new Set<(state: EditLockState) => void>();

  getState(): EditLockState {
    return { ...this.state };
  }

  async acquire(): Promise<EditLockState> {
    return this.getState();
  }

  async renew(): Promise<EditLockState> {
    return this.getState();
  }

  async release(): Promise<EditLockState> {
    return this.getState();
  }

  syncLock(params: {
    canEdit: boolean;
    mode?: EditLockMode;
    reasonText?: string;
    reasonCode?: string;
    lost?: boolean;
  }): void {
    const prevCanEdit = this.state.canEdit;
    const next: EditLockState = params.canEdit
      ? { mode: 'editable', canEdit: true }
      : {
          mode: params.mode ?? 'readonly_locked_by_other',
          canEdit: false,
          reasonText: params.reasonText ?? '当前检查表已锁定只读，无法语音录入',
          ...(params.reasonCode ? { reasonCode: params.reasonCode } : {}),
        };
    const changed =
      prevCanEdit !== next.canEdit ||
      this.state.mode !== next.mode ||
      this.state.reasonText !== next.reasonText ||
      this.state.reasonCode !== next.reasonCode;
    this.state = next;
    if (changed) {
      for (const cb of this.subscribers) cb(this.getState());
    }
    if (prevCanEdit && !next.canEdit && params.lost) {
      for (const cb of this.lockLostHandlers) cb(this.getState());
    }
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
}
