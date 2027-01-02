import React from 'react';
import { Tooltip } from 'antd';
import type { AutoSaveStatus } from '../hooks/useAutoSave';

export type SaveBadgeKind =
  | 'readonly'
  | 'saved'
  | 'dirty'
  | 'saving'
  | 'retrying'
  | 'error'
  | 'conflict';

export interface SaveStatusBadgeMeta {
  kind: SaveBadgeKind;
  label: string;
  tooltip: string;
  clickable: boolean;
  action?: 'retry' | 'conflict';
}

export interface DeriveSaveStatusInput {
  status: AutoSaveStatus;
  lastSavedAt: Date | null;
  readOnly: boolean;
  hasActiveChart: boolean;
  isMergedView: boolean;
  activeTab: 'basic' | 'chart' | 'stats';
}

function formatTime(date: Date | null): string | null {
  if (!date || Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString('zh-CN', { hour12: false });
}

export function deriveSaveStatusMeta(input: DeriveSaveStatusInput): SaveStatusBadgeMeta | null {
  if (!input.hasActiveChart || input.isMergedView) return null;

  if (input.readOnly) {
    if (input.activeTab !== 'chart') return null;
    return {
      kind: 'readonly',
      label: '只读',
      tooltip: '当前为只读模式，不可修改',
      clickable: false,
    };
  }

  switch (input.status) {
    case 'error':
      return {
        kind: 'error',
        label: '保存失败',
        tooltip: '保存失败，点击立即重试',
        clickable: true,
        action: 'retry',
      };
    case 'conflict':
      return {
        kind: 'conflict',
        label: '保存冲突',
        tooltip: '检查表已被其他设备修改，点击查看冲突处理',
        clickable: true,
        action: 'conflict',
      };
    case 'retrying':
      return {
        kind: 'retrying',
        label: '重试中',
        tooltip: '网络波动，正在自动重试保存…',
        clickable: false,
      };
    case 'saving':
      return {
        kind: 'saving',
        label: '保存中',
        tooltip: '正在自动保存检查表…',
        clickable: false,
      };
    case 'dirty':
      return {
        kind: 'dirty',
        label: '未保存',
        tooltip: '有未保存修改，0.8s 内自动保存（也可按 Ctrl/Cmd+S）',
        clickable: false,
      };
    case 'saved':
    case 'idle':
    default: {
      if (input.activeTab !== 'chart') return null;
      const savedTime = formatTime(input.lastSavedAt);
      return {
        kind: 'saved',
        label: '已保存',
        tooltip: savedTime ? `已于 ${savedTime} 自动保存` : '检查表已自动保存',
        clickable: false,
      };
    }
  }
}

export interface SaveStatusBadgeProps extends DeriveSaveStatusInput {
  retrying?: boolean;
  onRetry?: () => void;
  onOpenConflict?: () => void;
}

export const SaveStatusBadge: React.FC<SaveStatusBadgeProps> = ({
  retrying = false,
  onRetry,
  onOpenConflict,
  ...rest
}) => {
  const meta = deriveSaveStatusMeta(rest);
  if (!meta) return null;

  const content = (
    <>
      <span className="save-status-dot" aria-hidden="true" />
      <span className="save-status-text">{meta.label}</span>
    </>
  );

  if (meta.clickable) {
    const handleClick = () => {
      if (meta.action === 'retry') onRetry?.();
      if (meta.action === 'conflict') onOpenConflict?.();
    };
    return (
      <Tooltip title={meta.tooltip}>
        <button
          type="button"
          className={`save-status-badge is-${meta.kind} is-clickable`}
          disabled={meta.action === 'retry' && retrying}
          onClick={handleClick}
          aria-label={meta.action === 'retry' ? '保存失败，点击重试' : meta.tooltip}
        >
          {content}
        </button>
      </Tooltip>
    );
  }

  return (
    <Tooltip title={meta.tooltip}>
      <span className={`save-status-badge is-${meta.kind}`} role="status" aria-live="polite">
        {content}
      </span>
    </Tooltip>
  );
};
