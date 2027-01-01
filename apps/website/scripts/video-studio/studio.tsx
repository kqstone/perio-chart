/* eslint-disable react-refresh/only-export-components */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ALL_PERIO_ITEMS,
  DEFAULT_PERIO_ITEMS,
  PerioChartBoard,
  buildChartData,
  type ChartData,
  type EntryOrderConfig,
  type PerioItem,
} from '@kqstone/perio-chart';
import { applyPerioDsl } from '@kqstone/perio-chart/dsl';
import '@kqstone/perio-chart/css';
import { PraRadar } from '../../../web/src/components/PraPanel';
import { RISK_LABELS, type ExamStats, type PraResult } from '../../../web/src/pra';
import demoCaseRaw from '../demo-case.generated.json';
import { AmbientClose, AmbientDevices, AmbientOpen } from './AmbientScenes';
import './studio.css';

interface DemoExam {
  id: string;
  date: string;
  stageLabel: string;
  praInputs: { boneLossPercent: number; smoking: string; systemic: string };
  dsl: string;
  compactDsl: string;
  stats: ExamStats;
  pra: PraResult;
  recallDate: string | null;
  chartData: ChartData;
}

const DEMO = demoCaseRaw as unknown as {
  patient: { name: string; recordNo: string; birthDate: string; sex: string };
  exams: DemoExam[];
  tooth16Timeline: Array<{
    chartDate: string;
    maxPd: number;
    meanPd: number;
    bopCount: number;
    supCount: number;
    piCount: number;
    mob: number | null;
    maxFurc: number | null;
    ktw: number | null;
  }>;
};

const LATEST = DEMO.exams[DEMO.exams.length - 1];
const FULL_CHART = buildChartData(LATEST.chartData, { legacyZeroBlank: false });

export interface StudioState {
  scene:
    | 'ambient_open'
    | 'ambient_close'
    | 'ambient_devices'
    | 'brand_card'
    | 'cursor_entry'
    | 'dsl_live'
    | 'stats_pra'
    | 'trends_click'
    | 'print_a4'
    | 'info_cards';
  t?: number;
  badge?: string;
  title?: string;
  sub?: string;
  kicker?: string;
  captionLeft?: string;
  captionRight?: string;
  keyBadge?: string;
  // cursor_entry
  chartData?: ChartData;
  focusFdi?: number;
  focusMetric?: string; // 'pd' | 'gm' | 'ktw' | 'bop' | 'sup' | 'pi' | 'mob' | 'furc'
  focusSide?: 'buccal' | 'lingual';
  focusSite?: number;
  zoom?: number;
  panX?: number;
  panY?: number;
  zoomHud?: string;
  visibleItems?: PerioItem[];
  entryOrder?: Partial<EntryOrderConfig>;
  sideMode?: 'none' | 'entry_order' | 'touch_keypad';
  activePreset?: string;
  pressedKey?: string;
  highlightItem?: PerioItem;
  showToolbar?: boolean;
  toolbarNotice?: string;
  // dsl_live
  dslLines?: string[];
  dslError?: string;
  showExtNote?: boolean;
  // trends_click
  selectedTooth?: number | null;
  clickFlash?: boolean;
  // info_cards
  cols?: 2 | 3;
  cards?: Array<{
    tag: string;
    title: string;
    items: string[];
    code?: string;
    tone?: 'teal' | 'warn' | 'slate';
  }>;
}

declare global {
  interface Window {
    __STUDIO__?: {
      setState: (next: StudioState) => Promise<void>;
      getDemoChart: () => ChartData;
      applyDsl: (text: string) => { chartData: ChartData; patches: number; errors: string[] };
      ready: boolean;
    };
  }
}

const NOOP = () => undefined;

