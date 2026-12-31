import { describe, expect, it } from 'vitest';
import { createDefaultChartData, type VoiceCursor } from '@kqstone/perio-chart';
import { computeMobileLayout } from '../src/voice/layoutMode';
import {
  deriveVoicePanelViewModel,
  deriveVoiceSiteCards,
  extractCalibrationDiff,
  formatLastCommitSummary,
  formatSessionElapsed,
} from '../src/voice/voicePanelModel';
import {
  WAVEFORM_SAMPLE_COUNT,
  buildWaveformSvgGeometry,
  createWaveformBuffer,
  decayWaveformBuffer,
  pushWaveformSample,
} from '../src/voice/waveform';

describe('computeMobileLayout', () => {
  it('detects landscape tablet, portrait phone, and compact landscape phone accurately', () => {
    expect(computeMobileLayout(1280, 800)).toEqual({
      isLandscape: true,
      isCompactHeight: false,
      showLandscapeRowLabels: true,
    });
    expect(computeMobileLayout(412, 915)).toEqual({
      isLandscape: false,
      isCompactHeight: false,
      showLandscapeRowLabels: false,
    });
    expect(computeMobileLayout(844, 390)).toEqual({
      isLandscape: true,
      isCompactHeight: true,
      showLandscapeRowLabels: true,
    });
    expect(computeMobileLayout(640, 480)).toEqual({
      isLandscape: true,
      isCompactHeight: true,
      showLandscapeRowLabels: false,
    });
    expect(computeMobileLayout(800, 800).isLandscape).toBe(false);
  });
});

describe('waveform pure transforms', () => {
  it('clamps, sanitizes NaN, shifts ring buffer, and decays silence', () => {
    const buf = createWaveformBuffer();
    expect(buf).toHaveLength(WAVEFORM_SAMPLE_COUNT);
    expect(buf.every((v) => v === 0)).toBe(true);

    pushWaveformSample(buf, 0.72, 0.04);
    expect(buf[buf.length - 1]).toBeCloseTo(0.72, 2);

    pushWaveformSample(buf, Number.NaN, -1);
    expect(buf[buf.length - 1]).toBe(0);
    expect(buf[buf.length - 2]).toBeCloseTo(0.72, 2);

    pushWaveformSample(buf, 2.5, 1.5);
    expect(buf[buf.length - 1]).toBe(1);

    decayWaveformBuffer(buf, 0.5);
    expect(buf[buf.length - 1]).toBeCloseTo(0.5, 2);
  });

  it('produces distinct geometry across active, tts, paused, and standby modes', () => {
    const buf = createWaveformBuffer(24);
    pushWaveformSample(buf, 0.9, 0.1);
    pushWaveformSample(buf, 0.4, 0.05);
    pushWaveformSample(buf, 0.85, 0.09);

    const active = buildWaveformSvgGeometry(buf, { width: 240, height: 40, mode: 'active', phase: 0.4 });
    const silentActive = buildWaveformSvgGeometry(createWaveformBuffer(24), {
      width: 240,
      height: 40,
      mode: 'active',
      phase: 0.4,
    });
    expect(active.dashed).toBe(false);
    expect(active.areaPath.length).toBeGreaterThan(0);
    expect(active.linePath).not.toBe(silentActive.linePath);

    const paused = buildWaveformSvgGeometry(buf, { width: 240, height: 40, mode: 'paused' });
    expect(paused.dashed).toBe(true);
    expect(paused.areaPath).toBe('');
    expect(paused.linePath).toBe('M6,20 L234,20');

    const tts = buildWaveformSvgGeometry(buf, { width: 240, height: 40, mode: 'tts', phase: 1.2 });
    expect(tts.dashed).toBe(false);
    expect(tts.areaPath.length).toBeGreaterThan(0);

    const standby = buildWaveformSvgGeometry(buf, { width: 240, height: 40, mode: 'standby', phase: 0.5 });
    expect(standby.dashed).toBe(false);
    expect(standby.areaPath).toBe('');
  });
});

