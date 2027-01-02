// Offline SenseVoice engine manager (D5C):
// - Pure JS RMS VAD endpointing with pre-roll matching Android SherpaAsrPlugin.java.
// - Homophone-tolerant wake-word detection: 小周小周 / 小周继续 (bare 继续 never matches).
// - Subprocess-isolated `sherpa-onnx-node` worker (injectable `recognizerFn` / `runtimeProbe`
//   for deterministic unit tests without requiring `.onnx` binaries).
import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = join(__dirname, 'offlineWorker.mjs');

/** Prefer app.asar.unpacked when packaged with asarUnpack so Node ESM fork loads cleanly. */
export function resolveWorkerScriptPath(scriptPath = WORKER_SCRIPT) {
  if (
    typeof scriptPath === 'string' &&
    scriptPath.includes('app.asar') &&
    !scriptPath.includes('app.asar.unpacked')
  ) {
    const unpacked = scriptPath.replace('app.asar', 'app.asar.unpacked');
    if (existsSync(unpacked)) return unpacked;
  }
  return scriptPath;
}

export const OFFLINE_SAMPLE_RATE = 16_000;
export const VAD_SPEECH_RMS = 0.015;
export const VAD_SILENCE_MS = 800;
export const VAD_SILENCE_SAMPLES_TO_END = Math.round((OFFLINE_SAMPLE_RATE * VAD_SILENCE_MS) / 1000); // 12800
export const MIN_SEGMENT_SAMPLES = Math.round(OFFLINE_SAMPLE_RATE / 4); // 4000 (250ms)
export const MAX_SEGMENT_SAMPLES = OFFLINE_SAMPLE_RATE * 30; // 480000 (30s)
export const PRE_ROLL_SAMPLES = Math.round(OFFLINE_SAMPLE_RATE / 4); // 4000 (250ms)

