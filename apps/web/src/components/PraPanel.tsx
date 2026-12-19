import React from 'react';
import { RISK_LABELS, nextRecallDate, type PraResult, type RiskLevel } from '../pra';

const LEVEL_RADIUS: Record<RiskLevel, number> = { low: 0.38, moderate: 0.7, high: 1 };
const LEVEL_COLOR: Record<RiskLevel, string> = {
  low: '#16a34a',
  moderate: '#d97706',
  high: '#dc2626',
};

/** Six-axis PRA radar (Lang & Tonetti functional diagram). Missing inputs sit at the centre, greyed. */
export const PraRadar: React.FC<{ pra: PraResult; size?: number }> = ({ pra, size = 320 }) => {
  const cx = 180;
  const cy = 155;
  const radius = 108;
  const point = (index: number, fraction: number): [number, number] => {
    const angle = -Math.PI / 2 + (index * Math.PI) / 3;
    return [cx + Math.cos(angle) * radius * fraction, cy + Math.sin(angle) * radius * fraction];
  };
  const ring = (fraction: number, fill: string) => (
    <polygon
      points={pra.parameters.map((_, i) => point(i, fraction).join(',')).join(' ')}
      fill={fill}
      stroke="#e2e8f0"
    />
  );
  const polygon = pra.parameters
    .map((p, i) => point(i, p.level ? LEVEL_RADIUS[p.level] : 0.12).join(','))
    .join(' ');
  return (
    <svg
      viewBox="0 0 360 310"
      style={{ width: size, maxWidth: '100%', height: 'auto', display: 'block', margin: '0 auto' }}
      role="img"
      aria-label="PRA 风险因素参考分层雷达图"
    >
      {ring(1, '#fef2f2')}
      {ring(0.7, '#fffbeb')}
      {ring(0.38, '#f0fdf4')}
      <polygon points={polygon} fill="rgba(13,148,136,0.18)" stroke="#0d9488" strokeWidth={2.5} />
      {pra.parameters.map((p, i) => {
        const [x, y] = point(i, p.level ? LEVEL_RADIUS[p.level] : 0.12);
        const [lx, ly] = point(i, 1.24);
        return (
          <g key={p.key}>
            <circle cx={x} cy={y} r={5} fill={p.level ? LEVEL_COLOR[p.level] : '#cbd5e1'} />
            <text x={lx} y={ly} textAnchor="middle" fontSize={13} fill="#475569">
              {p.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
};

export const PraOverallBadge: React.FC<{ pra: PraResult }> = ({ pra }) =>
  pra.overall ? (
    <span className={`risk-badge ${pra.overall}`}>{RISK_LABELS[pra.overall]}风险</span>
  ) : (
    <span className="risk-badge partial">参数待补充</span>
  );

/** Radar + six-parameter table. Recall advice only where the caller asks for it. */
export const PraDetail: React.FC<{
  pra: PraResult;
  examDate?: string;
  showRecall?: boolean;
  radarSize?: number;
}> = ({ pra, examDate, showRecall = false, radarSize }) => (
  <div className="pra-detail">
    <PraRadar pra={pra} size={radarSize} />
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
    <p className="pra-disclaimer">
      基于 Lang &amp; Tonetti 文献模型的风险因素参考分层，不构成诊断或治疗建议，临床决策由医生结合检查判断。
    </p>
    {showRecall && pra.recallMonths != null && examDate ? (
      <div className="pra-recall">
        <strong>文献建议复查间隔参考：{pra.recallMonths} 个月</strong>
        <span>按文献间隔推算：{nextRecallDate(examDate, pra.recallMonths)} 前</span>
      </div>
    ) : null}
  </div>
);
