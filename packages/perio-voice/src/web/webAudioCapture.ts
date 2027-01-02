/**
 * Pure Web Standard AudioWorklet capture adapter (shared by Web and Electron renderer).
 *
 * Key design choices:
 * - Never constrains `getUserMedia` `sampleRate` (avoids OverconstrainedError on 48kHz USB mics).
 * - Resamples Float32 input to 16kHz mono Int16 LE inside AudioWorklet (box-filter + linear interp).
 * - Loaded from a static string template via Blob URL (strictly zero `eval` / `new Function`).
 * - Transfers PCM ArrayBuffers zero-copy via `postMessage(msg, [buffer])`.
 * - Enforces half-duplex anti-echo gating inside the Worklet processor itself.
 */
import type {
  AudioCaptureDiagnostics,
  AudioCaptureError,
  AudioCaptureFrame,
  AudioCapturePermissionState,
  AudioCaptureStartOptions,
  AudioWorkletLoadStatus,
  VoiceAudioCapturePort,
} from '../ports/audioCapture';

/** Compute normalized RMS (0..1) and meter level (-50..-10 dBFS -> 0..1), matching SherpaAsrPlugin.java. */
export function computePcmRmsAndLevel(samples: Int16Array | Float32Array): {
  rms: number;
  level: number;
} {
  if (samples.length === 0) return { rms: 0, level: 0 };
  const isInt16 = samples instanceof Int16Array;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = isInt16 ? samples[i] / 32768 : Math.max(-1, Math.min(1, samples[i]));
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  const db = rms > 1e-6 ? 20 * Math.log10(rms) : -100;
  const level = Math.max(0, Math.min(1, (db + 50) / 40));
  return { rms, level };
}

/** Downsample mono Float32 samples to targetSampleRate Int16 LE PCM with box smoothing + linear interpolation. */
export function downsampleFloat32ToInt16Pcm(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate: number = 16000,
): Int16Array {
  if (input.length === 0 || inputSampleRate <= 0 || targetSampleRate <= 0) {
    return new Int16Array(0);
  }
  if (inputSampleRate === targetSampleRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, input[i]));
      out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
    return out;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(outLength);

  if (ratio > 1) {
    // Downsampling: average window around target position (simple anti-aliasing).
    for (let i = 0; i < outLength; i += 1) {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j += 1) {
        sum += input[j];
      }
      const clamped = Math.max(-1, Math.min(1, sum / (end - start)));
      out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
    return out;
  }

  // Upsampling fallback: linear interpolation.
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[Math.min(idx, input.length - 1)];
    const s1 = input[Math.min(idx + 1, input.length - 1)];
    const clamped = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}

/**
 * Static AudioWorkletProcessor source loaded via Blob URL (zero dynamic code evaluation).
 */
export const VOICE_AUDIO_WORKLET_PROCESSOR_NAME = 'perio-pcm-capture-processor';

export const VOICE_AUDIO_WORKLET_SOURCE = `
class PerioPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.targetRate = opts.targetSampleRate || 16000;
    this.frameSamples = opts.frameSamples || 1600;
    this.gated = false;
    this.gatedSamples = 0;
    this.buffer = new Float32Array(0);
    this.port.onmessage = (ev) => {
      if (ev && ev.data && ev.data.type === 'gate') {
        this.gated = Boolean(ev.data.gated);
        if (this.gated) {
          this.buffer = new Float32Array(0);
          this.gatedSamples = 0;
        }
      }
    };
  }

  process(inputs) {
    const channels = inputs && inputs[0];
    if (!channels || channels.length === 0 || !channels[0] || channels[0].length === 0) return true;
    const ch0 = channels[0];
    let input = ch0;
    if (channels.length > 1) {
      const len = ch0.length;
      const mixed = new Float32Array(len);
      const count = channels.length;
      for (let c = 0; c < count; c += 1) {
        const ch = channels[c];
        if (!ch) continue;
        for (let i = 0; i < len; i += 1) mixed[i] += ch[i] || 0;
      }
      for (let i = 0; i < len; i += 1) mixed[i] /= count;
      input = mixed;
    }

    const ratio = sampleRate / this.targetRate;
    const inNeeded = Math.max(1, Math.ceil(this.frameSamples * ratio));
    if (this.gated) {
      this.gatedSamples += input.length;
      if (this.gatedSamples >= inNeeded) {
        this.gatedSamples -= inNeeded;
        this.port.postMessage({ type: 'gatedFrame' });
      }
      return true;
    }
    this.gatedSamples = 0;

    const merged = new Float32Array(this.buffer.length + input.length);
    merged.set(this.buffer, 0);
    merged.set(input, this.buffer.length);

    let offset = 0;
    while (merged.length - offset >= inNeeded) {
      const pcm = new Int16Array(this.frameSamples);
      let sumSq = 0;
      for (let i = 0; i < this.frameSamples; i += 1) {
        const start = offset + Math.floor(i * ratio);
        const end = Math.min(merged.length, Math.max(start + 1, offset + Math.floor((i + 1) * ratio)));
        let sum = 0;
        for (let j = start; j < end; j += 1) sum += merged[j];
        const v = Math.max(-1, Math.min(1, sum / (end - start)));
        sumSq += v * v;
        pcm[i] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
      }
      const rms = Math.sqrt(sumSq / this.frameSamples);
      const db = rms > 1e-6 ? 20 * Math.log10(rms) : -100;
      const level = Math.max(0, Math.min(1, (db + 50) / 40));
      this.port.postMessage({ type: 'frame', pcm16: pcm.buffer, rms, level }, [pcm.buffer]);
      offset += inNeeded;
    }
    this.buffer = merged.slice(offset);
    return true;
  }
}
registerProcessor('${VOICE_AUDIO_WORKLET_PROCESSOR_NAME}', PerioPcmCaptureProcessor);
`.trim();