/** Auto-scales a board tightly into its container so full 32 teeth show with zero crop. */
const FittedBoard: React.FC<{
  chartData: ChartData;
  visibleItems?: readonly PerioItem[];
  showCalRow?: boolean;
  chartOnly?: boolean;
  readOnly?: boolean;
  selectedTooth?: number | null;
  entryOrder?: Partial<EntryOrderConfig>;
  focusFdi?: number;
  focusMetric?: string;
  focusSide?: 'buccal' | 'lingual';
  focusSite?: number;
  zoom?: number;
  panX?: number;
  panY?: number;
  maxPadX?: number;
  maxPadY?: number;
}> = ({
  chartData,
  visibleItems = ALL_PERIO_ITEMS,
  showCalRow = false,
  chartOnly = false,
  readOnly = false,
  selectedTooth = null,
  entryOrder,
  focusFdi,
  focusMetric,
  focusSide = 'buccal',
  focusSite = 0,
  zoom = 1,
  panX = 0,
  panY = 0,
  maxPadX = 12,
  maxPadY = 10,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const inner = innerRef.current;
    if (!wrap || !inner) return;
    const bw = inner.offsetWidth || 1080;
    const bh = inner.offsetHeight || 1280;
    const ww = wrap.clientWidth - maxPadX * 2;
    const wh = wrap.clientHeight - maxPadY * 2;
    if (ww > 0 && wh > 0 && bw > 0 && bh > 0) {
      setScale(Math.min(ww / bw, wh / bh));
    }
  }, [chartOnly, showCalRow, visibleItems.length, maxPadX, maxPadY]);

  // Focus real DOM cell so CursorOutlineOverlay paints genuine blue column+row highlight!
  useEffect(() => {
    const inner = innerRef.current;
    if (!inner || !focusFdi || !focusMetric) return;
    const cells = Array.from(
      inner.querySelectorAll<HTMLElement>(`.perio-tooth-cell[data-fdi="${focusFdi}"]`),
    );
    let target: HTMLElement | null = null;
    for (const toothCell of cells) {
      const sideMatches = Array.from(
        toothCell.querySelectorAll<HTMLElement>(`[data-metric="${focusMetric}"][data-side="${focusSide}"]`),
      );
      if (sideMatches.length > 0) {
        target = sideMatches[Math.min(focusSite, sideMatches.length - 1)];
        break;
      }
    }
    if (!target) {
      for (const toothCell of cells) {
        const metricMatches = Array.from(
          toothCell.querySelectorAll<HTMLElement>(`[data-metric="${focusMetric}"]`),
        );
        if (metricMatches.length > 0) {
          target = metricMatches[Math.min(focusSite, metricMatches.length - 1)];
          break;
        }
      }
    }
    if (target) {
      target.focus({ preventScroll: true });
    }
  }, [focusFdi, focusMetric, focusSide, focusSite, chartData]);

  return (
    <div ref={wrapRef} style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', position: 'relative' }}>
      <div
        className="studio-chart-camera"
        style={{
          transform: `translate(${panX}px, ${panY}px) scale(${scale * zoom})`,
        }}
      >
        <div ref={innerRef} style={{ display: 'inline-block', background: '#fff' }}>
          <PerioChartBoard
            chartData={chartData}
            visibleItems={visibleItems}
            showCalRow={showCalRow}
            chartOnly={chartOnly}
            readOnly={readOnly}
            selectedTooth={selectedTooth}
            entryOrder={entryOrder}
            onToothChange={NOOP}
          />
        </div>
      </div>
    </div>
  );
};

const StudioHeader: React.FC<{ badge: string; title: string }> = ({ badge, title }) => (
  <header className="studio-header">
    <div className="studio-header-left">
      <span className="studio-pill">{badge}</span>
      <span className="studio-title">{title}</span>
    </div>
    <span className="studio-meta">示例病例（虚拟）· DEMO-001 · 非真实患者</span>
  </header>
);

const StudioFooter: React.FC<{ left: string; right: string; keyBadge?: string }> = ({ left, right, keyBadge }) => (
  <footer className="studio-footer">
    <div className="studio-footer-left">
      <span className="studio-footer-dot" />
      <span>{left}</span>
      {keyBadge && <span className="studio-key-badge">{keyBadge}</span>}
    </div>
    <span style={{ color: '#99f6e4', fontSize: 12.5 }}>{right}</span>
  </footer>
);

