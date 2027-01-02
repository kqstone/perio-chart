import { describe, expect, it, vi } from 'vitest';
import type {
  AudioCaptureError,
  AudioCaptureFrame,
  AudioCapturePermissionState,
  AudioCaptureStartOptions,
  VoiceAudioCapturePort,
} from '@kqstone/perio-voice';
import type { DesktopVoiceAsrEvent, PerioDesktopApi } from '../src/api/desktop';
import { ElectronDesktopAsrRuntime } from '../src/voice/electronAsrRuntime';
import { WorkbenchLockAdapter } from '../src/voice/workbenchLockAdapter';

function makeFakeCapture(permission: AudioCapturePermissionState = 'granted'): VoiceAudioCapturePort & {
  started: boolean;
  gated: boolean;
  lastStartOpts: AudioCaptureStartOptions | null;
  emitFrame: (rms: number) => void;
} {
  const frameCbs = new Set<(f: AudioCaptureFrame) => void>();
  const errCbs = new Set<(e: AudioCaptureError) => void>();
  const fake = {
    started: false,
    gated: false,
    lastStartOpts: null as AudioCaptureStartOptions | null,
    isSupported: () => ({ supported: true }),
    getPermissionState: async () => permission,
    start: async (opts: AudioCaptureStartOptions) => {
      fake.started = true;
      fake.lastStartOpts = opts;
    },
    stop: async () => {
      fake.started = false;
    },
    setGated: (g: boolean) => {
      fake.gated = g;
    },
    onFrame: (cb: (f: AudioCaptureFrame) => void) => {
      frameCbs.add(cb);
      return () => frameCbs.delete(cb);
    },
    onError: (cb: (e: AudioCaptureError) => void) => {
      errCbs.add(cb);
      return () => errCbs.delete(cb);
    },
    emitFrame: (rms: number) => {
      for (const cb of frameCbs) {
        cb({ pcm16: new ArrayBuffer(3200), rms, level: rms, elapsedMs: 100 });
      }
    },
  };
  return fake;
}

