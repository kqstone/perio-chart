import React from 'react';
import { Tooltip } from 'antd';
import {
  deriveSaveStatusMeta,
  type DeriveSaveStatusInput,
  type SaveBadgeKind,
  type SaveStatusBadgeMeta,
} from './saveStatusMeta';

export type { DeriveSaveStatusInput, SaveBadgeKind, SaveStatusBadgeMeta };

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
