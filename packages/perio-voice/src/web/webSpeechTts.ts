/**
 * Shared browser/Electron `window.speechSynthesis` TTS adapter implementing `VoiceTtsPort`.
 *
 * Handles known browser quirks:
 * - Asynchronous `getVoices()` loading (`voiceschanged` + 1.5s timeout).
 * - Prefer offline `zh-CN` (`localService === true`) voices before other `zh*` voices.
 * - Per-utterance watchdog (`clamp(len * 600ms, 4000ms, 12000ms)`) so a dropped
 *   Chrome `onend` never leaves the anti-echo mic gate permanently stuck.
 * - Graceful silent degradation on missing Chinese voice or `not-allowed` errors.
 */
import type {
  VoiceTtsPort,
  VoiceTtsSpeakEvent,
  VoiceTtsSpeakOptions,
  VoiceTtsSpeakResult,
  VoiceTtsStatus,
} from '../ports/tts';

export interface SpeechVoiceLike {
  name: string;
  lang: string;
  localService?: boolean;
  default?: boolean;
}

export interface SpeechUtteranceLike {
  text: string;
  lang: string;
  rate: number;
  volume: number;
  voice: SpeechVoiceLike | null;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
}

export interface SpeechSynthesisLike {
  speaking?: boolean;
  getVoices(): SpeechVoiceLike[];
  speak(utterance: SpeechUtteranceLike): void;
  cancel(): void;
  addEventListener?(type: 'voiceschanged', listener: () => void): void;
  removeEventListener?(type: 'voiceschanged', listener: () => void): void;
}

export const TTS_VOICES_TIMEOUT_MS = 1_500;
export const TTS_WATCHDOG_MIN_MS = 4_000;
export const TTS_WATCHDOG_MAX_MS = 12_000;
export const TTS_WATCHDOG_MS_PER_CHAR = 600;

export function computeTtsWatchdogMs(text: string): number {
  const len = (text || '').trim().length;
  return Math.max(
    TTS_WATCHDOG_MIN_MS,
    Math.min(TTS_WATCHDOG_MAX_MS, len * TTS_WATCHDOG_MS_PER_CHAR),
  );
}

/** Pick best Chinese voice: local zh-CN > any zh-CN > local zh* > any zh*. */
export function pickBestChineseVoice(
  voices: readonly SpeechVoiceLike[],
): SpeechVoiceLike | null {
  const zh = voices.filter((v) => (v.lang || '').toLowerCase().startsWith('zh'));
  if (zh.length === 0) return null;
  const score = (v: SpeechVoiceLike): number => {
    const lang = (v.lang || '').toLowerCase();
    let s = 0;
    if (lang.startsWith('zh-cn') || lang.startsWith('zh_cn')) s += 4;
    else if (lang.startsWith('zh-hans')) s += 3;
    if (v.localService) s += 2;
    if (v.default) s += 1;
    return s;
  };
  return [...zh].sort((a, b) => score(b) - score(a))[0] ?? null;
}

export interface WebSpeechTtsAdapterOptions {
  synthesis?: SpeechSynthesisLike | null;
  createUtterance?: (text: string) => SpeechUtteranceLike;
  voicesTimeoutMs?: number;
}

export class WebSpeechTtsAdapter implements VoiceTtsPort {
  private readonly synth: SpeechSynthesisLike | null;
  private readonly createUtterance: (text: string) => SpeechUtteranceLike;
  private readonly voicesTimeoutMs: number;

  private initialized = false;
  private cachedVoice: SpeechVoiceLike | null = null;
  private speaking = false;
  private activeUtteranceId: string | null = null;
  private activeWatchdog: ReturnType<typeof setTimeout> | null = null;
  private activeTailGuardMs = 280;
  private readonly startListeners = new Set<(ev: VoiceTtsSpeakEvent) => void>();
  private readonly endListeners = new Set<(ev: VoiceTtsSpeakEvent) => void>();

  constructor(options?: WebSpeechTtsAdapterOptions) {
    this.synth =
      options && 'synthesis' in options
        ? (options.synthesis ?? null)
        : typeof window !== 'undefined' && 'speechSynthesis' in window
          ? (window.speechSynthesis as unknown as SpeechSynthesisLike)
          : null;
    this.createUtterance =
      options?.createUtterance ??
      ((text: string) => new SpeechSynthesisUtterance(text) as unknown as SpeechUtteranceLike);
    this.voicesTimeoutMs = options?.voicesTimeoutMs ?? TTS_VOICES_TIMEOUT_MS;
  }

