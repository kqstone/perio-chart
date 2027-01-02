import { describe, expect, it, vi } from 'vitest';
import { createDefaultChartData } from '@kqstone/perio-chart';
import { VoiceAuditStore } from '../src/audit/voiceAuditStore';
import { VoiceSessionController } from '../src/controller/voiceSessionController';
import { LocalChartLockAdapter, type EditLockState, type VoiceEditLockPort } from '../src/ports/editLock';
import { bindControllerLifecycle } from '../src/controller/useVoiceSessionController';
import type { VoiceAsrRuntimePort } from '../src/ports/asrRuntime';
import type { VoiceTtsPort, VoiceTtsSpeakEvent } from '../src/ports/tts';

function createMockAsr() {
  const handlers = {
    partial: new Set<(ev: { text: string; seq?: number }) => void>(),
    segment: new Set<(ev: { text: string; seq?: number }) => void>(),
    final: new Set<(ev: { text: string; timedOut?: boolean }) => void>(),
    volume: new Set<(ev: { rms: number; level: number; elapsedMs: number }) => void>(),
    mode: new Set<(ev: { mode: 'cloud' | 'local'; message: string }) => void>(),
    wake: new Set<(ev: { kind: 'wake' | 'resume'; text: string }) => void>(),
    autoPaused: new Set<(ev: { idleMs: number; wakeWatchAvailable: boolean }) => void>(),
    error: new Set<(ev: { code?: string; message: string }) => void>(),
    state: new Set<(ev: { listening: boolean; mode?: 'cloud' | 'local'; voicePhase?: 'dictation' | 'wake'; timedOut?: boolean }) => void>(),
  };
  const port: VoiceAsrRuntimePort = {
    getStatus: vi.fn(async () => ({
      supported: true,
      listening: false,
      mode: 'cloud' as const,
      voicePhase: 'dictation' as const,
      cloudReady: true,
      modelReady: true,
      hasMicPermission: true,
      wakeWatchAvailable: true,
    })),
    startDictation: vi.fn(async () => ({ started: true })),
    startWakeWatch: vi.fn(async () => ({ started: true, wakeWatchAvailable: true })),
    pauseDictation: vi.fn(async () => ({
      paused: true,
      cloudDisconnected: true,
      wakeWatchAvailable: true,
    })),
    resumeDictation: vi.fn(async () => ({ started: true })),
    stop: vi.fn(async () => ({ text: '' })),
    setEchoGated: vi.fn(),
    onPartial: (cb) => {
      handlers.partial.add(cb);
      return () => handlers.partial.delete(cb);
    },
    onSegment: (cb) => {
      handlers.segment.add(cb);
      return () => handlers.segment.delete(cb);
    },
    onFinal: (cb) => {
      handlers.final.add(cb);
      return () => handlers.final.delete(cb);
    },
    onVolume: (cb) => {
      handlers.volume.add(cb);
      return () => handlers.volume.delete(cb);
    },
    onModeChange: (cb) => {
      handlers.mode.add(cb);
      return () => handlers.mode.delete(cb);
    },
    onWakeDetected: (cb) => {
      handlers.wake.add(cb);
      return () => handlers.wake.delete(cb);
    },
    onAutoPaused: (cb) => {
      handlers.autoPaused.add(cb);
      return () => handlers.autoPaused.delete(cb);
    },
    onError: (cb) => {
      handlers.error.add(cb);
      return () => handlers.error.delete(cb);
    },
    onStateChange: (cb) => {
      handlers.state.add(cb);
      return () => handlers.state.delete(cb);
    },
  };
  return {
    port,
    emitPartial: (text: string, seq?: number) => handlers.partial.forEach((cb) => cb({ text, seq })),
    emitSegment: (text: string, seq?: number) => handlers.segment.forEach((cb) => cb({ text, seq })),
    emitVolume: (rms: number, level = 0.5) => handlers.volume.forEach((cb) => cb({ rms, level, elapsedMs: 100 })),
    emitAutoPaused: (idleMs: number, wakeWatchAvailable = true) =>
      handlers.autoPaused.forEach((cb) => cb({ idleMs, wakeWatchAvailable })),
  };
}

