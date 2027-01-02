import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDefaultChartData, type ChartData, type PerioItem } from '@kqstone/perio-chart';
import {
  buildStatsCacheKey,
  mergeLiveActiveDraftIntoSource,
  resolveSyncedChartData,
  shouldIgnoreWorkspaceDirty,
  shouldInvalidateStatsOnAutoSave,
  type LiveChartDraft,
  type ServerChartDetailLike,
} from '../src/chartDraftSync';

function withPd(fdi: string, buccalMid: number): ChartData {
  const data = createDefaultChartData();
  data[fdi] = {
    ...data[fdi],
    probing_depth_buccal: [2, buccalMid, 2],
  };
  return data;
}

describe('chartDraftSync helpers', () => {
  it('resolveSyncedChartData keeps latest in-memory draft for the active chart (prevents in-flight rollback)', () => {
    const serverV1 = withPd('11', 5);
    const liveV2 = withPd('11', 7);
    const resolved = resolveSyncedChartData({
      savedChartId: 'c1',
      activeChartId: 'c1',
      latestChartData: liveV2,
      serverData: serverV1,
    });
    expect(resolved).toBe(liveV2);
    expect(resolved['11'].probing_depth_buccal[1]).toBe(7);
  });

  it('resolveSyncedChartData uses normalized server data when saved chart is no longer active', () => {
    const serverV1 = withPd('11', 5);
    const otherActiveV2 = withPd('21', 8);
    const resolved = resolveSyncedChartData({
      savedChartId: 'c1',
      activeChartId: 'c2',
      latestChartData: otherActiveV2,
      serverData: serverV1,
    });
    expect(resolved).not.toBe(otherActiveV2);
    expect(resolved['11'].probing_depth_buccal[1]).toBe(5);
    expect(resolved['21'].probing_depth_buccal[1]).toBeNull();
  });

  it('mergeLiveActiveDraftIntoSource overlays all live draft refs for the active single chart', () => {
    const serverDetail: ServerChartDetailLike = {
      id: 'c1',
      chart_date: '2026-01-01',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      data: withPd('16', 3),
      bone_loss_percent: 10,
      smoking: 'none',
      smoking_cigs_per_day: null,
      systemic: 'none',
      hba1c: null,
      visible_items: ['pd', 'bop'],
    };
    const liveItems: PerioItem[] = ['pd', 'bop', 'gm'];
    const liveDraft: LiveChartDraft = {
      activeChartId: 'c1',
      activeMergedViewId: null,
      data: withPd('16', 6),
      chartDate: '2026-01-15',
      pra: {
        boneLossPercent: 35,
        smoking: 'heavy',
        smokingCigsPerDay: 20,
        systemic: 'present',
        hba1c: 7.4,
      },
      visibleItems: liveItems,
    };

    const merged = mergeLiveActiveDraftIntoSource(serverDetail, liveDraft);
    expect(merged.data).toBe(liveDraft.data);
    expect(merged.data['16'].probing_depth_buccal[1]).toBe(6);
    expect(merged.chart_date).toBe('2026-01-15');
    expect(merged.bone_loss_percent).toBe(35);
    expect(merged.smoking).toBe('heavy');
    expect(merged.smoking_cigs_per_day).toBe(20);
    expect(merged.systemic).toBe('present');
    expect(merged.hba1c).toBe(7.4);
    expect(merged.visible_items).toBe(liveItems);
  });

  it('mergeLiveActiveDraftIntoSource keeps server data for non-active charts and merged views', () => {
    const serverDetail: ServerChartDetailLike = {
      id: 'c2',
      chart_date: '2026-02-01',
      data: withPd('16', 4),
      bone_loss_percent: 20,
      smoking: 'light',
      smoking_cigs_per_day: 5,
      systemic: 'none',
      hba1c: null,
      visible_items: ['pd'],
    };
    const liveDraft: LiveChartDraft = {
      activeChartId: 'c1',
      activeMergedViewId: null,
      data: withPd('16', 9),
      chartDate: '2026-03-01',
      pra: {
        boneLossPercent: 50,
        smoking: 'heavy',
        smokingCigsPerDay: 25,
        systemic: 'present',
        hba1c: 8.1,
      },
      visibleItems: ['pd', 'bop'],
    };

    const other = mergeLiveActiveDraftIntoSource(serverDetail, liveDraft);
    expect(other.data['16'].probing_depth_buccal[1]).toBe(4);
    expect(other.chart_date).toBe('2026-02-01');
    expect(other.bone_loss_percent).toBe(20);

    const inMergedView = mergeLiveActiveDraftIntoSource(
      { ...serverDetail, id: 'c1' },
      { ...liveDraft, activeMergedViewId: 'merged-1' },
    );
    expect(inMergedView.data['16'].probing_depth_buccal[1]).toBe(4);
    expect(inMergedView.chart_date).toBe('2026-02-01');
  });

  it('shouldIgnoreWorkspaceDirty ignores dirty=false and allows dirty=true', () => {
    expect(shouldIgnoreWorkspaceDirty(false)).toBe(true);
    expect(shouldIgnoreWorkspaceDirty(true)).toBe(false);
  });

  it('shouldInvalidateStatsOnAutoSave skips invalidation while viewing stats tab', () => {
    expect(shouldInvalidateStatsOnAutoSave('stats')).toBe(false);
    expect(shouldInvalidateStatsOnAutoSave('chart')).toBe(true);
    expect(shouldInvalidateStatsOnAutoSave('basic')).toBe(true);
  });

  it('buildStatsCacheKey excludes savedToken and tracks patient/charts/mergedViews', () => {
    const k1 = buildStatsCacheKey('p1', ['c1', 'c2'], 'm1');
    const k2 = buildStatsCacheKey('p1', ['c1', 'c2'], 'm1');
    expect(k1).toBe(k2);
    expect(buildStatsCacheKey('p2', ['c1', 'c2'], 'm1')).not.toBe(k1);
    expect(buildStatsCacheKey('p1', ['c1', 'c3'], 'm1')).not.toBe(k1);
    expect(buildStatsCacheKey('p1', ['c1', 'c2'], 'm2')).not.toBe(k1);
  });
});

