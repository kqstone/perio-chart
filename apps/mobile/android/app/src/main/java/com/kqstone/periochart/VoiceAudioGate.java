package com.kqstone.periochart;

import android.os.SystemClock;

/**
 * Process-local half-duplex audio gate shared between AndroidTtsPlugin and
 * SherpaAsrPlugin so TTS playback never feeds back into cloud/local ASR or
 * triggers local wake-word detection.
 *
 * Uses monotonic elapsedRealtime() and a hard watchdog ceiling so a lost
 * UtteranceProgressListener callback on any vendor ROM can never mute the
 * microphone permanently.
 */
public final class VoiceAudioGate {
    private static volatile boolean speaking = false;
    private static volatile long speakingMaxUntilElapsedMs = 0L;
    private static volatile long blockedUntilElapsedMs = 0L;

    private VoiceAudioGate() {}

    public static void markSpeakStart(long maxDurationMs) {
        long clamped = Math.max(2_000L, Math.min(maxDurationMs, 15_000L));
        speakingMaxUntilElapsedMs = SystemClock.elapsedRealtime() + clamped;
        speaking = true;
    }

    public static void markSpeakEnd(long tailGuardMs) {
        long clamped = Math.max(0L, Math.min(tailGuardMs, 1_500L));
        long until = SystemClock.elapsedRealtime() + clamped;
        if (until > blockedUntilElapsedMs) {
            blockedUntilElapsedMs = until;
        }
        speaking = false;
        speakingMaxUntilElapsedMs = 0L;
    }

    public static boolean isMicGated() {
        long now = SystemClock.elapsedRealtime();
        if (speaking) {
            if (now < speakingMaxUntilElapsedMs) {
                return true;
            }
            // Watchdog self-heal if platform TTS never fired onDone/onError.
            speaking = false;
            speakingMaxUntilElapsedMs = 0L;
        }
        return now < blockedUntilElapsedMs;
    }

    public static void reset() {
        speaking = false;
        speakingMaxUntilElapsedMs = 0L;
        blockedUntilElapsedMs = 0L;
    }
}
