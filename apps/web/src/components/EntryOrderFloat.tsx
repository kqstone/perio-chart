import React from 'react';
import { Switch } from 'antd';
import {
  ENTRY_ORDER_PRESETS,
  matchEntryOrderPreset,
  type EntryOrderConfig,
} from '@kqstone/perio-chart';

export default function EntryOrderFloat({
  value,
  open,
  onOpenChange,
  onChange,
}: {
  value: EntryOrderConfig;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (next: EntryOrderConfig) => void;
}) {
  const activePreset = matchEntryOrderPreset(value);
  const label =
    activePreset === 'custom'
      ? '自定义顺序'
      : ENTRY_ORDER_PRESETS.find((p) => p.id === activePreset)?.label ?? '按指标 · 蛇形';

  if (!open) {
    return (
      <button
        type="button"
        className="entry-items-collapsed"
        onClick={() => onOpenChange(true)}
        title="快捷切换录入顺序与跳过已填格"
      >
        ⇥ {label}
        {value.skipFilled ? ' · 跳填' : ''} ▾
      </button>
    );
  }

  return (
    <div className="entry-order-panel" role="dialog" aria-label="快捷切换录入习惯">
      <button
        type="button"
        className="entry-items-title"
        onClick={() => onOpenChange(false)}
      >
        录入习惯<span aria-hidden="true">▴</span>
      </button>
      <div className="entry-order-float-list">
        {ENTRY_ORDER_PRESETS.map((preset) => {
          const selected = activePreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              className={`entry-order-float-item${selected ? ' is-selected' : ''}`}
              onClick={() => {
                onChange({
                  ...preset.config,
                  quadrantOrder: [...preset.config.quadrantOrder],
                  metricOrder: [...preset.config.metricOrder],
                  skipFilled: value.skipFilled,
                });
                onOpenChange(false);
              }}
            >
              <span className="entry-order-float-label">{preset.label}</span>
              {selected ? <span className="entry-order-float-check">✓</span> : null}
            </button>
          );
        })}
        {activePreset === 'custom' ? (
          <div className="entry-order-float-custom">当前为自定义配置（可在设置中微调）</div>
        ) : null}
      </div>
      <div className="entry-order-float-foot">
        <div className="entry-order-float-switch">
          <span>跳过已填格</span>
          <Switch
            size="small"
            checked={value.skipFilled}
            onChange={(skipFilled) => onChange({ ...value, skipFilled })}
            aria-label="跳过已填格"
          />
        </div>
        <div className="entry-order-float-hint">
          <code>←/→</code> 前后格 · <code>Shift+Enter</code> 下一牙
        </div>
      </div>
    </div>
  );
}