function createMockTts() {
  const startHandlers = new Set<(ev: VoiceTtsSpeakEvent) => void>();
  const endHandlers = new Set<(ev: VoiceTtsSpeakEvent) => void>();
  const spoken: string[] = [];
  const spokenIds: string[] = [];
  const port: VoiceTtsPort = {
    getStatus: vi.fn(async () => ({
      supported: true,
      initialized: true,
      available: true,
      zhSupported: true,
      speaking: false,
      reason: 'ok',
    })),
    speak: vi.fn(async (opts) => {
      const id = opts.utteranceId ?? 'u-1';
      spoken.push(opts.text);
      spokenIds.push(id);
      return { spoken: true, utteranceId: id };
    }),
    stop: vi.fn(async () => ({ stopped: true })),
    onSpeakStart: (cb) => {
      startHandlers.add(cb);
      return () => startHandlers.delete(cb);
    },
    onSpeakEnd: (cb) => {
      endHandlers.add(cb);
      return () => endHandlers.delete(cb);
    },
  };
  return {
    port,
    spoken,
    spokenIds,
    endLast: (tailGuardMs = 0) => {
      const id = spokenIds[spokenIds.length - 1];
      if (id) endHandlers.forEach((cb) => cb({ utteranceId: id, tailGuardMs }));
    },
    emitSpeakStart: (utteranceId: string) => startHandlers.forEach((cb) => cb({ utteranceId })),
    emitSpeakEnd: (utteranceId: string, tailGuardMs = 280) =>
      endHandlers.forEach((cb) => cb({ utteranceId, tailGuardMs })),
  };
}

