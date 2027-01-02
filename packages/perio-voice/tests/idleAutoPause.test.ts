import { describe, expect, it, vi } from 'vitest';
import {
  VOICE_ACTIVITY_RMS_THRESHOLD,
  VOICE_AUTO_PAUSE_MS,
} from '../src/engine/voice';
import { VoiceIdleAutoPauseMonitor } from '../src/engine/idleAutoPause';

describe('VoiceIdleAutoPauseMonitor', () => {
  it('fires once after 30s of inactivity and stops monitoring', () => {
    let t = 1_000;
    const onAutoPause = vi.fn();
    const mon = new VoiceIdleAutoPauseMonitor({
      pollIntervalMs: 0,
      now: () => t,
      onAutoPause,
    });

    mon.start();
    expect(mon.isRunning()).toBe(true);

    t += VOICE_AUTO_PAUSE_MS - 1;
    expect(mon.check()).toBeNull();
    expect(onAutoPause).not.toHaveBeenCalled();

    t += 1;
    const ev = mon.check();
    expect(ev).toEqual({ idleMs: VOICE_AUTO_PAUSE_MS });
    expect(onAutoPause).toHaveBeenCalledTimes(1);
    expect(mon.isRunning()).toBe(false);

    // Must not fire again once stopped
    t += VOICE_AUTO_PAUSE_MS;
    expect(mon.check()).toBeNull();
    expect(onAutoPause).toHaveBeenCalledTimes(1);
  });

  it('resets only on speech-level RMS when NOT echo-gated', () => {
    let t = 0;
    const onAutoPause = vi.fn();
    const mon = new VoiceIdleAutoPauseMonitor({
      pollIntervalMs: 0,
      now: () => t,
      onAutoPause,
    });
    mon.start();

    // Below threshold ambient noise does not reset
    t = 20_000;
    expect(mon.noteAudioFrame(VOICE_ACTIVITY_RMS_THRESHOLD * 0.5, false)).toBe(false);
    expect(mon.getIdleMs()).toBe(20_000);

    // High RMS during TTS echo gate is ignored
    expect(mon.noteAudioFrame(0.5, true)).toBe(false);
    expect(mon.getIdleMs()).toBe(20_000);

    // Valid speech RMS resets timer
    expect(mon.noteAudioFrame(VOICE_ACTIVITY_RMS_THRESHOLD, false)).toBe(true);
    expect(mon.getIdleMs()).toBe(0);

    t = 49_999;
    expect(mon.check()).toBeNull();
    t = 50_000;
    expect(mon.check()).toEqual({ idleMs: 30_000 });
    expect(onAutoPause).toHaveBeenCalledTimes(1);
  });

  it('resets on non-empty recognized text and ignores whitespace', () => {
    let t = 0;
    const onAutoPause = vi.fn();
    const mon = new VoiceIdleAutoPauseMonitor({
      pollIntervalMs: 0,
      now: () => t,
      onAutoPause,
    });
    mon.start();

    t = 25_000;
    expect(mon.noteTextActivity('   ')).toBe(false);
    expect(mon.getIdleMs()).toBe(25_000);

    expect(mon.noteTextActivity('四三五')).toBe(true);
    expect(mon.getIdleMs()).toBe(0);

    t = 50_000;
    expect(mon.check()).toBeNull();
    expect(onAutoPause).not.toHaveBeenCalled();

    // Restarting resets cleanly
    mon.stop();
    mon.start(100_000);
    t = 129_999;
    expect(mon.check()).toBeNull();
    t = 130_000;
    expect(mon.check()).toEqual({ idleMs: 30_000 });
    expect(onAutoPause).toHaveBeenCalledTimes(1);
  });
});
