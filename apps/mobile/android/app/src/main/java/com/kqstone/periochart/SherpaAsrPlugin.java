package com.kqstone.periochart;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.SharedPreferences;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.AutomaticGainControl;
import android.media.audiofx.NoiseSuppressor;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.k2fsa.sherpa.onnx.FeatureConfig;
import com.k2fsa.sherpa.onnx.OfflineModelConfig;
import com.k2fsa.sherpa.onnx.OfflineRecognizer;
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OfflineSenseVoiceModelConfig;
import com.k2fsa.sherpa.onnx.OfflineStream;
import java.io.File;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Capacitor plugin providing Chinese ASR for dental charting.
 *
 * Primary path (when the user has entered a Bailian API key in settings):
 * Alibaba Cloud Paraformer-realtime-v2 streaming over WebSocket, emitting
 * partialResult / segmentResult (continuous mode) or finalResult (hold-to-talk)
 * with monotonic seq numbers.
 * Fallback path: single-model offline Sherpa-ONNX SenseVoice (no legacy
 * Zipformer streaming model). Hold-to-talk runs one offline pass on release;
 * continuous fallback segments speech via lightweight RMS energy endpointing
 * and passes each segment to SenseVoice in spoken order. Cloud failure is
 * surfaced to the UI and switches to the local path mid-session; it never
 * fails silently.
 */
@CapacitorPlugin(
    name = "SherpaAsr",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone")
    }
)
public class SherpaAsrPlugin extends Plugin {
    private static final String TAG = "SherpaAsrPlugin";
    private static final int SAMPLE_RATE = 16000;
    private static final long MAX_DICTATION_MS = 60_000L;
    // Hard cap: 60s @ 16kHz mono 16-bit PCM (~1.92MB) to prevent OOM.
    private static final int MAX_PCM_SAMPLES = (int) ((MAX_DICTATION_MS / 1000L) * SAMPLE_RATE);
    private static final long VOLUME_EMIT_INTERVAL_MS = 100L;
    // Local SenseVoice continuous-mode RMS endpointing parameters.
    private static final int MAX_SEGMENT_SAMPLES = 30 * SAMPLE_RATE;
    private static final int MIN_SEGMENT_SAMPLES = SAMPLE_RATE / 4;
    private static final double VAD_SPEECH_RMS = 0.015;
    private static final int VAD_SILENCE_CHUNKS_TO_END = 16; // 16 * 50ms = 800ms
    private static final int VAD_PRE_ROLL_SAMPLES = SAMPLE_RATE / 4; // 250ms pre-roll

    // Cloud (Bailian) state. The API key lives in on-device SharedPreferences
    // only (entered in settings), never in the APK, repo or logs.
    private static final String PREFS_NAME = "perio_voice_cloud";
    private static final String PREF_CLOUD_API_KEY = "dashscope_api_key";

    private final ExecutorService executor = Executors.newCachedThreadPool();
    // Ordered queue for continuous-mode segment recognition (must not block
    // the audio loop, segments must emit in spoken order).
    private final ExecutorService segmentExecutor = Executors.newSingleThreadExecutor();
    private final Object recognizerLock = new Object();
    private final Object sessionLock = new Object();
    private final AtomicBoolean isDownloading = new AtomicBoolean(false);
    private final AtomicBoolean isListening = new AtomicBoolean(false);
    private final AtomicBoolean reachedMaxDuration = new AtomicBoolean(false);
    private final AtomicBoolean legacyCleanupInFlight = new AtomicBoolean(false);
    private final AtomicInteger sessionSeq = new AtomicInteger(0);
    private final AtomicInteger cloudSeq = new AtomicInteger(1);
    private final StringBuilder cloudCommitted = new StringBuilder();

    private OfflineRecognizer recognizer;
    private Thread audioThread;
    private volatile String latestTranscript = "";
    // Continuous conversation mode: endpoint segments are emitted as they
    // finish, with no 60s cap.
    private volatile boolean continuousMode = false;
    private volatile String activeMode = "local";
    private volatile DashScopeAsrClient cloudClient;

    @Override
    public void load() {
        scheduleLegacyCleanup();
    }

    private void scheduleLegacyCleanup() {
        if (!legacyCleanupInFlight.compareAndSet(false, true)) return;
        executor.execute(() -> {
            try {
                AsrModelDownloader.cleanupLegacyStreamingArtifacts(getContext());
            } finally {
                legacyCleanupInFlight.set(false);
            }
        });
    }

