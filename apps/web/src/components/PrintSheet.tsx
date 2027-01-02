import React from 'react';
import { PerioChartBoard, normalizeVisibleItems, type ChartData, type ChartDisplayMode, type PerioItem } from '@kqstone/perio-chart';
import { genderLabel } from '../api';
import { RISK_LABELS, type ExamStats, type PraResult } from '../pra';
import { PraRadar } from './PraPanel';
import { CurrentStatsPanel } from './StatsTrends';

const NOOP_TOOTH_CHANGE = () => undefined;

/**
 * Print-only A4 portrait sheet. Hidden on screen; @media print in
 * workbench.css shows only this sheet and hides the app shell, so the
 * browser/Electron system print preview is the preview.
 * Empty patient fields print as 未知. Below the chart: compact
 * CurrentStatsPanel and narrowed PRA, scaled to stay on a single A4 page.
 */
export const PrintSheet: React.FC<{
  patientName: string;
  gender: string;
  birthDate: string;
  chartDate: string;
  chartData: ChartData;
  stats: ExamStats;
  pra: PraResult;
  /** 1-based page position when printing several sheets at once. */
  pageIndex?: number;
  pageTotal?: number;
  /** Print follows the inverted-lingual preference (never the hide one). */
  invertLingual?: boolean;
  /** Print follows the display mode preference (classic or anatomic). */
  chartDisplayMode?: ChartDisplayMode;
  /** Entry items shown for this chart; print hides the rest too. */
  visibleItems?: readonly PerioItem[] | null;
  /** Source exam dates when printing a derived merged chart. */
  mergedSources?: readonly string[];
}> = React.memo(({ patientName, gender, birthDate, chartDate, chartData, stats, pra, pageIndex, pageTotal, invertLingual = false, chartDisplayMode = 'classic', visibleItems, mergedSources }) => {
  const effective = normalizeVisibleItems(visibleItems);
  const hasExtraItems = effective.includes('ktw') || effective.includes('sup');
  return (
  <div className={`print-sheet${hasExtraItems ? ' has-extra-items' : ''}${chartDisplayMode === 'anatomic' ? ' is-anatomic' : ''}`} aria-hidden="true">
    <div className="print-sheet-title">牙周检查表</div>
    <div className="print-sheet-patient">
      <span>姓名：{patientName.trim() || '未知'}</span>
      <span>性别：{genderLabel(gender)}</span>
      <span>出生日期：{birthDate.trim() || '未知'}</span>
    </div>
    <div className="print-sheet-date">
      检查日期：{chartDate.trim() || '未知'}
      {mergedSources && mergedSources.length >= 2 ? (
        <span className="print-sheet-merged-note">
          （合并视图·{mergedSources.length}，来源：{mergedSources.join('、')}）
        </span>
      ) : null}
    </div>
    <div className="print-sheet-board">
      <PerioChartBoard chartData={chartData} showCalRow invertLingual={invertLingual} chartDisplayMode={chartDisplayMode} visibleItems={visibleItems} onToothChange={NOOP_TOOTH_CHANGE} />
    </div>
    <div className="print-sheet-summary">
      <div className="print-sheet-stats">
        <div className="print-sheet-stats-title">当次统计</div>
        <CurrentStatsPanel stats={stats} visibleItems={visibleItems} compact />
      </div>
      <div className="print-sheet-pra">
        <div className="print-sheet-pra-title">
          PRA 风险分层：{pra.overall ? `${RISK_LABELS[pra.overall]}风险` : '待补充'}
        </div>
        <div className="print-sheet-pra-body">
          <div className="print-sheet-pra-radar">
            <PraRadar pra={pra} size={122} />
          </div>
          <div className="print-sheet-pra-detail">
            <table className="pra-table">
              <tbody>
                {pra.parameters.map((p) => (
                  <tr key={p.key}>
                    <td>{p.label}</td>
                    <td>{p.value}</td>
                    <td className={p.level ? `pra-level ${p.level}` : 'pra-level missing'}>
                      {p.level ? RISK_LABELS[p.level] : '待补充'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
    <div className="print-sheet-disclaimer">
      统计与 PRA 参考分层（Lang &amp; Tonetti 文献模型）为录入数据的计算结果，不构成诊断或治疗建议，临床决策由医生结合检查判断。
    </div>
    {pageIndex && pageTotal && pageTotal > 1 ? (
      <div className="print-sheet-page-number">
        第 {pageIndex} / {pageTotal} 页
      </div>
    ) : null}
  </div>
  );
});
