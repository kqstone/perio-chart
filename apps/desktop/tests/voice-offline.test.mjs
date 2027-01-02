import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createOfflineModelManager } from '../voice/offlineModelManager.mjs';
import {
  OFFLINE_SAMPLE_RATE,
  RmsVadSegmenter,
  detectWakeWord,
  resolveWorkerScriptPath,
} from '../voice/offlineSenseVoiceEngine.mjs';

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'perio-voice-offline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makePcmTone(sampleCount, amplitude = 0.2) {
  const out = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    out[i] = Math.round(amplitude * 32767 * Math.sin((2 * Math.PI * 440 * i) / OFFLINE_SAMPLE_RATE));
  }
  return out;
}

test('offlineModelManager verifies SHA-256, fails over across mirrors, reports progress, and deletes cleanly', async (t) => {
  const dir = makeTempDir(t);
  const payload = Buffer.from('mock-sensevoice-model-bytes-1234567890');
  const expected = sha256(payload);
  const calledUrls = [];

  const mockFetch = async (url) => {
    calledUrls.push(url);
    if (url.includes('mirror-fail')) {
      return new Response('not found', { status: 404 });
    }
    if (url.includes('mirror-badsha')) {
      return new Response(Buffer.from('corrupted-bytes'), { status: 200 });
    }
    return new Response(payload, { status: 200 });
  };

  const mgr = createOfflineModelManager({
    userDataDir: dir,
    fetchImpl: mockFetch,
    retryDelayMs: 0,
    retriesPerMirror: 1,
    components: [
      {
        fileName: 'model.int8.onnx',
        expectedSha256: [expected],
        approxBytes: payload.length,
        urls: [
          'https://mirror-fail.local/model.onnx',
          'https://mirror-badsha.local/model.onnx',
          'https://mirror-ok.local/model.onnx',
        ],
      },
    ],
  });

  assert.equal(await mgr.isModelReady(), false);
  const progresses = [];
  const res = await mgr.downloadModel((ev) => progresses.push(ev));
  assert.equal(res.ready, true);
  assert.equal(await mgr.isModelReady(), true);
  assert.equal(calledUrls.length, 3);
  assert.equal(progresses[progresses.length - 1].progress, 100);
  assert.equal(progresses[progresses.length - 1].ready, true);
  assert.equal(existsSync(join(mgr.modelDir, 'model.int8.onnx.tmp')), false);

  await mgr.deleteModel();
  assert.equal(await mgr.isModelReady(), false);
});

test('offlineModelManager rejects SHA-256 mismatch and removes .tmp file', async (t) => {
  const dir = makeTempDir(t);
  const mgr = createOfflineModelManager({
    userDataDir: dir,
    retryDelayMs: 0,
    retriesPerMirror: 1,
    fetchImpl: async () => new Response(Buffer.from('tampered'), { status: 200 }),
    components: [
      {
        fileName: 'tokens.txt',
        expectedSha256: ['0'.repeat(64)],
        approxBytes: 8,
        urls: ['https://mirror-a.local/tokens.txt'],
      },
    ],
  });

  const events = [];
  const res = await mgr.downloadModel((ev) => events.push(ev));
  assert.equal(res.ready, false);
  assert.ok(res.error);
  assert.equal(await mgr.isModelReady(), false);
  assert.equal(existsSync(join(mgr.modelDir, 'tokens.txt.tmp')), false);
  assert.equal(events[events.length - 1].progress, -1);
});

test('detectWakeWord matches homophones and never triggers on bare 继续', () => {
  assert.deepEqual(detectWakeWord('小周小周'), { kind: 'wake', text: '小周小周' });
  assert.deepEqual(detectWakeWord('小洲，小州！'), { kind: 'wake', text: '小洲，小州！' });
  assert.deepEqual(detectWakeWord('小粥继续'), { kind: 'resume', text: '小粥继续' });
  assert.equal(detectWakeWord('继续'), null);
  assert.equal(detectWakeWord('继续下一个牙位'), null);
  assert.equal(detectWakeWord('右上六 323'), null);
});

test('RmsVadSegmenter emits speech segments with pre-roll and resets cleanly on echo gate', () => {
  const segments = [];
  const vad = new RmsVadSegmenter({
    onSegment: (seg) => segments.push(seg),
  });

  const silence = new Int16Array(1600); // 100ms
  const speech = makePcmTone(1600, 0.25); // 100ms

  // 200ms pre-roll silence + 400ms speech + 900ms trailing silence -> 1 segment
  vad.push(silence);
  vad.push(silence);
  for (let i = 0; i < 4; i += 1) vad.push(speech);
  for (let i = 0; i < 9; i += 1) vad.push(silence);
  assert.equal(segments.length, 1);
  assert.ok(segments[0].length >= 4000);

  // Echo-gate reset drops in-progress speech so TTS never triggers a segment.
  for (let i = 0; i < 4; i += 1) vad.push(speech);
  vad.reset();
  for (let i = 0; i < 9; i += 1) vad.push(silence);
  assert.equal(segments.length, 1);
});

test('resolveWorkerScriptPath prefers app.asar.unpacked when present on disk', (t) => {
  const dir = makeTempDir(t);
  const unpackedDir = join(dir, 'app.asar.unpacked', 'voice');
  mkdirSync(unpackedDir, { recursive: true });
  const unpackedFile = join(unpackedDir, 'offlineWorker.mjs');
  writeFileSync(unpackedFile, '// worker\n');

  const asarPath = join(dir, 'app.asar', 'voice', 'offlineWorker.mjs');
  assert.equal(resolveWorkerScriptPath(asarPath), unpackedFile);

  const missingPath = join(dir, 'other', 'app.asar', 'voice', 'offlineWorker.mjs');
  assert.equal(resolveWorkerScriptPath(missingPath), missingPath);
});