  private async ensureVoices(): Promise<SpeechVoiceLike | null> {
    if (!this.synth) {
      this.initialized = true;
      return null;
    }
    const existing = this.synth.getVoices();
    if (existing.length > 0) {
      this.initialized = true;
      this.cachedVoice = pickBestChineseVoice(existing);
      return this.cachedVoice;
    }
    if (this.initialized) return this.cachedVoice;

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.synth?.removeEventListener?.('voiceschanged', onVoicesChanged);
        resolve();
      };
      const onVoicesChanged = () => finish();
      const timer = setTimeout(finish, this.voicesTimeoutMs);
      this.synth?.addEventListener?.('voiceschanged', onVoicesChanged);
    });

    this.initialized = true;
    this.cachedVoice = pickBestChineseVoice(this.synth.getVoices());
    return this.cachedVoice;
  }

  async getStatus(): Promise<VoiceTtsStatus> {
    if (!this.synth) {
      return {
        supported: false,
        initialized: true,
        available: false,
        zhSupported: false,
        speaking: false,
        reason: '当前浏览器不支持 speechSynthesis 语音播报',
      };
    }
    const voice = await this.ensureVoices();
    if (!voice) {
      return {
        supported: true,
        initialized: true,
        available: false,
        zhSupported: false,
        speaking: this.speaking,
        reason: '未检测到中文语音包',
      };
    }
    return {
      supported: true,
      initialized: true,
      available: true,
      zhSupported: true,
      speaking: this.speaking,
      reason: voice.name,
    };
  }

  async speak(opts: VoiceTtsSpeakOptions): Promise<VoiceTtsSpeakResult> {
    const utteranceId = opts.utteranceId ?? `web-tts-${Date.now()}`;
    const text = (opts.text || '').trim();
    if (!text) return { spoken: false, utteranceId, reason: '播报文本为空' };
    if (!this.synth) {
      return { spoken: false, utteranceId, reason: '当前浏览器不支持 speechSynthesis 语音播报' };
    }
    const voice = await this.ensureVoices();
    if (!voice) {
      return { spoken: false, utteranceId, reason: '未检测到中文语音包' };
    }

    const tailGuardMs = opts.tailGuardMs ?? 280;
    if ((opts.queueMode ?? 'flush') === 'flush') {
      this.clearWatchdog();
      if (this.activeUtteranceId) {
        this.emitEnd({ utteranceId: this.activeUtteranceId, tailGuardMs: 0 });
      }
      try {
        this.synth.cancel();
      } catch {
        // Ignore cancel failure
      }
    }

    const utt = this.createUtterance(text);
    utt.voice = voice;
    utt.lang = voice.lang || 'zh-CN';
    utt.rate = Math.max(0.5, Math.min(2.0, opts.rate ?? 1.0));
    utt.volume = Math.max(0, Math.min(1, opts.volume ?? 1.0));

    this.activeUtteranceId = utteranceId;
    this.activeTailGuardMs = tailGuardMs;
    this.speaking = true;

    const finalize = (error?: boolean, reason?: string) => {
      if (this.activeUtteranceId !== utteranceId) return;
      this.clearWatchdog();
      this.activeUtteranceId = null;
      this.speaking = false;
      this.emitEnd({ utteranceId, tailGuardMs, error, reason });
    };

    utt.onstart = () => {
      if (this.activeUtteranceId !== utteranceId) return;
      this.emitStart({ utteranceId });
    };
    utt.onend = () => finalize(false);
    utt.onerror = (ev) => {
      const code = ev?.error ?? '';
      const reason = code === 'not-allowed' ? '浏览器阻止自动播报，请先点击页面交互' : code || '播报异常';
      finalize(true, reason);
    };

    const watchdogMs = computeTtsWatchdogMs(text);
    this.activeWatchdog = setTimeout(() => {
      try {
        this.synth?.cancel();
      } catch {
        // Ignore cancel failure
      }
      finalize(true, '播报超时已自动恢复麦克风');
    }, watchdogMs);

    try {
      this.synth.speak(utt);
      return { spoken: true, utteranceId };
    } catch (err) {
      finalize(true, err instanceof Error ? err.message : '播报失败');
      return {
        spoken: false,
        utteranceId,
        reason: err instanceof Error ? err.message : '播报失败',
      };
    }
  }

  async stop(): Promise<{ stopped: boolean }> {
    this.clearWatchdog();
    const prevId = this.activeUtteranceId;
    this.activeUtteranceId = null;
    this.speaking = false;
    if (this.synth) {
      try {
        this.synth.cancel();
      } catch {
        return { stopped: false };
      }
    }
    if (prevId) {
      this.emitEnd({ utteranceId: prevId, tailGuardMs: this.activeTailGuardMs });
    }
    return { stopped: true };
  }

  onSpeakStart(cb: (ev: VoiceTtsSpeakEvent) => void): () => void {
    this.startListeners.add(cb);
    return () => {
      this.startListeners.delete(cb);
    };
  }

  onSpeakEnd(cb: (ev: VoiceTtsSpeakEvent) => void): () => void {
    this.endListeners.add(cb);
    return () => {
      this.endListeners.delete(cb);
    };
  }

  private clearWatchdog(): void {
    if (this.activeWatchdog !== null) {
      clearTimeout(this.activeWatchdog);
      this.activeWatchdog = null;
    }
  }

  private emitStart(ev: VoiceTtsSpeakEvent): void {
    for (const cb of this.startListeners) cb(ev);
  }

  private emitEnd(ev: VoiceTtsSpeakEvent): void {
    for (const cb of this.endListeners) cb(ev);
  }
}
