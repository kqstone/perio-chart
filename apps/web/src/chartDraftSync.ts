import { buildChartData, type ChartData, type PerioItem } from '@kqstone/perio-chart';
import type { MergeSourceChart } from './mergeCharts';
import type { PraInputs, SmokingStatus, SystemicFactor } from './pra';

export interface LiveChartDraft {
  activeChartId: string | null | undefined;
  activeMergedViewId: string | null | undefined;
  data: ChartData;
  chartDate: string;
  pra: PraInputs;
  visibleItems: PerioItem[];
}

export interface ServerChartDetailLike {
  id: string;
  chart_date: string;
  created_at?: string;
  updated_at?: string;
  data: ChartData;
  bone_loss_percent: number | null;
  smoking?: SmokingStatus | null;
  smoking_cigs_per_day?: number | null;
  systemic?: SystemicFactor | null;
  hba1c?: number | null;
  visible_items: PerioItem[] | null;
}

/**
 * Resolve the chart data to write back into React state after an auto-save
 * response. When the saved chart is still the active chart, keep the latest
 * in-memory draft ref so edits typed while the PUT was in flight are never
 * rolled back to the older response payload.
 */
export function resolveSyncedChartData(params: {
  savedChartId: string;
  activeChartId: string | null | undefined;
  latestChartData: ChartData;
  serverData: ChartData;
}): ChartData {
  if (params.activeChartId && params.savedChartId === params.activeChartId) {
    return params.latestChartData;
  }
  return buildChartData(params.serverData);
}

/**
 * Build a MergeSourceChart from a fetched chart detail, overlaying the
 * in-memory live draft when it represents the currently edited single chart.
 */
export function mergeLiveActiveDraftIntoSource(
  detail: ServerChartDetailLike,
  liveDraft: LiveChartDraft,
): MergeSourceChart {
  const isLiveActive =
    !liveDraft.activeMergedViewId &&
    Boolean(liveDraft.activeChartId) &&
    detail.id === liveDraft.activeChartId;

  if (isLiveActive) {
    return {
      id: detail.id,
      chart_date: liveDraft.chartDate || detail.chart_date,
      created_at: detail.created_at,
      updated_at: detail.updated_at,
      data: liveDraft.data,
      bone_loss_percent: liveDraft.pra.boneLossPercent,
      smoking: liveDraft.pra.smoking,
      smoking_cigs_per_day: liveDraft.pra.smokingCigsPerDay ?? null,
      systemic: liveDraft.pra.systemic,
      hba1c: liveDraft.pra.hba1c ?? null,
      visible_items: liveDraft.visibleItems,
    };
  }

  return {
    id: detail.id,
    chart_date: detail.chart_date,
    created_at: detail.created_at,
    updated_at: detail.updated_at,
    data: buildChartData(detail.data),
    bone_loss_percent: detail.bone_loss_percent,
    smoking: detail.smoking ?? '',
    smoking_cigs_per_day: detail.smoking_cigs_per_day ?? null,
    systemic: detail.systemic ?? '',
    hba1c: detail.hba1c ?? null,
    visible_items: detail.visible_items,
  };
}

/**
 * Decide whether the dirty callback from PerioChartWorkspace should be ignored
 * by the workbench host. Only dirty=true represents a real edit/sync change
 * that should update draft refs, auto-save, and undo history.
 */
export function shouldIgnoreWorkspaceDirty(dirty: boolean): boolean {
  return !dirty;
}

/**
 * Decide whether an auto-save completion should invalidate the cached stats
 * tab key. When the user is already viewing the stats tab, live draft refs
 * were merged during load so skipping invalidation avoids a duplicate GET wave.
 */
export function shouldInvalidateStatsOnAutoSave(activeTab: string): boolean {
  return activeTab !== 'stats';
}

/**
 * Build the cache key for the stats tab without savedToken, so a background
 * auto-save completion does not trigger a redundant refetch wave.
 */
export function buildStatsCacheKey(
  patientId: string,
  chartIds: readonly string[],
  mergedViewsSig: string,
): string {
  return `${patientId}:${chartIds.join(',')}:${mergedViewsSig}`;
}
