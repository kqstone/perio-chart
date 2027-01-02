import React from 'react';
import { Input, InputNumber, Select } from 'antd';
import {
  SMOKING_LABELS,
  SYSTEMIC_LABELS,
  smokingTierFromCigs,
  type PraInputs,
  type SmokingStatus,
  type SystemicFactor,
} from '../pra';

export interface PraInputsFormProps {
  value: PraInputs;
  onChange: (next: PraInputs, coalesceKey: string) => void;
  disabled?: boolean;
  layout?: 'popover' | 'modal';
  getPopupContainer?: (triggerNode: HTMLElement) => HTMLElement;
}

/**
 * Controlled pure 5-field PRA risk input form.
 * Reused by the toolbar "牙周风险录入" Popover/Drawer and NewChartModal.
 * Strictly preserves empty semantics (null / '' = 未记录, never coerced to 0 / none).
 */
export const PraInputsForm: React.FC<PraInputsFormProps> = ({
  value,
  onChange,
  disabled = false,
  layout = 'popover',
  getPopupContainer,
}) => {
  const cigsDisabled = disabled || (value.smoking !== 'light' && value.smoking !== 'heavy');
  const hba1cDisabled = disabled || value.systemic !== 'present';

  return (
    <div className={`pra-inputs-form is-${layout}`}>
      <label className="pra-inputs-field is-full">
        <span className="pra-inputs-label">
          <span>最大骨吸收</span>
          <small className="pra-inputs-hint">BL / 年龄自动计算</small>
        </span>
        <Input
          type="number"
          aria-label="最大骨吸收百分比"
          disabled={disabled}
          min={0}
          max={100}
          placeholder="未记录"
          suffix="%"
          value={value.boneLossPercent ?? ''}
          onChange={(e) => {
            const raw = e.target.value;
            const parsed = raw === '' ? null : Number(raw);
            onChange(
              {
                ...value,
                boneLossPercent: parsed !== null && Number.isFinite(parsed) ? parsed : null,
              },
              'pra.boneLossPercent',
            );
          }}
        />
      </label>

      <label className="pra-inputs-field">
        <span className="pra-inputs-label">吸烟档位</span>
        <Select<SmokingStatus>
          aria-label="吸烟档位"
          disabled={disabled}
          value={value.smoking}
          getPopupContainer={getPopupContainer}
          onChange={(smoking) => {
            const curCigs = value.smokingCigsPerDay;
            const clearCigs =
              smoking === 'none' ||
              smoking === '' ||
              (curCigs != null && smokingTierFromCigs(curCigs) !== smoking);
            onChange(
              {
                ...value,
                smoking,
                ...(clearCigs ? { smokingCigsPerDay: null } : {}),
              },
              'pra.smoking',
            );
          }}
          options={[
            { value: '', label: '未记录' },
            { value: 'none', label: SMOKING_LABELS.none },
            { value: 'light', label: SMOKING_LABELS.light },
            { value: 'heavy', label: SMOKING_LABELS.heavy },
          ]}
        />
      </label>

      <label className="pra-inputs-field">
        <span className="pra-inputs-label">日吸烟支数</span>
        <InputNumber
          aria-label="日吸烟支数"
          style={{ width: '100%' }}
          disabled={cigsDisabled}
          min={0}
          max={200}
          precision={0}
          placeholder={
            value.smoking === 'light'
              ? '1–19 支/天'
              : value.smoking === 'heavy'
                ? '≥20 支/天'
                : '先选吸烟档位'
          }
          suffix="支/天"
          value={value.smokingCigsPerDay ?? null}
          onChange={(val) => {
            const cigs =
              typeof val === 'number' && Number.isFinite(val) ? Math.round(val) : null;
            onChange(
              {
                ...value,
                smokingCigsPerDay: cigs,
                ...(cigs !== null ? { smoking: smokingTierFromCigs(cigs) } : {}),
              },
              'pra.smokingCigsPerDay',
            );
          }}
        />
      </label>

      <label className="pra-inputs-field">
        <span className="pra-inputs-label">全身因素</span>
        <Select<SystemicFactor>
          aria-label="全身因素"
          disabled={disabled}
          value={value.systemic}
          getPopupContainer={getPopupContainer}
          onChange={(systemic) =>
            onChange(
              {
                ...value,
                systemic,
                ...(systemic === 'none' || systemic === '' ? { hba1c: null } : {}),
              },
              'pra.systemic',
            )
          }
          options={[
            { value: '', label: '未记录' },
            { value: 'none', label: SYSTEMIC_LABELS.none },
            { value: 'present', label: SYSTEMIC_LABELS.present },
          ]}
        />
      </label>

      <label className="pra-inputs-field">
        <span className="pra-inputs-label">HbA1c</span>
        <InputNumber
          aria-label="HbA1c"
          style={{ width: '100%' }}
          disabled={hba1cDisabled}
          min={3.0}
          max={20.0}
          step={0.1}
          placeholder={value.systemic === 'present' ? '选填' : '先选全身因素'}
          suffix="%"
          value={value.hba1c ?? null}
          onChange={(val) => {
            const hba1c = typeof val === 'number' && Number.isFinite(val) ? val : null;
            onChange(
              {
                ...value,
                hba1c,
                ...(hba1c !== null ? { systemic: 'present' } : {}),
              },
              'pra.hba1c',
            );
          }}
        />
      </label>
    </div>
  );
};