function mapGetUserMediaError(err: unknown): AudioCaptureError {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  const message = err instanceof Error ? err.message : String(err);
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return { code: name, message: '麦克风权限被拒绝，请在浏览器或系统隐私设置中允许麦克风访问' };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return { code: name, message: '未检测到可用麦克风设备' };
    case 'NotReadableError':
    case 'TrackStartError':
      return { code: name, message: '麦克风正被其他程序占用，请关闭占用后重试' };
    case 'SecurityError':
      return { code: name, message: '非 HTTPS 环境浏览器禁止麦克风，请配置 HTTPS 或改用桌面客户端' };
    default:
      return { code: name || 'CAPTURE_ERROR', message: message || '麦克风启动失败' };
  }
}

export class WebAudioCaptureAdapter implements VoiceAudioCapturePort {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private sinkNode: GainNode | null = null;
  private resumeGestureCleanup: (() => void) | null = null;
  private startedAt = 0;
  private gated = false;

  // Minimal privacy-safe diagnostics (zero audio content, zero secrets).
  private workletStatus: AudioWorkletLoadStatus = 'idle';
  private workletError = '';
  private inputSampleRate = 0;
  private targetSampleRate = 16000;
  private channelCount = 0;
  private trackMuted = false;
  private trackReadyState: 'none' | 'live' | 'ended' = 'none';
  private audioProcessing = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  private frameCount = 0;
  private gatedFrameCount = 0;
  private lastRms = 0;
  private peakRms = 0;
  private lastFrameAt = 0;

  private readonly frameListeners = new Set<(frame: AudioCaptureFrame) => void>();
  private readonly errorListeners = new Set<(err: AudioCaptureError) => void>();

  private clearResumeGestureListener(): void {
    if (this.resumeGestureCleanup) {
      this.resumeGestureCleanup();
      this.resumeGestureCleanup = null;
    }
  }

