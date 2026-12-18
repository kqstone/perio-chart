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
}> = ({ patientName, gender, birthDate, chartDate, chartData, stats, pra }) => (
  <div className="print-sheet" aria-hidden="true">
    <div className="print-sheet-title">牙周检查表</div>
    <div className="print-sheet-patient">
      <span>姓名：{patientName.trim() || '未知'}</span>
      <span>性别：{genderLabel(gender)}</span>
      <span>出生日期：{birthDate.trim() || '未知'}</span>
    </div>
    <div className="print-sheet-date">检查日期：{chartDate.trim() || '未知'}</div>
    <div className="print-sheet-board">
      <PerioChartBoard chartData={chartData} onToothChange={() => undefined} />
    </div>
    <div className="print-sheet-stats">
      <strong>当次统计</strong>
      <span>在位牙 {stats.probableTeeth}</span>
      <span>BOP {stats.bopPercent}%</span>
      <span>PD 均值 {stats.pdMean}mm</span>
      <span>PD≥4 {stats.pd4Plus} 位点</span>
      <span>PD≥5 {stats.pd5Plus} 位点</span>
      <span>PD≥6 {stats.pd6Plus} 位点</span>
      <span>菌斑 PCR {stats.plaquePercent}%</span>
      <span>REC 最大 {stats.recMax}mm</span>
      <span>松动≥I {stats.mobilityTeeth} 颗</span>
      <span>根分叉≥I {stats.furcationTeeth} 颗</span>
    </div>
    <div className="print-sheet-pra">
      <div className="print-sheet-pra-radar">
        <PraRadar pra={pra} size={210} />
      </div>
      <div className="print-sheet-pra-detail">
        <div className="print-sheet-pra-title">
          PRA 牙周风险评估：
          {pra.overall ? `${RISK_LABELS[pra.overall]}风险` : '部分评估（待补充）'}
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
);