describe('App.tsx and workbench.css tab-switch keep-alive contract', () => {
  const appSrc = readFileSync(resolve(__dirname, '../src/App.tsx'), 'utf8');
  const cssSrc = readFileSync(resolve(__dirname, '../src/workbench.css'), 'utf8');

  it('does not keep stale data: prev.data in autoSave setActiveChart/setLatestChart', () => {
    expect(appSrc).not.toContain('{ ...prev, ...updated, data: prev.data }');
    expect(appSrc).toContain('resolveSyncedChartData({');
  });

  it('keeps chart-layout mounted when activePatient exists and hides it via CSS/hidden', () => {
    expect(appSrc).toContain("className={`chart-layout${tab !== 'chart' ? ' is-hidden' : ''}`}");
    expect(appSrc).toContain("hidden={tab !== 'chart'}");
    expect(cssSrc).toMatch(/\.chart-layout\.is-hidden,\s*\.chart-layout\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  });

  it('guards Ctrl+Z/Ctrl+Y listener with tab !== chart', () => {
    expect(appSrc).toContain("if (tab !== 'chart' || !(e.ctrlKey || e.metaKey) || !activeChart || readOnly) return;");
  });

  it('syncs active chart draft before leaving chart tab and entering merged views', () => {
    const calls = appSrc.match(/syncActiveChartDraftToState\(\);/g) ?? [];
    // tab switch + openMergedView + handleStartMergeSelected + handleConfirmMergeModal (edit & create)
    expect(calls.length).toBeGreaterThanOrEqual(5);
  });

  it('ignores dirty=false in handleWorkspaceDirty and merges live draft in stats tab without savedToken dep', () => {
    expect(appSrc).toContain('if (shouldIgnoreWorkspaceDirty(dirty)) return;');
    expect(appSrc).toContain('mergeLiveActiveDraftIntoSource(d, liveDraft)');
    expect(appSrc).toContain('}, [activeMergedViews, activePatient, mergedViewsSig, message, tab, view]);');
  });
});
