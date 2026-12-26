import React from 'react';
import { Button, Segmented, Switch, Tag } from 'antd';
import { ArrowLeftOutlined, ArrowRightOutlined, UndoOutlined } from '@ant-design/icons';
import {
  DEFAULT_ENTRY_METRIC_ORDER,
  ENTRY_ORDER_PRESETS,
  PERIO_ITEM_LABELS,
  getOrderedQuadrantRunsPreview,
  matchEntryOrderPreset,
  type EntryOrderConfig,
  type EntryQuadrantCode,
  type EntryScope,
  type EntrySide,
  type EntrySideFlow,
  type EntrySiteOrder,
  type EntryToothInternalOrder,
  type PerioItem,
} from '@kqstone/perio-chart';

const QUADRANT_LABELS: Record<EntryQuadrantCode, string> = {
  1: '上右 (18–11)',
  2: '上左 (21–28)',
  3: '下左 (31–38)',
  4: '下右 (48–41)',
};

const QUADRANT_PRESETS: Array<{
  label: string;
  order: [EntryQuadrantCode, EntryQuadrantCode, EntryQuadrantCode, EntryQuadrantCode];
}> = [
  { label: '1→2→4→3（Z 形）', order: [1, 2, 4, 3] },
  { label: '1→2→3→4（顺时针）', order: [1, 2, 3, 4] },
  { label: '2→1→3→4（左起顺）', order: [2, 1, 3, 4] },
  { label: '1→4→2→3（右侧先）', order: [1, 4, 2, 3] },
];

const SCOPE_LABELS: Record<EntryScope, string> = {
  metric: '按指标',
  arch: '按颌',
  quadrant: '按象限',
  tooth: '按牙',
};

const QUADRANT_ORDER_EQUAL = (
  a: readonly EntryQuadrantCode[],
  b: readonly EntryQuadrantCode[],
) => a.length === b.length && a.every((q, idx) => q === b[idx]);

function EntryPathPreview({ config }: { config: EntryOrderConfig }) {
  const runs = getOrderedQuadrantRunsPreview(config.quadrantOrder);
  const byQuadrant = new Map(
    runs.map((run, idx) => [run.quadrant, { ...run, step: idx + 1 }]),
  );
  const renderBox = (q: EntryQuadrantCode) => {
    const info = byQuadrant.get(q);
    if (!info) return null;
    const arrow = info.dir === 'ltr' ? '→' : '←';
    return (
      <div key={q} className="entry-preview-quad">
        <span className="entry-preview-step">{info.step}</span>
        <span className="entry-preview-code">Q{q}</span>
        <span className="entry-preview-range">
          {info.startFdi} {arrow} {info.endFdi}
        </span>
      </div>
    );
  };
  return (
    <div className="entry-preview-box" aria-label="录入走位预览">
      <div className="entry-preview-grid">
        {renderBox(1)}
        {renderBox(2)}
        {renderBox(4)}
        {renderBox(3)}
      </div>
      <div className="entry-preview-meta">
        <span>{SCOPE_LABELS[config.scope]}</span>
        <span>·</span>
        <span>{config.firstSide === 'buccal' ? '先颊后舌' : '先舌后颊'}</span>
        <span>·</span>
        <span>{config.sideFlow === 'snake' ? '↩ 蛇形折返' : '↻ 同向重置'}</span>
        {config.skipFilled ? (
          <>
            <span>·</span>
            <span>跳过已填</span>
          </>
        ) : null}
      </div>
    </div>
  );
}

