import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openStore } from '../db/sqlite.mjs';
import { createOfflineSenseVoiceEngine } from '../voice/offlineSenseVoiceEngine.mjs';
import {
  DASHSCOPE_VOCABULARY_ID,
  createVoiceAsrManager,
} from '../voice/voiceAsrManager.mjs';
import { createVoiceSecrets } from '../voice/voiceSecrets.mjs';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function encodeServerText(text) {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const hdr = Buffer.allocUnsafe(4);
  hdr[0] = 0x81;
  hdr[1] = 126;
  hdr.writeUInt16BE(payload.length, 2);
  return Buffer.concat([hdr, payload]);
}

function decodeClientFrames(state, chunk, onFrame) {
  state.buf = Buffer.concat([state.buf, chunk]);
  while (state.buf.length >= 2) {
    const b0 = state.buf[0];
    const b1 = state.buf[1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let off = 2;
    if (len === 126) {
      if (state.buf.length < 4) return;
      len = state.buf.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (state.buf.length < 10) return;
      len = Number(state.buf.readBigUInt64BE(2));
      off = 10;
    }
    const maskOff = off;
    if (masked) off += 4;
    if (state.buf.length < off + len) return;
    const payload = Buffer.from(state.buf.subarray(off, off + len));
    if (masked) {
      const mask = state.buf.subarray(maskOff, maskOff + 4);
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];
    }
    state.buf = state.buf.subarray(off + len);
    onFrame(opcode, payload);
  }
}

