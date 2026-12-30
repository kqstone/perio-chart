import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isNativeAndroid } from './sherpaAsr';

export interface TtsStatusResult {
  nativeSupported: boolean;
  initialized: boolean;
  available: boolean;
  zhSupported: boolean;
  speaking: boolean;
  reason: string;
}

export interface TtsSpeakOptions {
  text: string;
  rate?: number;
  volume?: number;
  tailGuardMs?: number;
  utteranceId?: string;
  queueMode?: 'flush' | 'add';
}

export interface TtsSpeakResult {
  spoken: boolean;
  utteranceId: string;
  reason?: string;
}

export interface TtsSpeakEvent {
  utteranceId: string;
  tailGuardMs?: number;
  error?: boolean;
  reason?: string;
}

export interface AndroidTtsPlugin {
  getStatus(): Promise<TtsStatusResult>;
  speak(options: TtsSpeakOptions): Promise<TtsSpeakResult>;
  stop(): Promise<{ stopped: boolean }>;
  addListener(
    eventName: 'speakStart',
    listenerFunc: (event: TtsSpeakEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'speakEnd',
    listenerFunc: (event: TtsSpeakEvent) => void,
  ): Promise<PluginListenerHandle>;
}

const NativeAndroidTts = registerPlugin<AndroidTtsPlugin>('AndroidTts');

export const AndroidTts: AndroidTtsPlugin = {
  async getStatus() {
    if (!isNativeAndroid()) {
      return {
        nativeSupported: false,
        initialized: true,
        available: false,
        zhSupported: false,
        speaking: false,
        reason: '语音播报仅支持 Android 客户端',
      };
    }
    try {
      return await NativeAndroidTts.getStatus();
    } catch {
      return {
        nativeSupported: false,
        initialized: true,
        available: false,
        zhSupported: false,
        speaking: false,
        reason: '系统语音插件不可用',
      };
    }
  },
  async speak(options: TtsSpeakOptions) {
    const utteranceId = options.utteranceId ?? `tts-fallback-${Date.now()}`;
    if (!isNativeAndroid()) {
      return {
        spoken: false,
        utteranceId,
        reason: '语音播报仅支持 Android 客户端',
      };
    }
    try {
      return await NativeAndroidTts.speak(options);
    } catch {
      return {
        spoken: false,
        utteranceId,
        reason: '系统语音插件不可用',
      };
    }
  },
  async stop() {
    if (!isNativeAndroid()) {
      return { stopped: true };
    }
    try {
      return await NativeAndroidTts.stop();
    } catch {
      return { stopped: false };
    }
  },
  addListener(eventName: never, listenerFunc: never) {
    if (!isNativeAndroid()) {
      return Promise.resolve({ remove: async () => {} });
    }
    try {
      return NativeAndroidTts.addListener(eventName, listenerFunc);
    } catch {
      return Promise.resolve({ remove: async () => {} });
    }
  },
};