export default function EntryOrderSettingsCard({
  value,
  onChange,
}: {
  value: EntryOrderConfig;
  onChange: (next: EntryOrderConfig) => void;
}) {
  const activePreset = matchEntryOrderPreset(value);

  const patch = (partial: Partial<EntryOrderConfig>) => {
    onChange({ ...value, ...partial });
  };

  const moveMetric = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= value.metricOrder.length) return;
    const next = [...value.metricOrder];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    patch({ metricOrder: next });
  };

  const moveQuadrant = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= 4) return;
    const next = [...value.quadrantOrder] as [
      EntryQuadrantCode,
      EntryQuadrantCode,
      EntryQuadrantCode,
      EntryQuadrantCode,
    ];
    const tmp = next[idx];
    next[idx] = next[target];
    next[target] = tmp;
    patch({ quadrantOrder: next });
  };

  const activeMetricSummary = value.metricOrder
    .map((item: PerioItem) => PERIO_ITEM_LABELS[item])
    .join(' → ');

  return (
    <div className="settings-card settings-card-spaced">
      <div className="settings-card-head">
        <div>
          <div className="settings-card-title">录入顺序与习惯</div>
          <div className="settings-pref-desc">
            设置键盘与触摸录入完成后的自动跳转路线；按账号保存，不同医生可在各自账号独立配置。
          </div>
        </div>
        {activePreset === 'custom' ? <Tag color="blue">自定义</Tag> : null}
      </div>

      <div className="entry-preset-grid" role="radiogroup" aria-label="录入习惯预设">
        {ENTRY_ORDER_PRESETS.map((preset) => {
          const selected = activePreset === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className={`entry-preset-btn${selected ? ' is-selected' : ''}`}
              onClick={() =>
                onChange({
                  ...preset.config,
                  quadrantOrder: [...preset.config.quadrantOrder],
                  metricOrder: [...preset.config.metricOrder],
                  skipFilled: value.skipFilled,
                })
              }
            >
              <span className="entry-preset-title">{preset.label}</span>
              <span className="entry-preset-desc">{preset.description}</span>
            </button>
          );
        })}
      </div>

      <EntryPathPreview config={value} />

      <div className="settings-pref-row settings-pref-row-stack">
        <div className="settings-pref-text">
          <div className="settings-pref-title">推进层级</div>
          <div className="settings-pref-desc">
            决定每录完一格后优先完成同一指标、同一颌、同一象限还是同一颗牙。
          </div>
        </div>
        <Segmented<EntryScope>
          value={value.scope}
          onChange={(scope) => patch({ scope })}
          options={[
            { label: '按指标', value: 'metric' },
            { label: '按颌', value: 'arch' },
            { label: '按象限', value: 'quadrant' },
            { label: '按牙', value: 'tooth' },
          ]}
        />
      </div>

      <div className="settings-pref-row settings-pref-row-stack">
        <div className="settings-pref-text">
          <div className="settings-pref-title">象限顺序</div>
          <div className="settings-pref-desc">
            相邻同颌象限会自动拼成连续牙弓（例如顺时针 1→2→3→4 自动走 18→11→21→28→38→31→41→48）。
          </div>
        </div>
        <div className="entry-quad-controls">
          <div className="entry-quad-presets">
            {QUADRANT_PRESETS.map((qp) => (
              <Button
                key={qp.label}
                size="small"
                type={QUADRANT_ORDER_EQUAL(value.quadrantOrder, qp.order) ? 'primary' : 'default'}
                onClick={() => patch({ quadrantOrder: [...qp.order] })}
              >
                {qp.label}
              </Button>
            ))}
          </div>
          <div className="entry-order-chips">
            {value.quadrantOrder.map((q, idx) => (
              <span key={q} className="entry-order-chip">
                <span className="entry-chip-idx">{idx + 1}</span>
                <span>{QUADRANT_LABELS[q]}</span>
                <button
                  type="button"
                  aria-label={`Q${q} 前移`}
                  disabled={idx === 0}
                  onClick={() => moveQuadrant(idx, -1)}
                >
                  <ArrowLeftOutlined />
                </button>
                <button
                  type="button"
                  aria-label={`Q${q} 后移`}
                  disabled={idx === 3}
                  onClick={() => moveQuadrant(idx, 1)}
                >
                  <ArrowRightOutlined />
                </button>
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="settings-pref-row">
        <div className="settings-pref-text">
          <div className="settings-pref-title">颊舌侧切换方向</div>
          <div className="settings-pref-desc">
            蛇形折返贴合口内连续探诊；同向重置适合对着纸表从左向右抄写。
          </div>
        </div>
        <Segmented<EntrySideFlow>
          value={value.sideFlow}
          onChange={(sideFlow) => patch({ sideFlow })}
          options={[
            { label: '蛇形折返', value: 'snake' },
            { label: '同向重置', value: 'same' },
          ]}
        />
      </div>

      <div className="settings-pref-row">
        <div className="settings-pref-text">
          <div className="settings-pref-title">首选侧别</div>
          <div className="settings-pref-desc">每个指标/象限/牙位先录入哪一侧。</div>
        </div>
        <Segmented<EntrySide>
          value={value.firstSide}
          onChange={(firstSide) => patch({ firstSide })}
          options={[
            { label: '先颊侧', value: 'buccal' },
            { label: '先舌/腭侧', value: 'lingual' },
          ]}
        />
      </div>

      <div className="settings-pref-row">
        <div className="settings-pref-text">
          <div className="settings-pref-title">牙内位点顺序</div>
          <div className="settings-pref-desc">
            默认随屏幕走位连续推进；听写固定顺序时可锁定为远中→近中或近中→远中。
          </div>
        </div>
        <Segmented<EntrySiteOrder>
          value={value.siteOrder}
          onChange={(siteOrder) => patch({ siteOrder })}
          options={[
            { label: '随走位', value: 'follow-flow' },
            { label: '远→近', value: 'distal-to-mesial' },
            { label: '近→远', value: 'mesial-to-distal' },
          ]}
        />
      </div>

      {value.scope === 'tooth' ? (
        <div className="settings-pref-row">
          <div className="settings-pref-text">
            <div className="settings-pref-title">单牙内部顺序</div>
            <div className="settings-pref-desc">
              先颊后舌会完成颊侧全部指标再转舌腭侧；按指标交替会 PD颊→PD舌→GM颊→GM舌。
            </div>
          </div>
          <Segmented<EntryToothInternalOrder>
            value={value.toothInternalOrder}
            onChange={(toothInternalOrder) => patch({ toothInternalOrder })}
            options={[
              { label: '先颊后舌', value: 'side-first' },
              { label: '指标交替', value: 'metric-first' },
            ]}
          />
        </div>
      ) : null}

      <div className="settings-pref-row settings-pref-row-stack">
        <div className="settings-pref-text-row">
          <div className="settings-pref-text">
            <div className="settings-pref-title">指标录入顺序</div>
            <div className="settings-pref-desc">
              当前：{activeMetricSummary}（仅影响已勾选显示的指标，KTW 在按牙/象限下紧跟颊侧，MOB 在末尾）。
            </div>
          </div>
          <Button
            size="small"
            icon={<UndoOutlined />}
            onClick={() => patch({ metricOrder: [...DEFAULT_ENTRY_METRIC_ORDER] })}
          >
            恢复表行顺序
          </Button>
        </div>
        <div className="entry-order-chips">
          {value.metricOrder.map((item, idx) => (
            <span key={item} className="entry-order-chip">
              <span className="entry-chip-idx">{idx + 1}</span>
              <span>{PERIO_ITEM_LABELS[item]}</span>
              <button
                type="button"
                aria-label={`${PERIO_ITEM_LABELS[item]} 前移`}
                disabled={idx === 0}
                onClick={() => moveMetric(idx, -1)}
              >
                <ArrowLeftOutlined />
              </button>
              <button
                type="button"
                aria-label={`${PERIO_ITEM_LABELS[item]} 后移`}
                disabled={idx === value.metricOrder.length - 1}
                onClick={() => moveMetric(idx, 1)}
              >
                <ArrowRightOutlined />
              </button>
            </span>
          ))}
        </div>
      </div>

      <div className="settings-pref-row">
        <div className="settings-pref-text">
          <div className="settings-pref-title">自动推进时跳过已填格</div>
          <div className="settings-pref-desc">
            开启后录入值或标记后自动跳至下一处空白/未检查格（适合补录缺失项）；方向键 ← / → 与触摸键盘「上一格/下一格」仍可逐格定位修改。
          </div>
        </div>
        <Switch
          checked={value.skipFilled}
          onChange={(skipFilled) => patch({ skipFilled })}
          aria-label="自动推进时跳过已填格"
        />
      </div>

      <div className="entry-shortcuts-hint">
        快捷键：<code>←</code> / <code>→</code> 前后格（不跳过已填）·{' '}
        <code>Shift+Enter</code> 跳下一牙 · <code>Tab</code> / <code>Shift+Tab</code> 按当前顺序跳转
      </div>
    </div>
  );
}
