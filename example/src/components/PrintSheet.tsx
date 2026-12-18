import React from 'react';
import { PerioChartBoard, type ChartData } from '@kqstone/perio-chart';
import { genderLabel } from '../api';

/**
 * Print-only A4 portrait sheet. Hidden on screen; @media print in
 * workbench.css shows only this sheet and hides the app shell, so the
 * browser/Electron system print preview is the preview.
 * Empty patient fields print as 未知.
 */
export const PrintSheet: React.FC<{
  patientName: string;
  gender: string;
  birthDate: string;
  chartDate: string;
  chartData: ChartData;
}> = ({ patientName, gender, birthDate, chartDate, chartData }) => (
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
  </div>
);