  private attachGestureResume(audioCtx: AudioContext): void {
    this.clearResumeGestureListener();
    if (typeof window === 'undefined') return;
    const onGesture = () => {
      if (this.audioCtx !== audioCtx) {
        this.clearResumeGestureListener();
        return;
      }
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => undefined);
      }
      if (audioCtx.state === 'running') {
        this.clearResumeGestureListener();
      }
    };
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
    this.resumeGestureCleanup = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };
  }

  isSupported(): { supported: boolean; reason?: string } {
    if (typeof window === 'undefined') {
      return { supported: false, reason: '当前环境不支持浏览器音频采集' };
    }
    if (!window.isSecureContext) {
      return {
        supported: false,
        reason: '非 HTTPS 环境浏览器禁止麦克风，请配置 HTTPS 或改用桌面客户端',
      };
    }
    if (!navigator?.mediaDevices?.getUserMedia) {
      return { supported: false, reason: '当前浏览器不支持麦克风采集（getUserMedia）' };
    }
    if (typeof AudioContext === 'undefined') {
      return { supported: false, reason: '当前浏览器不支持 AudioContext' };
    }
    return { supported: true };
  }

  async getPermissionState(): Promise<AudioCapturePermissionState> {
    if (!this.isSupported().supported) return 'unsupported';
    try {
      if (navigator.permissions?.query) {
        const res = await navigator.permissions.query({ name: 'microphone' as PermissionName });
        if (res.state === 'granted' || res.state === 'denied' || res.state === 'prompt') {
          return res.state;
        }
      }
    } catch {
      // Some browsers (e.g. Safari) throw on querying 'microphone'
    }
    return 'prompt';
  }

  async start(options: AudioCaptureStartOptions): Promise<void> {
    const sup = this.isSupported();
    if (!sup.supported) {
      throw new Error(sup.reason ?? '当前环境不支持麦克风采集');
    }
    await this.stop();

    const echoCancellation = options.echoCancellation ?? true;
    const noiseSuppression = options.noiseSuppression ?? true;
    const autoGainControl = options.autoGainControl ?? true;
    this.audioProcessing = { echoCancellation, noiseSuppression, autoGainControl };
    this.targetSampleRate = options.targetSampleRate;
    this.workletStatus = 'loading';
    this.workletError = '';
    this.frameCount = 0;
    this.gatedFrameCount = 0;
    this.lastRms = 0;
    this.peakRms = 0;
    this.lastFrameAt = 0;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation,
          noiseSuppression,
          autoGainControl,
        },
      });
    } catch (err) {
      const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
      if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          this.audioProcessing = {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          };
        } catch (fallbackErr) {
          const mapped = mapGetUserMediaError(fallbackErr);
          this.workletStatus = 'error';
          this.workletError = mapped.message;
          this.emitError(mapped);
          throw new Error(mapped.message, { cause: fallbackErr });
        }
      } else {
        const mapped = mapGetUserMediaError(err);
        this.workletStatus = 'error';
        this.workletError = mapped.message;
        this.emitError(mapped);
        throw new Error(mapped.message, { cause: err });
      }
    }

    const audioTrack = stream.getAudioTracks()[0] ?? null;
    if (audioTrack) {
      const settings = typeof audioTrack.getSettings === 'function' ? audioTrack.getSettings() : {};
      this.channelCount = typeof settings.channelCount === 'number' ? settings.channelCount : 1;
      this.trackMuted = Boolean(audioTrack.muted);
      this.trackReadyState = audioTrack.readyState === 'ended' ? 'ended' : 'live';
      audioTrack.onmute = () => {
        this.trackMuted = true;
      };
      audioTrack.onunmute = () => {
        this.trackMuted = false;
      };
      audioTrack.onended = () => {
        this.trackReadyState = 'ended';
      };
    } else {
      this.channelCount = 0;
      this.trackMuted = false;
      this.trackReadyState = 'none';
    }

    const audioCtx = new AudioContext();
    this.inputSampleRate = audioCtx.sampleRate || 0;
    let blobUrl: string | null = null;
    try {
      if (audioCtx.state === 'suspended') {
        await Promise.race([
          audioCtx.resume().catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, 1500)),
        ]);
        if (audioCtx.state === 'suspended') {
          this.attachGestureResume(audioCtx);
        }
      }
      if (!audioCtx.audioWorklet) {
        throw new Error('当前浏览器不支持 AudioWorklet，请升级至新版 Chrome/Edge/Safari');
      }
      const frameDurationMs = options.frameDurationMs ?? 100;
      const frameSamples = Math.round((options.targetSampleRate * frameDurationMs) / 1000);
      blobUrl = URL.createObjectURL(
        new Blob([VOICE_AUDIO_WORKLET_SOURCE], { type: 'application/javascript' }),
      );
      await audioCtx.audioWorklet.addModule(blobUrl);
      URL.revokeObjectURL(blobUrl);
      blobUrl = null;

      const sourceNode = audioCtx.createMediaStreamSource(stream);
      const workletNode = new AudioWorkletNode(audioCtx, VOICE_AUDIO_WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        processorOptions: {
          targetSampleRate: options.targetSampleRate,
          frameSamples,
        },
      });
      workletNode.onprocessorerror = () => {
        this.workletStatus = 'error';
        this.workletError = 'AudioWorklet 音频处理线程异常';
        this.emitError({ code: 'WORKLET_PROCESSOR_ERROR', message: this.workletError });
      };
      this.startedAt = Date.now();
      workletNode.port.onmessage = (ev: MessageEvent) => {
        const data = ev.data as { type?: string; pcm16?: ArrayBuffer; rms?: number; level?: number };
        if (data?.type === 'gatedFrame') {
          this.gatedFrameCount += 1;
          this.lastFrameAt = Date.now();
          return;
        }
        if (data?.type !== 'frame' || !data.pcm16) return;
        if (this.gated) {
          this.gatedFrameCount += 1;
          this.lastFrameAt = Date.now();
          return;
        }
        const rms = Number.isFinite(data.rms) ? Number(data.rms) : 0;
        const level = Number.isFinite(data.level) ? Number(data.level) : 0;
        this.frameCount += 1;
        this.lastRms = rms;
        if (rms > this.peakRms) this.peakRms = rms;
        this.lastFrameAt = Date.now();
        const frame: AudioCaptureFrame = {
          pcm16: data.pcm16,
          rms,
          level,
          elapsedMs: Math.max(0, this.lastFrameAt - this.startedAt),
        };
        for (const cb of this.frameListeners) cb(frame);
      };
      if (this.gated) {
        workletNode.port.postMessage({ type: 'gate', gated: true });
      }
      sourceNode.connect(workletNode);
      // Chromium only pulls the render graph toward destination: a worklet
      // with no path to destination never gets process() called (mic shows
      // active in Windows but no frames arrive). Route through a muted
      // gain so capture runs without audible monitoring/feedback.
      const sinkNode = audioCtx.createGain();
      sinkNode.gain.value = 0;
      workletNode.connect(sinkNode);
      sinkNode.connect(audioCtx.destination);
      this.stream = stream;
      this.audioCtx = audioCtx;
      this.sourceNode = sourceNode;
      this.workletNode = workletNode;
      this.sinkNode = sinkNode;
      this.workletStatus = 'ready';
      this.workletError = '';
    } catch (err) {
      this.clearResumeGestureListener();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      stream.getTracks().forEach((t) => t.stop());
      await audioCtx.close().catch(() => undefined);
      const mapped = mapGetUserMediaError(err);
      this.workletStatus = 'error';
      this.workletError = mapped.message;
      this.emitError(mapped);
      throw new Error(mapped.message, { cause: err });
    }
  }

  async stop(): Promise<void> {
    this.clearResumeGestureListener();
    if (this.sinkNode) {
      this.sinkNode.disconnect();
      this.sinkNode = null;
    }
    if (this.workletNode) {
      this.workletNode.onprocessorerror = null;
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => {
        t.onmute = null;
        t.onunmute = null;
        t.onended = null;
        t.stop();
      });
      this.stream = null;
    }
    this.trackReadyState = 'none';
    this.trackMuted = false;
    if (this.audioCtx) {
      await this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
    if (this.workletStatus === 'ready' || this.workletStatus === 'loading') {
      this.workletStatus = 'idle';
    }
  }

  setGated(gated: boolean): void {
    this.gated = gated;
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'gate', gated });
    }
  }

  getDiagnostics(): AudioCaptureDiagnostics {
    const track = this.stream?.getAudioTracks()[0] ?? null;
    return {
      workletStatus: this.workletStatus,
      workletError: this.workletError,
      audioContextState: this.audioCtx ? this.audioCtx.state : 'none',
      inputSampleRate: this.audioCtx ? this.audioCtx.sampleRate : this.inputSampleRate,
      targetSampleRate: this.targetSampleRate,
      channelCount: this.channelCount,
      trackMuted: track ? Boolean(track.muted) : this.trackMuted,
      trackReadyState: track
        ? track.readyState === 'ended'
          ? 'ended'
          : 'live'
        : this.trackReadyState,
      audioProcessing: { ...this.audioProcessing },
      gated: this.gated,
      frameCount: this.frameCount,
      gatedFrameCount: this.gatedFrameCount,
      lastRms: this.lastRms,
      peakRms: this.peakRms,
      lastFrameAt: this.lastFrameAt,
    };
  }

  onFrame(cb: (frame: AudioCaptureFrame) => void): () => void {
    this.frameListeners.add(cb);
    return () => {
      this.frameListeners.delete(cb);
    };
  }

  onError(cb: (err: AudioCaptureError) => void): () => void {
    this.errorListeners.add(cb);
    return () => {
      this.errorListeners.delete(cb);
    };
  }

  private emitError(err: AudioCaptureError): void {
    for (const cb of this.errorListeners) cb(err);
  }
}
