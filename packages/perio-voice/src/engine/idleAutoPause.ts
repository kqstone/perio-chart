/**
 * Cross-platform 30s idle auto-pause monitor for continuous voice dictation.
 *
 * Mirrors `SherpaAsrPlugin.java`'s native audio-thread rule so Android, Web,
 * and Desktop share one contract:
 * - Effective activity = speech-level RMS (>= VOICE_ACTIVITY_RMS_THRESHOLD)
 *   while NOT echo-gated, OR non-empty recognized partial/segment text.
 * - Echo-gated frames during TTS playback never reset the idle timer.
 * - Firing triggers `onAutoPause` once and stops the monitor; the host must
 *   physically disconnect cloud ASR immediately so zero audio bytes upload.
 */
import {
  VOICE_ACTIVITY_RMS_THRESHOLD,
  VOICE_AUTO_PAUSE_MS,
} from './voice';

export interface VoiceIdleAutoPauseEvent {
  idleMs: number;
}

export interface VoiceIdleAutoPauseMonitorOptions {
  /** Idle threshold in ms (default: VOICE_AUTO_PAUSE_MS = 30_000). */
  timeoutMs?: number;
  /** Speech RMS threshold (default: VOICE_ACTIVITY_RMS_THRESHOLD = 0.015). */
  rmsThreshold?: number;
  /** Polling interval in ms; set to 0 to disable setInterval (manual `check()` only). */
  pollIntervalMs?: number;
  /** Injectable clock for deterministic unit tests. */
  now?: () => number;
  /** Fired once when idle time reaches `timeoutMs`. */
  onAutoPause: (event: VoiceIdleAutoPauseEvent) => void;
}

export class VoiceIdleAutoPauseMonitor {
  private readonly timeoutMs: number;
  private readonly rmsThreshold: number;
  private readonly pollIntervalMs: number;
  private readonly now: () => number;
  private readonly onAutoPause: (event: VoiceIdleAutoPauseEvent) => void;

  private running = false;
  private lastActivityAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: VoiceIdleAutoPauseMonitorOptions) {
    this.timeoutMs = options.timeoutMs ?? VOICE_AUTO_PAUSE_MS;
    this.rmsThreshold = options.rmsThreshold ?? VOICE_ACTIVITY_RMS_THRESHOLD;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.now = options.now ?? (() => Date.now());
    this.onAutoPause = options.onAutoPause;
  }

  start(at?: number): void {
    this.stop();
    this.running = true;
    this.lastActivityAt = at ?? this.now();
    if (this.pollIntervalMs > 0) {
      this.timer = setInterval(() => {
        this.check();
      }, this.pollIntervalMs);
    }
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  /** Record an audio frame RMS; echo-gated frames are ignored. */
  noteAudioFrame(rms: number, isEchoGated: boolean, at?: number): boolean {
    if (!this.running || isEchoGated) return false;
    if (!Number.isFinite(rms) || rms < this.rmsThreshold) return false;
    this.lastActivityAt = at ?? this.now();
    return true;
  }

  /** Record recognized partial or segment text as auxiliary activity. */
  noteTextActivity(text: string, at?: number): boolean {
    if (!this.running || !text || !text.trim()) return false;
    this.lastActivityAt = at ?? this.now();
    return true;
  }

  /** Current elapsed idle ms while running; 0 when stopped. */
  getIdleMs(at?: number): number {
    if (!this.running) return 0;
    return Math.max(0, (at ?? this.now()) - this.lastActivityAt);
  }

  /** Check whether the idle threshold has been reached; fires at most once per run. */
  check(at?: number): VoiceIdleAutoPauseEvent | null {
    if (!this.running) return null;
    const idleMs = this.getIdleMs(at);
    if (idleMs < this.timeoutMs) return null;
    this.stop();
    const ev: VoiceIdleAutoPauseEvent = { idleMs };
    this.onAutoPause(ev);
    return ev;
  }
}
