import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DASHSCOPE_ASR_MODEL,
  DASHSCOPE_ASR_WS_URL,
  DASHSCOPE_SAMPLE_RATE,
  DASHSCOPE_VOCABULARY_ID,
  buildDashScopeFinishTaskFrame,
  buildDashScopeRunTaskFrame,
  parseDashScopeServerFrame,
} from '../src/web/dashscopeProtocol';
import {
  VOICE_AUDIO_WORKLET_SOURCE,
  WebAudioCaptureAdapter,
  computePcmRmsAndLevel,
  downsampleFloat32ToInt16Pcm,
} from '../src/web/webAudioCapture';
import {
  WebSpeechTtsAdapter,
  computeTtsWatchdogMs,
  pickBestChineseVoice,
  type SpeechSynthesisLike,
  type SpeechUtteranceLike,
} from '../src/web/webSpeechTts';
import { CompositeBrowserAsrRuntime } from '../src/web/compositeBrowserAsrRuntime';
import type {
  AudioCaptureError,
  AudioCaptureFrame,
  VoiceAudioCapturePort,
} from '../src/ports/audioCapture';
import type {
  VoiceAsrRuntimePort,
  VoiceAsrTransportEvent,
  VoiceAsrTransportPort,
} from '../src/ports/asrRuntime';

afterEach(() => {
  vi.useRealTimers();
});

describe('dashscopeProtocol', () => {
  it('matches Bailian Paraformer v2 constants and builds run/finish frames', () => {
    expect(DASHSCOPE_ASR_WS_URL).toBe('wss://dashscope.aliyuncs.com/api-ws/v1/inference/');
    expect(DASHSCOPE_ASR_MODEL).toBe('paraformer-realtime-v2');
    expect(DASHSCOPE_VOCABULARY_ID).toBe('vocab-perio4-dd2cacae4dac4e349ae27dd75fca0643');
    expect(DASHSCOPE_SAMPLE_RATE).toBe(16000);

    const run = buildDashScopeRunTaskFrame('task-123');
    expect(run.header).toEqual({
      action: 'run-task',
      task_id: 'task-123',
      streaming: 'duplex',
    });
    expect(run.payload.model).toBe('paraformer-realtime-v2');
    expect(run.payload.parameters.sample_rate).toBe(16000);
    expect(run.payload.parameters.format).toBe('pcm');
    expect(run.payload.parameters.vocabulary_id).toBe(DASHSCOPE_VOCABULARY_ID);

    const finish = buildDashScopeFinishTaskFrame('task-123');
    expect(finish.header.action).toBe('finish-task');
    expect(finish.header.task_id).toBe('task-123');
  });

  it('parses server events including quota and generic task-failed errors', () => {
    expect(parseDashScopeServerFrame(JSON.stringify({ header: { event: 'task-started' } }))).toEqual({
      type: 'started',
    });
    expect(
      parseDashScopeServerFrame(
        JSON.stringify({
          header: { event: 'result-generated' },
          payload: { output: { sentence: { text: ' 三四五 ', sentence_end: false } } },
        }),
      ),
    ).toEqual({ type: 'partial', text: '三四五' });
    expect(
      parseDashScopeServerFrame(
        JSON.stringify({
          header: { event: 'result-generated' },
          payload: { output: { sentence: { text: '三四五', sentence_end: true } } },
        }),
      ),
    ).toEqual({ type: 'segment', text: '三四五' });
    expect(parseDashScopeServerFrame(JSON.stringify({ header: { event: 'task-finished' } }))).toEqual({
      type: 'finished',
    });
    expect(
      parseDashScopeServerFrame(
        JSON.stringify({
          header: {
            event: 'task-failed',
            error_code: 'AllocationQuota.FreeTierOnly',
            error_message: 'quota exceeded',
          },
        }),
      ),
    ).toMatchObject({ type: 'error', code: 'AllocationQuota.FreeTierOnly' });
    expect(parseDashScopeServerFrame('not-json')).toEqual({ type: 'ignored' });
  });
});

