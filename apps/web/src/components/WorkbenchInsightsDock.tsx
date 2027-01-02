import React from 'react';
import { Button, Drawer } from 'antd';
import { BarChartOutlined, CloseOutlined, RadarChartOutlined } from '@ant-design/icons';
import type { PerioItem } from '@kqstone/perio-chart';
import type { ExamStats, PraResult } from '../pra';
import { useIsWideViewport } from '../hooks/useIsWideViewport';
import { PraDetail, PraOverallBadge } from './PraPanel';
import { CurrentStatsPanel } from './StatsTrends';

export interface WorkbenchInsightsDockProps {
  statsOpen: boolean;
  praOpen: boolean;
  isMergedView: boolean;
  stats: ExamStats;
  visibleItems: readonly PerioItem[] | null;
  pra: PraResult;
  onCloseStats: () => void;
  onClosePra: () => void;
}

export const WorkbenchInsightsDock: React.FC<WorkbenchInsightsDockProps> = ({
  statsOpen,
  praOpen,
  isMergedView,
  stats,
  visibleItems,
  pra,
  onCloseStats,
  onClosePra,
}) => {
  const isWide = useIsWideViewport();
  const anyOpen = statsOpen || praOpen;
  if (!anyOpen) return null;

  const bothOpen = statsOpen && praOpen;
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 640;

  const content = (
    <div className={`wb-right-dock-inner wb-insights-dock-inner${bothOpen ? ' is-both' : ''}`}>
      {statsOpen ? (
        <section
          className={`wb-insights-card is-stats${bothOpen ? ' is-split' : ' is-solo'}`}
          aria-label={isMergedView ? '合并检查统计' : '当次检查统计'}
        >
          <div className="wb-insights-card-head">
            <span className="wb-insights-card-title">
              <BarChartOutlined />
              <strong>{isMergedView ? '合并检查统计' : '当次检查统计'}</strong>
            </span>
            <Button
              type="text"
              size="small"
              icon={<CloseOutlined />}
              aria-label="关闭统计面板"
              onClick={onCloseStats}
            />
          </div>
          <div className="wb-insights-card-body">
            <CurrentStatsPanel stats={stats} visibleItems={visibleItems} layout="dock" />
          </div>
        </section>
      ) : null}

      {praOpen ? (
        <section
          className={`wb-insights-card is-pra${bothOpen ? ' is-split' : ' is-solo'}`}
          aria-label="PRA风险评估"
        >
          <div className="wb-insights-card-head">
            <span className="wb-insights-card-title">
              <RadarChartOutlined />
              <strong>PRA风险评估</strong>
              <PraOverallBadge pra={pra} />
            </span>
            <Button
              type="text"
              size="small"
              icon={<CloseOutlined />}
              aria-label="关闭PRA面板"
              onClick={onClosePra}
            />
          </div>
          <div className="wb-insights-card-body">
            <PraDetail pra={pra} radarSize={bothOpen ? 210 : 248} />
          </div>
        </section>
      ) : null}
    </div>
  );

  if (isWide) {
    return (
      <aside className="wb-right-dock wb-insights-dock" aria-label="统计与风险评估">
        {content}
      </aside>
    );
  }

  return (
    <Drawer
      className="wb-insights-drawer"
      placement="right"
      open={anyOpen}
      onClose={() => {
        if (statsOpen) onCloseStats();
        if (praOpen) onClosePra();
      }}
      closable={false}
      mask={false}
      width={isMobile ? '100%' : 360}
      styles={{ body: { padding: 10, display: 'flex', flexDirection: 'column', height: '100%' } }}
      title={null}
    >
      {content}
    </Drawer>
  );
};