async function startMockWsServer(t, { failOnRunTask = false } = {}) {
  const received = {
    authHeaders: [],
    paths: [],
    runTasks: [],
    finishTasks: [],
    binaryBytes: 0,
    connections: 0,
    closedCount: 0,
  };

  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/v1/voice/asr-ticket') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ticket: 'mock-ticket-once-123',
          ws_path: '/api/v1/voice/asr',
          expires_in: 30,
        }),
      );
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/voice/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          available: true,
          whitelisted: true,
          dailyLimitSeconds: 1800,
          dailyRemainingSeconds: 1500,
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket) => {
    received.connections += 1;
    received.authHeaders.push(req.headers.authorization || '');
    received.paths.push(req.url || '');
    const key = req.headers['sec-websocket-key'];
    const accept = createHash('sha1').update(`${key}${WS_MAGIC}`).digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const state = { buf: Buffer.alloc(0) };
    socket.on('close', () => {
      received.closedCount += 1;
    });
    socket.on('data', (chunk) => {
      decodeClientFrames(state, chunk, (opcode, payload) => {
        if (opcode === 0x1) {
          const msg = JSON.parse(payload.toString('utf8'));
          const action = msg?.header?.action;
          if (action === 'run-task') {
            received.runTasks.push(msg);
            if (failOnRunTask) {
              socket.write(
                encodeServerText(
                  JSON.stringify({
                    header: {
                      event: 'task-failed',
                      error_code: 'InvalidApiKey',
                      error_message: 'mock failure',
                    },
                  }),
                ),
              );
              return;
            }
            socket.write(encodeServerText(JSON.stringify({ header: { event: 'task-started' } })));
          } else if (action === 'finish-task') {
            received.finishTasks.push(msg);
            socket.write(encodeServerText(JSON.stringify({ header: { event: 'task-finished' } })));
          }
        } else if (opcode === 0x2) {
          received.binaryBytes += payload.length;
          socket.write(
            encodeServerText(
              JSON.stringify({
                header: { event: 'result-generated' },
                payload: { output: { sentence: { text: '右上六 323', sentence_end: true } } },
              }),
            ),
          );
        } else if (opcode === 0x8) {
          socket.end();
        }
      });
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  return {
    httpOrigin: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/inference`,
    received,
  };
}

function makeCipher() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`E:${s}`, 'utf8'),
    decryptString: (b) => Buffer.from(b).toString('utf8').replace(/^E:/, ''),
  };
}

function makeTempStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perio-voice-mgr-'));
  const store = openStore({ dataDir: dir });
  t.after(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

async function waitFor(pred, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('waitFor timed out');
}

test('voiceAsrManager direct mode sends Authorization header, hotword v4, PCM, and disconnects on pause', async (t) => {
  const store = makeTempStore(t);
  const mock = await startMockWsServer(t);
  const voiceSecrets = createVoiceSecrets(store.db, makeCipher());
  voiceSecrets.setApiKey('u1', 'mock-bailian-key-001');

  const events = [];
  const mgr = createVoiceAsrManager({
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
      cancelDownload: () => {},
      deleteModel: async () => ({ deleted: true }),
    },
    offlineEngine: {
      probeRuntime: () => ({ available: false, reason: 'missing' }),
      isReady: async () => false,
      dispose: () => {},
    },
    dashscopeUrl: mock.wsUrl,
    onEvent: (ev) => events.push(ev),
  });
  t.after(() => mgr.dispose());

  const startRes = await mgr.start('u1', { phase: 'dictation' });
  assert.deepEqual(startRes, { started: true, mode: 'cloud' });
  await waitFor(() => events.some((e) => e.type === 'started'));

  assert.equal(mock.received.authHeaders[0], 'Bearer mock-bailian-key-001');
  assert.equal(
    mock.received.runTasks[0].payload.parameters.vocabulary_id,
    DASHSCOPE_VOCABULARY_ID,
  );

  // Send 100ms PCM frame
  assert.equal(mgr.feedPcm(Buffer.alloc(3200, 1)), true);
  await waitFor(() => events.some((e) => e.type === 'segment'));
  assert.equal(mock.received.binaryBytes, 3200);
  const seg = events.find((e) => e.type === 'segment');
  assert.equal(seg.text, '右上六 323');

  // Pause must physically close WS immediately; further PCM must not hit network.
  const pauseRes = await mgr.pause();
  assert.equal(pauseRes.cloudDisconnected, true);
  await waitFor(() => mock.received.closedCount >= 1);
  const prevBytes = mock.received.binaryBytes;
  mgr.feedPcm(Buffer.alloc(3200, 2));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(mock.received.binaryBytes, prevBytes);
});

test('voiceAsrManager server_relay mode fetches ticket and connects over WS (D4A)', async (t) => {
  const store = makeTempStore(t);
  const mock = await startMockWsServer(t);
  const voiceSecrets = createVoiceSecrets(store.db, makeCipher());
  voiceSecrets.setChannelMode('u1', 'server_relay');
  store.sync.upsertBinding('u1', {
    server_origin: mock.httpOrigin,
    state: 'active',
  });

  const events = [];
  const mgr = createVoiceAsrManager({
    voiceSecrets,
    syncStore: store.sync,
    syncAuth: { getAccessToken: async () => 'mock-sync-token' },
    modelManager: {
      isModelReady: async () => false,
      getStatus: async () => ({
        modelReady: false,
        downloading: false,
        modelDir: '/tmp/none',
        progress: 0,
        message: '',
      }),
      cancelDownload: () => {},
      deleteModel: async () => ({ deleted: true }),
    },
    offlineEngine: {
      probeRuntime: () => ({ available: false, reason: 'missing' }),
      isReady: async () => false,
      dispose: () => {},
    },
    onEvent: (ev) => events.push(ev),
  });
  t.after(() => mgr.dispose());

  const status = await mgr.getStatus('u1', { checkServer: true });
  assert.equal(status.serverRelayAvailable, true);
  assert.equal(status.cloudReady, true);

  await mgr.start('u1', { phase: 'dictation' });
  await waitFor(() => events.some((e) => e.type === 'started'));
  assert.equal(mock.received.paths[0], '/api/v1/voice/asr?ticket=mock-ticket-once-123');
  await mgr.stop();
  assert.equal(mock.received.finishTasks.length, 1);
});

test('voiceAsrManager falls back to offline SenseVoice on cloud failure and supports wake word (D5C)', async (t) => {
  const store = makeTempStore(t);
  const mock = await startMockWsServer(t, { failOnRunTask: true });
  const voiceSecrets = createVoiceSecrets(store.db, makeCipher());
  voiceSecrets.setApiKey('u1', 'mock-bailian-key-bad');

  const offlineEngine = createOfflineSenseVoiceEngine({
    recognizerFn: async () => '小周小周',
  });
  const events = [];
  const mgr = createVoiceAsrManager({
    voiceSecrets,
    modelManager: {
      isModelReady: async () => true,
      getStatus: async () => ({
        modelReady: true,
        downloading: false,
        modelDir: '/tmp/mock',
        progress: 100,
        message: 'ready',
      }),
      cancelDownload: () => {},
      deleteModel: async () => ({ deleted: true }),
    },
    offlineEngine,
    dashscopeUrl: mock.wsUrl,
    onEvent: (ev) => events.push(ev),
  });
  t.after(() => mgr.dispose());

  await mgr.start('u1', { phase: 'dictation' });
  await waitFor(() => events.some((e) => e.type === 'modeChange' && e.mode === 'local'));

  // Enter wake phase -> local VAD triggers wakeDetected on 小周小周.
  const pauseRes = await mgr.pause();
  assert.equal(pauseRes.wakeWatchAvailable, true);
  const speech = Buffer.alloc(3200);
  for (let i = 0; i < 1600; i += 1) {
    speech.writeInt16LE(Math.round(0.3 * 32767 * Math.sin(i * 0.2)), i * 2);
  }
  const silence = Buffer.alloc(3200);
  for (let i = 0; i < 4; i += 1) mgr.feedPcm(speech);
  for (let i = 0; i < 9; i += 1) mgr.feedPcm(silence);

  await waitFor(() => events.some((e) => e.type === 'wakeDetected' && e.kind === 'wake'));
});

test('voiceAsrManager emits explicit non-silent error when cloud fails without offline model', async (t) => {
  const store = makeTempStore(t);
  const mock = await startMockWsServer(t, { failOnRunTask: true });
  const voiceSecrets = createVoiceSecrets(store.db, makeCipher());
  voiceSecrets.setApiKey('u1', 'mock-bad');

  const events = [];
  const mgr = createVoiceAsrManager({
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
      cancelDownload: () => {},
      deleteModel: async () => ({ deleted: true }),
    },
    offlineEngine: {
      probeRuntime: () => ({ available: false, reason: '未安装 sherpa-onnx-node' }),
      isReady: async () => false,
      dispose: () => {},
    },
    dashscopeUrl: mock.wsUrl,
    onEvent: (ev) => events.push(ev),
  });
  t.after(() => mgr.dispose());

  await mgr.start('u1', { phase: 'dictation' });
  await waitFor(() => events.some((e) => e.type === 'error' && e.code === 'CLOUD_FAILED_NO_OFFLINE'));
});

test('voiceAsrManager tracks main-process PCM/gate/VAD diagnostics and resets echoGated on stop', async (t) => {
  const store = makeTempStore(t);
  const voiceSecrets = createVoiceSecrets(store.db, makeCipher());
  const offlineEngine = createOfflineSenseVoiceEngine({
    recognizerFn: async () => '小周小周',
  });
  const mgr = createVoiceAsrManager({
    voiceSecrets,
    modelManager: {
      isModelReady: async () => true,
      getStatus: async () => ({
        modelReady: true,
        downloading: false,
        modelDir: '/tmp/mock',
        progress: 100,
        message: 'ready',
      }),
      cancelDownload: () => {},
      deleteModel: async () => ({ deleted: true }),
    },
    offlineEngine,
  });
  t.after(() => mgr.dispose());

  await mgr.start('u1', { phase: 'wake' });
  const speech = new Uint8Array(3200);
  const view = new DataView(speech.buffer);
  for (let i = 0; i < 1600; i += 1) {
    view.setInt16(i * 2, Math.round(0.25 * 32767 * Math.sin(i * 0.2)), true);
  }
  const silence = new Uint8Array(3200);

  // Gated frames are counted as dropped and never forwarded.
  mgr.setEchoGated(true);
  assert.equal(mgr.feedPcm(speech), false);
  mgr.setEchoGated(false);

  for (let i = 0; i < 4; i += 1) assert.equal(mgr.feedPcm(speech), true);
  for (let i = 0; i < 9; i += 1) assert.equal(mgr.feedPcm(silence), true);

  const st = await mgr.getStatus('u1');
  assert.equal(st.diagnostics.pcmFramesDroppedGated, 1);
  assert.equal(st.diagnostics.pcmFramesReceived, 13);
  assert.equal(st.diagnostics.pcmFramesForwardedLocal, 13);
  assert.equal(st.diagnostics.vadSegmentsEmitted, 1);
  assert.equal(st.diagnostics.echoGated, false);

  mgr.setEchoGated(true);
  await mgr.stop();
  const afterStop = await mgr.getStatus('u1');
  assert.equal(afterStop.diagnostics.echoGated, false);
});
