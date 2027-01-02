import { describe, expect, it, vi } from 'vitest';
import {
  DASHSCOPE_VOCABULARY_ID,
  VoiceSessionController,
  VoiceAuditStore,
  type VoiceAsrRuntimePort,
  type VoiceTtsPort,
} from '@kqstone/perio-voice';
import { createDefaultChartData } from '@kqstone/perio-chart';
import { WebRelayAsrTransport, type WebSocketLike } from '../src/voice/webRelayAsrTransport';
import { WorkbenchLockAdapter } from '../src/voice/workbenchLockAdapter';

class FakeWebSocket implements WebSocketLike {
  readyState = 1;
  binaryType = 'arraybuffer';
  bufferedAmount = 0;
  sent: Array<string | ArrayBuffer> = [];
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  closedWith: { code?: number; reason?: string } | null = null;

  constructor(public readonly url: string) {
    queueMicrotask(() => {
      this.onopen?.(new Event('open'));
    });
  }

  send(data: string | ArrayBuffer) {
    this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.readyState = 3;
    this.closedWith = { code, reason };
  }

  serverSend(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) } as MessageEvent);
  }
}

describe('WebRelayAsrTransport', () => {
  it('requests one-shot ticket, derives wss URL, sends run-task/PCM/finish-task, zero API key', async () => {
    const sockets: FakeWebSocket[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('/api/v1/voice/asr-ticket');
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer jwt-user-1');
      expect(init?.body).toBe('{}'); // D3A: never submits client API key
      return new Response(
        JSON.stringify({
          ticket: 'once-ticket-xyz',
          ws_path: '/api/v1/voice/asr',
          expires_in: 30,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const transport = new WebRelayAsrTransport({
      fetchImpl: fetchMock as unknown as typeof fetch,
      getAuthToken: () => 'jwt-user-1',
      getLocation: () => ({ protocol: 'https:', host: 'periochart.example:18443' }),
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const events: unknown[] = [];
    transport.onEvent((ev) => events.push(ev));

    await transport.connect({ vocabularyId: DASHSCOPE_VOCABULARY_ID, sampleRate: 16000 });
    expect(sockets[0].url).toBe(
      'wss://periochart.example:18443/api/v1/voice/asr?ticket=once-ticket-xyz',
    );
    const runTask = JSON.parse(String(sockets[0].sent[0]));
    expect(runTask.header.action).toBe('run-task');
    expect(runTask.payload.parameters.vocabulary_id).toBe(DASHSCOPE_VOCABULARY_ID);

    // PCM sent before task-started is buffered and flushed on task-started.
    const pcm = new ArrayBuffer(3200);
    expect(transport.sendPcm(pcm)).toBe(true);
    expect(sockets[0].sent.length).toBe(1);

    sockets[0].serverSend({ header: { event: 'task-started' } });
    expect(sockets[0].sent.length).toBe(2);
    expect(sockets[0].sent[1]).toBe(pcm);

    sockets[0].serverSend({
      header: { event: 'result-generated' },
      payload: { output: { sentence: { text: '左上三 434', sentence_end: true } } },
    });
    expect(events).toContainEqual({ type: 'segment', text: '左上三 434', seq: 1 });

    const finishPromise = transport.finish();
    sockets[0].serverSend({ header: { event: 'task-finished' } });
    await finishPromise;
    expect(JSON.parse(String(sockets[0].sent[2])).header.action).toBe('finish-task');

    transport.close();
    expect(sockets[0].closedWith?.code).toBe(1000);
  });
});

describe('Patient edit lock loss stops active voice dictation', () => {
  it('calls pauseDictation immediately when Web patient lock is lost', async () => {
    const pauseSpy = vi.fn(async () => ({
      paused: true,
      cloudDisconnected: true,
      wakeWatchAvailable: false,
    }));
    const asr: VoiceAsrRuntimePort = {
      getStatus: async () => ({
        supported: true,
        listening: false,
        mode: 'cloud',
        voicePhase: 'dictation',
        cloudReady: true,
        modelReady: false,
        hasMicPermission: true,
        wakeWatchAvailable: false,
      }),
      startDictation: async () => ({ started: true }),
      startWakeWatch: async () => ({ started: false, wakeWatchAvailable: false }),
      resumeDictation: async () => ({ started: true }),
      pauseDictation: pauseSpy,
      stop: async () => ({ text: '' }),
      onPartial: () => () => {},
      onSegment: () => () => {},
      onFinal: () => () => {},
      onVolume: () => () => {},
      onModeChange: () => () => {},
      onWakeDetected: () => () => {},
      onAutoPaused: () => () => {},
      onError: () => () => {},
      onStateChange: () => () => {},
    };
    const tts: VoiceTtsPort = {
      getStatus: async () => ({
        supported: false,
        initialized: true,
        available: false,
        zhSupported: false,
        speaking: false,
        reason: 'mock',
      }),
      speak: async () => ({ spoken: false, utteranceId: 'u', reason: 'mock' }),
      stop: async () => ({ stopped: true }),
      onSpeakStart: () => () => {},
      onSpeakEnd: () => () => {},
    };
    const lock = new WorkbenchLockAdapter();
    const ctrl = new VoiceSessionController({
      asr,
      tts,
      editLock: lock,
      auditStore: new VoiceAuditStore(),
      initialChart: createDefaultChartData(),
      enableTimers: false,
      llmFallbackAvailable: false,
      onChartCommit: () => {},
    });

    // WorkbenchLockAdapter is fail-closed until the workbench pushes real state.
    lock.syncLock({ canEdit: true });
    await ctrl.refreshAsrStatus();
    await ctrl.enterDictation();
    expect(ctrl.getSnapshot().convState).toBe('active');

    lock.syncLock({
      canEdit: false,
      mode: 'readonly_lock_lost',
      reasonText: '编辑锁已被其他设备接管',
      lost: true,
    });
    // VoiceSessionController invokes pauseDictation in both subscribe and onLockLost
    // handlers (belt-and-suspenders disconnect on lock loss).
    expect(pauseSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(ctrl.getSnapshot().editLockState.canEdit).toBe(false);
    ctrl.dispose();
  });
});
