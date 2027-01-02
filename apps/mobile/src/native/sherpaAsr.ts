import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface AsrStatusResult {
  nativeSupported: boolean;
  modelReady: boolean;
  downloading: boolean;
  listening: boolean;
  hasMicPermission: boolean;
  modelDir: string;
  /** Bailian API key entered in settings (stored on-device, never returned). */
  cloudKeySet: boolean;
  /** Active/last ASR path: cloud (Bailian) or local (offline SenseVoice model). */
  mode: 'cloud' | 'local';
  /** Continuous phase: dictation streams to cloud; wake = standby/paused,
   *  cloud disconnected, local model watches for 小周小周/小周继续 only. */
  voicePhase: 'dictation' | 'wake';
  /** Wake word needs the local model; without it only the button works. */
  wakeWatchAvailable: boolean;
}

export interface AsrDownloadProgressEvent {
  progress: number; // 0..100, or -1 on error
  message: string;
  ready?: boolean;
}

export interface AsrTextEvent {
  text: string;
  /** Continuous-mode segment sequence; partial and its segment final share it. */
  seq?: number;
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
  mode?: 'cloud' | 'local';
  voicePhase?: 'dictation' | 'wake';
  timedOut?: boolean;
}

export interface AsrWakeEvent {
  /** wake = 小周小周 heard; resume = 小周继续 heard (only meaningful when paused; bare 继续 never resumes). */
  kind: 'wake' | 'resume';
  text: string;
}

export interface AsrModeEvent {
  mode: 'cloud' | 'local';
  message: string;
}

/** Native auto-pause: 30s of dictation with no effective audio input
 *  (speech-level RMS or recognized text). Native has already disconnected
 *  cloud and switched to local wake watch, same as pauseDictation. */
export interface AsrAutoPausedEvent {
  idleMs: number;
  wakeWatchAvailable: boolean;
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
  /** Store/clear the user-entered Bailian API key on-device (empty clears). */
  setCloudApiKey(options: { apiKey: string }): Promise<{ cloudKeySet: boolean }>;
  startListening(options?: { continuous?: boolean }): Promise<{ started: boolean }>;
  /** Standby wake watch (local model only, cloud disconnected). */
  startWakeListening(): Promise<{ started: boolean; wakeWatchAvailable: boolean }>;
  /** Pause: disconnect cloud immediately, switch to local wake watch. */
  pauseDictation(): Promise<{ paused: boolean; cloudDisconnected: boolean; wakeWatchAvailable: boolean }>;
  /** Resume dictation from standby/pause: reconnect cloud (or local). */
  resumeDictation(): Promise<{ started: boolean }>;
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
    eventName: 'partialResult',
    listenerFunc: (event: AsrTextEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'segmentResult',
    listenerFunc: (event: AsrTextEvent) => void,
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
    eventName: 'modeChange',
    listenerFunc: (event: AsrModeEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'wakeDetected',
    listenerFunc: (event: AsrWakeEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'autoPaused',
    listenerFunc: (event: AsrAutoPausedEvent) => void,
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
        cloudKeySet: false,
        mode: 'local',
        voicePhase: 'dictation',
        wakeWatchAvailable: false,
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
  async setCloudApiKey(options: { apiKey: string }) {
    if (!isNativeAndroid()) {
      throw new Error('云端语音仅支持在 Android APK 中配置');
    }
    return NativeSherpaAsr.setCloudApiKey(options);
  },
  async startListening(options?: { continuous?: boolean }) {
    if (!isNativeAndroid()) {
      throw new Error('当前非 Android 客户端环境，请使用输入法语音或键盘输入');
    }
    return NativeSherpaAsr.startListening(options);
  },
  async startWakeListening() {
    if (!isNativeAndroid()) {
      return { started: false, wakeWatchAvailable: false };
    }
    return NativeSherpaAsr.startWakeListening();
  },
  async pauseDictation() {
    if (!isNativeAndroid()) {
      return { paused: true, cloudDisconnected: true, wakeWatchAvailable: false };
    }
    return NativeSherpaAsr.pauseDictation();
  },
  async resumeDictation() {
    if (!isNativeAndroid()) {
      throw new Error('当前非 Android 客户端环境，请使用输入法语音或键盘输入');
    }
    return NativeSherpaAsr.resumeDictation();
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