describe('voicePanelModel pure derivations', () => {
  it('derives all session states: active(cloud/local/tts), paused(manual/auto/bg), standby', () => {
    const chart = createDefaultChartData();
    const cursor: VoiceCursor = {
      fdi: 26,
      metric: 'PD',
      side: 'buccal',
      siteIndex: 2,
      direction: 'mesialToDistal',
    };
    const base = {
      convState: 'active' as const,
      asrMode: 'cloud' as const,
      wakeWatchAvailable: true,
      ttsSpeaking: false,
      elapsedSec: 84,
      cursor,
      committedChart: chart,
      previewChart: null,
      rawTranscript: '左上六颊侧五四六',
      calibratedTranscript: '左上六颊侧五四六',
      isPartialTranscript: true,
      lastCommitSummary: null,
      recentCommits: [],
      canUndo: true,
    };

    const cloud = deriveVoicePanelViewModel(base);
    expect(cloud.theme).toBe('active');
    expect(cloud.channelLabel).toBe('云端');
    expect(cloud.channelTone).toBe('cloud');
    expect(cloud.elapsedText).toBe('01:24');
    expect(cloud.primaryAction).toBe('pause');
    expect(cloud.tooth?.zhName).toBe('左上 6');
    expect(cloud.tooth?.directionLabel).toBe('近→远');

    const local = deriveVoicePanelViewModel({ ...base, asrMode: 'local' });
    expect(local.channelLabel).toBe('本地');
    expect(local.channelTone).toBe('local');
    expect(local.railStatusTone).toBe('local');

    const tts = deriveVoicePanelViewModel({ ...base, ttsSpeaking: true, ttsText: '转至左上六，颊侧' });
    expect(tts.theme).toBe('tts');
    expect(tts.waveformMode).toBe('tts');
    expect(tts.showTtsStrip).toBe(true);
    expect(tts.ttsStripText).toBe('转至左上六，颊侧');

    const pausedManual = deriveVoicePanelViewModel({
      ...base,
      convState: 'paused',
      pauseReason: 'manual',
    });
    expect(pausedManual.theme).toBe('paused');
    expect(pausedManual.waveformMode).toBe('paused');
    expect(pausedManual.stateTitle).toBe('已暂停');
    expect(pausedManual.primaryAction).toBe('resume');
    expect(pausedManual.showEndButton).toBe(true);
    expect(pausedManual.tooth?.muted).toBe(true);

    const pausedAuto = deriveVoicePanelViewModel({
      ...base,
      convState: 'paused',
      pauseReason: 'auto',
    });
    expect(pausedAuto.stateTitle).toBe('已自动暂停');
    expect(pausedAuto.channelLabel).toBe('云端已断');

    const pausedBg = deriveVoicePanelViewModel({
      ...base,
      convState: 'paused',
      pauseReason: 'bg',
    });
    expect(pausedBg.stateTitle).toContain('切后台');

    const standby = deriveVoicePanelViewModel({
      ...base,
      convState: 'standby',
      wakeWatchAvailable: false,
      cursor: null,
    });
    expect(standby.theme).toBe('standby');
    expect(standby.waveformMode).toBe('standby');
    expect(standby.channelLabel).toBe('云端未连');
    expect(standby.standbyHint).toContain('唤醒词不可用');
  });

  it('orders sites by quadrant, marks draft/committed/current/empty, and reuses PD severity scale', () => {
    const committed = createDefaultChartData();
    committed['26'].probing_depth_buccal = [4, null, null];
    committed['26'].bleeding_buccal = [true, false, false];
    const preview = JSON.parse(JSON.stringify(committed)) as typeof committed;
    preview['26'].probing_depth_buccal = [4, 5, 6];

    const leftCards = deriveVoiceSiteCards(
      { fdi: 26, metric: 'PD', side: 'buccal', siteIndex: 2, direction: 'mesialToDistal' },
      committed,
      preview,
    );
    expect(leftCards.map((c) => c.siteIndex)).toEqual([0, 1, 2]);
    expect(leftCards[0]).toMatchObject({ valueText: '4', status: 'committed', severity: 'warning' });
    expect(leftCards[1]).toMatchObject({ valueText: '5', status: 'draft', severity: 'light' });
    expect(leftCards[2]).toMatchObject({ valueText: '6', status: 'current', severity: 'deep' });

    // Right quadrant displays distal -> mid -> mesial (2, 1, 0)
    const rightCards = deriveVoiceSiteCards(
      { fdi: 16, metric: 'PD', side: 'buccal', siteIndex: 2, direction: 'distalToMesial' },
      committed,
      null,
    );
    expect(rightCards.map((c) => c.siteIndex)).toEqual([2, 1, 0]);
    expect(rightCards[0].status).toBe('current');
    expect(rightCards[1]).toMatchObject({ valueText: '—', status: 'empty' });
  });

  it('preserves empty !== negative/0 invariant for BOP/SUP/PI and supports single/dual-cell metrics', () => {
    const chart = createDefaultChartData();
    const bopNull = deriveVoiceSiteCards(
      { fdi: 26, metric: 'BOP', side: 'buccal', siteIndex: 0, direction: 'mesialToDistal' },
      chart,
      null,
    );
    expect(bopNull.map((c) => c.valueText)).toEqual(['—', '—', '—']);

    chart['26'].bleeding_buccal = [true, false, false];
    const bopSet = deriveVoiceSiteCards(
      { fdi: 26, metric: 'BOP', side: 'buccal', siteIndex: 1, direction: 'mesialToDistal' },
      chart,
      null,
    );
    expect(bopSet.map((c) => c.valueText)).toEqual(['+', '−', '−']);

    const ktwCards = deriveVoiceSiteCards(
      { fdi: 26, metric: 'KTW', side: 'buccal', siteIndex: 1, direction: 'mesialToDistal' },
      chart,
      null,
    );
    expect(ktwCards).toHaveLength(1);
    expect(ktwCards[0].valueText).toBe('—');

    const mobCards = deriveVoiceSiteCards(
      { fdi: 26, metric: 'MOB', side: 'buccal', siteIndex: 0, direction: 'mesialToDistal' },
      chart,
      null,
    );
    expect(mobCards).toHaveLength(1);

    const upperPalatalFurc = deriveVoiceSiteCards(
      { fdi: 16, metric: 'FURC', side: 'lingual', siteIndex: 0, direction: 'mesialToDistal' },
      chart,
      null,
    );
    expect(upperPalatalFurc).toHaveLength(2);
    expect(upperPalatalFurc.map((c) => c.siteIndex)).toEqual([1, 0]);

    const premolarFurc = deriveVoiceSiteCards(
      { fdi: 15, metric: 'FURC', side: 'buccal', siteIndex: 0, direction: 'distalToMesial' },
      chart,
      null,
    );
    expect(premolarFurc).toHaveLength(1);
    expect(premolarFurc[0].statusLabel).toBe('不适用');
  });

  it('extracts genuine calibration diffs only and formats real last committed summary', () => {
    expect(extractCalibrationDiff('左上六颊侧五四六', '左上六颊侧五四六')).toEqual([]);
    expect(extractCalibrationDiff('左上六夹侧五四六', '左上六颊侧五四六')).toEqual([
      { from: '夹', to: '颊' },
    ]);
    expect(formatSessionElapsed(125)).toBe('02:05');

    const chart = createDefaultChartData();
    expect(formatLastCommitSummary([], chart)).toBeNull();
    chart['25'].probing_depth_buccal = [3, 2, 3];
    expect(
      formatLastCommitSummary(
        [{ fdi: 25, side: 'buccal', siteIndex: 2, metric: 'PD', value: 3 }],
        chart,
      ),
    ).toEqual({
      label: '25 颊侧 PD',
      valuesText: '3 · 2 · 3',
    });

    // Upper-right molar palatal FURC follows display order (distal -> mesial: 1, 0)
    chart['16'].furcation_lingual = [1, 2];
    expect(
      formatLastCommitSummary(
        [{ fdi: 16, side: 'lingual', siteIndex: 0, metric: 'FURC', value: 1 }],
        chart,
      ),
    ).toEqual({
      label: '16 腭侧 FURC',
      valuesText: 'II · I',
    });
  });

  it('derives M3 pending confirmation, LLM busy, medium-risk warnings, save status, and read-only lock', () => {
    const chart = createDefaultChartData();
    const vm = deriveVoicePanelViewModel({
      convState: 'active',
      asrMode: 'cloud',
      wakeWatchAvailable: true,
      ttsSpeaking: false,
      elapsedSec: 12,
      cursor: { fdi: 16, metric: 'PD', side: 'buccal', siteIndex: 2, direction: 'distalToMesial' },
      committedChart: chart,
      previewChart: null,
      rawTranscript: '清空右上六',
      calibratedTranscript: '清空右上六',
      isPartialTranscript: false,
      lastCommitSummary: null,
      recentCommits: [],
      canUndo: true,
      pendingAction: {
        id: 'p1',
        kind: 'high_risk',
        reasonCode: 'CLEAR_DATA',
        reasonText: '将清空 16 已有数据',
        rawText: '清空右上六',
        calibratedText: '清空右上六',
        canConfirm: true,
        createdAt: 0,
        expiresAt: 10_000,
        source: 'voice_rule',
      },
      pendingRemainingSec: 7.2,
      llmBusy: true,
      mediumRiskWarnings: ['深牙周袋 PD≥7mm（16）'],
      saveStatusLabel: '已保存 14:20',
      saveStatusTone: 'saved',
      readOnly: true,
      readOnlyReason: '已手动锁定只读',
    });

    expect(vm.pendingAction?.kind).toBe('high_risk');
    expect(vm.pendingRemainingSec).toBe(8);
    expect(vm.pendingTimerPaused).toBe(false);
    expect(vm.pendingVoiceHint).toContain('确认执行');
    expect(vm.llmBusy).toBe(true);
    expect(vm.mediumRiskWarnings).toEqual(['深牙周袋 PD≥7mm（16）']);
    expect(vm.saveStatusLabel).toBe('已保存 14:20');
    expect(vm.readOnly).toBe(true);
    expect(vm.readOnlyReason).toBe('已手动锁定只读');

    // During TTS playback, pending card clearly shows paused countdown and voice hint.
    const pausedVm = deriveVoicePanelViewModel({
      convState: 'active',
      asrMode: 'cloud',
      wakeWatchAvailable: true,
      ttsSpeaking: true,
      ttsText: '高危操作需确认',
      elapsedSec: 12,
      cursor: { fdi: 16, metric: 'PD', side: 'buccal', siteIndex: 2, direction: 'distalToMesial' },
      committedChart: chart,
      previewChart: null,
      rawTranscript: '清空右上六',
      calibratedTranscript: '清空右上六',
      isPartialTranscript: false,
      lastCommitSummary: null,
      recentCommits: [],
      canUndo: true,
      pendingAction: {
        id: 'p1',
        kind: 'high_risk',
        reasonCode: 'CLEAR_DATA',
        reasonText: '将清空 16 已有数据',
        rawText: '清空右上六',
        calibratedText: '清空右上六',
        canConfirm: true,
        timerPaused: true,
        createdAt: 0,
        expiresAt: 10_000,
        source: 'voice_rule',
      },
      pendingRemainingSec: 10,
    });
    expect(pausedVm.pendingTimerPaused).toBe(true);
    expect(pausedVm.pendingVoiceHint).toContain('播报结束后');
    expect(pausedVm.pendingVoiceHint).toContain('确认执行');

    // Failed LLM fallback card hints retry and AI drawer entry.
    const llmFailedVm = deriveVoicePanelViewModel({
      convState: 'active',
      asrMode: 'cloud',
      wakeWatchAvailable: true,
      ttsSpeaking: false,
      elapsedSec: 12,
      cursor: { fdi: 16, metric: 'PD', side: 'buccal', siteIndex: 2, direction: 'distalToMesial' },
      committedChart: chart,
      previewChart: null,
      rawTranscript: '复杂句',
      calibratedTranscript: '复杂句',
      isPartialTranscript: false,
      lastCommitSummary: null,
      recentCommits: [],
      canUndo: true,
      pendingAction: {
        id: 'p2',
        kind: 'low_confidence',
        reasonCode: 'EMPTY_DSL',
        reasonText: 'LLM 未生成有效 DSL，可点击重试或进入 AI 面板',
        rawText: '复杂句',
        calibratedText: '复杂句',
        canConfirm: false,
        source: 'voice_llm',
        createdAt: 0,
        expiresAt: 10_000,
      },
      pendingRemainingSec: 10,
    });
    expect(llmFailedVm.pendingTimerPaused).toBe(false);
    expect(llmFailedVm.pendingVoiceHint).toContain('重试 AI');
    expect(llmFailedVm.pendingVoiceHint).toContain('AI 面板');
  });
});
