import React from 'react';
import { PerioChartBoard, type ChartData } from '@kqstone/perio-chart';
import { genderLabel } from '../api';
import { RISK_LABELS, type ExamStats, type PraResult } from '../pra';
import { PraRadar } from './PraPanel';

/**
 * Print-only A4 portrait sheet. Hidden on screen; @media print in
 * workbench.css shows only this sheet and hides the app shell, so the
 * browser/Electron system print preview is the preview.
 * Empty patient fields print as 未知. Below the chart: this exam's
 * statistics and PRA, scaled to stay on the single A4 page.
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
}> = ({ patientName, gender, birthDate, chartDate, chartData, stats, pra, pageIndex, pageTotal, invertLingual = false }) => (
  <div className="print-sheet" aria-hidden="true">
    <div className="print-sheet-title">牙周检查表</div>
    <div className="print-sheet-patient">
      <span>姓名：{patientName.trim() || '未知'}</span>
      <span>性别：{genderLabel(gender)}</span>
      <span>出生日期：{birthDate.trim() || '未知'}</span>
    </div>
    <div className="print-sheet-date">检查日期：{chartDate.trim() || '未知'}</div>
    <div className="print-sheet-board">
      <PerioChartBoard chartData={chartData} showCalRow invertLingual={invertLingual} onToothChange={() => undefined} />
    </div>
    <div className="print-sheet-summary">
      <div className="print-sheet-stats">
        <div className="print-sheet-stats-title">当次统计</div>
        <div className="print-sheet-stats-grid">
          <div className="print-sheet-stat-item">
            <span>在位牙</span>
            <strong>{stats.probableTeeth}</strong>
          </div>
          <div className="print-sheet-stat-item">
            <span>BOP</span>
            <strong>{stats.bopPercent}%</strong>
          </div>
          <div className="print-sheet-stat-item">
            <span>PD 均值</span>
            <strong>{stats.pdMean}mm</strong>
          </div>
          <div className="print-sheet-stat-item">
            <span>菌斑 PCR</span>
            <strong>{stats.plaquePercent}%</strong>
          </div>
          <div className="print-sheet-stat-item">
            <span>PD≥4</span>
            <strong>{stats.pd4Plus} 位点</strong>
          </div>
          <div className="print-sheet-stat-item">
            <span>PD≥5</span>
            <strong>{stats.pd5Plus} 位点</strong>
          </div>
          <div className="print-sheet-stat-item">
            <span>PD≥6</span>
            <strong>{stats.pd6Plus} 位点</strong>
          </div>
          <div className="print-sheet-stat-item">
            <span>GM 最大</span>
            <strong>{stats.recMax}mm</strong>
          </div>
          <div className="print-sheet-stat-item">
            <span>松动≥I</span>
            <strong>{stats.mobilityTeeth} 颗</strong>
          </div>
          <div className="print-sheet-stat-item">
            <span>根分叉≥I</span>
            <strong>{stats.furcationTeeth} 颗</strong>
          </div>
        </div>
      </div>
      <div className="print-sheet-pra">
        <div className="print-sheet-pra-radar">
          <PraRadar pra={pra} size={170} />
        </div>
        <div className="print-sheet-pra-detail">
          <div className="print-sheet-pra-title">
            PRA 风险因素参考分层：
            {pra.overall ? `${RISK_LABELS[pra.overall]}风险` : '参数待补充'}
          </div>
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
