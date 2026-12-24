import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface AsrStatusResult {
  nativeSupported: boolean;
  modelReady: boolean;
  downloading: boolean;
  listening: boolean;
  hasMicPermission: boolean;
  modelDir: string;
}

export interface AsrDownloadProgressEvent {
  progress: number; // 0..100, or -1 on error
  message: string;
  ready?: boolean;
}

export interface AsrTextEvent {
  text: string;
}

export interface AsrVolumeEvent {
  rms: number; // normalized RMS 0..1
  level: number; // meter level 0..1
  elapsedMs: number;
}

export interface AsrErrorEvent {
  message: string;
}

export interface AsrStateEvent {
  listening: boolean;
  timedOut?: boolean;
}

export interface AsrStopResult {
  text: string;
  timedOut?: boolean;
}

export interface SherpaAsrPlugin {
  getStatus(): Promise<AsrStatusResult>;
  downloadModel(): Promise<{ ready: boolean }>;
  warmUp(): Promise<{ warmed: boolean }>;
  deleteModel(): Promise<{ deleted: boolean }>;
  startListening(): Promise<{ started: boolean }>;
  stopListening(): Promise<AsrStopResult>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (event: AsrDownloadProgressEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'volumeLevel',
    listenerFunc: (event: AsrVolumeEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'finalResult',
    listenerFunc: (event: AsrTextEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'asrError',
    listenerFunc: (event: AsrErrorEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'stateChange',
    listenerFunc: (event: AsrStateEvent) => void,
  ): Promise<PluginListenerHandle>;
}

const NativeSherpaAsr = registerPlugin<SherpaAsrPlugin>('SherpaAsr');

export const isNativeAndroid = (): boolean =>
  Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

export const SherpaAsr: SherpaAsrPlugin = {
  async getStatus() {
    if (!isNativeAndroid()) {
      return {
        nativeSupported: false,
        modelReady: false,
        downloading: false,
        listening: false,
        hasMicPermission: false,
        modelDir: '',
      };
    }
    return NativeSherpaAsr.getStatus();
  },
  async downloadModel() {
    if (!isNativeAndroid()) {
      throw new Error('离线语音模型仅支持在 Android APK 中下载运行');
    }
    return NativeSherpaAsr.downloadModel();
  },
  async warmUp() {
    if (!isNativeAndroid()) {
      return { warmed: false };
    }
    return NativeSherpaAsr.warmUp();
  },
  async deleteModel() {
    if (!isNativeAndroid()) {
      return { deleted: false };
    }
    return NativeSherpaAsr.deleteModel();
  },
  async startListening() {
    if (!isNativeAndroid()) {
      throw new Error('当前非 Android 客户端环境，请使用输入法语音或键盘输入');
    }
    return NativeSherpaAsr.startListening();
  },
  async stopListening() {
    if (!isNativeAndroid()) {
      return { text: '' };
    }
    return NativeSherpaAsr.stopListening();
  },
  addListener(eventName: never, listenerFunc: never) {
    if (!isNativeAndroid()) {
      return Promise.resolve({ remove: async () => {} });
    }
    return NativeSherpaAsr.addListener(eventName, listenerFunc);
  },
};
