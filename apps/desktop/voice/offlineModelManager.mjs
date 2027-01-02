// On-demand downloader and SHA-256 verifier for the offline Sherpa-ONNX
// SenseVoice int8 model (~240MB). Model files live under userData/voice-models/
// and are NEVER bundled in the installer or committed to the repository.
// Hashes and mirrors match Android's AsrModelDownloader.java exactly.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

export const SENSE_VOICE_UPSTREAM_NAME =
  'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17';
export const SENSE_VOICE_MODEL_SUBDIR = join('voice-models', SENSE_VOICE_UPSTREAM_NAME);
export const SENSE_VOICE_MODEL_FILENAME = 'model.int8.onnx';
export const SENSE_VOICE_TOKENS_FILENAME = 'tokens.txt';

const HF_MIRROR_BASE = `https://hf-mirror.com/csukuangfj/${SENSE_VOICE_UPSTREAM_NAME}/resolve/main/`;
const HF_BASE = `https://huggingface.co/csukuangfj/${SENSE_VOICE_UPSTREAM_NAME}/resolve/main/`;
const MODELSCOPE_BASE =
  'https://www.modelscope.cn/api/v1/models/xiaowangge/sherpa-onnx-sense-voice-small/repo?Revision=master&FilePath=';

export const DEFAULT_MODEL_COMPONENTS = Object.freeze([
  Object.freeze({
    fileName: SENSE_VOICE_TOKENS_FILENAME,
    expectedSha256: Object.freeze([
      'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
    ]),
    approxBytes: 315_894,
    urls: Object.freeze([
      `${MODELSCOPE_BASE}${SENSE_VOICE_TOKENS_FILENAME}`,
      `${HF_MIRROR_BASE}${SENSE_VOICE_TOKENS_FILENAME}`,
      `${HF_BASE}${SENSE_VOICE_TOKENS_FILENAME}`,
    ]),
  }),
  Object.freeze({
    fileName: SENSE_VOICE_MODEL_FILENAME,
    expectedSha256: Object.freeze([
      '6887cdd6fc94c3e4cb5aea8b62dead45229643708d20b8ec8a4a736dfb45f6af',
      'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
    ]),
    approxBytes: 239_233_841,
    urls: Object.freeze([
      `${MODELSCOPE_BASE}model_q8.onnx`,
      `${HF_MIRROR_BASE}${SENSE_VOICE_MODEL_FILENAME}`,
      `${HF_BASE}${SENSE_VOICE_MODEL_FILENAME}`,
    ]),
  }),
]);

export async function sha256FileHex(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export async function verifyFileSha256(filePath, expectedHexes) {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size <= 0) return false;
    const actual = (await sha256FileHex(filePath)).toLowerCase();
    return expectedHexes.some((h) => String(h).toLowerCase() === actual);
  } catch {
    return false;
  }
}

