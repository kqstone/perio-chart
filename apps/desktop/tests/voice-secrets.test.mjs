import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openStore } from '../db/sqlite.mjs';
import { createIpcHandlers } from '../ipc.mjs';
import { createVoiceAsrManager } from '../voice/voiceAsrManager.mjs';
import { createVoiceSecrets } from '../voice/voiceSecrets.mjs';

function makeMockCipher({ available = true } = {}) {
  const prefix = Buffer.from('ENCv1:');
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.concat([prefix, Buffer.from(plain, 'utf8')]),
    decryptString: (buf) => {
      const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
      if (!b.subarray(0, prefix.length).equals(prefix)) {
        throw new Error('decrypt failed');
      }
      return b.subarray(prefix.length).toString('utf8');
    },
  };
}

function makeTempStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perio-voice-secrets-'));
  const store = openStore({ dataDir: dir });
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

test('voiceSecrets encrypts API key per local user, never exposes plaintext, cleans up corrupt rows', (t) => {
  const store = makeTempStore(t);
  const cipher = makeMockCipher();
  const secrets = createVoiceSecrets(store.db, cipher);

  assert.equal(secrets.hasApiKey('1'), false);
  assert.equal(secrets.getApiKeyInternal('1'), '');

  const setRes = secrets.setApiKey('1', '  fake-test-key-user1  ');
  assert.deepEqual(setRes, { cloudKeySet: true });
  assert.equal(secrets.hasApiKey('1'), true);
  assert.equal(secrets.hasApiKey('2'), false);

  // Raw SQLite row must hold ciphertext, not plaintext.
  const rawRow = store.db
    .prepare('SELECT ciphertext FROM voice_secrets WHERE local_user_id = ?')
    .get('1');
  assert.ok(rawRow);
  const rawText = Buffer.from(rawRow.ciphertext).toString('utf8');
  assert.equal(rawText.startsWith('ENCv1:'), true);
  assert.equal(rawText, 'ENCv1:fake-test-key-user1');

  assert.equal(secrets.getApiKeyInternal('1'), 'fake-test-key-user1');

  // Corrupt ciphertext is deleted cleanly on read.
  store.db
    .prepare('UPDATE voice_secrets SET ciphertext = ? WHERE local_user_id = ?')
    .run(Buffer.from('CORRUPT'), '1');
  assert.equal(secrets.getApiKeyInternal('1'), '');
  assert.equal(secrets.hasApiKey('1'), false);

  // Clearing with empty string removes the key.
  secrets.setApiKey('1', 'another-key');
  assert.equal(secrets.hasApiKey('1'), true);
  assert.deepEqual(secrets.setApiKey('1', '   '), { cloudKeySet: false });
  assert.equal(secrets.hasApiKey('1'), false);
});

test('voiceSecrets rejects writes when OS safeStorage is unavailable', (t) => {
  const store = makeTempStore(t);
  const secrets = createVoiceSecrets(store.db, makeMockCipher({ available: false }));
  assert.throws(() => secrets.setApiKey('1', 'fake-key'), (err) => err.code === 'VOICE_SECRET_UNAVAILABLE');
});

test('voiceSecrets persists channel mode per user and authDeleteUser cleans up voice data', async (t) => {
  const store = makeTempStore(t);
  const secrets = createVoiceSecrets(store.db, makeMockCipher());

  const u1 = await store.authRegister('doc1', 'StrongPass1!');
  const u1Id = String(u1.user.id);
  const u2 = await store.authCreateUser('doc2', 'StrongPass2!');
  const u2Id = String(u2.user.id);

  secrets.setApiKey(u1Id, 'key-u1');
  secrets.setChannelMode(u1Id, 'server_relay');
  secrets.setApiKey(u2Id, 'key-u2');
  assert.equal(secrets.getChannelMode(u1Id), 'server_relay');
  assert.equal(secrets.getChannelMode(u2Id), 'direct');
  assert.throws(() => secrets.setChannelMode(u2Id, 'invalid'), (err) => err.code === 'INVALID_CHANNEL_MODE');

  // Logged in as u2 -> delete u2 clears u2 voice data without touching u1.
  await store.authDeleteUser('StrongPass2!');
  assert.equal(secrets.hasApiKey(u2Id), false);
  assert.equal(secrets.hasApiKey(u1Id), true);
  assert.equal(secrets.getChannelMode(u1Id), 'server_relay');
});

test('voice IPC enforces login, trusted file: sender, and never returns plaintext key', async (t) => {
  const store = makeTempStore(t);
  const cipher = makeMockCipher();
  const voiceSecrets = createVoiceSecrets(store.db, cipher);
  const manager = createVoiceAsrManager({
    voiceSecrets,
    modelManager: {
      isModelReady: async () => false,
      getStatus: async () => ({
        modelReady: false,
        downloading: false,
        modelDir: '/tmp/none',
        progress: 0,
        message: '',
      }),
    },
    offlineEngine: {
      probeRuntime: () => ({ available: false, reason: 'missing' }),
      isReady: async () => false,
      dispose: () => {},
    },
  });

  const handlers = createIpcHandlers(store, { voiceEnabled: true, voiceAsrManager: manager });
  const trustedEvent = { senderFrame: { url: 'file:///app/dist/index.html' } };
  const evilEvent = { senderFrame: { url: 'https://evil.example/index.html' } };

  // Unauthenticated rejected.
  assert.throws(() => handlers['perio:voiceStatus'](trustedEvent));

  await store.authRegister('doc', 'Password123!');

  // Non-file: sender rejected.
  assert.throws(
    () => handlers['perio:voiceStatus'](evilEvent),
    (err) => err.code === 'UNTRUSTED_IPC_SENDER',
  );
  assert.throws(
    () => handlers['perio:voiceSetApiKey'](evilEvent, 'secret-value-xyz'),
    (err) => err.code === 'UNTRUSTED_IPC_SENDER',
  );

  // Trusted sender stores key and NEVER returns plaintext in any response.
  const secretSentinel = 'TEST_SENTINEL_SECRET_987654321';
  const setRes = await handlers['perio:voiceSetApiKey'](trustedEvent, secretSentinel);
  assert.deepEqual(setRes, { cloudKeySet: true, cloudReady: true });
  assert.equal(JSON.stringify(setRes).includes(secretSentinel), false);

  const statusRes = await handlers['perio:voiceStatus'](trustedEvent);
  assert.equal(statusRes.cloudKeySet, true);
  assert.equal(statusRes.cloudReady, true);
  assert.equal(JSON.stringify(statusRes).includes(secretSentinel), false);
});
