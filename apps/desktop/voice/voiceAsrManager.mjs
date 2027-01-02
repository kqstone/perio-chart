// Electron main-process voice ASR orchestrator (D4A + D5C):
// 1. Direct Bailian Paraformer-realtime-v2 WS using safeStorage-encrypted key.
// 2. Optional server-relay WS channel reusing the bound sync server OAuth token.
// 3. Offline SenseVoice local fallback & wake-word watch (小周小周 / 小周继续).
//
// Privacy & security guarantees:
// - Plaintext API keys, OAuth tokens, and tickets NEVER leave the main process.
// - No raw PCM, transcripts, or secrets are ever logged or written to disk.
// - Entering pause / wake watch physically closes cloud/relay WS immediately.
import { randomUUID } from 'node:crypto';
import {
  RmsVadSegmenter,
  computeInt16Rms,
  detectWakeWord,
  toInt16Array,
} from './offlineSenseVoiceEngine.mjs';
import { createWebSocket, DEFAULT_MAX_QUEUED_BYTES } from './wsClient.mjs';

export const DASHSCOPE_ASR_WS_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/inference/';
export const DASHSCOPE_ASR_MODEL = 'paraformer-realtime-v2';
export const DASHSCOPE_VOCABULARY_ID = 'vocab-perio4-dd2cacae4dac4e349ae27dd75fca0643';
export const DASHSCOPE_SAMPLE_RATE = 16000;

function buildRunTaskFrame(taskId, vocabularyId = DASHSCOPE_VOCABULARY_ID) {
  return {
    header: {
      action: 'run-task',
      task_id: taskId,
      streaming: 'duplex',
    },
    payload: {
      task_group: 'audio',
      task: 'asr',
      function: 'recognition',
      model: DASHSCOPE_ASR_MODEL,
      parameters: {
        format: 'pcm',
        sample_rate: DASHSCOPE_SAMPLE_RATE,
        punctuation_prediction_enabled: true,
        inverse_text_normalization_enabled: true,
        vocabulary_id: vocabularyId,
      },
      input: {},
    },
  };
}

function buildFinishTaskFrame(taskId) {
  return {
    header: {
      action: 'finish-task',
      task_id: taskId,
      streaming: 'duplex',
    },
    payload: { input: {} },
  };
}

function parseServerFrame(raw) {
  let root;
  try {
    root = JSON.parse(raw);
    if (!root || typeof root !== 'object') return { type: 'ignored' };
  } catch {
    return { type: 'ignored' };
  }
  const header = root.header && typeof root.header === 'object' ? root.header : null;
  const event = typeof header?.event === 'string' ? header.event : '';
  switch (event) {
    case 'task-started':
      return { type: 'started' };
    case 'result-generated': {
      const sentence = root.payload?.output?.sentence;
      const text = typeof sentence?.text === 'string' ? sentence.text.trim() : '';
      if (!text) return { type: 'ignored' };
      return sentence.sentence_end === true
        ? { type: 'segment', text }
        : { type: 'partial', text };
    }
    case 'task-failed': {
      const code = typeof header?.error_code === 'string' ? header.error_code : 'TASK_FAILED';
      const rawMsg = typeof header?.error_message === 'string' ? header.error_message : '';
      if (code.includes('AllocationQuota') || rawMsg.toLowerCase().includes('quota')) {
        return {
          type: 'error',
          code: code || 'AllocationQuota',
          message: `百炼额度已用完（${code}）`,
        };
      }
      return {
        type: 'error',
        code,
        message: `云端语音识别失败（${code}）${rawMsg ? `: ${rawMsg}` : ''}`,
      };
    }
    case 'task-finished':
      return { type: 'finished' };
    default:
      return { type: 'ignored' };
  }
}

function toWsOrigin(serverOrigin) {
  const parsed = new URL(serverOrigin);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return parsed.origin;
}