    private String cloudApiKey() {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String key = prefs.getString(PREF_CLOUD_API_KEY, "");
        return key != null ? key.trim() : "";
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        scheduleLegacyCleanup();
        JSObject ret = new JSObject();
        ret.put("nativeSupported", true);
        ret.put("modelReady", AsrModelDownloader.isModelReady(getContext()));
        ret.put("downloading", isDownloading.get());
        ret.put("listening", isListening.get());
        ret.put("hasMicPermission", getPermissionState("microphone") == PermissionState.GRANTED);
        ret.put("modelDir", AsrModelDownloader.getModelDir(getContext()).getAbsolutePath());
        ret.put("cloudKeySet", !cloudApiKey().isEmpty());
        ret.put("mode", activeMode);
        call.resolve(ret);
    }

    /** Store the user-entered Bailian API key on-device. Empty string clears it. */
    @PluginMethod
    public void setCloudApiKey(PluginCall call) {
        String key = call.getString("apiKey", "");
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (key == null || key.trim().isEmpty()) {
            prefs.edit().remove(PREF_CLOUD_API_KEY).apply();
        } else {
            prefs.edit().putString(PREF_CLOUD_API_KEY, key.trim()).apply();
        }
        JSObject ret = new JSObject();
        ret.put("cloudKeySet", !cloudApiKey().isEmpty());
        call.resolve(ret);
    }

    @PluginMethod
    public void downloadModel(PluginCall call) {
        if (!isDownloading.compareAndSet(false, true)) {
            call.reject("语音模型正在下载中");
            return;
        }
        executor.execute(() -> {
            try {
                boolean ready = AsrModelDownloader.ensureModelDownloaded(getContext(), (percent, msg, isReady) -> {
                    JSObject ev = new JSObject();
                    ev.put("progress", percent);
                    ev.put("message", msg);
                    ev.put("ready", isReady);
                    notifyListeners("downloadProgress", ev);
                });
                if (ready) {
                    JSObject ret = new JSObject();
                    ret.put("ready", true);
                    call.resolve(ret);
                } else {
                    call.reject("离线语音模型下载或校验失败");
                }
            } catch (Exception e) {
                Log.e(TAG, "downloadModel failed", e);
                call.reject("下载离线模型出错: " + e.getMessage());
            } finally {
                isDownloading.set(false);
            }
        });
    }

