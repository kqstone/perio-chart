/**
 * Browser WebSocket relay transport implementing `VoiceAsrTransportPort` (D3A).
 *
 * Zero API keys ever enter the browser:
 * 1. Requests a 30s one-shot ticket from `POST /api/v1/voice/asr-ticket` using the
 *    existing workbench Bearer token.
 * 2. Connects `wss://<origin>/api/v1/voice/asr?ticket=<ticket>`.
 * 3. Sends DashScope `run-task` / binary 16kHz Int16 PCM / `finish-task` frames and
 *    parses server events via shared `@kqstone/perio-voice` codec.
 */
import {
  DASHSCOPE_MAX_QUEUED_BYTES,
  buildDashScopeFinishTaskFrame,
  buildDashScopeRunTaskFrame,
  parseDashScopeServerFrame,
  type VoiceAsrTransportEvent,
  type VoiceAsrTransportPort,
} from '@kqstone/perio-voice';
import { getToken } from '../api/http';

export interface WebSocketLike {
  readyState: number;
  bufferedAmount?: number;
  binaryType: string;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
}

export interface WebRelayAsrTransportOptions {
  fetchImpl?: typeof fetch;
  createWebSocket?: (url: string) => WebSocketLike;
  getAuthToken?: () => string | null;
  getLocation?: () => { protocol: string; host: string };
}