export function createVoiceAsrManager({
  voiceSecrets,
  modelManager,
  offlineEngine,
  syncStore = null,
  syncAuth = null,
  wsFactory = createWebSocket,
  fetchImpl = globalThis.fetch,
  dashscopeUrl = DASHSCOPE_ASR_WS_URL,
  vocabularyId = DASHSCOPE_VOCABULARY_ID,
  onEvent = () => {},
} = {}) {
  let listening = false;
  let activeMode = 'cloud';
  let voicePhase = 'dictation';
  let echoGated = false;
  let activeUserId = null;
  let sessionSeq = 0;
  let segmentSeq = 1;
  let lastSegmentText = '';

  let ws = null;
  let wsTaskId = null;
  let wsTaskStarted = false;
  let wsState = 'none';
  let pendingPcmChunks = [];
  let pendingPcmBytes = 0;
  let cloudFailedThisEntry = false;
  let finishWaiter = null;

  // Minimal privacy-safe diagnostics (never stores audio samples or secrets).
  let pcmFramesReceived = 0;
  let pcmFramesDroppedGated = 0;
  let pcmFramesForwardedCloud = 0;
  let pcmFramesForwardedLocal = 0;
  let vadSegmentsEmitted = 0;
  let lastMainRms = 0;
  let lastError = '';

  const vad = new RmsVadSegmenter({
    onSegment: (pcm) => {
      vadSegmentsEmitted += 1;
      void handleOfflineSegment(pcm);
    },
  });

  function emit(ev) {
    onEvent(ev);
  }

  function clearPendingPcm() {
    pendingPcmChunks = [];
    pendingPcmBytes = 0;
  }

  function closeWs() {
    if (finishWaiter) {
      finishWaiter.resolve();
      finishWaiter = null;
    }
    wsTaskStarted = false;
    wsTaskId = null;
    wsState = 'none';
    clearPendingPcm();
    if (ws) {
      const target = ws;
      ws = null;
      try {
        target.removeAllListeners?.();
        target.close(1000, 'paused');
      } catch {
        // ignore
      }
    }
  }

  function getSyncBinding(userId) {
    if (!syncStore || !userId) return null;
    try {
      const binding = syncStore.getBinding(userId);
      if (binding && binding.state !== 'unbound' && binding.server_origin) {
        return binding;
      }
    } catch {
      return null;
    }
    return null;
  }

  async function checkServerRelayStatus(userId) {
    const binding = getSyncBinding(userId);
    if (!binding) {
      return { bound: false, available: false, reason: '未绑定同步服务器' };
    }
    if (!syncAuth || typeof syncAuth.getAccessToken !== 'function') {
      return { bound: true, available: false, reason: '同步认证模块不可用' };
    }
    try {
      const token = await syncAuth.getAccessToken(userId);
      const res = await fetchImpl(`${binding.server_origin}/api/v1/voice/status`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        return { bound: true, available: false, reason: `服务器语音状态不可用（HTTP ${res.status}）` };
      }
      const data = await res.json();
      return {
        bound: true,
        available: Boolean(data?.available),
        reason: typeof data?.reason === 'string' ? data.reason : '',
        dailyRemainingSeconds:
          typeof data?.dailyRemainingSeconds === 'number' ? data.dailyRemainingSeconds : undefined,
        dailyLimitSeconds:
          typeof data?.dailyLimitSeconds === 'number' ? data.dailyLimitSeconds : undefined,
      };
    } catch {
      return { bound: true, available: false, reason: '无法连接同步服务器语音状态接口' };
    }
  }

  async function getStatus(userId, { checkServer = false } = {}) {
    const cloudKeySet = userId ? voiceSecrets.hasApiKey(userId) : false;
    const channelMode = userId ? voiceSecrets.getChannelMode(userId) : 'direct';
    const binding = getSyncBinding(userId);
    const serverSyncBound = Boolean(binding);

    let serverRelayAvailable = false;
    let serverRelayReason = serverSyncBound ? '可复用已绑定服务器语音通道' : '未绑定同步服务器';
    let dailyRemainingSeconds;
    let dailyLimitSeconds;

    if (serverSyncBound && (checkServer || channelMode === 'server_relay')) {
      const relay = await checkServerRelayStatus(userId);
      serverRelayAvailable = relay.available;
      serverRelayReason = relay.reason || (relay.available ? '服务器语音通道就绪' : '服务器语音通道未开通');
      dailyRemainingSeconds = relay.dailyRemainingSeconds;
      dailyLimitSeconds = relay.dailyLimitSeconds;
    }

    const modelStatus = await modelManager.getStatus();
    const runtime = offlineEngine.probeRuntime();
    const offlineReady = Boolean(modelStatus.modelReady && runtime.available);
    const cloudReady =
      channelMode === 'server_relay'
        ? serverSyncBound && (checkServer ? serverRelayAvailable : true)
        : cloudKeySet;

    return {
      supported: true,
      listening,
      mode: activeMode,
      voicePhase,
      cloudReady,
      cloudKeySet,
      channelMode,
      serverSyncBound,
      serverRelayAvailable,
      serverRelayReason,
      dailyRemainingSeconds,
      dailyLimitSeconds,
      modelReady: modelStatus.modelReady,
      downloading: modelStatus.downloading,
      downloadProgress: modelStatus.progress,
      downloadMessage: modelStatus.message,
      modelDir: modelStatus.modelDir,
      runtimeAvailable: runtime.available,
      runtimeReason: runtime.reason || '',
      wakeWatchAvailable: offlineReady,
      diagnostics: {
        pcmFramesReceived,
        pcmFramesDroppedGated,
        pcmFramesForwardedCloud,
        pcmFramesForwardedLocal,
        vadSegmentsEmitted,
        lastMainRms,
        echoGated,
        wsState,
        offlineWorkerState: offlineEngine.getDiagnostics?.().workerState ?? 'idle',
        offlineLastError: offlineEngine.getDiagnostics?.().lastError ?? '',
        lastError,
      },
    };
  }

  function setApiKey(userId, apiKey) {
    const res = voiceSecrets.setApiKey(userId, apiKey);
    const channelMode = voiceSecrets.getChannelMode(userId);
    const cloudReady = channelMode === 'direct' ? res.cloudKeySet : Boolean(getSyncBinding(userId));
    return { cloudKeySet: res.cloudKeySet, cloudReady };
  }

  function setChannelMode(userId, mode) {
    const saved = voiceSecrets.setChannelMode(userId, mode);
    return { channelMode: saved };
  }

  async function handleOfflineSegment(pcm) {
    const mySeq = sessionSeq;
    if (!listening || echoGated) return;
    let text = '';
    try {
      text = await offlineEngine.recognizePcm16(pcm);
    } catch (err) {
      if (mySeq !== sessionSeq || !listening) return;
      if (voicePhase === 'dictation') {
        emit({
          type: 'error',
          code: 'OFFLINE_ASR_ERROR',
          message: err instanceof Error ? err.message : '离线识别异常',
        });
      }
      return;
    }
    if (mySeq !== sessionSeq || !listening || echoGated) return;
    const trimmed = String(text || '').trim();
    if (!trimmed) return;

    if (voicePhase === 'wake') {
      const hit = detectWakeWord(trimmed);
      if (hit) {
        emit({ type: 'wakeDetected', kind: hit.kind, text: hit.text });
      }
      return;
    }

    lastSegmentText = trimmed;
    emit({ type: 'segment', text: trimmed, seq: segmentSeq++ });
  }

  async function switchToLocalFallback(reasonMessage) {
    const mySeq = sessionSeq;
    closeWs();
    cloudFailedThisEntry = true;
    const offlineOk = await offlineEngine.isReady();
    if (mySeq !== sessionSeq || !listening || voicePhase !== 'dictation') return;
    if (offlineOk) {
      activeMode = 'local';
      vad.reset();
      emit({
        type: 'modeChange',
        mode: 'local',
        message: `云端识别不可用（${reasonMessage}），已自动回退本地离线 SenseVoice 识别`,
      });
      emit({
        type: 'stateChange',
        listening: true,
        mode: 'local',
        voicePhase: 'dictation',
      });
      return;
    }
    const modelReady = await modelManager.isModelReady();
    const runtime = offlineEngine.probeRuntime();
    const detail = !modelReady
      ? '离线模型未下载，请在设置页下载离线 SenseVoice 模型'
      : runtime.reason || '离线推理运行时不可用';
    emit({
      type: 'error',
      code: 'CLOUD_FAILED_NO_OFFLINE',
      message: `云端识别不可用（${reasonMessage}）；且${detail}`,
    });
  }

  function attachWsHandlers(socket, taskId, mySeq) {
    let failedHandled = false;
    const handleFailure = (message) => {
      if (failedHandled || mySeq !== sessionSeq || !listening || voicePhase !== 'dictation') return;
      failedHandled = true;
      void switchToLocalFallback(message);
    };

    socket.on('open', () => {
      if (mySeq !== sessionSeq || socket !== ws) return;
      wsState = 'open';
      socket.sendText(JSON.stringify(buildRunTaskFrame(taskId, vocabularyId)));
    });

    socket.on('message', (data, isBinary) => {
      if (mySeq !== sessionSeq || socket !== ws || isBinary) return;
      const ev = parseServerFrame(typeof data === 'string' ? data : data.toString('utf8'));
      switch (ev.type) {
        case 'started':
          wsTaskStarted = true;
          wsState = 'started';
          for (const chunk of pendingPcmChunks) {
            socket.sendBinary(chunk);
          }
          clearPendingPcm();
          emit({ type: 'started' });
          break;
        case 'partial':
          if (!echoGated) emit({ type: 'partial', text: ev.text, seq: segmentSeq });
          break;
        case 'segment':
          if (!echoGated) {
            lastSegmentText = ev.text;
            emit({ type: 'segment', text: ev.text, seq: segmentSeq++ });
          }
          break;
        case 'finished':
          if (finishWaiter) {
            finishWaiter.resolve();
            finishWaiter = null;
          }
          emit({ type: 'finished' });
          break;
        case 'error':
          handleFailure(ev.message);
          break;
        default:
          break;
      }
    });

    socket.on('error', (err) => {
      if (mySeq !== sessionSeq || socket !== ws) return;
      const msg = err instanceof Error ? err.message : '连接异常';
      lastError = msg;
      handleFailure(msg);
    });

    socket.on('close', (code) => {
      if (finishWaiter) {
        finishWaiter.resolve();
        finishWaiter = null;
      }
      if (mySeq !== sessionSeq || socket !== ws) return;
      if (listening && voicePhase === 'dictation' && !cloudFailedThisEntry && code !== 1000) {
        handleFailure(`连接中断（code=${code}）`);
      }
    });
  }

  async function requestServerRelayTicket(userId) {
    const binding = getSyncBinding(userId);
    if (!binding) {
      throw new Error('未绑定同步服务器，请先在开发者选项中绑定或改用直连百炼');
    }
    if (!syncAuth || typeof syncAuth.getAccessToken !== 'function') {
      throw new Error('同步认证不可用');
    }
    const token = await syncAuth.getAccessToken(userId);
    const res = await fetchImpl(`${binding.server_origin}/api/v1/voice/asr-ticket`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    if (!res.ok) {
      let msg = `申请服务器语音票据失败（HTTP ${res.status}）`;
      try {
        const body = await res.json();
        if (body?.detail?.message) msg = body.detail.message;
        else if (typeof body?.detail === 'string') msg = body.detail;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    const data = await res.json();
    if (!data?.ticket) {
      throw new Error('服务器未返回有效的语音票据');
    }
    const wsPath = typeof data.ws_path === 'string' && data.ws_path.startsWith('/')
      ? data.ws_path
      : '/api/v1/voice/asr';
    return `${toWsOrigin(binding.server_origin)}${wsPath}?ticket=${encodeURIComponent(data.ticket)}`;
  }

  async function start(userId, { phase = 'dictation' } = {}) {
    sessionSeq += 1;
    const mySeq = sessionSeq;
    closeWs();
    vad.reset();

    activeUserId = String(userId);
    voicePhase = phase === 'wake' ? 'wake' : 'dictation';
    listening = true;
    lastSegmentText = '';
    cloudFailedThisEntry = false;

    if (voicePhase === 'wake') {
      activeMode = 'local';
      const wakeAvail = await offlineEngine.isReady();
      emit({
        type: 'stateChange',
        listening: wakeAvail,
        mode: 'local',
        voicePhase: 'wake',
      });
      if (!wakeAvail) {
        listening = false;
      }
      return { started: wakeAvail, wakeWatchAvailable: wakeAvail, mode: 'local' };
    }

    const channelMode = voiceSecrets.getChannelMode(activeUserId);

    // Resolve cloud endpoint; fall back directly to local SenseVoice if unconfigured.
    if (channelMode === 'server_relay') {
      try {
        const relayWsUrl = await requestServerRelayTicket(activeUserId);
        if (mySeq !== sessionSeq || !listening || voicePhase !== 'dictation') {
          return { started: false, mode: activeMode };
        }
        activeMode = 'cloud';
        wsTaskId = randomUUID();
        wsState = 'connecting';
        const socket = wsFactory(relayWsUrl, { headers: {} });
        ws = socket;
        attachWsHandlers(socket, wsTaskId, mySeq);
        emit({ type: 'modeChange', mode: 'cloud', message: '云端识别（服务器中继）' });
        emit({ type: 'stateChange', listening: true, mode: 'cloud', voicePhase: 'dictation' });
        return { started: true, mode: 'cloud' };
      } catch (err) {
        await switchToLocalFallback(err instanceof Error ? err.message : '服务器中继连接失败');
        if (activeMode === 'local') {
          return { started: true, mode: 'local' };
        }
        listening = false;
        return { started: false, mode: 'cloud' };
      }
    }

    // Direct Bailian mode (default, D4A)
    const apiKey = voiceSecrets.getApiKeyInternal(activeUserId);
    if (!apiKey) {
      const offlineOk = await offlineEngine.isReady();
      if (offlineOk) {
        activeMode = 'local';
        emit({ type: 'modeChange', mode: 'local', message: '未填写百炼 API Key，使用本地离线 SenseVoice 识别' });
        emit({ type: 'stateChange', listening: true, mode: 'local', voicePhase: 'dictation' });
        return { started: true, mode: 'local' };
      }
      listening = false;
      const errMsg = '请先在设置页填写百炼 API Key（或下载离线 SenseVoice 模型并安装运行时）';
      emit({ type: 'error', code: 'NO_ASR_AVAILABLE', message: errMsg });
      throw new Error(errMsg);
    }

    activeMode = 'cloud';
    wsTaskId = randomUUID();
    wsState = 'connecting';
    const socket = wsFactory(dashscopeUrl, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    ws = socket;
    attachWsHandlers(socket, wsTaskId, mySeq);
    emit({ type: 'modeChange', mode: 'cloud', message: '云端识别（百炼直连）' });
    emit({ type: 'stateChange', listening: true, mode: 'cloud', voicePhase: 'dictation' });
    return { started: true, mode: 'cloud' };
  }

  function feedPcm(pcmChunk) {
    if (!pcmChunk) return false;
    if (!listening) return false;
    if (echoGated) {
      pcmFramesDroppedGated += 1;
      return false;
    }
    const buf = Buffer.isBuffer(pcmChunk)
      ? pcmChunk
      : ArrayBuffer.isView(pcmChunk)
        ? Buffer.from(pcmChunk.buffer, pcmChunk.byteOffset, pcmChunk.byteLength)
        : pcmChunk instanceof ArrayBuffer ||
            Object.prototype.toString.call(pcmChunk) === '[object ArrayBuffer]'
          ? Buffer.from(pcmChunk)
          : null;
    if (!buf || buf.byteLength === 0) return false;

    pcmFramesReceived += 1;
    lastMainRms = computeInt16Rms(toInt16Array(buf));

    if (voicePhase === 'wake' || activeMode === 'local') {
      pcmFramesForwardedLocal += 1;
      vad.push(buf);
      return true;
    }

    if (!ws) return false;
    if (!wsTaskStarted) {
      if (pendingPcmBytes + buf.byteLength <= DEFAULT_MAX_QUEUED_BYTES) {
        pendingPcmChunks.push(buf);
        pendingPcmBytes += buf.byteLength;
        pcmFramesForwardedCloud += 1;
        return true;
      }
      return false;
    }
    const sent = ws.sendBinary(buf);
    if (sent) pcmFramesForwardedCloud += 1;
    return sent;
  }

  function setEchoGated(gated) {
    echoGated = Boolean(gated);
    if (echoGated) {
      vad.reset();
    }
  }

  async function pause() {
    sessionSeq += 1;
    // Always disconnect cloud/relay immediately on pause (zero audio upload / quota burn).
    closeWs();
    vad.reset();
    const wakeAvail = await offlineEngine.isReady();
    voicePhase = 'wake';
    activeMode = 'local';
    listening = wakeAvail;
    emit({
      type: 'stateChange',
      listening: false,
      mode: 'local',
      voicePhase: 'wake',
    });
    return {
      paused: true,
      cloudDisconnected: true,
      wakeWatchAvailable: wakeAvail,
    };
  }

  async function stop() {
    sessionSeq += 1;
    const text = lastSegmentText;
    lastSegmentText = '';
    if (voicePhase === 'dictation' && activeMode === 'local') {
      vad.flush();
    } else {
      vad.reset();
    }
    if (ws && wsTaskId && wsTaskStarted) {
      const target = ws;
      const tid = wsTaskId;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1000);
        timer.unref?.();
        finishWaiter = {
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
        };
        target.sendText(JSON.stringify(buildFinishTaskFrame(tid)));
      });
    }
    closeWs();
    listening = false;
    echoGated = false;
    voicePhase = 'wake';
    emit({
      type: 'stateChange',
      listening: false,
      mode: activeMode,
      voicePhase: 'wake',
    });
    return { text };
  }

  function stopSync() {
    sessionSeq += 1;
    closeWs();
    vad.reset();
    listening = false;
    echoGated = false;
    voicePhase = 'wake';
  }

  async function downloadModel() {
    return modelManager.downloadModel((ev) => {
      emit({ type: 'downloadProgress', ...ev });
    });
  }

  function cancelModelDownload() {
    return modelManager.cancelDownload();
  }

  async function deleteModel() {
    offlineEngine.dispose();
    return modelManager.deleteModel();
  }

  function dispose() {
    stopSync();
    modelManager.cancelDownload();
    offlineEngine.dispose();
  }

  return {
    getStatus,
    setApiKey,
    setChannelMode,
    start,
    feedPcm,
    setEchoGated,
    pause,
    stop,
    stopSync,
    downloadModel,
    cancelModelDownload,
    deleteModel,
    dispose,
  };
}