const ENTRY_PRESET_CARDS = [
  { id: 'metric_snake', name: '按指标 · 蛇形', desc: '逐行全口录入，颊左→右、舌折返', q: [1, 2, 4, 3] },
  { id: 'arch_snake', name: '按颌 · 先上后下', desc: '先完上颌全部指标，再下颌', q: [1, 2, 4, 3] },
  { id: 'quadrant_cw', name: '按象限 · 顺时针', desc: 'Q1→Q2→Q3→Q4 逐象限完成', q: [1, 2, 3, 4] },
  { id: 'tooth_seq', name: '按牙 · 连续', desc: '逐牙录完该牙全部已选指标', q: [1, 2, 3, 4] },
  { id: 'same_dir', name: '同向抄表', desc: '颊/舌侧均左→右不折返', q: [1, 2, 4, 3] },
];

const Q_INFO: Record<number, [string, string]> = {
  1: ['Q1', '18 → 11'],
  2: ['Q2', '21 → 28'],
  3: ['Q3', '31 → 38'],
  4: ['Q4', '48 → 41'],
};

const StudioApp: React.FC = () => {
  const [st, setSt] = useState<StudioState>({ scene: 'ambient_open', t: 1.5 });
  const resolveRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    window.__STUDIO__ = {
      ready: true,
      getDemoChart: () => structuredClone(FULL_CHART),
      applyDsl: (text: string) => {
        const res = applyPerioDsl(text, { mode: 'strict', policy: 'allow-ovr' });
        return {
          chartData: res.chartData,
          patches: res.patches.length,
          errors: res.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message),
        };
      },
      setState: (next: StudioState) =>
        new Promise<void>((resolve) => {
          resolveRef.current = resolve;
          setSt(next);
        }),
    };
  }, []);

  useEffect(() => {
    if (!resolveRef.current) return;
    const done = resolveRef.current;
    resolveRef.current = null;
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  }, [st]);

  if (st.scene === 'ambient_open') return <AmbientOpen t={st.t ?? 0} />;
  if (st.scene === 'ambient_close') return <AmbientClose t={st.t ?? 0} />;
  if (st.scene === 'ambient_devices') return <AmbientDevices t={st.t ?? 0} />;

  if (st.scene === 'brand_card') {
    return (
      <div className="brand-card">
        <div style={{ fontSize: 24, fontWeight: 700, color: '#5eead4', letterSpacing: 1.5, marginBottom: 14 }}>
          {st.kicker || 'PerioChart 2.0'}
        </div>
        <div style={{ fontSize: 64, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em', marginBottom: 20 }}>
          {st.title || '使用指导（10 章完整版）'}
        </div>
        <div style={{ fontSize: 26, color: '#ccfbf1', fontWeight: 400 }}>{st.sub}</div>
        <div style={{ width: 136, height: 6, borderRadius: 99, background: '#2dd4bf', marginTop: 34 }} />
        <div className="brand-card-bar" />
      </div>
    );
  }

  if (st.scene === 'cursor_entry') {
    const items = st.visibleItems ?? ALL_PERIO_ITEMS;
    const chart = st.chartData ?? FULL_CHART;
    const presetCard = ENTRY_PRESET_CARDS.find((c) => c.id === st.activePreset) ?? ENTRY_PRESET_CARDS[0];
    return (
      <div className="studio-frame">
        <StudioHeader badge={st.badge || 'S2 · 游标连录'} title={st.title || '全口八项指标 · 游标实时跟随'} />
        <div className={`studio-body${st.showToolbar ? ' with-toolbar' : ''}`}>
          {st.showToolbar && (
            <div className="studio-toolbar">
              <div className="studio-toolbar-left">
                <span className="studio-save-dot">{st.toolbarNotice || '已自动保存'}</span>
                <span>撤销 <span className="studio-key-badge" style={{ color: '#0f766e', background: '#f0fdfa', borderColor: '#99f6e4' }}>Ctrl+Z</span></span>
                <span>重做 <span className="studio-key-badge" style={{ color: '#0f766e', background: '#f0fdfa', borderColor: '#99f6e4' }}>Ctrl+Y</span></span>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <span className="studio-chip">合并检查视图 · 读时派生</span>
                <span className="studio-chip teal">桌面 SQLite / 双向同步</span>
              </div>
            </div>
          )}

          <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16, width: '100%' }}>
            <div className="studio-chart-card">
              {st.zoomHud && (
                <div className="studio-zoom-hud">
                  <span className="studio-footer-dot" />
                  <span>{st.zoomHud}</span>
                </div>
              )}
              <FittedBoard
                chartData={chart}
                visibleItems={items}
                entryOrder={st.entryOrder}
                focusFdi={st.focusFdi}
                focusMetric={st.focusMetric}
                focusSide={st.focusSide}
                focusSite={st.focusSite}
                zoom={st.zoom ?? 1}
                panX={st.panX ?? 0}
                panY={st.panY ?? 0}
              />
            </div>

            {st.sideMode === 'entry_order' && (
              <aside className="studio-side-panel">
                <div className="studio-panel-card">
                  <h3>自定义录入顺序与走位</h3>
                  <div className="eo-grid">
                    {ENTRY_PRESET_CARDS.map((p) => (
                      <div key={p.id} className={`eo-card${p.id === presetCard.id ? ' active' : ''}`}>
                        <b>{p.name}</b>
                        <span>{p.desc}</span>
                      </div>
                    ))}
                  </div>
                  <div className="eo-route">
                    {presetCard.q.map((qNum, idx) => (
                      <div key={qNum} className="eo-quad">
                        <span>
                          <span className="eo-quad-step">{idx + 1}</span>
                          <b>{Q_INFO[qNum][0]}</b>
                        </span>
                        <span style={{ color: '#475569', fontSize: 11.5 }}>{Q_INFO[qNum][1]}</span>
                      </div>
                    ))}
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b', marginTop: 10, lineHeight: 1.55 }}>
                    ✓ 游标蓝框随当前策略实时跳跃 · 支持「跳过已填格」与按账号保存习惯
                  </div>
                </div>
              </aside>
            )}

            {st.sideMode === 'touch_keypad' && (
              <aside className="studio-side-panel">
                <div className="studio-panel-card">
                  <h3>录入指标浮窗（默认 6 项 · 可选 KTW / SUP）</h3>
                  <div className="items-grid">
                    {ALL_PERIO_ITEMS.map((item) => {
                      const on = items.includes(item);
                      const hl = st.highlightItem === item;
                      return (
                        <div key={item} className={`item-pill${on ? ' on' : ''}${hl ? ' highlight' : ''}`}>
                          {item.toUpperCase()}
                        </div>
                      );
                    })}
                  </div>
                  <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 8 }}>
                    {items.length === DEFAULT_PERIO_ITEMS.length
                      ? '默认 6 项（不含 KTW/SUP，有数据时自动显现）'
                      : '已开启全部 8 项：KTW 粉虚线 · SUP 黄菱形 / 双阳叠标'}
                  </div>
                </div>

                <div className="studio-panel-card">
                  <h3>触摸数字键盘（自动避开当前行）</h3>
                  <div className="tk-grid">
                    {['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '阴性', '阳性'].map((k) => (
                      <div key={k} className={`tk-key${st.pressedKey === k ? ' pressed' : ''}${k.length > 1 ? ' action' : ''}`}>
                        {k}
                      </div>
                    ))}
                    <div className={`tk-key action${st.pressedKey === '下一侧' ? ' pressed' : ''}`} style={{ gridColumn: 'span 2' }}>
                      无溢脓 / 下一侧
                    </div>
                    <div className={`tk-key danger${st.pressedKey === '清空' ? ' pressed' : ''}`}>清空</div>
                  </div>
                </div>
              </aside>
            )}
          </div>
        </div>
        <StudioFooter
          left={st.captionLeft || '当前游标：牙位 16 · PD 颊侧'}
          right={st.captionRight || '红圆 BOP · 黄菱形 SUP · 橙点 PI · 粉虚线 KTW'}
          keyBadge={st.keyBadge}
        />
      </div>
    );
  }

  if (st.scene === 'dsl_live') {
    const lines = st.dslLines ?? ['@perio 2'];
    const dslText = lines.join('\n');
    const applied = applyPerioDsl(dslText, { mode: 'strict', policy: 'allow-ovr' });
    const errs = applied.diagnostics.filter((d) => d.severity === 'error');
    return (
      <div className="studio-frame">
        <StudioHeader badge={st.badge || 'S3 · PerioDSL 2.0'} title={st.title || 'PerioDSL 2.0 紧凑文本快录（strict 严格校验）'} />
        <div className="studio-body">
          <div className="dsl-editor">
            <div className="dsl-editor-head">
              <span className="dsl-editor-pkg">@kqstone/perio-chart/dsl</span>
              <span className={`dsl-status-pill${errs.length > 0 ? ' err' : ''}`}>
                {errs.length > 0 ? `✗ ${errs[0].code}` : `✓ strict 通过 · ${applied.patches.length} 处变更`}
              </span>
            </div>
            {st.dslError && <div className="dsl-err-box">{st.dslError}</div>}
            <div className="dsl-code">
              {dslText}
              <span className="dsl-caret" />
            </div>
            <div className="dsl-editor-foot">
              {st.showExtNote
                ? '可选 .pdslx 扩展采用 Ed25519 签名与零能力沙箱，仅供教学、演示与模拟，严禁冒充真实病历。'
                : '空值 _ ≠ 0 · preset normal（PD=212, GM=-2,-1,-2）· 拒绝旧别名 · 序列化 100% 确定性'}
            </div>
          </div>

          <div className="studio-chart-card">
            <FittedBoard chartData={applied.chartData} visibleItems={ALL_PERIO_ITEMS} readOnly />
          </div>
        </div>
        <StudioFooter left="实时解析落表：每输入一行即时更新全口牙位图与指标" right="Flat / Compact Canonical 无损往返" />
      </div>
    );
  }

  if (st.scene === 'stats_pra') {
    return (
      <div className="studio-frame">
        <StudioHeader badge={st.badge || 'S4 · 统计与 PRA'} title={st.title || '当次统计（含 KTW/SUP 与简化 PSR）& PRA 参考分层'} />
        <div className="studio-body">
          <div className="stats-wrap">
            <div className="stats-card">
              <h3>
                <span>当次统计 · {LATEST.date}</span>
                <span className="studio-chip teal">虚拟病例</span>
              </h3>
              <div style={{ flex: 1, overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <img
                  src="/stats-current.png"
                  alt="当次统计"
                  style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', display: 'block', borderRadius: 10 }}
                />
              </div>
            </div>
            <div className="stats-card">
              <h3>
                <span>PRA 风险因素参考分层</span>
                <span className="pra-badge-ui">{RISK_LABELS[LATEST.pra.overall ?? 'moderate']}风险（参考）</span>
              </h3>
              <PraRadar pra={LATEST.pra} size={270} />
              <table className="pra-table">
                <tbody>
                  {LATEST.pra.parameters.map((p) => (
                    <tr key={p.key}>
                      <td>{p.label}</td>
                      <td>{p.value}</td>
                      <td className={`pra-level ${p.level ?? ''}`}>{p.level ? RISK_LABELS[p.level] : '待补充'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ marginTop: 'auto', fontSize: 11.5, color: '#64748b', lineHeight: 1.5, paddingTop: 8 }}>
                基于 Lang &amp; Tonetti 文献模型的参考分层（建议间隔 6 个月），不构成诊断或治疗建议。
              </div>
            </div>
          </div>
        </div>
        <StudioFooter left="所有统计均由真实 computeExamStats / computePra 计算" right="简化 PSR 六分区 · 不做总分或风险等级" />
      </div>
    );
  }

  if (st.scene === 'trends_click') {
    const sel = st.selectedTooth ?? null;
    const rows = DEMO.tooth16Timeline;
    return (
      <div className="studio-frame">
        <StudioHeader badge={st.badge || 'S4 · 趋势与单牙'} title={st.title || '双栏指标变化工作台 · 点击单牙 16 对比历次（8 → 6 → 5 mm）'} />
        <div className="studio-body">
          <div className="trends-shell">
            <div className="trends-strip">
              {[
                ['BOP / SUP 阳性率', '11% / 1.8%', '较上次 -7%'],
                ['菌斑 PCR', '22%', '较上次 -8%'],
                ['PD 均值', '2.4 mm', '较上次 -0.3'],
                ['PD ≥4/≥5/≥6', '18 / 5 / 1', '较上次 -12'],
                ['KTW 均值 / <2mm', '3.8 mm / 3 牙', '覆盖 28/28 · =0: 1'],
              ].map(([lbl, val, delta]) => (
                <div key={lbl} className="trend-mini">
                  <div className="lbl">{lbl}</div>
                  <div className="val">{val}</div>
                  <div className="delta">{delta}</div>
                </div>
              ))}
            </div>

            <div className="trends-cols">
              <div className="trends-dates">
                {DEMO.exams
                  .slice()
                  .reverse()
                  .map((ex, i) => (
                    <div key={ex.id} className={`trends-date-item${i === 0 ? ' active' : ''}`}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 700, fontSize: 13.5 }}>
                        <span>{ex.date}</span>
                        <span
                          style={{
                            fontSize: 11,
                            padding: '2px 7px',
                            borderRadius: 999,
                            background: ex.pra.overall === 'high' ? '#fee2e2' : '#fef3c7',
                            color: ex.pra.overall === 'high' ? '#b91c1c' : '#b45309',
                          }}
                        >
                          {RISK_LABELS[ex.pra.overall ?? 'moderate']}风险
                        </span>
                      </div>
                      <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 4 }}>
                        BOP {ex.stats.bopPercent}% · PD {ex.stats.pdMean} · 缺失 {ex.stats.missingTeeth}
                      </div>
                    </div>
                  ))}
              </div>

              <div className="trends-right">
                <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
                  <FittedBoard
                    chartData={FULL_CHART}
                    visibleItems={ALL_PERIO_ITEMS}
                    chartOnly
                    readOnly
                    selectedTooth={sel}
                    maxPadX={6}
                    maxPadY={2}
                  />
                  {st.clickFlash && (
                    <div
                      style={{
                        position: 'absolute',
                        top: '21%',
                        left: '33.4%',
                        width: 40,
                        height: 40,
                        borderRadius: '50%',
                        border: '3px solid #0284c7',
                        background: 'rgba(2, 132, 199, 0.2)',
                        boxShadow: '0 0 0 8px rgba(2, 132, 199, 0.14)',
                        transform: 'translate(-50%, -50%)',
                        pointerEvents: 'none',
                      }}
                    />
                  )}
                </div>

                {sel === 16 ? (
                  <div className="tooth-compare-bar">
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 800, color: '#0369a1' }}>单牙 16 对比</div>
                      <div style={{ fontSize: 11, color: '#475569' }}>最深 PD: 8→6→5 mm</div>
                    </div>
                    {rows.map((r) => (
                      <div key={r.chartDate} style={{ background: '#fff', borderRadius: 8, padding: '6px 10px', border: '1px solid #e0f2fe', fontSize: 11.5 }}>
                        <div style={{ fontWeight: 700, color: '#0f172a' }}>{r.chartDate}</div>
                        <div style={{ color: '#0f766e', fontWeight: 700 }}>
                          最深 {r.maxPd}mm · 均值 {r.meanPd}
                        </div>
                        <div style={{ color: '#64748b' }}>
                          BOP {r.bopCount} · KTW {r.ktw} · MOB {r.mob}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ textAlign: 'center', fontSize: 12.5, color: '#64748b', padding: 6, background: '#f8fafc', borderRadius: 8 }}>
                    点击右侧只读牙位图任意牙齿，即可高亮游标框并展开单牙历次对比
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
        <StudioFooter left="双栏对比视图完整呈现上下颌 · 合并视图不重复计入源检查" right="点选单牙即时高亮游标框" />
      </div>
    );
  }

  if (st.scene === 'print_a4') {
    return (
      <div className="studio-frame">
        <StudioHeader badge={st.badge || '第 8 章 · A4 打印 v4'} title={st.title || 'A4 纵向一页打印 · 桌面端 pdfjs 自绘预览单弹窗'} />
        <div className="studio-body">
          <div className="print-preview-wrap">
            <div className="a4-frame">
              <div className="a4-inner" style={{ transform: 'scale(0.555)' }}>
                <div className="print-sheet-title">牙周检查表</div>
                <div className="print-sheet-patient">
                  <span>姓名：{DEMO.patient.name}</span>
                  <span>性别：{DEMO.patient.sex}</span>
                  <span>病历号：{DEMO.patient.recordNo}</span>
                  <span>日期：{LATEST.date}</span>
                </div>
                <div className="print-sheet-board" style={{ height: 690 }}>
                  <FittedBoard chartData={FULL_CHART} visibleItems={ALL_PERIO_ITEMS} showCalRow readOnly maxPadX={0} maxPadY={0} />
                </div>
                <div className="print-sheet-summary" style={{ alignItems: 'center' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <b style={{ fontSize: 13 }}>当次统计</b>
                    <img
                      src="/stats-current.png"
                      alt="当次统计"
                      style={{ width: '100%', objectFit: 'contain', display: 'block' }}
                    />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <PraRadar pra={LATEST.pra} size={135} />
                    <table className="pra-table" style={{ fontSize: 11 }}>
                      <tbody>
                        {LATEST.pra.parameters.map((p) => (
                          <tr key={p.key}>
                            <td>{p.label}</td>
                            <td>{p.value}</td>
                            <td className={`pra-level ${p.level ?? ''}`}>{p.level ? RISK_LABELS[p.level] : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            </div>

            <div className="studio-panel-card" style={{ width: 350 }}>
              <h3>打印设置（单弹窗控制）</h3>
              {[
                ['打印机', '诊室 A4 激光打印机（示例）'],
                ['纸张与方向', 'A4 纵向 · 一页自适应'],
                ['包含内容', '检查表 + 推导 CAL 行 + 统计 + PRA 参考'],
                ['份数 / 双面', '1 份 · 单面 · 黑白/彩色可选'],
                ['桌面隐私机制', 'PDF 仅在内存渲染，不落盘'],
              ].map(([k, v]) => (
                <div key={k} style={{ padding: '10px 0', borderBottom: '1px solid #f1f5f9' }}>
                  <div style={{ fontSize: 12, color: '#64748b' }}>{k}</div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: '#0f172a', marginTop: 2 }}>{v}</div>
                </div>
              ))}
              <div style={{ marginTop: 16, background: '#0d9488', color: '#fff', textAlign: 'center', padding: '11px 0', borderRadius: 10, fontWeight: 700, fontSize: 14.5 }}>
                一键打印 A4 检查表
              </div>
            </div>
          </div>
        </div>
        <StudioFooter left="CAL = PD + GM 仅在打印页显示，录入界面不显示" right="空患者字段打印为「未知」" />
      </div>
    );
  }

  // Default: info_cards
  const cards = st.cards ?? [];
  return (
    <div className="studio-frame">
      <StudioHeader badge={st.badge || '说明'} title={st.title || ''} />
      <div className="studio-body" style={{ alignItems: 'center' }}>
        <div className={`info-cards-grid cols-${st.cols ?? 3}`}>
          {cards.map((c) => (
            <div key={c.title} className={`info-card${c.tone === 'warn' ? ' warn' : c.tone === 'slate' ? ' slate' : ''}`}>
              <span className="info-step-tag">{c.tag}</span>
              <h3>{c.title}</h3>
              <ul>
                {c.items.map((it) => (
                  <li key={it}>{it}</li>
                ))}
              </ul>
              {c.code && <pre>{c.code}</pre>}
            </div>
          ))}
        </div>
      </div>
      <StudioFooter left={st.captionLeft || 'PerioChart 2.0 · 记录与统计工具，非医疗器械'} right={st.captionRight || '虚拟脱敏示例'} />
    </div>
  );
};

createRoot(document.getElementById('root')!).render(<StudioApp />);
