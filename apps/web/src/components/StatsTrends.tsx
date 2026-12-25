import React, { useMemo, useState } from 'react';
import { Card, Empty, Tag } from 'antd';
import {
  PerioChartBoard,
  normalizeVisibleItems,
  siteDisplayOrder,
  type ChartData,
  type PerioItem,
  type ToothData,
} from '@kqstone/perio-chart';
import {
  RISK_LABELS,
  SMOKING_LABELS,
  SYSTEMIC_LABELS,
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
  percent: number;
  color: string;
  label: string;
  detail: string;
  size?: number;
}) {
  return (
    <div className="stats-ring">
      <Donut
        size={size}
        center={`${percent}%`}
        sub={label}
        segments={[
          { value: percent, color },
          { value: Math.max(0, 100 - percent), color: '#eef2f7' },
        ]}
      />
      <div className="stats-ring-detail">{detail}</div>
    </div>
  );
}

const psrColor = (score: number | null) =>
  score == null ? '#94a3b8' : score >= 4 ? '#dc2626' : score === 3 ? '#f59e0b' : score === 2 ? '#eab308' : score === 1 ? '#84cc16' : '#22c55e';

const PSR_SEXTANT_LABELS = ['17–14', '13–23', '24–27', '47–44', '43–33', '34–37'];