    /** Preload SenseVoice so release transcription / local fallback responds without cold-start delay. */
    @PluginMethod
    public void warmUp(PluginCall call) {
        executor.execute(() -> {
            try {
                if (AsrModelDownloader.isModelReady(getContext())) ensureRecognizer();
            } catch (Exception e) {
                Log.w(TAG, "warmUp failed", e);
            }
        });
        JSObject ret = new JSObject();
        ret.put("warmed", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void deleteModel(PluginCall call) {
        stopInternal(true);
        releaseRecognizer();
        AsrModelDownloader.deleteModel(getContext());
        JSObject ret = new JSObject();
        ret.put("deleted", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void startListening(PluginCall call) {
        continuousMode = Boolean.TRUE.equals(call.getBoolean("continuous", false));
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
            return;
        }
        beginListening(call);
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            beginListening(call);
        } else {
            call.reject("需要麦克风权限才能进行语音录入");
        }
    }

    @SuppressLint("MissingPermission")
    private void beginListening(PluginCall call) {
        if (isListening.get()) {
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
            return;
        }
        final String apiKey = cloudApiKey();
        final boolean useCloud = !apiKey.isEmpty();
        if (!useCloud && !AsrModelDownloader.isModelReady(getContext())) {
            call.reject("尚未填写百炼 API Key，请先在设置中填写（或下载离线语音模型）");
            return;
        }

        final int seq = sessionSeq.incrementAndGet();
        executor.execute(() -> {
            AudioRecord record = null;
            try {
                int minBuf = AudioRecord.getMinBufferSize(
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT
                );
                int bufSize = Math.max(minBuf, (SAMPLE_RATE / 5) * 2);
                record = new AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufSize
                );
                if (record.getState() != AudioRecord.STATE_INITIALIZED) {
                    record.release();
                    call.reject("麦克风初始化失败");
                    return;
                }

                // Abort cleanly if stopListening arrived while AudioRecord was initializing.
                final AudioRecord activeRecord = record;
                synchronized (sessionLock) {
                    if (sessionSeq.get() != seq) {
                        activeRecord.release();
                        JSObject ret = new JSObject();
                        ret.put("started", false);
                        call.resolve(ret);
                        return;
                    }
                    attachAudioEffects(activeRecord);
                    latestTranscript = "";
                    synchronized (cloudCommitted) { cloudCommitted.setLength(0); }
                    cloudSeq.set(1);
                    reachedMaxDuration.set(false);
                    activeMode = useCloud ? "cloud" : "local";
                    isListening.set(true);
                    emitState(true, false);
                    emitMode(activeMode, useCloud ? "云端识别（百炼）" : "本地识别（离线模型）");
                    activeRecord.startRecording();
                    audioThread = new Thread(() -> {
                        if (useCloud) {
                            boolean fellBack = runCloudLoop(activeRecord, apiKey);
                            if (fellBack && isListening.get()) {
                                // Cloud failed mid-session: keep the same AudioRecord
                                // and seq counter, continue on the local SenseVoice path.
                                runAsrLoop(activeRecord, cloudSeq.get());
                                return;
                            }
                            finishRecord(activeRecord, reachedMaxDuration.get());
                        } else {
                            runAsrLoop(activeRecord, 1);
                        }
                    }, "SherpaAsrLoop");
                    audioThread.start();
                }

                // Preload SenseVoice in parallel while the user is speaking so local
                // mode or cloud-failure fallback responds without cold-start delay.
                executor.execute(() -> {
                    try {
                        if (AsrModelDownloader.isModelReady(getContext())) ensureRecognizer();
                    } catch (Exception e) {
                        Log.w(TAG, "SenseVoice preload failed", e);
                    }
                });

                JSObject ret = new JSObject();
                ret.put("started", true);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "Failed to start listening", e);
                if (record != null) {
                    try {
                        record.release();
                    } catch (Exception ignored) {}
                }
                isListening.set(false);
                emitState(false, false);
                call.reject("启动语音识别失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        executor.execute(() -> {
            String text = stopInternal(true);
            JSObject ret = new JSObject();
            ret.put("text", text);
            ret.put("timedOut", reachedMaxDuration.get());
            call.resolve(ret);
        });
    }

    private void ensureRecognizer() {
        synchronized (recognizerLock) {
            if (recognizer != null) return;
            File dir = AsrModelDownloader.getModelDir(getContext());

            OfflineSenseVoiceModelConfig senseVoice = new OfflineSenseVoiceModelConfig();
            senseVoice.setModel(new File(dir, AsrModelDownloader.MODEL_FILENAME).getAbsolutePath());
            senseVoice.setLanguage("zh");
            senseVoice.setUseInverseTextNormalization(true);

            OfflineModelConfig modelConfig = new OfflineModelConfig();
            modelConfig.setSenseVoice(senseVoice);
            modelConfig.setTokens(new File(dir, AsrModelDownloader.TOKENS_FILENAME).getAbsolutePath());
            modelConfig.setNumThreads(4);
            modelConfig.setDebug(false);
            modelConfig.setProvider("cpu");

            FeatureConfig featConfig = new FeatureConfig();
            featConfig.setSampleRate(SAMPLE_RATE);
            featConfig.setFeatureDim(80);

            OfflineRecognizerConfig config = new OfflineRecognizerConfig();
            config.setFeatConfig(featConfig);
            config.setModelConfig(modelConfig);
            config.setDecodingMethod("greedy_search");

            recognizer = new OfflineRecognizer(null, config);
        }
    }

    /** Single offline SenseVoice pass over a recorded utterance or segment. */
    private String runOfflinePass(short[] pcm, int pcmLen) {
        if (pcmLen < MIN_SEGMENT_SAMPLES) return "";
        if (!AsrModelDownloader.isModelReady(getContext())) return "";
        synchronized (recognizerLock) {
            OfflineStream stream = null;
            try {
                ensureRecognizer();
                int pad = SAMPLE_RATE / 4;
                float[] floats = new float[pad + pcmLen + pad];
                for (int i = 0; i < pcmLen; i++) {
                    floats[pad + i] = pcm[i] / 32768.0f;
                }
                stream = recognizer.createStream();
                stream.acceptWaveform(floats, SAMPLE_RATE);
                recognizer.decode(stream);
                String text = recognizer.getResult(stream).getText();
                return text != null ? text.trim() : "";
            } catch (Exception e) {
                Log.w(TAG, "SenseVoice recognition failed", e);
                return "";
            } finally {
                if (stream != null) {
                    try {
                        stream.release();
                    } catch (Exception ignored) {}
                }
            }
        }
    }

    private void emitSegmentAsync(short[] segCache, int segLen, int seq) {
        if (segLen < MIN_SEGMENT_SAMPLES) return;
        short[] copy = new short[segLen];
        System.arraycopy(segCache, 0, copy, 0, segLen);
        segmentExecutor.execute(() -> {
            String clean = runOfflinePass(copy, copy.length);
            if (clean.isEmpty()) return;
            JSObject seg = new JSObject();
            seg.put("text", clean);
            seg.put("seq", seq);
            notifyListeners("segmentResult", seg);
        });
    }

    private void attachAudioEffects(AudioRecord record) {
        int sessionId = record.getAudioSessionId();
        try {
            if (NoiseSuppressor.isAvailable()) {
                NoiseSuppressor ns = NoiseSuppressor.create(sessionId);
                if (ns != null) ns.setEnabled(true);
            }
            if (AutomaticGainControl.isAvailable()) {
                AutomaticGainControl agc = AutomaticGainControl.create(sessionId);
                if (agc != null) agc.setEnabled(true);
            }
            if (AcousticEchoCanceler.isAvailable()) {
                AcousticEchoCanceler aec = AcousticEchoCanceler.create(sessionId);
                if (aec != null) aec.setEnabled(true);
            }
        } catch (Exception e) {
            Log.w(TAG, "audio effects unavailable", e);
        }
    }

    private double computeRms(short[] buf, int count) {
        if (count <= 0) return 0.0;
        double sumSq = 0.0;
        for (int i = 0; i < count; i++) {
            double s = buf[i] / 32768.0;
            sumSq += s * s;
        }
        return Math.sqrt(sumSq / count);
    }

    private double computePcm16LeRms(byte[] buf, int byteCount) {
        int samples = byteCount / 2;
        if (samples <= 0) return 0.0;
        double sumSq = 0.0;
        for (int i = 0; i < samples; i++) {
            int lo = buf[i * 2] & 0xFF;
            int hi = buf[i * 2 + 1];
            short sample = (short) ((hi << 8) | lo);
            double s = sample / 32768.0;
            sumSq += s * s;
        }
        return Math.sqrt(sumSq / samples);
    }

    private void emitVolumeRms(double rms, long elapsedMs) {
        // Map roughly -50 dBFS .. -10 dBFS to 0 .. 1 for a responsive mic meter.
        double db = rms > 1e-6 ? 20.0 * Math.log10(rms) : -100.0;
        double level = Math.max(0.0, Math.min(1.0, (db + 50.0) / 40.0));

        JSObject ev = new JSObject();
        ev.put("rms", rms);
        ev.put("level", level);
        ev.put("elapsedMs", elapsedMs);
        notifyListeners("volumeLevel", ev);
    }

    private void runAsrLoop(AudioRecord record, int startSeq) {
        long startMs = System.currentTimeMillis();
        long lastVolumeEmitMs = 0L;
        boolean timedOut = false;

        short[] pcmCache = continuousMode ? new short[0] : new short[MAX_PCM_SAMPLES];
        int pcmLen = 0;

        // Continuous local fallback: single-model SenseVoice with lightweight RMS VAD
        // segmentation (no legacy Zipformer streaming model).
        short[] segCache = continuousMode ? new short[MAX_SEGMENT_SAMPLES] : new short[0];
        short[] preRoll = continuousMode ? new short[VAD_PRE_ROLL_SAMPLES] : new short[0];
        int preRollLen = 0;
        int preRollWrite = 0;
        int segLen = 0;
        boolean inSpeech = false;
        int silenceChunks = 0;
        int segmentSeq = startSeq;

        try {
            short[] shortBuf = new short[SAMPLE_RATE / 20]; // 50ms chunks

            while (isListening.get()) {
                long elapsedMs = System.currentTimeMillis() - startMs;
                if (!continuousMode && (elapsedMs >= MAX_DICTATION_MS || pcmLen >= pcmCache.length)) {
                    timedOut = true;
                    reachedMaxDuration.set(true);
                    isListening.set(false);
                    break;
                }
                int read = record.read(shortBuf, 0, shortBuf.length);
                if (read <= 0) continue;

                double rms = computeRms(shortBuf, read);
                long nowMs = System.currentTimeMillis();
                if (nowMs - lastVolumeEmitMs >= VOLUME_EMIT_INTERVAL_MS) {
                    lastVolumeEmitMs = nowMs;
                    emitVolumeRms(rms, nowMs - startMs);
                }

                if (!continuousMode) {
                    int cacheRoom = Math.min(read, pcmCache.length - pcmLen);
                    if (cacheRoom > 0) {
                        System.arraycopy(shortBuf, 0, pcmCache, pcmLen, cacheRoom);
                        pcmLen += cacheRoom;
                    }
                    continue;
                }

                if (!inSpeech) {
                    if (rms >= VAD_SPEECH_RMS) {
                        inSpeech = true;
                        silenceChunks = 0;
                        segLen = 0;
                        // Copy ring-buffered pre-roll so initial consonants are not clipped.
                        if (preRollLen > 0) {
                            int startIdx = (preRollWrite - preRollLen + preRoll.length) % preRoll.length;
                            int first = Math.min(preRollLen, preRoll.length - startIdx);
                            System.arraycopy(preRoll, startIdx, segCache, 0, first);
                            int second = preRollLen - first;
                            if (second > 0) {
                                System.arraycopy(preRoll, 0, segCache, first, second);
                            }
                            segLen = preRollLen;
                            preRollLen = 0;
                            preRollWrite = 0;
                        }
                        int room = Math.min(read, segCache.length - segLen);
                        if (room > 0) {
                            System.arraycopy(shortBuf, 0, segCache, segLen, room);
                            segLen += room;
                        }
                    } else {
                        for (int i = 0; i < read; i++) {
                            preRoll[preRollWrite] = shortBuf[i];
                            preRollWrite = (preRollWrite + 1) % preRoll.length;
                            if (preRollLen < preRoll.length) preRollLen++;
                        }
                    }
                } else {
                    int room = Math.min(read, segCache.length - segLen);
                    if (room > 0) {
                        System.arraycopy(shortBuf, 0, segCache, segLen, room);
                        segLen += room;
                    }
                    if (rms >= VAD_SPEECH_RMS) {
                        silenceChunks = 0;
                    } else {
                        silenceChunks++;
                    }
                    if (silenceChunks >= VAD_SILENCE_CHUNKS_TO_END || segLen >= segCache.length) {
                        emitSegmentAsync(segCache, segLen, segmentSeq++);
                        segLen = 0;
                        inSpeech = false;
                        silenceChunks = 0;
                        preRollLen = 0;
                        preRollWrite = 0;
                    }
                }
            }

            if (continuousMode) {
                if (inSpeech && segLen >= MIN_SEGMENT_SAMPLES) {
                    emitSegmentAsync(segCache, segLen, segmentSeq);
                }
            } else {
                String text = runOfflinePass(pcmCache, pcmLen);
                latestTranscript = text;
                if (!text.isEmpty()) {
                    JSObject fin = new JSObject();
                    fin.put("text", text);
                    notifyListeners("finalResult", fin);
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "ASR loop error", e);
            JSObject err = new JSObject();
            err.put("message", "离线识别异常: " + e.getMessage());
            notifyListeners("asrError", err);
        } finally {
            finishRecord(record, timedOut);
        }
    }

    private void finishRecord(AudioRecord record, boolean timedOut) {
        try {
            record.stop();
        } catch (Exception ignored) {}
        try {
            record.release();
        } catch (Exception ignored) {}
        isListening.set(false);
        emitState(false, timedOut);
    }

    private void emitMode(String mode, String message) {
        activeMode = mode;
        JSObject ev = new JSObject();
        ev.put("mode", mode);
        ev.put("message", message);
        notifyListeners("modeChange", ev);
    }

    /**
     * Cloud streaming loop. Returns true when the cloud path failed while the
     * user is still dictating and the caller should fall back to local SenseVoice
     * on the same AudioRecord; false when the session ended normally (record
     * still owned by caller, to be released via finishRecord).
     */
    private boolean runCloudLoop(AudioRecord record, String apiKey) {
        final CountDownLatch finishedLatch = new CountDownLatch(1);
        final String[] errorRef = new String[1];
        DashScopeAsrClient client = new DashScopeAsrClient(new DashScopeAsrClient.Listener() {
            @Override public void onStarted() {}
            @Override public void onPartial(String text) {
                JSObject ev = new JSObject();
                ev.put("text", text);
                ev.put("seq", cloudSeq.get());
                notifyListeners("partialResult", ev);
                synchronized (cloudCommitted) {
                    latestTranscript = cloudCommitted.length() == 0
                        ? text : cloudCommitted + text;
                }
            }
            @Override public void onSegment(String text) {
                int seq = cloudSeq.getAndIncrement();
                synchronized (cloudCommitted) {
                    cloudCommitted.append(text);
                    latestTranscript = cloudCommitted.toString();
                }
                if (continuousMode) {
                    JSObject seg = new JSObject();
                    seg.put("text", text);
                    seg.put("seq", seq);
                    notifyListeners("segmentResult", seg);
                }
            }
            @Override public void onError(String message) {
                errorRef[0] = message;
                finishedLatch.countDown();
            }
            @Override public void onFinished() { finishedLatch.countDown(); }
        });
        cloudClient = client;
        client.start(apiKey);
        long startMs = System.currentTimeMillis();
        long lastVolumeEmitMs = 0L;
        byte[] byteBuf = new byte[SAMPLE_RATE / 10 * 2];
        boolean startTimedOut = false;
        try {
            while (isListening.get()) {
                long elapsedMs = System.currentTimeMillis() - startMs;
                if (!continuousMode && elapsedMs >= MAX_DICTATION_MS) {
                    reachedMaxDuration.set(true);
                    isListening.set(false);
                    break;
                }
                if (client.isFailed()) break;
                if (!client.isStarted() && elapsedMs > 10_000L) {
                    startTimedOut = true;
                    break;
                }
                int read = record.read(byteBuf, 0, byteBuf.length);
                if (read <= 0) continue;
                long nowMs = System.currentTimeMillis();
                if (nowMs - lastVolumeEmitMs >= VOLUME_EMIT_INTERVAL_MS) {
                    lastVolumeEmitMs = nowMs;
                    emitVolumeRms(computePcm16LeRms(byteBuf, read), nowMs - startMs);
                }
                if (!client.sendPcm(byteBuf, read)) break;
            }
        } catch (Exception e) {
            Log.e(TAG, "cloud ASR loop error", e);
            if (errorRef[0] == null) errorRef[0] = "云端语音异常: " + e.getMessage();
        }

        boolean userStopped = !isListening.get();
        if (!client.isFailed() && !startTimedOut) {
            // Normal stop (or 60s cap): flush the task and collect the tail.
            client.finish();
            try {
                finishedLatch.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            client.close();
            cloudClient = null;
            if (!continuousMode) {
                String text = latestTranscript != null ? latestTranscript.trim() : "";
                if (!text.isEmpty()) {
                    JSObject fin = new JSObject();
                    fin.put("text", text);
                    notifyListeners("finalResult", fin);
                }
            }
            return false;
        }

        // Failure path: surface it, then fall back to local if still dictating.
        String reason = startTimedOut
            ? "云端语音连接超时"
            : (errorRef[0] != null ? errorRef[0] : "云端语音连接失败");
        client.close();
        cloudClient = null;
        if (userStopped) {
            JSObject err = new JSObject();
            err.put("message", reason);
            notifyListeners("asrError", err);
            return false;
        }
        if (!AsrModelDownloader.isModelReady(getContext())) {
            JSObject err = new JSObject();
            err.put("message", reason + "；本地离线模型未下载，无法回退，请在设置中下载");
            notifyListeners("asrError", err);
            isListening.set(false);
            return false;
        }
        emitMode("local", reason + "，已回退本地识别");
        try {
            ensureRecognizer();
        } catch (Exception e) {
            JSObject err = new JSObject();
            err.put("message", reason + "；本地识别启动失败: " + e.getMessage());
            notifyListeners("asrError", err);
            isListening.set(false);
            return false;
        }
        return true;
    }

    private String stopInternal(boolean joinThread) {
        Thread t;
        synchronized (sessionLock) {
            sessionSeq.incrementAndGet();
            isListening.set(false);
            t = audioThread;
        }
        if (joinThread && t != null && t.isAlive()) {
            try {
                t.join(30000);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        synchronized (sessionLock) {
            if (audioThread == t) {
                audioThread = null;
            }
        }
        return latestTranscript != null ? latestTranscript.trim() : "";
    }

    private void emitState(boolean listening, boolean timedOut) {
        JSObject ev = new JSObject();
        ev.put("listening", listening);
        ev.put("mode", activeMode);
        if (timedOut) {
            ev.put("timedOut", true);
        }
        notifyListeners("stateChange", ev);
    }

    private void releaseRecognizer() {
        synchronized (recognizerLock) {
            if (recognizer != null) {
                try {
                    recognizer.release();
                } catch (Exception ignored) {}
                recognizer = null;
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (cloudClient != null) cloudClient.close();
        stopInternal(false);
        releaseRecognizer();
        segmentExecutor.shutdownNow();
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
