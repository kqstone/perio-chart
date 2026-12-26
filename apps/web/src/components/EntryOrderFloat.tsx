import React from 'react';
import { Switch } from 'antd';
import {
  ENTRY_ORDER_PRESETS,
  matchEntryOrderPreset,
  type EntryOrderConfig,
} from '@kqstone/perio-chart';

export default function EntryOrderFloatPanel({
  value,
  onChange,
  onSelectPreset,
}: {
  value: EntryOrderConfig;
  onChange: (next: EntryOrderConfig) => void;
  onSelectPreset?: () => void;
}) {
  const activePreset = matchEntryOrderPreset(value);

  return (
    <div className="entry-order-float-body">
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
                onSelectPreset?.();
              }}
            >
              <span className="entry-order-float-item-text">
                <span className="entry-order-float-label">{preset.label}</span>
                <span className="entry-order-float-sub">{preset.description}</span>
              </span>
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
          <span>自动推进跳过已填格</span>
          <Switch
            size="small"
            checked={value.skipFilled}
            onChange={(skipFilled) => onChange({ ...value, skipFilled })}
            aria-label="自动推进跳过已填格"
          />
        </div>
        <div className="entry-order-float-hint">
          快捷键：<code>←/→</code> 前后格 · <code>Shift+Enter</code> 下一牙
        </div>
      </div>
    </div>
  );
}
