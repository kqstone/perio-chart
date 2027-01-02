import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openStore } from '../db/sqlite.mjs';
import { createIpcHandlers, registerIpc } from '../ipc.mjs';
import { isDesktopVoiceEnabled } from '../voice/featureFlag.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perio-voice-flag-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeVoiceManager() {
  return {
    getStatus: () => ({ supported: true }),
    setApiKey: () => ({ cloudKeySet: true, cloudReady: true }),
    setChannelMode: () => ({ channelMode: 'direct' }),
    downloadModel: () => {
      throw new Error('must not download when voice disabled');
    },
    cancelModelDownload: () => ({ cancelled: true }),
    deleteModel: () => ({ deleted: true }),
    start: () => ({ started: true }),
    pause: () => ({ paused: true }),
    stop: () => ({ text: '' }),
    setEchoGated: () => {},
    feedPcm: () => {},
    stopSync: () => {},
  };
}

test('isDesktopVoiceEnabled defaults OFF and accepts 1/true', () => {
  assert.equal(isDesktopVoiceEnabled({}), false);
  assert.equal(isDesktopVoiceEnabled({ PERIO_VOICE_ENABLED: '' }), false);
  assert.equal(isDesktopVoiceEnabled({ PERIO_VOICE_ENABLED: '0' }), false);
  assert.equal(isDesktopVoiceEnabled({ PERIO_VOICE_ENABLED: 'false' }), false);
  assert.equal(isDesktopVoiceEnabled({ PERIO_VOICE_ENABLED: 'yes' }), false);
  assert.equal(isDesktopVoiceEnabled({ PERIO_VOICE_ENABLED: '1' }), true);
  assert.equal(isDesktopVoiceEnabled({ PERIO_VOICE_ENABLED: 'true' }), true);
  assert.equal(isDesktopVoiceEnabled({ PERIO_VOICE_ENABLED: ' TRUE ' }), true);
});

test('desktop IPC omits all voice channels and PCM listener when disabled', (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const fakeManager = makeFakeVoiceManager();

  for (const opts of [{ voiceAsrManager: fakeManager }, { voiceEnabled: false, voiceAsrManager: fakeManager }]) {
    const handlers = createIpcHandlers(store, opts);
    assert.equal(handlers['perio:configGet']({}).voiceEnabled, false);
    const voiceChannels = Object.keys(handlers).filter((k) => k.startsWith('perio:voice'));
    assert.deepEqual(voiceChannels, []);

    const registeredInvoke = [];
    const registeredOn = [];
    registerIpc(
      {
        handle: (ch) => registeredInvoke.push(ch),
        on: (ch) => registeredOn.push(ch),
      },
      store,
      opts,
    );
    assert.equal(registeredInvoke.some((ch) => ch.startsWith('perio:voice')), false);
    assert.equal(registeredOn.includes('perio:voiceAsrPcm'), false);
  }
});

test('desktop IPC registers voice channels when voiceEnabled=true and manager provided', (t) => {
  const store = openStore({ dataDir: tempDir(t), loginDelayMs: 1 });
  const fakeManager = makeFakeVoiceManager();
  const opts = { voiceEnabled: true, voiceAsrManager: fakeManager };

  const handlers = createIpcHandlers(store, opts);
  assert.equal(handlers['perio:configGet']({}).voiceEnabled, true);
  for (const ch of [
    'perio:voiceStatus',
    'perio:voiceSetApiKey',
    'perio:voiceSetChannelMode',
    'perio:voiceModelDownload',
    'perio:voiceModelCancel',
    'perio:voiceModelDelete',
    'perio:voiceAsrStart',
    'perio:voiceAsrPause',
    'perio:voiceAsrStop',
    'perio:voiceAsrSetEchoGated',
  ]) {
    assert.equal(typeof handlers[ch], 'function');
  }

  const registeredOn = [];
  registerIpc(
    {
      handle: () => {},
      on: (ch) => registeredOn.push(ch),
    },
    store,
    opts,
  );
  assert.equal(registeredOn.includes('perio:voiceAsrPcm'), true);
});