export function createOfflineModelManager({
  userDataDir,
  components = DEFAULT_MODEL_COMPONENTS,
  fetchImpl = globalThis.fetch,
  retryDelayMs = 1500,
  retriesPerMirror = 2,
} = {}) {
  if (!userDataDir) {
    throw new Error('userDataDir is required for offlineModelManager');
  }
  const modelDir = join(userDataDir, SENSE_VOICE_MODEL_SUBDIR);
  let downloading = false;
  let activeAbort = null;
  let lastProgress = 0;
  let lastMessage = '';

  function getModelPaths() {
    return {
      modelDir,
      modelPath: join(modelDir, SENSE_VOICE_MODEL_FILENAME),
      tokensPath: join(modelDir, SENSE_VOICE_TOKENS_FILENAME),
    };
  }

  async function isModelReady() {
    for (const comp of components) {
      const target = join(modelDir, comp.fileName);
      if (!existsSync(target)) return false;
      const ok = await verifyFileSha256(target, comp.expectedSha256);
      if (!ok) return false;
    }
    return true;
  }

  async function getStatus() {
    const ready = await isModelReady();
    const totalApproxBytes = components.reduce((acc, c) => acc + c.approxBytes, 0);
    return {
      modelReady: ready,
      downloading,
      modelDir,
      progress: downloading ? lastProgress : ready ? 100 : 0,
      message: downloading
        ? lastMessage
        : ready
          ? '离线语音模型已校验就绪'
          : '离线语音模型未下载（约 240MB，按需下载）',
      approxBytes: totalApproxBytes,
    };
  }

  async function sleep(ms, signal) {
    if (ms <= 0) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      timer.unref?.();
      const onAbort = () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('已取消下载'), { name: 'AbortError' }));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  async function downloadSingleFile(url, tmpPath, baseBytes, totalBytes, comp, emit, signal) {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal,
      headers: {
        'User-Agent': 'PerioChartDesktop/0.1.0',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    if (!res.body) {
      throw new Error('响应体为空');
    }

    const hash = createHash('sha256');
    const out = createWriteStream(tmpPath);
    let fileBytes = 0;
    let lastPct = -1;

    try {
      const nodeStream =
        typeof res.body.getReader === 'function' ? Readable.fromWeb(res.body) : res.body;
      for await (const chunk of nodeStream) {
        if (signal?.aborted) {
          throw Object.assign(new Error('已取消下载'), { name: 'AbortError' });
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        hash.update(buf);
        if (!out.write(buf)) {
          await new Promise((resolve) => out.once('drain', resolve));
        }
        fileBytes += buf.length;
        const pct = Math.min(99, Math.max(0, Math.floor(((baseBytes + fileBytes) * 100) / totalBytes)));
        if (pct !== lastPct) {
          lastPct = pct;
          emit({
            progress: pct,
            message: `正在下载 ${comp.fileName} (${pct}%)...`,
            ready: false,
            downloadedBytes: baseBytes + fileBytes,
            totalBytes,
          });
        }
      }
      await new Promise((resolve, reject) => {
        out.end((err) => (err ? reject(err) : resolve()));
      });
      return hash.digest('hex').toLowerCase();
    } catch (err) {
      out.destroy();
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  async function downloadModel(onProgress = () => {}) {
    if (downloading) {
      throw Object.assign(new Error('离线语音模型正在下载中'), { code: 'DOWNLOAD_IN_PROGRESS' });
    }
    downloading = true;
    activeAbort = new AbortController();
    const { signal } = activeAbort;
    const totalBytes = Math.max(
      1,
      components.reduce((acc, c) => acc + c.approxBytes, 0),
    );

    const emit = (ev) => {
      lastProgress = ev.progress;
      lastMessage = ev.message;
      onProgress(ev);
    };

    try {
      await mkdir(modelDir, { recursive: true });
      if (await isModelReady()) {
        emit({
          progress: 100,
          message: '离线语音模型已校验就绪',
          ready: true,
          downloadedBytes: totalBytes,
          totalBytes,
        });
        return { ready: true, modelDir };
      }

      let completedBytes = 0;
      emit({
        progress: 0,
        message: '开始下载离线语音模型 (0%)...',
        ready: false,
        downloadedBytes: 0,
        totalBytes,
      });

      for (const comp of components) {
        if (signal.aborted) {
          emit({
            progress: -1,
            message: '已取消下载离线语音模型',
            ready: false,
            downloadedBytes: completedBytes,
            totalBytes,
          });
          return { ready: false, cancelled: true, modelDir };
        }
        const targetFile = join(modelDir, comp.fileName);
        if (existsSync(targetFile) && (await verifyFileSha256(targetFile, comp.expectedSha256))) {
          completedBytes += comp.approxBytes;
          const pct = Math.min(99, Math.floor((completedBytes * 100) / totalBytes));
          emit({
            progress: pct,
            message: `已校验 ${comp.fileName} (${pct}%)`,
            ready: false,
            downloadedBytes: completedBytes,
            totalBytes,
          });
          continue;
        }

        let ok = false;
        let lastErr = '';
        for (const url of comp.urls) {
          if (signal.aborted) break;
          for (let attempt = 0; attempt < retriesPerMirror && !ok; attempt += 1) {
            if (signal.aborted) break;
            if (attempt > 0) {
              try {
                await sleep(retryDelayMs, signal);
              } catch {
                break;
              }
            }
            const tmpPath = join(modelDir, `${comp.fileName}.tmp`);
            await rm(tmpPath, { force: true }).catch(() => undefined);
            try {
              const digest = await downloadSingleFile(
                url,
                tmpPath,
                completedBytes,
                totalBytes,
                comp,
                emit,
                signal,
              );
              const matched = comp.expectedSha256.some(
                (h) => String(h).toLowerCase() === digest,
              );
              if (!matched) {
                lastErr = 'SHA-256 校验失败';
                await rm(tmpPath, { force: true }).catch(() => undefined);
                continue;
              }
              await rename(tmpPath, targetFile);
              ok = true;
              break;
            } catch (err) {
              await rm(tmpPath, { force: true }).catch(() => undefined);
              if (err?.name === 'AbortError' || signal.aborted) {
                break;
              }
              lastErr = err instanceof Error ? err.message : String(err);
            }
          }
          if (ok) break;
        }

        if (signal.aborted) {
          emit({
            progress: -1,
            message: '已取消下载离线语音模型',
            ready: false,
            downloadedBytes: completedBytes,
            totalBytes,
          });
          return { ready: false, cancelled: true, modelDir };
        }
        if (!ok) {
          const msg = `下载 ${comp.fileName} 失败（${lastErr || '请检查网络后重试'}），云端失败时将无法回退离线识别`;
          emit({
            progress: -1,
            message: msg,
            ready: false,
            downloadedBytes: completedBytes,
            totalBytes,
          });
          return { ready: false, error: msg, modelDir };
        }
        completedBytes += comp.approxBytes;
      }

      emit({
        progress: 100,
        message: '离线语音模型下载并校验完成',
        ready: true,
        downloadedBytes: totalBytes,
        totalBytes,
      });
      return { ready: true, modelDir };
    } finally {
      downloading = false;
      activeAbort = null;
    }
  }

  function cancelDownload() {
    if (activeAbort) {
      activeAbort.abort();
      return { cancelled: true };
    }
    return { cancelled: false };
  }

  async function deleteModel() {
    cancelDownload();
    await rm(modelDir, { recursive: true, force: true });
    lastProgress = 0;
    lastMessage = '';
    return { deleted: true };
  }

  return {
    modelDir,
    getModelPaths,
    isModelReady,
    getStatus,
    downloadModel,
    cancelDownload,
    deleteModel,
  };
}