describe('ElectronDesktopAsrRuntime', () => {
  it('enforces echo gate, 30s idle auto-pause, and keeps wake watch only when offline model ready', async () => {
    let now = 1000;
    const listenerHolder: { fn: ((ev: DesktopVoiceAsrEvent) => void) | null } = { fn: null };
    const sentPcm: ArrayBuffer[] = [];
    const wakeReady = { value: true };

    const api = {
      voiceStatus: vi.fn(async () => ({
        supported: true,
        listening: false,
        mode: 'cloud' as const,
        voicePhase: 'dictation' as const,
        cloudReady: true,
        cloudKeySet: true,
        channelMode: 'direct' as const,
        serverSyncBound: false,
        serverRelayAvailable: false,
        serverRelayReason: '',
        modelReady: wakeReady.value,
        downloading: false,
        downloadProgress: 100,
        downloadMessage: '',
        modelDir: '/tmp/m',
        runtimeAvailable: wakeReady.value,
        runtimeReason: '',
        wakeWatchAvailable: wakeReady.value,
      })),
      voiceAsrStart: vi.fn(async () => ({ started: true, mode: 'cloud' as const })),
      voiceAsrPause: vi.fn(async () => ({
        paused: true,
        cloudDisconnected: true,
        wakeWatchAvailable: wakeReady.value,
      })),
      voiceAsrStop: vi.fn(async () => ({ text: 'done' })),
      voiceAsrSetEchoGated: vi.fn(async () => ({ ok: true })),
      voiceAsrSendPcm: (pcm: ArrayBuffer) => sentPcm.push(pcm),
      onVoiceAsrEvent: (cb: (ev: DesktopVoiceAsrEvent) => void) => {
        listenerHolder.fn = cb;
        return () => {
          listenerHolder.fn = null;
        };
      },
    } as unknown as PerioDesktopApi;

    const capture = makeFakeCapture();
    const runtime = new ElectronDesktopAsrRuntime({
      api,
      capture,
      now: () => now,
      idlePollIntervalMs: 0,
      autoPauseTimeoutMs: 30_000,
    });

    const autoPaused: Array<{ idleMs: number; wakeWatchAvailable: boolean }> = [];
    const modeChanges: string[] = [];
    runtime.onAutoPaused((ev) => autoPaused.push(ev));
    runtime.onModeChange((ev) => modeChanges.push(ev.mode));

    await runtime.resumeDictation();
    expect(capture.started).toBe(true);

    capture.emitFrame(0.05);
    expect(sentPcm.length).toBe(1);

    // Echo gate drops PCM frames completely.
    runtime.setEchoGated(true);
    capture.emitFrame(0.1);
    expect(sentPcm.length).toBe(1);
    expect(api.voiceAsrSetEchoGated).toHaveBeenCalledWith(true);

    runtime.setEchoGated(false);
    listenerHolder.fn?.({ type: 'modeChange', mode: 'local', message: 'fallback' });
    expect(modeChanges).toEqual(['local']);

    // Advance 30s without speech/text -> triggers auto-pause and disconnects cloud.
    now += 31_000;
    runtime.checkIdle(now);
    await new Promise((r) => setTimeout(r, 10));
    expect(autoPaused.length).toBe(1);
    expect(autoPaused[0].wakeWatchAvailable).toBe(true);
    // Wake watch available -> capture stays open locally.
    expect(capture.started).toBe(true);

    // Without offline model -> pause closes capture completely.
    wakeReady.value = false;
    await runtime.pauseDictation();
    expect(capture.started).toBe(false);
    runtime.dispose();
  });

  it('treats prompt permission as usable on Electron, supports raw mic mode, and starts wake capture on pause', async () => {
    const sentPcm: ArrayBuffer[] = [];
    const api = {
      voiceStatus: vi.fn(async () => ({
        supported: true,
        listening: false,
        mode: 'local' as const,
        voicePhase: 'wake' as const,
        cloudReady: false,
        cloudKeySet: false,
        channelMode: 'direct' as const,
        serverSyncBound: false,
        serverRelayAvailable: false,
        serverRelayReason: '',
        modelReady: true,
        downloading: false,
        downloadProgress: 100,
        downloadMessage: '',
        modelDir: '/tmp/m',
        runtimeAvailable: true,
        runtimeReason: '',
        wakeWatchAvailable: true,
      })),
      voiceAsrStart: vi.fn(async () => ({ started: true, wakeWatchAvailable: true, mode: 'local' as const })),
      voiceAsrPause: vi.fn(async () => ({
        paused: true,
        cloudDisconnected: true,
        wakeWatchAvailable: true,
      })),
      voiceAsrStop: vi.fn(async () => ({ text: '' })),
      voiceAsrSetEchoGated: vi.fn(async () => ({ ok: true })),
      voiceAsrSendPcm: (pcm: ArrayBuffer) => sentPcm.push(pcm),
      onVoiceAsrEvent: () => () => {},
    } as unknown as PerioDesktopApi;

    const capturePrompt = makeFakeCapture('prompt');
    const runtime = new ElectronDesktopAsrRuntime({
      api,
      capture: capturePrompt,
      getRawMicMode: () => true,
      idlePollIntervalMs: 0,
    });

    const st = await runtime.getStatus();
    expect(st.hasMicPermission).toBe(true);
    expect(st.wakeWatchAvailable).toBe(true);

    // Standby wake watch starts capture with raw mic constraints (AEC/NS/AGC disabled) and forwards PCM.
    const wakeRes = await runtime.startWakeWatch();
    expect(wakeRes).toEqual({ started: true, wakeWatchAvailable: true });
    expect(capturePrompt.started).toBe(true);
    expect(capturePrompt.lastStartOpts).toMatchObject({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
    capturePrompt.emitFrame(0.06);
    expect(sentPcm.length).toBe(1);
    expect(runtime.getDiagnostics()).toMatchObject({
      listening: true,
      echoGated: false,
      mode: 'local',
      voicePhase: 'wake',
    });

    // If capture was stopped before pauseDictation, pause restarts wake capture when wakeWatchAvailable=true.
    await runtime.stop();
    expect(capturePrompt.started).toBe(false);
    await runtime.pauseDictation();
    expect(capturePrompt.started).toBe(true);

    // Denied permission is still reported as false.
    const captureDenied = makeFakeCapture('denied');
    const runtimeDenied = new ElectronDesktopAsrRuntime({ api, capture: captureDenied, idlePollIntervalMs: 0 });
    expect((await runtimeDenied.getStatus()).hasMicPermission).toBe(false);

    runtime.dispose();
    runtimeDenied.dispose();
  });
});

describe('WorkbenchLockAdapter', () => {
  it('fires onLockLost immediately when editable flips to readonly with lost=true', () => {
    const lock = new WorkbenchLockAdapter();
    const lostEvents: string[] = [];
    lock.onLockLost((st) => lostEvents.push(st.mode));

    lock.syncLock({ canEdit: true });
    lock.syncLock({
      canEdit: false,
      mode: 'readonly_lock_lost',
      reasonText: 'taken over',
      lost: true,
    });
    expect(lostEvents).toEqual(['readonly_lock_lost']);
    expect(lock.getState().canEdit).toBe(false);

    // Duplicate readonly update does not re-fire.
    lock.syncLock({ canEdit: false, mode: 'readonly_lock_lost', lost: true });
    expect(lostEvents).toEqual(['readonly_lock_lost']);
  });
});
