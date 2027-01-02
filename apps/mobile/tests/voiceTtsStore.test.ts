import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_VOICE_TTS_CONFIG } from '@kqstone/perio-voice';
import { loadVoiceTtsConfig, saveVoiceTtsConfig } from '../src/storage/voiceLocalStore';

function installMemoryStorage() {
  const store = new Map<string, string>();
  const mock: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, v);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: mock, configurable: true });
  return store;
}

describe('mobile voice TTS localStore', () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  it('returns default config when unset or corrupted', () => {
    expect(loadVoiceTtsConfig()).toEqual(DEFAULT_VOICE_TTS_CONFIG);
    localStorage.setItem('perio_mobile_voice_tts_v1', '{not-json');
    expect(loadVoiceTtsConfig()).toEqual(DEFAULT_VOICE_TTS_CONFIG);
  });

  it('persists and clamps saved TTS settings on-device only', () => {
    saveVoiceTtsConfig({
      enabled: false,
      rate: 2.5,
      volume: 0.1,
      tailGuardMs: 500,
      toothStyle: 'fdi',
    });
    expect(loadVoiceTtsConfig()).toEqual({
      enabled: false,
      rate: 1.6,
      volume: 0.1,
      tailGuardMs: 500,
      toothStyle: 'fdi',
    });
  });
});