function makeTaskId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `wt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export class WebRelayAsrTransport implements VoiceAsrTransportPort {
  private readonly fetchImpl: typeof fetch;
  private readonly createWebSocket: (url: string) => WebSocketLike;
  private readonly getAuthToken: () => string | null;
  private readonly getLocation: () => { protocol: string; host: string };

  private ws: WebSocketLike | null = null;
  private taskId: string | null = null;
  private started = false;
  private seq = 1;
  private pendingPcm: ArrayBuffer[] = [];
  private pendingBytes = 0;
  private finishResolve: (() => void) | null = null;
  private readonly listeners = new Set<(ev: VoiceAsrTransportEvent) => void>();

  constructor(options?: WebRelayAsrTransportOptions) {
    this.fetchImpl = options?.fetchImpl ?? ((input, init) => fetch(input, init));
    this.createWebSocket =
      options?.createWebSocket ??
      ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
    this.getAuthToken = options?.getAuthToken ?? getToken;
    this.getLocation =
      options?.getLocation ?? (() => ({ protocol: window.location.protocol, host: window.location.host }));
  }

  private emit(ev: VoiceAsrTransportEvent): void {
    for (const cb of this.listeners) cb(ev);
  }

  async connect(opts: { vocabularyId: string; sampleRate: 16000 }): Promise<void> {
    this.close();
    const token = this.getAuthToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    const ticketRes = await this.fetchImpl('/api/v1/voice/asr-ticket', {
      method: 'POST',
      headers,
      body: '{}',
    });
    if (!ticketRes.ok) {
      let msg = `申请语音票据失败（HTTP ${ticketRes.status}）`;
      try {
        const body = (await ticketRes.json()) as { detail?: string | { message?: string } };
        if (typeof body?.detail === 'string') msg = body.detail;
        else if (body?.detail && typeof body.detail.message === 'string') msg = body.detail.message;
      } catch {
        // Ignore non-JSON error body
      }
      throw new Error(msg);
    }

    const ticketData = (await ticketRes.json()) as { ticket?: string; ws_path?: string };
    if (!ticketData.ticket) {
      throw new Error('服务器未返回有效的语音票据');
    }

    const loc = this.getLocation();
    const wsProto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsPath =
      typeof ticketData.ws_path === 'string' && ticketData.ws_path.startsWith('/')
        ? ticketData.ws_path
        : '/api/v1/voice/asr';
    const wsUrl = `${wsProto}//${loc.host}${wsPath}?ticket=${encodeURIComponent(ticketData.ticket)}`;

    const ws = this.createWebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.taskId = makeTaskId();
    this.started = false;
    this.seq = 1;
    this.pendingPcm = [];
    this.pendingBytes = 0;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const doneOk = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const doneErr = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      ws.onopen = () => {
        if (this.ws !== ws || !this.taskId) return;
        ws.send(JSON.stringify(buildDashScopeRunTaskFrame(this.taskId, opts.vocabularyId)));
        doneOk();
      };

      ws.onmessage = (msgEv) => {
        if (this.ws !== ws || typeof msgEv.data !== 'string') return;
        const parsed = parseDashScopeServerFrame(msgEv.data);
        switch (parsed.type) {
          case 'started':
            this.started = true;
            for (const buf of this.pendingPcm) {
              ws.send(buf);
            }
            this.pendingPcm = [];
            this.pendingBytes = 0;
            this.emit({ type: 'started' });
            break;
          case 'partial':
            this.emit({ type: 'partial', text: parsed.text, seq: this.seq });
            break;
          case 'segment':
            this.emit({ type: 'segment', text: parsed.text, seq: this.seq });
            this.seq += 1;
            break;
          case 'finished':
            if (this.finishResolve) {
              const fn = this.finishResolve;
              this.finishResolve = null;
              fn();
            }
            this.emit({ type: 'finished' });
            break;
          case 'error':
            this.emit({ type: 'error', code: parsed.code, message: parsed.message });
            break;
          default:
            break;
        }
      };

      ws.onerror = () => {
        const err = new Error('语音中继连接失败，请检查网络或 WSS 代理配置');
        if (!settled) doneErr(err);
        else this.emit({ type: 'error', code: 'WS_ERROR', message: err.message });
      };

      ws.onclose = (closeEv) => {
        if (this.finishResolve) {
          const fn = this.finishResolve;
          this.finishResolve = null;
          fn();
        }
        if (this.ws === ws) {
          this.ws = null;
          this.started = false;
        }
        if (!settled) {
          doneErr(new Error(closeEv?.reason || '语音中继连接已关闭'));
        } else if (closeEv?.code && closeEv.code !== 1000) {
          this.emit({
            type: 'error',
            code: `WS_${closeEv.code}`,
            message: closeEv.reason || `语音连接已断开（${closeEv.code}）`,
          });
        }
      };
    });
  }

  sendPcm(pcm16: ArrayBuffer): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    if (!this.started) {
      if (this.pendingBytes + pcm16.byteLength > DASHSCOPE_MAX_QUEUED_BYTES) {
        return false;
      }
      this.pendingPcm.push(pcm16);
      this.pendingBytes += pcm16.byteLength;
      return true;
    }
    if ((this.ws.bufferedAmount ?? 0) > DASHSCOPE_MAX_QUEUED_BYTES) {
      return false;
    }
    this.ws.send(pcm16);
    return true;
  }

  async finish(): Promise<void> {
    if (!this.ws || this.ws.readyState !== 1 || !this.taskId || !this.started) return;
    const ws = this.ws;
    const taskId = this.taskId;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (this.finishResolve) this.finishResolve = null;
        resolve();
      }, 1000);
      this.finishResolve = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.send(JSON.stringify(buildDashScopeFinishTaskFrame(taskId)));
    });
  }

  close(): void {
    if (this.finishResolve) {
      const fn = this.finishResolve;
      this.finishResolve = null;
      fn();
    }
    this.started = false;
    this.taskId = null;
    this.pendingPcm = [];
    this.pendingBytes = 0;
    if (this.ws) {
      const target = this.ws;
      this.ws = null;
      target.onopen = null;
      target.onmessage = null;
      target.onerror = null;
      target.onclose = null;
      try {
        target.close(1000, 'closed');
      } catch {
        // ignore
      }
    }
  }

  onEvent(cb: (ev: VoiceAsrTransportEvent) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
}