/** 当次统计浮卡内容：环形图 + 缺失牙 + 简化 PSR 六分区。compact 用于 A4 打印紧凑模式。 */
export const CurrentStatsPanel: React.FC<{
  stats: ExamStats;
  visibleItems?: readonly PerioItem[] | null;
  compact?: boolean;
}> = ({ stats, visibleItems, compact = false }) => {
  const visible = new Set(normalizeVisibleItems(visibleItems));
  const dist = stats.pdDistribution;
  const pctOf = (n: number) => (stats.pdSites > 0 ? Math.round((n / stats.pdSites) * 100) : 0);
  const bar = (n: number) =>
    stats.probableTeeth > 0 ? Math.min(100, Math.round((n / stats.probableTeeth) * 100)) : 0;
  if (compact) {
    const showFoot = visible.has('mob') || visible.has('furc');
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
                    detail={`出血 ${stats.bopSites}/${stats.bopTotalSites}`}
                  />
                ) : null}
                {visible.has('pi') ? (
                  <Ring
                    size={52}
                    percent={stats.plaquePercent}
                    color="#d97706"
                    label="PCR"
                    detail={`菌斑 ${stats.plaqueSites}/${stats.plaqueTotalSites}`}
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
    <div className={`current-stats${compact ? ' is-compact' : ''}`}>
      <div className="current-stats-top">
        {visible.has('pd') ? (
          <div className="current-stats-pd">
            <Donut
              size={compact ? 68 : 132}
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
              size={compact ? 54 : 104}
              percent={stats.bopPercent}
              color="#dc2626"
              label="BOP"
              detail={`出血 ${stats.bopSites}/${stats.bopTotalSites}`}
            />
          ) : null}
          {visible.has('pi') ? (
            <Ring
              size={compact ? 54 : 104}
              percent={stats.plaquePercent}
              color="#d97706"
              label="PCR"
              detail={`菌斑 ${stats.plaqueSites}/${stats.plaqueTotalSites}`}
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

function Sparkline({ values, color }: { values: number[]; color: string }) {
  const w = 150;
  const h = 64;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const pts = values.map((v, i) => ({
    x: values.length === 1 ? w / 2 : 14 + (i * (w - 28)) / (values.length - 1),
    y: 8 + (1 - (v - min) / span) * (h - 20),
  }));
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="trend-svg" aria-hidden="true">
      {pts.length > 1 ? (
        <polyline points={pts.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
      ) : null}
      {pts.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={2} fill={color} />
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
  onSelect: (fdi: number) => void;
}> = ({ data, selected, invertLingual, onSelect }) => (
  <div className="readonly-chart">
    <PerioChartBoard
      chartData={data}
      chartOnly
      readOnly
      invertLingual={invertLingual}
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

const ToothCompare: React.FC<{ rows: StatsRow[]; fdi: number; invertLingual?: boolean }> = ({ rows, fdi, invertLingual }) => {
  const items = rows.map((r) => ({ row: r, tooth: r.data[String(fdi)] }));
  const pdMean = items.map(({ tooth }) => {
    const vals = tooth
      ? [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual].filter((v): v is number => v != null)
      : [];
    return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : 0;
  });
  const pdMax = items.map(({ tooth }) => maxPd(tooth) ?? 0);
  const bopCount = items.map(({ tooth }) =>
    tooth ? [...tooth.bleeding_buccal, ...tooth.bleeding_lingual].filter(Boolean).length : 0
  );
  const piCount = items.map(({ tooth }) => (tooth?.plaque ?? []).filter(Boolean).length);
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
                <i style={{ height: `${8 + bopCount[i] * 9}px`, background: '#dc2626' }} title={`BOP ${bopCount[i]}`} />
                <i style={{ height: `${8 + piCount[i] * 13}px`, background: '#f59e0b' }} title={`PI ${piCount[i]}`} />
                <span>{row.chartDate.slice(5)}</span>
              </div>
            ))}
          </div>
          <small>BOP {bopCount.join(' → ')} · PI {piCount.join(' → ')}</small>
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
                <td>{bopCount[i]}/{piCount[i]}</td>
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
  `骨吸收 ${r.praInputs.boneLossPercent != null ? `${r.praInputs.boneLossPercent}%` : '未记录'} · 吸烟 ${SMOKING_LABELS[r.praInputs.smoking]} · 全身 ${SYSTEMIC_LABELS[r.praInputs.systemic]}`;

/** 指标变化 tab：8 趋势 + 历次检查（点开只读牙图，点牙单牙对比）。 */
export const MetricsChangeTab: React.FC<{ rows: StatsRow[]; invertLingual?: boolean }> = ({ rows, invertLingual }) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedTooth, setSelectedTooth] = useState<number | null>(null);
  const latest = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  const trends = useMemo(() => {
    if (!latest) return [];
    const delta = (cur: number, before?: number, unit = '') => {
      if (before == null) return null;
      const d = Math.round((cur - before) * 10) / 10;
      return d === 0 ? '较上次持平' : `较上次 ${d > 0 ? '+' : ''}${d}${unit}`;
    };
    return [
      { title: 'BOP 出血占比', value: `${latest.bopPercent}%`, delta: delta(latest.bopPercent, prev?.bopPercent, '%'), color: '#0d9488', values: rows.map((r) => r.bopPercent) },
      { title: '菌斑 PCR', value: `${latest.plaquePercent}%`, delta: delta(latest.plaquePercent, prev?.plaquePercent, '%'), color: '#d97706', values: rows.map((r) => r.plaquePercent) },
      { title: 'PD 均值', value: `${latest.pdMean}mm`, delta: delta(latest.pdMean, prev?.pdMean), color: '#2563eb', values: rows.map((r) => r.pdMean) },
      { title: 'PD ≥4/≥5/≥6 位点', value: `${latest.pd4Plus}/${latest.pd5Plus}/${latest.pd6Plus}`, delta: delta(latest.pd4Plus, prev?.pd4Plus), color: '#dc2626', values: rows.map((r) => r.pd4Plus) },
      { title: 'GM 最大', value: `${latest.recMax}mm`, delta: delta(latest.recMax, prev?.recMax), color: '#9333ea', values: rows.map((r) => r.recMax) },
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
  const expanded = rows.find((r) => r.chartId === expandedId);
  return (
    <>
      <div className="trend-grid stats-trend-grid">
        {trends.map((t) => (
          <Card key={t.title} size="small" className="trend-card">
            <p className="stat-k">{t.title}</p>
            <p className="stat-v" style={{ fontSize: 21 }}>
              {t.value}
              {t.delta ? <small className="trend-delta">{t.delta}</small> : null}
            </p>
            <Sparkline values={t.values} color={t.color} />
            {'detail' in t && t.detail ? <div className="trend-detail">{t.detail}</div> : null}
            <div className="trend-dates">
              <span>{rows[0].chartDate}</span>
              {rows.length > 1 ? <span>{latest.chartDate}</span> : null}
            </div>
          </Card>
        ))}
      </div>
      <Card size="small" title="历次检查">
        <table className="stats-table">
          <thead>
            <tr><th>检查日期</th><th>缺失牙</th><th>BOP</th><th>PCR</th><th>PD 均值</th><th>PRA 分层</th><th /></tr>
          </thead>
          <tbody>
            {[...rows].reverse().map((r) => (
              <tr
                key={r.chartId}
                className={`stats-history-row${expandedId === r.chartId ? ' sel' : ''}`}
                onClick={() => setExpandedId(expandedId === r.chartId ? null : r.chartId)}
              >
                <td>
                  <b>{r.chartDate}</b>
                  {r.mergedSources && r.mergedSources.length >= 2 ? (
                    <Tag color="cyan" style={{ marginLeft: 6, marginInlineEnd: 0 }}>
                      合并·{r.mergedSources.length}
                    </Tag>
                  ) : null}
                </td>
                <td>{r.missingTeeth}</td>
                <td>{r.bopPercent}%</td>
                <td>{r.plaquePercent}%</td>
                <td>{r.pdMean}</td>
                <td>
                  {r.pra.overall ? (
                    <Tag color={r.pra.overall === 'low' ? 'green' : r.pra.overall === 'moderate' ? 'gold' : 'red'}>
                      {RISK_LABELS[r.pra.overall]}风险
                    </Tag>
                  ) : (
                    <Tag>参数待补充</Tag>
                  )}
                  <div className="stats-muted">{praInputsText(r)}</div>
                </td>
                <td className="stats-view-link">{expandedId === r.chartId ? '收起' : '查看牙位图 ›'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {expanded ? (
          <div className="stats-expanded">
            <div className="stats-crumb">
              指标变化 › <b>{expanded.chartDate} 检查</b>
              <span className="stats-legend-inline">
                <i style={{ background: PD_COLORS[0] }} />PD ≤4
                <i style={{ background: PD_COLORS[1] }} />4 BOP+
                <i style={{ background: PD_COLORS[2] }} />5
                <i style={{ background: PD_COLORS[3] }} />≥6
              </span>
            </div>
            <ReadOnlyArch data={expanded.data} selected={selectedTooth} invertLingual={invertLingual} onSelect={setSelectedTooth} />
            {selectedTooth != null ? (
              <>
                <h3 className="tooth-compare-title">单牙历次对比 · {selectedTooth}</h3>
                <ToothCompare rows={rows} fdi={selectedTooth} invertLingual={invertLingual} />
              </>
            ) : (
              <p className="stats-muted">点击牙齿查看该牙历次对比</p>
            )}
          </div>
        ) : null}
      </Card>
    </>
  );
};