export function computeInt16Rms(samples) {
  if (!samples || samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i] / 32768;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Homophone-tolerant full four-char wake-word matcher (mirrors SherpaAsrPlugin.java).
 * Bare `继续` never matches to avoid false wakes during ordinary conversation.
 */
export function detectWakeWord(rawText) {
  if (typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const folded = trimmed
    .replace(/[\s，。,.、；;：:！!？?]/g, '')
    .replace(/[洲州粥]/g, '周');
  if (folded.includes('小周小周')) return { kind: 'wake', text: trimmed };
  if (folded.includes('小周继续')) return { kind: 'resume', text: trimmed };
  return null;
}

export function toInt16Array(input) {
  if (input instanceof Int16Array) return input;
  const buf = Buffer.isBuffer(input)
    ? input
    : input instanceof ArrayBuffer
      ? Buffer.from(input)
      : ArrayBuffer.isView(input)
        ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
        : Buffer.alloc(0);
  const count = Math.floor(buf.byteLength / 2);
  const out = new Int16Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = buf.readInt16LE(i * 2);
  }
  return out;
}

/**
 * Pure JS RMS VAD segmenter with 250ms pre-roll ring buffer.
 * Emits completed Int16Array speech segments via `onSegment(segment)`.
 */
export class RmsVadSegmenter {
  constructor({
    speechRms = VAD_SPEECH_RMS,
    silenceSamplesToEnd = VAD_SILENCE_SAMPLES_TO_END,
    minSegmentSamples = MIN_SEGMENT_SAMPLES,
    maxSegmentSamples = MAX_SEGMENT_SAMPLES,
    preRollSamples = PRE_ROLL_SAMPLES,
    onSegment = () => {},
  } = {}) {
    this.speechRms = speechRms;
    this.silenceSamplesToEnd = silenceSamplesToEnd;
    this.minSegmentSamples = minSegmentSamples;
    this.maxSegmentSamples = maxSegmentSamples;
    this.preRollSamples = preRollSamples;
    this.onSegment = onSegment;
    this.reset();
  }

  reset() {
    this._inSpeech = false;
    this._silenceSamples = 0;
    this._chunks = [];
    this._segmentLen = 0;
    this._preRoll = new Int16Array(this.preRollSamples);
    this._preRollLen = 0;
    this._preRollWrite = 0;
  }

  push(samples) {
    const pcm = toInt16Array(samples);
    if (pcm.length === 0) return;
    const rms = computeInt16Rms(pcm);

    if (!this._inSpeech) {
      if (rms >= this.speechRms) {
        this._inSpeech = true;
        this._silenceSamples = 0;
        this._chunks = [];
        this._segmentLen = 0;
        if (this._preRollLen > 0) {
          const pre = new Int16Array(this._preRollLen);
          const startIdx =
            (this._preRollWrite - this._preRollLen + this.preRollSamples) % this.preRollSamples;
          const first = Math.min(this._preRollLen, this.preRollSamples - startIdx);
          pre.set(this._preRoll.subarray(startIdx, startIdx + first), 0);
          const second = this._preRollLen - first;
          if (second > 0) {
            pre.set(this._preRoll.subarray(0, second), first);
          }
          this._chunks.push(pre);
          this._segmentLen += pre.length;
          this._preRollLen = 0;
          this._preRollWrite = 0;
        }
        this._appendToSegment(pcm);
      } else {
        for (let i = 0; i < pcm.length; i += 1) {
          this._preRoll[this._preRollWrite] = pcm[i];
          this._preRollWrite = (this._preRollWrite + 1) % this.preRollSamples;
          if (this._preRollLen < this.preRollSamples) this._preRollLen += 1;
        }
      }
      return;
    }

    this._appendToSegment(pcm);
    if (rms >= this.speechRms) {
      this._silenceSamples = 0;
    } else {
      this._silenceSamples += pcm.length;
    }

    if (
      this._silenceSamples >= this.silenceSamplesToEnd ||
      this._segmentLen >= this.maxSegmentSamples
    ) {
      this._emitAndReset();
    }
  }

  flush() {
    if (this._inSpeech && this._segmentLen >= this.minSegmentSamples) {
      this._emitAndReset();
    } else {
      this.reset();
    }
  }

  _appendToSegment(pcm) {
    const remaining = this.maxSegmentSamples - this._segmentLen;
    if (remaining <= 0) return;
    const slice = pcm.length <= remaining ? pcm : pcm.subarray(0, remaining);
    this._chunks.push(new Int16Array(slice));
    this._segmentLen += slice.length;
  }

  _emitAndReset() {
    const len = this._segmentLen;
    const chunks = this._chunks;
    this.reset();
    if (len < this.minSegmentSamples) return;
    const combined = new Int16Array(len);
    let offset = 0;
    for (const c of chunks) {
      combined.set(c, offset);
      offset += c.length;
    }
    this.onSegment(combined);
  }
}

function defaultRuntimeProbe() {
  const req = createRequire(import.meta.url);
  try {
    req.resolve('sherpa-onnx-node');
    return { available: true, reason: '' };
  } catch {
    return {
      available: false,
      reason: '未安装原生离线推理依赖 sherpa-onnx-node（仅云端识别可用；安装后可启用离线 SenseVoice 唤醒与断网回退）',
    };
  }
}

export function createOfflineSenseVoiceEngine({
  modelManager,
  runtimeProbe = defaultRuntimeProbe,
  recognizerFn = null,
  workerScript = WORKER_SCRIPT,
  numThreads = 2,
} = {}) {
  let child = null;
  let workerReady = false;
  let workerState = 'idle';
  let lastError = '';
  let initPromise = null;
  let nextReqId = 1;
  const pending = new Map();
  let queue = Promise.resolve();
  let cachedProbe = null;

  function getDiagnostics() {
    return {
      workerState,
      lastError,
    };
  }

  function probeRuntime({ refresh = false } = {}) {
    if (recognizerFn) {
      return { available: true, reason: 'injected' };
    }
    if (!cachedProbe || refresh) {
      cachedProbe = runtimeProbe();
    }
    return cachedProbe;
  }

  async function isReady() {
    const probe = probeRuntime();
    if (!probe.available) return false;
    if (modelManager) {
      return Boolean(await modelManager.isModelReady());
    }
    return Boolean(recognizerFn);
  }

  async function ensureWorker() {
    if (recognizerFn) return true;
    if (workerReady && child) return true;
    if (initPromise) return initPromise;

    initPromise = (async () => {
      const probe = probeRuntime();
      if (!probe.available) {
        throw new Error(probe.reason || '未安装 sherpa-onnx-node');
      }
      if (!modelManager || !(await modelManager.isModelReady())) {
        throw new Error('离线语音模型未下载或 SHA-256 校验未通过');
      }
      const { modelPath, tokensPath } = modelManager.getModelPaths();
      const resolvedScript = resolveWorkerScriptPath(workerScript);
      const proc = fork(resolvedScript, [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      child = proc;

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('离线推理进程启动超时'));
        }, 20_000);
        timer.unref?.();

        const onMessage = (msg) => {
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'ready') {
            clearTimeout(timer);
            workerReady = true;
            workerState = 'ready';
            lastError = '';
            resolve();
          } else if (msg.type === 'unavailable' || msg.type === 'error') {
            clearTimeout(timer);
            const errMsg = msg.reason || msg.message || '离线识别器初始化失败';
            workerState = 'error';
            lastError = errMsg;
            reject(new Error(errMsg));
          }
        };
        const onExit = (code) => {
          clearTimeout(timer);
          if (!workerReady) {
            const errMsg = `离线推理进程异常退出（code=${code}）`;
            workerState = 'error';
            lastError = errMsg;
            reject(new Error(errMsg));
          }
        };
        const onError = (err) => {
          clearTimeout(timer);
          if (!workerReady) {
            const errMsg = err instanceof Error ? err.message : '离线推理进程启动失败';
            workerState = 'error';
            lastError = errMsg;
            reject(new Error(errMsg));
          }
        };
        proc.on('message', onMessage);
        proc.once('exit', onExit);
        proc.once('error', onError);
        proc.send({ type: 'init', modelPath, tokensPath, numThreads });
      });

      proc.on('message', (msg) => {
        if (!msg || typeof msg !== 'object' || typeof msg.id !== 'number') return;
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (msg.type === 'result') entry.resolve(String(msg.text || ''));
        else entry.reject(new Error(msg.message || '离线识别失败'));
      });
      proc.on('exit', () => {
        workerReady = false;
        workerState = 'idle';
        child = null;
        for (const [, entry] of pending) {
          entry.reject(new Error('离线推理进程已退出'));
        }
        pending.clear();
      });
      return true;
    })();

    try {
      return await initPromise;
    } catch (err) {
      dispose();
      throw err;
    } finally {
      initPromise = null;
    }
  }

  function recognizePcm16(pcmInput) {
    const pcm = toInt16Array(pcmInput);
    if (pcm.length === 0) return Promise.resolve('');
    const task = queue.then(async () => {
      if (recognizerFn) {
        return String((await recognizerFn(pcm)) || '').trim();
      }
      await ensureWorker();
      if (!child) throw new Error('离线推理进程不可用');
      const id = nextReqId;
      nextReqId += 1;
      const buf = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.send({
          type: 'recognize',
          id,
          pcmBase64: buf.toString('base64'),
          sampleRate: OFFLINE_SAMPLE_RATE,
        });
      });
    });
    queue = task.catch(() => undefined);
    return task;
  }

  function dispose() {
    workerReady = false;
    workerState = 'idle';
    initPromise = null;
    for (const [, entry] of pending) {
      entry.reject(new Error('离线识别器已关闭'));
    }
    pending.clear();
    if (child) {
      const proc = child;
      child = null;
      try {
        proc.send({ type: 'shutdown' });
      } catch {
        // ignore
      }
      const killTimer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }, 500);
      killTimer.unref?.();
    }
  }

  return {
    probeRuntime,
    isReady,
    ensureReady: ensureWorker,
    recognizePcm16,
    getDiagnostics,
    dispose,
  };
}