describe('VoiceSessionController (headless)', () => {
  it('runs dictation -> partial preview -> segment commit -> undo -> audit', async () => {
    let now = 1_000;
    const asr = createMockAsr();
    const tts = createMockTts();
    const editLock = new LocalChartLockAdapter();
    const auditStore = new VoiceAuditStore();
    let latestChart = createDefaultChartData();
    const ctrl = new VoiceSessionController({
      asr: asr.port,
      tts: tts.port,
      editLock,
      auditStore,
      initialChart: latestChart,
      now: () => now,
      enableTimers: false,
      onChartCommit: (c) => {
        latestChart = c;
      },
    });

    await ctrl.refreshAsrStatus();
    await ctrl.refreshTtsStatus();
    await ctrl.enterDictation();
    expect(ctrl.getSnapshot().convState).toBe('active');
    expect(asr.port.resumeDictation).toHaveBeenCalledTimes(1);

    // Clear initial wake TTS anti-echo gate and advance past tailGuardMs before feeding partial preview
    tts.endLast(0);
    now += 350;

    // First partial frame sets transcript but waits for a second frame for stable preview
    asr.emitPartial('右上六颊侧探诊深度三四五', 1);
    expect(ctrl.getSnapshot().isPartialTranscript).toBe(true);
    expect(ctrl.getSnapshot().previewChart).toBeNull();
    // Second partial frame with common prefix updates previewChart without committing chartData
    asr.emitPartial('右上六颊侧探诊深度三四五', 1);
    expect(ctrl.getSnapshot().previewChart).not.toBeNull();
    expect(latestChart['16'].probing_depth_buccal).toEqual([null, null, null]);

    // Segment commits into chart and audit store (tooth 16 default direction is distal->mesial: DB=3, B=4, MB=5)
    asr.emitSegment('右上六颊侧探诊深度三四五', 1);
    expect(latestChart['16'].probing_depth_buccal).toEqual([5, 4, 3]);
    expect(ctrl.getSnapshot().canUndoVoice).toBe(true);

    // Undo reverts chart
    ctrl.undoVoice();
    expect(latestChart['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(ctrl.getSnapshot().canUndoVoice).toBe(false);

    // Audit recorded both apply and undo
    await Promise.resolve();
    const rows = await auditStore.list();
    expect(rows.some((r) => r.eventType === 'rule_apply')).toBe(true);
    expect(rows.some((r) => r.eventType === 'undo')).toBe(true);

    ctrl.dispose();
  });

  it('pauses high-risk confirm countdown during TTS and supports full-phrase confirm/cancel', async () => {
    let now = 10_000;
    const asr = createMockAsr();
    const tts = createMockTts();
    const editLock = new LocalChartLockAdapter();
    const auditStore = new VoiceAuditStore();
    let latestChart = createDefaultChartData();
    const ctrl = new VoiceSessionController({
      asr: asr.port,
      tts: tts.port,
      editLock,
      auditStore,
      initialChart: latestChart,
      now: () => now,
      enableTimers: false,
      onChartCommit: (c) => {
        latestChart = c;
      },
    });

    await ctrl.refreshAsrStatus();
    await ctrl.refreshTtsStatus();
    await ctrl.enterDictation();
    // Clear initial wake TTS gate and advance past tailGuardMs
    tts.endLast(0);
    now += 350;

    // Seed tooth 16 data then trigger high-risk clear command
    asr.emitSegment('右上六颊侧探诊深度三四五', 1);
    tts.endLast(0);
    now += 350;
    asr.emitSegment('清空右上六', 2);
    const pending = ctrl.getSnapshot().pendingAction;
    expect(pending?.kind).toBe('high_risk');
    expect(pending?.timerPaused).toBe(true);

    // While TTS is speaking, advancing time must NOT expire the pending card
    now += 6_000;
    ctrl.checkPendingTimeoutTick();
    expect(ctrl.getSnapshot().pendingAction).not.toBeNull();

    // End TTS -> countdown resumes with tailGuardMs buffer
    tts.endLast(300);
    expect(ctrl.getSnapshot().pendingAction?.timerPaused).toBe(false);

    // Confirm clears tooth data
    ctrl.confirmPending();
    expect(ctrl.getSnapshot().pendingAction).toBeNull();
    expect(latestChart['16'].probing_depth_buccal).toEqual([null, null, null]);

    ctrl.dispose();
  });

  it('handles auto-pause, background pause, and edit-lock loss hard stop', async () => {
    const now = 5_000;
    const asr = createMockAsr();
    const tts = createMockTts();
    const editLock = new LocalChartLockAdapter();
    const auditStore = new VoiceAuditStore();
    const onLockLostModal = vi.fn();
    const ctrl = new VoiceSessionController({
      asr: asr.port,
      tts: tts.port,
      editLock,
      auditStore,
      initialChart: createDefaultChartData(),
      now: () => now,
      enableTimers: false,
      onChartCommit: () => {},
      onLockLostModal,
    });

    await ctrl.refreshAsrStatus();
    await ctrl.refreshTtsStatus();
    await ctrl.enterDictation();
    expect(ctrl.getSnapshot().convState).toBe('active');

    // Background pause disconnects cloud immediately
    ctrl.handleBackgroundPause();
    expect(ctrl.getSnapshot().convState).toBe('paused');
    expect(ctrl.getSnapshot().pauseReason).toBe('bg');
    expect(asr.port.pauseDictation).toHaveBeenCalledTimes(1);

    // Resume then simulate native autoPaused event
    await ctrl.enterDictation();
    expect(ctrl.getSnapshot().convState).toBe('active');
    asr.emitAutoPaused(30_000, true);
    expect(ctrl.getSnapshot().convState).toBe('paused');
    expect(ctrl.getSnapshot().pauseReason).toBe('auto');

    // Resume then lose edit lock -> hard stop + modal callback
    await ctrl.enterDictation();
    expect(ctrl.getSnapshot().convState).toBe('active');
    editLock.simulateLockLost('另一台设备');
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(false);
    expect(ctrl.getSnapshot().convState).toBe('standby');
    expect(onLockLostModal).toHaveBeenCalledTimes(1);

    ctrl.dispose();
  });

  it('automatically releases echoGated(false) after tailGuardMs, immediately on spoken=false, and via watchdog', async () => {
    vi.useFakeTimers();
    try {
      const asr = createMockAsr();
      const tts = createMockTts();
      const editLock = new LocalChartLockAdapter();
      const auditStore = new VoiceAuditStore();
      const ctrl = new VoiceSessionController({
        asr: asr.port,
        tts: tts.port,
        editLock,
        auditStore,
        initialChart: createDefaultChartData(),
        now: () => Date.now(),
        enableTimers: true,
        ttsConfig: {
          enabled: true,
          rate: 1.25,
          volume: 1.0,
          tailGuardMs: 280,
          toothStyle: 'quadrant',
        },
        onChartCommit: () => {},
      });

      await ctrl.refreshAsrStatus();
      await ctrl.refreshTtsStatus();
      await ctrl.enterDictation();

      // Wake TTS started -> echo gate must be true.
      expect(asr.port.setEchoGated).toHaveBeenLastCalledWith(true);
      expect(ctrl.getEchoGateState()).toBe('tts_speaking');

      // TTS finishes with 280ms tail guard -> still gated at endNow, then auto-released after 280ms.
      tts.endLast(280);
      expect(ctrl.getEchoGateState()).toBe('tail_guard');
      expect(asr.port.setEchoGated).toHaveBeenLastCalledWith(true);

      vi.advanceTimersByTime(320);
      expect(ctrl.getEchoGateState()).toBe('open');
      expect(asr.port.setEchoGated).toHaveBeenLastCalledWith(false);

      // When TTS fails to speak (e.g. missing zh voice -> spoken: false), gate releases immediately.
      (tts.port.speak as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        spoken: false,
        utteranceId: 'u-fail',
        reason: '未检测到中文语音包',
      });
      ctrl.speakAnnouncement({
        text: '测试失败',
        priority: 'high',
        category: 'state',
        interrupt: true,
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(ctrl.getEchoGateState()).toBe('open');
      expect(asr.port.setEchoGated).toHaveBeenLastCalledWith(false);

      // When TTS onSpeakEnd never arrives, watchdog self-heals echo gate and ttsSpeaking.
      ctrl.speakAnnouncement({
        text: '测试超时',
        priority: 'high',
        category: 'query',
        interrupt: true,
      });
      expect(ctrl.getSnapshot().ttsSpeaking).toBe(true);
      expect(asr.port.setEchoGated).toHaveBeenLastCalledWith(true);
      vi.advanceTimersByTime(12_100);
      expect(ctrl.getEchoGateState()).toBe('open');
      expect(ctrl.getSnapshot().ttsSpeaking).toBe(false);
      expect(asr.port.setEchoGated).toHaveBeenLastCalledWith(false);

      ctrl.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

class FakeLock implements VoiceEditLockPort {
  state: EditLockState = { mode: 'readonly_no_chart', canEdit: false, reasonText: 'no chart' };
  subscribeCalls = 0;
  private subs = new Set<(s: EditLockState) => void>();
  private lost = new Set<(s: EditLockState) => void>();
  getState() {
    return { ...this.state };
  }
  async acquire() {
    return this.getState();
  }
  async renew() {
    return this.getState();
  }
  async release() {
    return this.getState();
  }
  subscribe(cb: (s: EditLockState) => void) {
    this.subscribeCalls += 1;
    this.subs.add(cb);
    return () => {
      this.subs.delete(cb);
    };
  }
  onLockLost(cb: (s: EditLockState) => void) {
    this.lost.add(cb);
    return () => {
      this.lost.delete(cb);
    };
  }
  get subscriberCount() {
    return this.subs.size;
  }
  set(canEdit: boolean, lostEvent = false) {
    this.state = canEdit
      ? { mode: 'editable', canEdit: true }
      : { mode: 'readonly_lock_lost', canEdit: false, reasonText: 'lost' };
    this.subs.forEach((cb) => cb(this.getState()));
    if (lostEvent) this.lost.forEach((cb) => cb(this.getState()));
  }
}

function makeCtrl(lock: FakeLock, extra: Partial<ConstructorParameters<typeof VoiceSessionController>[0]> = {}) {
  const asr = createMockAsr();
  const tts = createMockTts();
  const ctrl = new VoiceSessionController({
    asr: asr.port,
    tts: tts.port,
    editLock: lock,
    auditStore: new VoiceAuditStore(),
    initialChart: createDefaultChartData(),
    enableTimers: false,
    llmFallbackAvailable: false,
    onChartCommit: () => {},
    ...extra,
  });
  return { ctrl, asr, tts };
}

describe('VoiceSessionController attach/detach lifecycle (StrictMode regression)', () => {
  it('T1: dispose is terminal - later lock changes are ignored', () => {
    const lock = new FakeLock();
    const { ctrl } = makeCtrl(lock);
    ctrl.dispose();
    lock.set(true);
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(false);
    ctrl.attach();
    expect(ctrl.isAttached()).toBe(false);
  });

  it('T2: attach -> sync(no chart) -> detach -> attach -> sync(editable) ends editable', () => {
    const lock = new FakeLock();
    const { ctrl } = makeCtrl(lock, { autoAttach: false });
    ctrl.attach();
    lock.set(false);
    ctrl.detach();
    ctrl.attach();
    lock.set(true);
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(true);
  });

  it('T3: lock change while detached is caught up on attach', () => {
    const lock = new FakeLock();
    const { ctrl } = makeCtrl(lock, { autoAttach: false });
    ctrl.attach();
    ctrl.detach();
    lock.set(true);
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(false);
    ctrl.attach();
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(true);
  });

  it('T4: attach is idempotent (single editLock subscription)', () => {
    const lock = new FakeLock();
    const { ctrl } = makeCtrl(lock, { autoAttach: false });
    ctrl.attach();
    ctrl.attach();
    expect(lock.subscribeCalls).toBe(1);
    expect(lock.subscriberCount).toBe(1);
    ctrl.detach();
    expect(lock.subscriberCount).toBe(0);
  });

  it('T5: asr status refresh resolving after detach applies once re-attached', async () => {
    const lock = new FakeLock();
    const { ctrl } = makeCtrl(lock, { autoAttach: false });
    ctrl.attach();
    const pending = ctrl.refreshAsrStatus();
    ctrl.detach();
    ctrl.attach();
    await pending;
    expect(ctrl.getSnapshot().asrStatus.supported).toBe(true);
  });

  it('T6: default (no autoAttach option) binds in constructor', () => {
    const lock = new FakeLock();
    const { ctrl } = makeCtrl(lock);
    expect(ctrl.isAttached()).toBe(true);
    expect(lock.subscriberCount).toBe(1);
    lock.set(true);
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(true);
    ctrl.dispose();
  });

  it('T7: attach catching up to a readonly state converges an active session to standby and pauses ASR', async () => {
    const lock = new FakeLock();
    lock.set(true);
    const { ctrl, asr } = makeCtrl(lock, { autoAttach: false });
    ctrl.attach();
    await ctrl.refreshAsrStatus();
    await ctrl.refreshTtsStatus();
    await ctrl.enterDictation();
    expect(ctrl.getSnapshot().convState).toBe('active');
    ctrl.detach();
    lock.set(false); // while detached: nobody notified
    ctrl.attach();
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(false);
    expect(ctrl.getSnapshot().convState).toBe('standby');
    expect(asr.port.pauseDictation).toHaveBeenCalled();
  });

  it('T8: bindControllerLifecycle setup->cleanup->setup->sync(true) stays editable; lock loss still stops recording', async () => {
    const lock = new FakeLock();
    const { ctrl } = makeCtrl(lock, { autoAttach: false });
    const cleanup1 = bindControllerLifecycle(ctrl);
    lock.set(false);
    cleanup1();
    const cleanup2 = bindControllerLifecycle(ctrl);
    lock.set(true);
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(true);
    await ctrl.refreshAsrStatus();
    await ctrl.refreshTtsStatus();
    await ctrl.enterDictation();
    expect(ctrl.getSnapshot().convState).toBe('active');
    lock.set(false, true);
    expect(ctrl.getSnapshot().convState).toBe('standby');
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(false);
    cleanup2();
  });

  it('lock loss is never reverted by attach/resync', async () => {
    const lock = new FakeLock();
    lock.set(true);
    const { ctrl } = makeCtrl(lock);
    lock.set(false, true);
    ctrl.resyncEditLock();
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(false);
  });
});
