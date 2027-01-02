/**
 * Capacitor native adapters for Android implementing `@kqstone/perio-voice` ports.
 * Keeps `SherpaAsrPlugin.java` and `AndroidTtsPlugin.java` completely untouched.
 */
import type {
  VoiceAsrRuntimePort,
  VoiceAsrStatus,
  VoiceTtsPort,
  VoiceTtsSpeakEvent,
  VoiceTtsSpeakOptions,
  VoiceTtsSpeakResult,
  VoiceTtsStatus,
} from '@kqstone/perio-voice';
import { AndroidTts } from '../native/androidTts';
import { SherpaAsr } from '../native/sherpaAsr';

function bridgeListener<T>(
  subscribe: (cb: (ev: T) => void) => Promise<{ remove: () => Promise<void> }>,
  cb: (ev: T) => void,
): () => void {
  let removed = false;
  const p = subscribe((ev) => {
    if (!removed) cb(ev);
  });
  return () => {
    removed = true;
    void p.then((h) => h.remove()).catch(() => undefined);
  };
}

export class CapacitorSherpaAsrRuntime implements VoiceAsrRuntimePort {
  async getStatus(): Promise<VoiceAsrStatus> {
    const s = await SherpaAsr.getStatus();
    if (s.modelReady) void SherpaAsr.warmUp().catch(() => undefined);
    return {
      supported: s.nativeSupported,
      listening: s.listening,
      mode: s.mode,
      voicePhase: s.voicePhase,
      cloudReady: s.cloudKeySet,
      modelReady: s.modelReady,
      hasMicPermission: s.hasMicPermission,
      wakeWatchAvailable: s.wakeWatchAvailable,
      unavailableReason: s.nativeSupported ? undefined : '语音对话仅支持 Android APK',
    };
  }

  startDictation(opts: { continuous: boolean }): Promise<{ started: boolean }> {
    return SherpaAsr.startListening(opts);
  }

  startWakeWatch(): Promise<{ started: boolean; wakeWatchAvailable: boolean }> {
    return SherpaAsr.startWakeListening();
  }

  pauseDictation(): Promise<{
    paused: boolean;
    cloudDisconnected: boolean;
    wakeWatchAvailable: boolean;
  }> {
    return SherpaAsr.pauseDictation();
  }

  resumeDictation(): Promise<{ started: boolean }> {
    return SherpaAsr.resumeDictation();
  }

  stop(): Promise<{ text: string; timedOut?: boolean }> {
    return SherpaAsr.stopListening();
  }

  onPartial(cb: (ev: { text: string; seq?: number }) => void): () => void {
    return bridgeListener((fn) => SherpaAsr.addListener('partialResult', fn), cb);
  }

  onSegment(cb: (ev: { text: string; seq?: number }) => void): () => void {
    return bridgeListener((fn) => SherpaAsr.addListener('segmentResult', fn), cb);
  }

  onFinal(cb: (ev: { text: string; timedOut?: boolean }) => void): () => void {
    return bridgeListener((fn) => SherpaAsr.addListener('finalResult', fn), cb);
  }

  onVolume(cb: (ev: { rms: number; level: number; elapsedMs: number }) => void): () => void {
    return bridgeListener((fn) => SherpaAsr.addListener('volumeLevel', fn), cb);
  }

  onModeChange(cb: (ev: { mode: 'cloud' | 'local'; message: string }) => void): () => void {
    return bridgeListener((fn) => SherpaAsr.addListener('modeChange', fn), cb);
  }

  onWakeDetected(cb: (ev: { kind: 'wake' | 'resume'; text: string }) => void): () => void {
    return bridgeListener((fn) => SherpaAsr.addListener('wakeDetected', fn), cb);
  }

  onAutoPaused(cb: (ev: { idleMs: number; wakeWatchAvailable: boolean }) => void): () => void {
    return bridgeListener((fn) => SherpaAsr.addListener('autoPaused', fn), cb);
  }

  onError(cb: (ev: { code?: string; message: string }) => void): () => void {
    return bridgeListener((fn) => SherpaAsr.addListener('asrError', fn), cb);
  }

  onStateChange(
    cb: (ev: {
      listening: boolean;
      mode?: 'cloud' | 'local';
      voicePhase?: 'dictation' | 'wake';
      timedOut?: boolean;
    }) => void,
  ): () => void {
    return bridgeListener((fn) => SherpaAsr.addListener('stateChange', fn), cb);
  }
}

export class CapacitorAndroidTtsAdapter implements VoiceTtsPort {
  async getStatus(): Promise<VoiceTtsStatus> {
    const s = await AndroidTts.getStatus();
    return {
      supported: s.nativeSupported,
      initialized: s.initialized,
      available: s.available,
      zhSupported: s.zhSupported,
      speaking: s.speaking,
      reason: s.reason,
    };
  }

  speak(opts: VoiceTtsSpeakOptions): Promise<VoiceTtsSpeakResult> {
    return AndroidTts.speak(opts);
  }

  stop(): Promise<{ stopped: boolean }> {
    return AndroidTts.stop();
  }

  onSpeakStart(cb: (ev: VoiceTtsSpeakEvent) => void): () => void {
    return bridgeListener((fn) => AndroidTts.addListener('speakStart', fn), cb);
  }

  onSpeakEnd(cb: (ev: VoiceTtsSpeakEvent) => void): () => void {
    return bridgeListener((fn) => AndroidTts.addListener('speakEnd', fn), cb);
  }
}