describe('webAudioCapture pure helpers', () => {
  it('resamples 48kHz and 44.1kHz Float32 audio to 16kHz Int16 PCM', () => {
    const src48 = new Float32Array(4800);
    for (let i = 0; i < src48.length; i += 1) {
      src48[i] = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
    }
    const pcm48 = downsampleFloat32ToInt16Pcm(src48, 48000, 16000);
    expect(pcm48.length).toBe(1600);
    expect(Math.max(...Array.from(pcm48).map(Math.abs))).toBeGreaterThan(10000);

    const src44 = new Float32Array(4410);
    src44.fill(0.25);
    const pcm44 = downsampleFloat32ToInt16Pcm(src44, 44100, 16000);
    expect(pcm44.length).toBe(1600);
    expect(pcm44[800]).toBeGreaterThan(7000);
    expect(pcm44[800]).toBeLessThan(9000);

    const { rms, level } = computePcmRmsAndLevel(pcm44);
    expect(rms).toBeCloseTo(0.25, 2);
    expect(level).toBeGreaterThan(0.8);
    expect(level).toBeLessThanOrEqual(1);
  });

  it('keeps static AudioWorklet source free of eval and new Function', () => {
    expect(VOICE_AUDIO_WORKLET_SOURCE).not.toMatch(/\beval\s*\(|new\s+Function\s*\(/);
    expect(VOICE_AUDIO_WORKLET_SOURCE).toContain('registerProcessor');
  });

  it('reports unsupported in non-browser Node environment and exposes safe default diagnostics', async () => {
    const adapter = new WebAudioCaptureAdapter();
    expect(adapter.isSupported().supported).toBe(false);
    expect(await adapter.getPermissionState()).toBe('unsupported');
    expect(adapter.getDiagnostics()).toMatchObject({
      workletStatus: 'idle',
      audioContextState: 'none',
      frameCount: 0,
      gatedFrameCount: 0,
      lastRms: 0,
      peakRms: 0,
      gated: false,
    });
  });
});

describe('WebSpeechTtsAdapter', () => {
  it('prefers local zh-CN voice over online or non-CN voices', () => {
    expect(
      pickBestChineseVoice([
        { name: 'EN', lang: 'en-US', localService: true },
        { name: 'TW Cloud', lang: 'zh-TW', localService: false },
        { name: 'CN Cloud', lang: 'zh-CN', localService: false },
        { name: 'CN Local', lang: 'zh-CN', localService: true },
      ])?.name,
    ).toBe('CN Local');
    expect(pickBestChineseVoice([{ name: 'EN', lang: 'en-US', localService: true }])).toBeNull();
  });

  it('clamps TTS watchdog duration to 4s..12s', () => {
    expect(computeTtsWatchdogMs('好')).toBe(4_000);
    expect(computeTtsWatchdogMs('一二三四五六七八九十')).toBe(6_000);
    expect(computeTtsWatchdogMs('字'.repeat(40))).toBe(12_000);
  });

  it('fires speakStart/speakEnd, triggers watchdog when onend drops, and degrades on not-allowed', async () => {
    vi.useFakeTimers();
    let lastUtt: SpeechUtteranceLike | null = null;
    const cancel = vi.fn();
    const synth: SpeechSynthesisLike = {
      getVoices: () => [{ name: 'Microsoft Huihui', lang: 'zh-CN', localService: true }],
      speak: (utt) => {
        lastUtt = utt;
      },
      cancel,
    };
    const createUtt = (text: string): SpeechUtteranceLike => ({
      text,
      lang: 'zh-CN',
      rate: 1,
      volume: 1,
      voice: null,
      onstart: null,
      onend: null,
      onerror: null,
    });

    const adapter = new WebSpeechTtsAdapter({ synthesis: synth, createUtterance: createUtt });
    const events: string[] = [];
    adapter.onSpeakStart((ev) => events.push(`start:${ev.utteranceId}`));
    adapter.onSpeakEnd((ev) => events.push(`end:${ev.utteranceId}:${ev.error ? 'err' : 'ok'}`));

    const st = await adapter.getStatus();
    expect(st.available).toBe(true);
    expect(st.zhSupported).toBe(true);

    // Watchdog recovery when onend never fires (1 cancel on flush + 1 cancel on watchdog)
    const res1 = await adapter.speak({ text: '测试', utteranceId: 'u1', tailGuardMs: 250 });
    expect(res1.spoken).toBe(true);
    lastUtt!.onstart?.();
    vi.advanceTimersByTime(4_000);
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(events).toEqual(['start:u1', 'end:u1:err']);

    // not-allowed error surfaces clear reason
    let endReason = '';
    adapter.onSpeakEnd((ev) => {
      endReason = ev.reason ?? '';
    });
    await adapter.speak({ text: '测试二', utteranceId: 'u2' });
    lastUtt!.onerror?.({ error: 'not-allowed' });
    expect(endReason).toContain('阻止自动播报');
  });
});

describe('CompositeBrowserAsrRuntime', () => {
  function makeMockHarness() {
    let frameCb: ((f: AudioCaptureFrame) => void) | null = null;
    let errCb: ((e: AudioCaptureError) => void) | null = null;
    let trCb: ((e: VoiceAsrTransportEvent) => void) | null = null;
    const capture: VoiceAudioCapturePort = {
      isSupported: () => ({ supported: true }),
      getPermissionState: async () => 'granted',
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      setGated: vi.fn(),
      onFrame: (cb) => {
        frameCb = cb;
        return () => {
          frameCb = null;
        };
      },
      onError: (cb) => {
        errCb = cb;
        return () => {
          errCb = null;
        };
      },
    };
    const transport: VoiceAsrTransportPort = {
      connect: vi.fn(async () => {}),
      sendPcm: vi.fn(() => true),
      finish: vi.fn(async () => {}),
      close: vi.fn(),
      onEvent: (cb) => {
        trCb = cb;
        return () => {
          trCb = null;
        };
      },
    };
    let t = 0;
    const runtime = new CompositeBrowserAsrRuntime({
      capture,
      transport,
      now: () => t,
      idlePollIntervalMs: 0,
    });
    return {
      runtime,
      capture,
      transport,
      advance: (ms: number) => {
        t += ms;
      },
      emitFrame: (rms: number, level = 0.5) => {
        frameCb?.({ pcm16: new ArrayBuffer(3200), rms, level, elapsedMs: t });
      },
      emitTransport: (ev: VoiceAsrTransportEvent) => trCb?.(ev),
      emitCapError: (e: AudioCaptureError) => errCb?.(e),
    };
  }

  it('forwards PCM when ungated, suppresses PCM/RMS when echo-gated, and disconnects on auto-pause', async () => {
    const h = makeMockHarness();
    const volumes: number[] = [];
    const autoPaused: number[] = [];
    h.runtime.onVolume((ev) => volumes.push(ev.rms));
    h.runtime.onAutoPaused((ev) => autoPaused.push(ev.idleMs));

    const port: VoiceAsrRuntimePort = h.runtime;
    await port.startDictation({ continuous: true });
    expect(h.transport.connect).toHaveBeenCalledTimes(1);
    expect(h.capture.start).toHaveBeenCalledTimes(1);

    h.emitFrame(0.05, 0.7);
    expect(h.transport.sendPcm).toHaveBeenCalledTimes(1);
    expect(volumes[0]).toBe(0.05);

    // Echo gate suppresses upload and zeroes RMS
    h.runtime.setEchoGated(true);
    expect(h.capture.setGated).toHaveBeenCalledWith(true);
    h.emitFrame(0.2, 0.9);
    expect(h.transport.sendPcm).toHaveBeenCalledTimes(1);
    expect(volumes[1]).toBe(0);

    // 30s idle triggers auto-pause and physically closes transport + stops capture
    h.runtime.setEchoGated(false);
    h.advance(30_000);
    h.runtime.checkIdle();
    await vi.waitFor(() => {
      expect(autoPaused).toEqual([30_000]);
    });
    expect(h.transport.close).toHaveBeenCalledTimes(1);
    expect(h.capture.stop).toHaveBeenCalledTimes(1);
    h.runtime.dispose();
  });
});
