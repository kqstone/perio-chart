import React, { useMemo, useState } from 'react';
import { Card, Empty, Tag } from 'antd';
import {
  PerioChartBoard,
  normalizeVisibleItems,
  siteDisplayOrder,
  type ChartData,
  type ChartDisplayMode,
  type PerioItem,
  type ToothData,
} from '@kqstone/perio-chart';
import {
  RISK_LABELS,
  formatSmokingDisplay,
  formatSystemicDisplay,
  type ExamStats,
  type PraInputs,
  type PraResult,
} from '../pra';

export interface StatsRow extends ExamStats {
  chartId: string;
  chartDate: string;
  data: ChartData;
  /** PRA for this exam (its own bone-loss/smoking/systemic snapshot). */
  pra: PraResult;
  praInputs: PraInputs;
  /** Source exam dates when this row represents a merged view. */
  mergedSources?: string[];
}

const PD_COLORS = ['#22c55e', '#eab308', '#f87171', '#b91c1c'];
const ROMAN = ['0', 'I', 'II', 'III', 'IV'];

function Donut({
  segments,
  center,
  sub,
  size = 132,
}: {
  segments: Array<{ value: number; color: string }>;
  center: string;
  sub: string;
  size?: number;
}) {
  const total = segments.reduce((a, s) => a + s.value, 0);
  let offset = 0;
  return (
    <svg width={size} height={size} viewBox="0 0 42 42" role="img" aria-label={`${sub} ${center}`}>
      <circle cx="21" cy="21" r="15.9" fill="none" stroke="#e2e8f0" strokeWidth="6" />
      {total > 0 &&
        segments.map((s, i) => {
          const pct = (s.value / total) * 100;
          const el = (
            <circle
              key={i}
              cx="21"
              cy="21"
              r="15.9"
              fill="none"
              stroke={s.color}
              strokeWidth="6"
              strokeDasharray={`${pct} ${100 - pct}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 21 21)"
            />
          );
          offset += pct;
          return el;
        })}
      <text x="21" y="20.5" textAnchor="middle" fontSize="6.6" fontWeight="700" fill="#0f172a">
        {center}
      </text>
      <text x="21" y="25.5" textAnchor="middle" fontSize="3.2" fill="#64748b">
        {sub}
      </text>
    </svg>
  );
}

function Ring({
  percent,
  color,
  label,
  detail,
  size = 104,
}: {
  percent: number | null;
  color: string;
  label: string;
  detail: string;
  size?: number;
}) {
  return (
    <div className="stats-ring">
      <Donut
        size={size}
        center={percent == null ? '—' : `${percent}%`}
        sub={label}
        segments={
          percent == null
            ? [{ value: 100, color: '#eef2f7' }]
            : [
                { value: percent, color },
                { value: Math.max(0, 100 - percent), color: '#eef2f7' },
              ]
        }
      />
      <div className="stats-ring-detail">{detail}</div>
    </div>
  );
}

const psrColor = (score: number | null) =>
  score == null ? '#94a3b8' : score >= 4 ? '#dc2626' : score === 3 ? '#f59e0b' : score === 2 ? '#eab308' : score === 1 ? '#84cc16' : '#22c55e';

const PSR_SEXTANT_LABELS = ['17–14', '13–23', '24–27', '47–44', '43–33', '34–37'];

/** 当次统计浮卡/侧栏内容：环形图 + 缺失牙 + 简化 PSR 六分区。compact 用于 A4 打印紧凑模式，layout="dock" 用于 340px 右侧停靠栏。 */
export const CurrentStatsPanel: React.FC<{
  stats: ExamStats;
  visibleItems?: readonly PerioItem[] | null;
  compact?: boolean;
  layout?: 'default' | 'dock';
}> = ({ stats, visibleItems, compact = false, layout = 'default' }) => {
  const isDock = !compact && layout === 'dock';
  const visible = new Set(normalizeVisibleItems(visibleItems));
  const dist = stats.pdDistribution;
  const pctOf = (n: number) => (stats.pdSites > 0 ? Math.round((n / stats.pdSites) * 100) : 0);
  const bar = (n: number) =>
    stats.probableTeeth > 0 ? Math.min(100, Math.round((n / stats.probableTeeth) * 100)) : 0;
  if (compact) {
    const showFoot = visible.has('mob') || visible.has('furc') || visible.has('ktw') || visible.has('sup');
    return (
      <div className="current-stats is-compact">
        <div className="current-stats-main">
          <div className="current-stats-top">
            {visible.has('pd') ? (
              <div className="current-stats-pd">
                <Donut
                  size={64}
                  center={`${stats.pdMean}mm`}
                  sub="PD 均值"
                  segments={dist.map((value, i) => ({ value, color: PD_COLORS[i] }))}
                />
                <div className="stats-legend">
                  <b>PD 分布</b>
                  <span><i style={{ background: PD_COLORS[0] }} />≤4 BOP− {pctOf(dist[0])}%</span>
                  <span><i style={{ background: PD_COLORS[1] }} />4 BOP+ {pctOf(dist[1])}%</span>
                  <span><i style={{ background: PD_COLORS[2] }} />5mm {pctOf(dist[2])}% · ≥5 {stats.pd5Plus}</span>
                  <span><i style={{ background: PD_COLORS[3] }} />≥6mm {pctOf(dist[3])}% · {stats.pd6Plus}</span>
                  <span className="stats-muted">≥4 共 {stats.pd4Plus} 位点</span>
                </div>
              </div>
            ) : null}
            {visible.has('bop') || visible.has('pi') ? (
              <div className="current-stats-rings">
                {visible.has('bop') ? (
                  <Ring
                    size={52}
                    percent={stats.bopPercent}
                    color="#dc2626"
                    label="BOP"
                    detail={stats.bop.hasData ? `出血 ${stats.bopSites}/${stats.bopTotalSites}` : '未检查'}
                  />
                ) : null}
                {visible.has('pi') ? (
                  <Ring
                    size={52}
                    percent={stats.plaquePercent}
                    color="#d97706"
                    label="PCR"
                    detail={stats.pi.hasData ? `菌斑 ${stats.plaqueSites}/${stats.plaqueTotalSites}` : '未检查'}
                  />
                ) : null}
              </div>
            ) : null}
          </div>
          {showFoot ? (
            <div className="current-stats-foot">
              {visible.has('mob') ? (
                <div className="stats-mini">
                  <span>松动 ≥I · {stats.mobilityTeeth} 颗</span>
                  <div className="stats-bar"><i style={{ width: `${bar(stats.mobilityTeeth)}%`, background: '#f59e0b' }} /></div>
                </div>
              ) : null}
              {visible.has('furc') ? (
                <div className="stats-mini">
                  <span>根分叉 ≥I · {stats.furcationTeeth} 颗</span>
                  <div className="stats-bar"><i style={{ width: `${bar(stats.furcationTeeth)}%`, background: '#9333ea' }} /></div>
                </div>
              ) : null}
              {visible.has('ktw') ? (
                <div className="stats-mini">
                  <span>
                    KTW 均值 {stats.ktw.mean != null ? `${stats.ktw.mean}mm` : '—'} · &lt;2: {stats.ktw.lt2Count} · =0: {stats.ktw.eq0Count} ({stats.ktw.recordedTeeth}/{stats.ktw.eligibleTeeth})
                  </span>
                </div>
              ) : null}
              {visible.has('sup') ? (
                <div className="stats-mini">
                  <span>
                    SUP {stats.sup.hasData ? `${stats.sup.percent?.toFixed(1)}% (${stats.sup.positiveSites}/${stats.sup.totalSites})` : '—'}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="current-stats-side">
          <div className="stats-kpi">
            <span>缺失牙</span>
            <b>{stats.missingTeeth} <small>颗 / 32</small></b>
            <div className="stats-bar"><i style={{ width: `${Math.round((stats.missingTeeth / 32) * 100)}%`, background: '#94a3b8' }} /></div>
            {visible.has('gm') ? (
              <>
                <span className="stats-kpi-sub">GM 最大</span>
                <b>{stats.recMax}mm {stats.recMaxLabel ? <small>{stats.recMaxLabel}</small> : null}</b>
              </>
            ) : null}
          </div>
          {visible.has('pd') ? (
            <div className="stats-mini stats-psr">
              <span className="stats-psr-title">简化 PSR 六分区 · 最高 {stats.psrMax == null ? 'X' : stats.psrMax} 分</span>
              <div className="psr-sextants">
                {stats.psrSextants.map((s, i) => (
                  <span key={i} className="psr-sextant">
                    <i style={{ background: psrColor(s.score) }}>
                      {s.score == null ? 'X' : s.score}
                      {s.asterisk ? '*' : ''}
                    </i>
                    <small>{PSR_SEXTANT_LABELS[i]}</small>
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div className={`current-stats${compact ? ' is-compact' : ''}${isDock ? ' is-dock' : ''}`}>
      <div className="current-stats-top">
        {visible.has('pd') ? (
          <div className="current-stats-pd">
            <Donut
              size={compact ? 68 : isDock ? 88 : 132}
              center={`${stats.pdMean}mm`}
              sub="PD 均值"
              segments={dist.map((value, i) => ({ value, color: PD_COLORS[i] }))}
            />
            <div className="stats-legend">
              <b>PD 分布</b>
              <span><i style={{ background: PD_COLORS[0] }} />≤4 BOP− {pctOf(dist[0])}%</span>
              <span><i style={{ background: PD_COLORS[1] }} />4 BOP+ {pctOf(dist[1])}%</span>
              <span><i style={{ background: PD_COLORS[2] }} />5mm {pctOf(dist[2])}% · ≥5 {stats.pd5Plus}</span>
              <span><i style={{ background: PD_COLORS[3] }} />≥6mm {pctOf(dist[3])}% · {stats.pd6Plus}</span>
              <span className="stats-muted">≥4 共 {stats.pd4Plus} 位点</span>
            </div>
          </div>
        ) : null}
        <div className="current-stats-rings">
          {visible.has('bop') ? (
            <Ring
              size={compact ? 54 : isDock ? 72 : 104}
              percent={stats.bopPercent}
              color="#dc2626"
              label="BOP"
              detail={stats.bop.hasData ? `出血 ${stats.bopSites}/${stats.bopTotalSites}` : isDock ? '未检查' : '未检查（与 0% 阴性区分）'}
            />
          ) : null}
          {visible.has('pi') ? (
            <Ring
              size={compact ? 54 : isDock ? 72 : 104}
              percent={stats.plaquePercent}
              color="#d97706"
              label="PCR"
              detail={stats.pi.hasData ? `菌斑 ${stats.plaqueSites}/${stats.plaqueTotalSites}` : isDock ? '未检查' : '未检查（与 0% 阴性区分）'}
            />
          ) : null}
          <div className="stats-kpi">
            <span>缺失牙</span>
            <b>{stats.missingTeeth} <small>颗 / 32</small></b>
            <div className="stats-bar"><i style={{ width: `${Math.round((stats.missingTeeth / 32) * 100)}%`, background: '#94a3b8' }} /></div>
            {visible.has('gm') ? (
              <>
                <span style={{ marginTop: compact ? 4 : 10 }}>GM 最大</span>
                <b>{stats.recMax}mm {stats.recMaxLabel ? <small>{stats.recMaxLabel}</small> : null}</b>
              </>
            ) : null}
          </div>
        </div>
      </div>
      <div className="current-stats-foot">
        {visible.has('mob') ? (
          <div className="stats-mini">
            <span>松动 ≥I · {stats.mobilityTeeth} 颗</span>
            <div className="stats-bar"><i style={{ width: `${bar(stats.mobilityTeeth)}%`, background: '#f59e0b' }} /></div>
          </div>
        ) : null}
        {visible.has('furc') ? (
          <div className="stats-mini">
            <span>根分叉 ≥I · {stats.furcationTeeth} 颗</span>
            <div className="stats-bar"><i style={{ width: `${bar(stats.furcationTeeth)}%`, background: '#9333ea' }} /></div>
          </div>
        ) : null}
        {visible.has('ktw') ? (
          <div className="stats-mini">
            <span>
              KTW 覆盖率 {stats.ktw.coveragePercent != null ? `${stats.ktw.coveragePercent}%` : '—'}（{stats.ktw.recordedTeeth}/{stats.ktw.eligibleTeeth}）
            </span>
            <small className="stats-muted">
              均值 {stats.ktw.mean != null ? `${stats.ktw.mean}mm` : '—'} · 最小 {stats.ktw.min != null ? `${stats.ktw.min}mm` : '—'} · &lt;2mm: {stats.ktw.lt2Count} · =0: {stats.ktw.eq0Count} · AG=0: {stats.ktw.agZeroCount}
              {stats.ktw.implant.recordedTeeth > 0
                ? ` · 种植 KMW 均值 ${stats.ktw.implant.mean ?? '—'}mm`
                : ''}
            </small>
          </div>
        ) : null}
        {visible.has('sup') ? (
          <div className="stats-mini">
            <span>
              SUP {stats.sup.hasData ? `${stats.sup.percent?.toFixed(1)}%` : '—'}
            </span>
            <small className="stats-muted">
              {stats.sup.hasData
                ? `阳性 ${stats.sup.positiveSites}/${stats.sup.totalSites} 位点（${stats.sup.positiveTeeth} 牙）· BOP+SUP ${stats.sup.coPositiveSites}`
                : '未检查（与 0.0% 阴性区分）'}
            </small>
          </div>
        ) : null}
        {visible.has('pd') ? (
          <div className="stats-mini stats-psr">
            <span>简化 PSR 六分区 · 最高 {stats.psrMax == null ? 'X' : stats.psrMax} 分</span>
            <div className="psr-sextants">
              {stats.psrSextants.map((s, i) => (
                <span key={i} className="psr-sextant">
                  <i style={{ background: psrColor(s.score) }}>
                    {s.score == null ? 'X' : s.score}
                    {s.asterisk ? '*' : ''}
                  </i>
                  <small>{PSR_SEXTANT_LABELS[i]}</small>
                </span>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
};

function buildSegments(
  values: ReadonlyArray<number | null>,
  toPt: (v: number, i: number) => { x: number; y: number },
): Array<Array<{ x: number; y: number }>> {
  const segments: Array<Array<{ x: number; y: number }>> = [];
  let cur: Array<{ x: number; y: number }> = [];
  values.forEach((v, i) => {
    if (v == null || !Number.isFinite(v)) {
      if (cur.length > 0) {
        segments.push(cur);
        cur = [];
      }
      return;
    }
    cur.push(toPt(v, i));
  });
  if (cur.length > 0) segments.push(cur);
  return segments;
}

function Sparkline({
  values,
  color,
  secondaryValues,
  secondaryColor,
  fixedMin,
  fixedMax,
}: {
  values: ReadonlyArray<number | null>;
  color: string;
  secondaryValues?: ReadonlyArray<number | null>;
  secondaryColor?: string;
  fixedMin?: number;
  fixedMax?: number;
}) {
  const w = 150;
  const h = 64;
  const allNums = [...values, ...(secondaryValues ?? [])].filter(
    (v): v is number => v != null && Number.isFinite(v),
  );
  const max = fixedMax ?? Math.max(...allNums, 1);
  const min = fixedMin ?? Math.min(...allNums, 0);
  const span = max - min || 1;
  const len = Math.max(values.length, secondaryValues?.length ?? 0);
  const toPt = (v: number, i: number) => ({
    x: len <= 1 ? w / 2 : 14 + (i * (w - 28)) / (len - 1),
    y: 8 + (1 - (v - min) / span) * (h - 20),
  });
  const primarySegs = buildSegments(values, toPt);
  const secondarySegs = secondaryValues ? buildSegments(secondaryValues, toPt) : [];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="trend-svg" aria-hidden="true">
      {primarySegs.map((seg, si) => (
        <React.Fragment key={`p-${si}`}>
          {seg.length > 1 ? (
            <polyline points={seg.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
          ) : null}
          {seg.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={2} fill={color} />
          ))}
        </React.Fragment>
      ))}
      {secondaryColor && secondarySegs.map((seg, si) => (
        <React.Fragment key={`s-${si}`}>
          {seg.length > 1 ? (
            <polyline points={seg.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke={secondaryColor} strokeWidth={1.5} strokeDasharray="3 2" strokeLinejoin="round" strokeLinecap="round" />
          ) : null}
          {seg.map((p, i) => (
            <rect key={i} x={p.x - 1.8} y={p.y - 1.8} width={3.6} height={3.6} fill={secondaryColor} transform={`rotate(45 ${p.x} ${p.y})`} />
          ))}
        </React.Fragment>
      ))}
    </svg>
  );
}

function maxPd(tooth?: ToothData): number | null {
  if (!tooth || tooth.tooth_type === 'missing') return null;
  const vals = [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual].filter(
    (v): v is number => v != null
  );
  return vals.length ? Math.max(...vals) : null;
}

const noopToothChange = () => {};

/** 历次检查只读牙位图：与检查表一致（上下颌颊舌侧、PD/GM 线、
 *  BOP/PI 点、FURC 三角、FDI+松动度），无录入框，点牙看单牙对比。 */
const ReadOnlyArch: React.FC<{
  data: ChartData;
  selected: number | null;
  invertLingual?: boolean;
  chartDisplayMode?: ChartDisplayMode;
  onSelect: (fdi: number) => void;
}> = ({ data, selected, invertLingual, chartDisplayMode, onSelect }) => (
  <div className="readonly-chart">
    <PerioChartBoard
      chartData={data}
      chartOnly
      readOnly
      invertLingual={invertLingual}
      chartDisplayMode={chartDisplayMode}
      selectedTooth={selected}
      onToothSelect={onSelect}
      onToothChange={noopToothChange}
    />
  </div>
);

// Screen order like the chart above it: right quadrants distal-first.
const fmtTriple = (fdi: number, t?: readonly (number | null)[]) =>
  siteDisplayOrder(fdi)
    .map((i) => { const v = t?.[i]; return v == null ? '·' : v; })
    .join(' · ');

const ToothCompare: React.FC<{ rows: StatsRow[]; fdi: number; invertLingual?: boolean; chartDisplayMode?: ChartDisplayMode }> = ({ rows, fdi, invertLingual, chartDisplayMode }) => {
  const items = rows.map((r) => ({ row: r, tooth: r.data[String(fdi)] }));
  const pdMean = items.map(({ tooth }) => {
    const vals = tooth
      ? [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual].filter((v): v is number => v != null)
      : [];
    return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : 0;
  });
  const pdMax = items.map(({ tooth }) => maxPd(tooth) ?? 0);
  const bopCount = items.map(({ tooth }) => {
    if (!tooth) return null;
    const hasB = Array.isArray(tooth.bleeding_buccal);
    const hasL = Array.isArray(tooth.bleeding_lingual);
    if (!hasB && !hasL) return null;
    return [
      ...(hasB ? tooth.bleeding_buccal! : []),
      ...(hasL ? tooth.bleeding_lingual! : []),
    ].filter(Boolean).length;
  });
  const piCount = items.map(({ tooth }) => {
    if (!tooth || !Array.isArray(tooth.plaque)) return null;
    const examined = tooth.plaque.filter((v) => v !== null);
    if (examined.length === 0) return null;
    return examined.filter(Boolean).length;
  });
  const fmtCount = (v: number | null) => (v == null ? '·' : String(v));
  return (
    <div className="tooth-compare">
      <div className="tooth-compare-cards">
        {items.map(({ row, tooth }) => (
          <div key={row.chartId} className="tooth-compare-card">
            <span>{row.chartDate}</span>
            <PerioChartBoard
              chartData={row.data}
              chartOnly
              readOnly
              hideRowLabels
              teeth={[fdi]}
              invertLingual={invertLingual}
              chartDisplayMode={chartDisplayMode}
              onToothChange={noopToothChange}
            />
            <small>
              MOB {tooth?.mobility != null ? ROMAN[tooth.mobility] : '·'} · FURC{' '}
              {(() => {
                const f = [...(tooth?.furcation_buccal ?? []), ...(tooth?.furcation_lingual ?? [])].filter(
                  (v): v is number => v != null
                );
                return f.length ? ROMAN[Math.max(...f)] : '·';
              })()}
            </small>
          </div>
        ))}
      </div>
      <div className="tooth-compare-charts">
        <div className="stats-mini-card">
          <span>PD 均值 / 最深位点 (mm)</span>
          <Sparkline values={pdMax} color="#dc2626" />
          <Sparkline values={pdMean} color="#0d9488" />
          <small>最深 {pdMax.join(' → ')} · 均值 {pdMean.join(' → ')}</small>
        </div>
        <div className="stats-mini-card">
          <span>BOP / PI 阳性位点数</span>
          <div className="tooth-bars">
            {items.map(({ row }, i) => (
              <div key={row.chartId} className="tooth-bar-group">
                <i style={{ height: `${bopCount[i] == null ? 2 : 8 + bopCount[i]! * 9}px`, background: bopCount[i] == null ? '#cbd5e1' : '#dc2626' }} title={`BOP ${fmtCount(bopCount[i])}`} />
                <i style={{ height: `${piCount[i] == null ? 2 : 8 + piCount[i]! * 13}px`, background: piCount[i] == null ? '#cbd5e1' : '#f59e0b' }} title={`PI ${fmtCount(piCount[i])}`} />
                <span>{row.chartDate.slice(5)}</span>
              </div>
            ))}
          </div>
          <small>BOP {bopCount.map(fmtCount).join(' → ')} · PI {piCount.map(fmtCount).join(' → ')}</small>
        </div>
      </div>
      <table className="stats-table">
        <thead>
          <tr><th>日期</th><th>颊侧 PD</th><th>舌侧 PD</th><th>GM 最大</th><th>BOP/PI</th><th>MOB</th><th>FURC</th></tr>
        </thead>
        <tbody>
          {[...items].reverse().map(({ row, tooth }, ri) => {
            const i = items.length - 1 - ri;
            const gm = tooth
              ? [...tooth.recession_buccal, ...tooth.recession_lingual].filter((v): v is number => v != null)
              : [];
            const furc = [...(tooth?.furcation_buccal ?? []), ...(tooth?.furcation_lingual ?? [])].filter(
              (v): v is number => v != null
            );
            return (
              <tr key={row.chartId}>
                <td>{row.chartDate}</td>
                <td>{fmtTriple(fdi, tooth?.probing_depth_buccal)}</td>
                <td>{fmtTriple(fdi, tooth?.probing_depth_lingual)}</td>
                <td>{gm.length ? Math.max(...gm) : '·'}</td>
                <td>{fmtCount(bopCount[i])}/{fmtCount(piCount[i])}</td>
                <td>{tooth?.mobility != null ? ROMAN[tooth.mobility] : '·'}</td>
                <td>{furc.length ? ROMAN[Math.max(...furc)] : '·'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

/** PRA trend score: sum of the six factor levels (low 0 / moderate 1 /
 *  high 2, missing 0), so the three snapshot inputs move the line. */
const praScore = (r: StatsRow) =>
  r.pra.parameters.reduce((sum, p) => sum + (p.level === 'high' ? 2 : p.level === 'moderate' ? 1 : 0), 0);

const praInputsText = (r: StatsRow) =>
  `骨吸收 ${r.praInputs.boneLossPercent != null ? `${r.praInputs.boneLossPercent}%` : '未记录'} · 吸烟 ${formatSmokingDisplay(r.praInputs.smoking, r.praInputs.smokingCigsPerDay)} · 全身 ${formatSystemicDisplay(r.praInputs.systemic, r.praInputs.hba1c)}`;

/** 指标变化 tab：8 趋势 + 历次检查（点开只读牙图，点牙单牙对比）。 */
export const MetricsChangeTab: React.FC<{ rows: StatsRow[]; invertLingual?: boolean; chartDisplayMode?: ChartDisplayMode }> = ({ rows, invertLingual, chartDisplayMode }) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedTooth, setSelectedTooth] = useState<number | null>(null);
  const [trendsFull, setTrendsFull] = useState(false);
  const [fullTable, setFullTable] = useState(false);
  const latest = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  const trends = useMemo(() => {
    if (!latest) return [];
    const delta = (cur?: number | null, before?: number | null, unit = '') => {
      if (cur == null || before == null) return null;
      const d = Math.round((cur - before) * 10) / 10;
      return d === 0 ? '较上次持平' : `较上次 ${d > 0 ? '+' : ''}${d}${unit}`;
    };
    return [
      {
        title: 'BOP / SUP 阳性率',
        value: `${latest.bopPercent != null ? `${latest.bopPercent}%` : '—'} / ${latest.sup.hasData ? `${latest.sup.percent?.toFixed(1)}%` : '—'}`,
        delta: delta(latest.bopPercent, prev?.bopPercent, '%'),
        color: '#dc2626',
        values: rows.map((r) => r.bopPercent),
        secondaryValues: rows.map((r) => (r.sup.hasData ? r.sup.percent : null)),
        secondaryColor: '#eab308',
        fixedMin: 0,
        fixedMax: 100,
      },
      {
        title: '菌斑 PCR',
        value: latest.plaquePercent != null ? `${latest.plaquePercent}%` : '—',
        delta: delta(latest.plaquePercent, prev?.plaquePercent, '%'),
        color: '#d97706',
        values: rows.map((r) => r.plaquePercent),
        fixedMin: 0,
        fixedMax: 100,
      },
      { title: 'PD 均值', value: `${latest.pdMean}mm`, delta: delta(latest.pdMean, prev?.pdMean), color: '#2563eb', values: rows.map((r) => r.pdMean) },
      { title: 'PD ≥4/≥5/≥6 位点', value: `${latest.pd4Plus}/${latest.pd5Plus}/${latest.pd6Plus}`, delta: delta(latest.pd4Plus, prev?.pd4Plus), color: '#dc2626', values: rows.map((r) => r.pd4Plus) },
      { title: 'GM 最大', value: `${latest.recMax}mm`, delta: delta(latest.recMax, prev?.recMax), color: '#9333ea', values: rows.map((r) => r.recMax) },
      {
        title: 'KTW 均值 / <2mm 牙数',
        value: latest.ktw.mean != null ? `${latest.ktw.mean}mm / ${latest.ktw.lt2Count}牙` : '—',
        delta: latest.ktw.recordedTeeth > 0 ? `覆盖 ${latest.ktw.recordedTeeth}/${latest.ktw.eligibleTeeth} · =0: ${latest.ktw.eq0Count}` : null,
        color: '#0d9488',
        values: rows.map((r) => r.ktw.mean),
        secondaryValues: rows.map((r) => (r.ktw.recordedTeeth > 0 ? r.ktw.lt2Count : null)),
        secondaryColor: '#d97706',
      },
      { title: '缺失牙', value: `${latest.missingTeeth} 颗`, delta: delta(latest.missingTeeth, prev?.missingTeeth), color: '#64748b', values: rows.map((r) => r.missingTeeth) },
      { title: '松动 / 根分叉牙', value: `${latest.mobilityTeeth} / ${latest.furcationTeeth} 颗`, delta: delta(latest.mobilityTeeth, prev?.mobilityTeeth), color: '#f59e0b', values: rows.map((r) => r.mobilityTeeth + r.furcationTeeth) },
      {
        title: 'PRA 参考分层',
        value: latest.pra.overall ? `${RISK_LABELS[latest.pra.overall]}风险` : '参数待补充',
        delta: prev ? `风险分 ${praScore(latest)}（${delta(praScore(latest), praScore(prev))}）` : `风险分 ${praScore(latest)}`,
        detail: praInputsText(latest),
        color: '#b91c1c',
        values: rows.map(praScore),
      },
    ];
  }, [latest, prev, rows]);

  if (rows.length === 0) return <Card><Empty description="暂无检查记录，先在检查表页新建检查" /></Card>;
  const expanded = rows.find((r) => r.chartId === expandedId) ?? latest;
  const praTag = (r: StatsRow) => r.pra.overall ? (
    <Tag color={r.pra.overall === 'low' ? 'green' : r.pra.overall === 'moderate' ? 'gold' : 'red'}>{RISK_LABELS[r.pra.overall]}风险</Tag>
  ) : (<Tag>参数待补充</Tag>);
  const trendCard = (t: (typeof trends)[number]) => (
    <Card key={t.title} size="small" className="trend-card">
      <p className="stat-k">{t.title}</p>
      <p className="stat-v">{t.value}{t.delta ? <small className="trend-delta">{t.delta}</small> : null}</p>
      <Sparkline values={t.values} color={t.color}
        secondaryValues={'secondaryValues' in t ? t.secondaryValues : undefined}
        secondaryColor={'secondaryColor' in t ? t.secondaryColor : undefined}
        fixedMin={'fixedMin' in t ? t.fixedMin : undefined}
        fixedMax={'fixedMax' in t ? t.fixedMax : undefined} />
      {'detail' in t && t.detail ? <div className="trend-detail">{t.detail}</div> : null}
      <div className="trend-dates"><span>{rows[0].chartDate}</span>{rows.length > 1 ? <span>{latest.chartDate}</span> : null}</div>
    </Card>
  );
  return (
    <>
      <div className="mc-bar">
        <b>趋势概览</b>
        <span>
          <button type="button" className="mc-btn" onClick={() => setTrendsFull(!trendsFull)}>{trendsFull ? '精简指标带' : '展开完整趋势'}</button>
          <button type="button" className="mc-btn" onClick={() => setFullTable(!fullTable)}>{fullTable ? '双栏工作台' : '完整历次表'}</button>
        </span>
      </div>
      {trendsFull ? (
        <div className="trend-grid stats-trend-grid">{trends.map(trendCard)}</div>
      ) : (
        <>
          <div className="mc-trend-row mc-trend-top">{trends.slice(0, 5).map(trendCard)}</div>
          <div className="mc-trend-row mc-trend-bottom">{trends.slice(5).map(trendCard)}</div>
        </>
      )}
      {fullTable ? (
        <Card size="small" title="历次检查">
          <div className="mc-full-wrap"><table className="stats-table">
            <thead><tr><th>检查日期</th><th>缺失牙</th><th>BOP</th><th>SUP</th><th>PCR</th><th>PD 均值</th><th>KTW 均值</th><th>PRA 分层</th><th /></tr></thead>
            <tbody>{[...rows].reverse().map((r) => (
              <tr key={r.chartId} className={`stats-history-row${expanded.chartId === r.chartId ? ' sel' : ''}`}
                onClick={() => { setExpandedId(r.chartId); setFullTable(false); }}>
                <td><b>{r.chartDate}</b>{r.mergedSources && r.mergedSources.length >= 2 ? <Tag color="cyan" style={{ marginLeft: 6, marginInlineEnd: 0 }}>合并·{r.mergedSources.length}</Tag> : null}</td>
                <td>{r.missingTeeth}</td><td>{r.bopPercent != null ? `${r.bopPercent}%` : '—'}</td>
                <td>{r.sup.hasData ? `${r.sup.percent?.toFixed(1)}%` : '—'}</td>
                <td>{r.plaquePercent != null ? `${r.plaquePercent}%` : '—'}</td><td>{r.pdMean}</td>
                <td>{r.ktw.mean != null ? `${r.ktw.mean}mm` : '—'}</td>
                <td>{praTag(r)}<div className="stats-muted">{praInputsText(r)}</div></td>
                <td className="stats-view-link">查看牙位图 ›</td>
              </tr>))}</tbody>
          </table></div>
        </Card>
      ) : (
        <div className="mc-workbench">
          <div className="mc-rail"><div className="mc-rail-title">历次检查</div>
            {[...rows].reverse().map((r) => (
              <button key={r.chartId} type="button" className={`mc-exam${expanded.chartId === r.chartId ? ' is-sel' : ''}`} onClick={() => setExpandedId(r.chartId)}>
                <span className="mc-exam-date">{r.chartDate}{r.mergedSources && r.mergedSources.length >= 2 ? <Tag color="cyan" style={{ marginLeft: 6, marginInlineEnd: 0 }}>合并·{r.mergedSources.length}</Tag> : null}</span>
                <span>{praTag(r)}</span>
                <span className="mc-exam-meta">BOP {r.bopPercent != null ? `${r.bopPercent}%` : '—'} · PD {r.pdMean} · 缺失 {r.missingTeeth}</span>
              </button>))}
          </div>
          <div className="mc-detail">
            <div className="mc-summary">
              <b>{expanded.chartDate} 检查</b><span>缺失 {expanded.missingTeeth}</span>
              <span>BOP {expanded.bopPercent != null ? `${expanded.bopPercent}%` : '—'}</span>
              <span>SUP {expanded.sup.hasData ? `${expanded.sup.percent?.toFixed(1)}%` : '—'}</span>
              <span>PCR {expanded.plaquePercent != null ? `${expanded.plaquePercent}%` : '—'}</span>
              <span>PD 均值 {expanded.pdMean}</span>
              <span>KTW {expanded.ktw.mean != null ? `${expanded.ktw.mean}mm` : '—'}</span>
              <span>{praTag(expanded)}</span><span className="stats-muted">{praInputsText(expanded)}</span>
              <span className="stats-legend-inline">
                <i style={{ background: PD_COLORS[0] }} />PD ≤4<i style={{ background: PD_COLORS[1] }} />4 BOP+
                <i style={{ background: PD_COLORS[2] }} />5<i style={{ background: PD_COLORS[3] }} />≥6</span>
            </div>
            <Card size="small"><ReadOnlyArch data={expanded.data} selected={selectedTooth} invertLingual={invertLingual} chartDisplayMode={chartDisplayMode} onSelect={setSelectedTooth} /></Card>
            <div className="mc-compare">
              {selectedTooth != null ? (<>
                <h3 className="tooth-compare-title">单牙历次对比 · {selectedTooth}</h3>
                <ToothCompare rows={rows} fdi={selectedTooth} invertLingual={invertLingual} chartDisplayMode={chartDisplayMode} />
              </>) : <p className="stats-muted mc-compare-empty">点击牙齿查看该牙历次对比</p>}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
