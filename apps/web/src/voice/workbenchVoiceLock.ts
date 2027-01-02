import type { EditLockMode } from '@kqstone/perio-voice';

/** Why voice dictation is blocked (highest priority first). */
export type VoiceBlockReason =
  | 'no_permission'
  | 'no_chart'
  | 'merged_view'
  | 'lock_lost'
  | 'locked_by_other';

export const VOICE_BLOCK_TEXT: Record<VoiceBlockReason, string> = {
  no_permission: '当前账号无编辑权限，无法语音录入',
  no_chart: '请先打开一份可编辑的牙周检查表',
  merged_view: '合并视图为只读，无法语音录入',
  lock_lost: '编辑锁已被其他设备接管，已转为只读',
  locked_by_other:
    '该患者正在其他标签页或设备上编辑（可能是你本人），当前为只读；可在工具栏「强制接管」',
};

const VOICE_BLOCK_MODE: Record<VoiceBlockReason, EditLockMode> = {
  no_permission: 'readonly_no_permission',
  no_chart: 'readonly_no_chart',
  merged_view: 'readonly_archived',
  lock_lost: 'readonly_lock_lost',
  locked_by_other: 'readonly_locked_by_other',
};

export interface WorkbenchVoiceLockInput {
  editPermission: boolean;
  hasChart: boolean;
  isMergedView: boolean;
  /** null (lock not yet decided) is treated as editable, same as manual editing. */
  lockMode: 'editor' | 'readonly' | null;
  lockLost: boolean;
}

export interface WorkbenchVoiceLock {
  canEdit: boolean;
  reason: VoiceBlockReason | null;
  mode: EditLockMode;
  reasonText?: string;
  lost: boolean;
}

/** Single source of truth for "manual editing is possible" (ignores permission). */
export function isManualEditable(
  i: Pick<WorkbenchVoiceLockInput, 'hasChart' | 'isMergedView' | 'lockMode'>,
): boolean {
  return i.hasChart && !i.isMergedView && i.lockMode !== 'readonly';
}

export function deriveWorkbenchVoiceLock(i: WorkbenchVoiceLockInput): WorkbenchVoiceLock {
  const canEdit = i.editPermission && isManualEditable(i);
  let reason: VoiceBlockReason | null = null;
  if (!canEdit) {
    if (!i.editPermission) reason = 'no_permission';
    else if (!i.hasChart) reason = 'no_chart';
    else if (i.isMergedView) reason = 'merged_view';
    else if (i.lockLost) reason = 'lock_lost';
    else reason = 'locked_by_other';
  }
  return {
    canEdit,
    reason,
    mode: reason ? VOICE_BLOCK_MODE[reason] : 'editable',
    reasonText: reason ? VOICE_BLOCK_TEXT[reason] : undefined,
    lost: reason === 'lock_lost',
  };
}
