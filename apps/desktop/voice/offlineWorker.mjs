// Isolated child-process worker for offline Sherpa-ONNX SenseVoice inference.
// Running the native ONNX addon outside Electron main keeps crashes or CPU
// spikes from blocking or tearing down the main process / SQLite database.
//
// IPC protocol (parent <-> child):
//   parent -> { type: 'probe' }
//   child  -> { type: 'probeResult', available: boolean, reason?: string }
//   parent -> { type: 'init', modelPath: string, tokensPath: string, numThreads?: number }
//   child  -> { type: 'ready' } | { type: 'unavailable', reason: string } | { type: 'error', message: string }
//   parent -> { type: 'recognize', id: number, pcmBase64: string, sampleRate: number }
//   child  -> { type: 'result', id: number, text: string } | { type: 'error', id: number, message: string }
//   parent -> { type: 'shutdown' }
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let sherpa = null;
let recognizer = null;

function send(msg) {
  if (typeof process.send === 'function') {
    process.send(msg);
  }
}

function loadSherpa() {
  if (sherpa) return { ok: true, mod: sherpa };
  try {
    sherpa = require('sherpa-onnx-node');
    return { ok: true, mod: sherpa };
  } catch (err) {
    return {
      ok: false,
      reason: `未安装 sherpa-onnx-node 原生推理依赖（${err?.code || 'MODULE_NOT_FOUND'}）`,
    };
  }
}

function initRecognizer({ modelPath, tokensPath, numThreads = 2 }) {
  const loaded = loadSherpa();
  if (!loaded.ok) {
    send({ type: 'unavailable', reason: loaded.reason });
    return;
  }
  const mod = loaded.mod;
  try {
    if (typeof mod.OfflineRecognizer !== 'function') {
      send({ type: 'unavailable', reason: 'sherpa-onnx-node 缺少 OfflineRecognizer 导出' });
      return;
    }
    const config = {
      featConfig: {
        sampleRate: 16000,
        featureDim: 80,
      },
      modelConfig: {
        senseVoice: {
          model: modelPath,
          tokens: tokensPath,
          language: 'zh',
          useInverseTextNormalization: 1,
        },
        tokens: tokensPath,
        numThreads,
        provider: 'cpu',
        debug: 0,
      },
    };
    recognizer = new mod.OfflineRecognizer(config);
    send({ type: 'ready' });
  } catch (err) {
    send({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

function recognize({ id, pcmBase64, sampleRate = 16000 }) {
  if (!recognizer) {
    send({ type: 'error', id, message: '离线识别器尚未初始化' });
    return;
  }
  try {
    const buf = Buffer.from(pcmBase64, 'base64');
    const sampleCount = Math.floor(buf.byteLength / 2);
    if (sampleCount <= 0) {
      send({ type: 'result', id, text: '' });
      return;
    }
    const samples = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i += 1) {
      samples[i] = buf.readInt16LE(i * 2) / 32768;
    }
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate, samples });
    recognizer.decode(stream);
    const out = recognizer.getResult(stream);
    const text = typeof out === 'string' ? out.trim() : String(out?.text || '').trim();
    send({ type: 'result', id, text });
  } catch (err) {
    send({
      type: 'error',
      id,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

process.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'probe': {
      const loaded = loadSherpa();
      send({
        type: 'probeResult',
        available: loaded.ok,
        ...(loaded.ok ? {} : { reason: loaded.reason }),
      });
      break;
    }
    case 'init':
      initRecognizer(msg);
      break;
    case 'recognize':
      recognize(msg);
      break;
    case 'shutdown':
      recognizer = null;
      process.exit(0);
      break;
    default:
      break;
  }
});
