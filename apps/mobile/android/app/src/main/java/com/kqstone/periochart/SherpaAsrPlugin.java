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
 *
 * Continuous conversation phases (user ruling 2026-12-27): dictation streams
 * to cloud; standby/pause disconnects cloud entirely (no audio upload, no
 * quota burn) and only the local SenseVoice model watches for the wake word
 * 小周小周 (or 小周继续 while paused; bare 继续 never resumes). Button press and wake word are equivalent
 * entries into dictation. One audio thread owns the AudioRecord and switches
 * sub-loops by phase. Dictation auto-pauses after 30s without effective
 * audio input (speech RMS / recognized text), same disconnect path.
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
    // Auto-pause (user ruling 2026-12-28): continuous dictation with 30s of
    // no effective audio input pauses like a spoken 暂停 — cloud
    // disconnects (stop quota burn), local wake watch takes over, resume
    // via 小周继续/小周小周/button. Effective input is primarily speech-level
    // RMS (>= VAD_SPEECH_RMS, checked per audio chunk on the audio thread,
    // so speaking that yields no recognized text never false-pauses);
    // recognized partial/segment text resets as an auxiliary signal. Pure
    // silence / low ambient noise below the VAD threshold does not reset.
    private static final long AUTO_PAUSE_IDLE_MS = 30_000L;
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
    // Continuous phase: "dictation" (cloud/local streaming fills the chart)
    // or "wake" (standby/paused: cloud disconnected, local wake-word watch).
    private volatile String voicePhase = "dictation";
    // Bumped on every pause/standby disconnect so a cloud loop that was
    // suspended knows it even if resume flips the phase back before the
    // loop notices (pause-then-quick-resume must reconnect, not end).
    private final AtomicInteger suspendGeneration = new AtomicInteger(0);
    // Last effective dictation input (speech RMS or recognized text);
    // drives the 30s auto-pause. Written by the audio thread and ASR
    // callbacks, read by the audio thread only.
    private volatile long lastDictationActivityMs = 0L;
    private static final int CLOUD_ENDED = 0;
    private static final int CLOUD_FALLBACK = 1;
    private static final int CLOUD_SUSPENDED = 2;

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
        ret.put("voicePhase", voicePhase);
        // Wake word needs the local model; without it only the button works.
        ret.put("wakeWatchAvailable", AsrModelDownloader.isModelReady(getContext()));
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

    /** Effective dictation input seen: reset the auto-pause idle timer. */
    private void noteDictationActivity() {
        lastDictationActivityMs = System.currentTimeMillis();
    }

    /**
     * Fire auto-pause when continuous dictation has had no effective audio
     * input for AUTO_PAUSE_IDLE_MS. Same path as pauseDictation: cloud
     * WebSocket closes immediately, phase flips to wake watch, host is
     * notified via autoPaused to sync engine/UI. Called from the audio
     * thread per chunk; standby/paused (wake phase) never re-triggers and
     * hold-to-talk (non-continuous) is exempt. Returns true when fired —
     * the caller loop then exits and the dispatcher takes over the record.
     */
    private boolean maybeAutoPause() {
        if (!continuousMode || !isListening.get() || !"dictation".equals(voicePhase)) {
            return false;
        }
        long idleMs = System.currentTimeMillis() - lastDictationActivityMs;
        if (idleMs < AUTO_PAUSE_IDLE_MS) return false;
        voicePhase = "wake";
        suspendGeneration.incrementAndGet();
        DashScopeAsrClient client = cloudClient;
        if (client != null) client.close();
        JSObject ev = new JSObject();
        ev.put("idleMs", idleMs);
        ev.put("wakeWatchAvailable", AsrModelDownloader.isModelReady(getContext()));
        notifyListeners("autoPaused", ev);
        return true;
    }

    @PluginMethod
    public void startListening(PluginCall call) {
        continuousMode = Boolean.TRUE.equals(call.getBoolean("continuous", false));
        voicePhase = "dictation";
        noteDictationActivity();
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
            return;
        }
        beginListening(call);
    }

    /**
     * Standby wake watch: local SenseVoice only, cloud disconnected, audio
     * never uploaded. Emits wakeDetected when 小周小周 (or 小周继续） is heard;
     * the host then calls resumeDictation. Requires the local model.
     */
    @PluginMethod
    public void startWakeListening(PluginCall call) {
        continuousMode = true;
        voicePhase = "wake";
        if (!AsrModelDownloader.isModelReady(getContext())) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("wakeWatchAvailable", false);
            call.resolve(ret);
            return;
        }
        if (isListening.get()) {
            JSObject ret = new JSObject();
            ret.put("started", true);
            ret.put("wakeWatchAvailable", true);
            call.resolve(ret);
            return;
        }
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            // Never prompt for the mic just to standby-watch; button entry
            // will request permission. Host shows wake as unavailable.
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("wakeWatchAvailable", true);
            call.resolve(ret);
            return;
        }
        beginListening(call);
    }

    /**
     * Pause dictation: close the cloud WebSocket immediately (stop quota
     * burn) and switch the audio loop to local wake watch. Without the
     * local model the loop ends instead; resume then restarts listening.
     */
    @PluginMethod
    public void pauseDictation(PluginCall call) {
        voicePhase = "wake";
        suspendGeneration.incrementAndGet();
        DashScopeAsrClient client = cloudClient;
        if (client != null) client.close();
        JSObject ret = new JSObject();
        ret.put("paused", true);
        ret.put("cloudDisconnected", true);
        ret.put("wakeWatchAvailable", AsrModelDownloader.isModelReady(getContext()));
        call.resolve(ret);
    }

    /** Resume dictation from standby/pause: reconnect cloud (or local). */
    @PluginMethod
    public void resumeDictation(PluginCall call) {
        continuousMode = true;
        voicePhase = "dictation";
        // Entering dictation (button or wake word) starts the idle timer.
        noteDictationActivity();
        if (isListening.get()) {
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
            return;
        }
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
        final boolean wakeOnly = continuousMode && "wake".equals(voicePhase);
        final boolean useCloud = !wakeOnly && !apiKey.isEmpty();
        if (wakeOnly && !AsrModelDownloader.isModelReady(getContext())) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("wakeWatchAvailable", false);
            call.resolve(ret);
            return;
        }
        if (!useCloud && !wakeOnly && !AsrModelDownloader.isModelReady(getContext())) {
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
                    reachedMaxDuration.set(false);
                    activeMode = useCloud ? "cloud" : "local";
                    isListening.set(true);
                    emitState(true, false);
                    if (!wakeOnly) {
                        emitMode(activeMode, useCloud ? "云端识别（百炼）" : "本地识别（离线模型）");
                    }
                    activeRecord.startRecording();
                    audioThread = new Thread(() -> {
                        if (continuousMode) {
                            runContinuousLoop(activeRecord);
                        } else if (useCloud) {
                            int result = runCloudLoop(activeRecord, apiKey);
                            if (result == CLOUD_FALLBACK && isListening.get()) {
                                runAsrLoop(activeRecord, cloudSeq.get(), true);
                                return;
                            }
                            finishRecord(activeRecord, reachedMaxDuration.get());
                        } else {
                            runAsrLoop(activeRecord, 1, true);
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
            // Recognized text: auxiliary auto-pause activity signal.
            if (continuousMode) noteDictationActivity();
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

    /**
     * Local SenseVoice loop. Continuous dictation exits (without finishing
     * the record) when the phase switches to wake watch, so the dispatcher
     * can take over the same AudioRecord; a segment in flight at pause is
     * dropped, never filled.
     */
    private void runAsrLoop(AudioRecord record, int startSeq, boolean finishAtEnd) {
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
        // Segment seq comes from the shared cloudSeq counter so cloud,
        // local fallback and reconnects stay monotonic in one session.

        final int generation = suspendGeneration.get();
        try {
            short[] shortBuf = new short[SAMPLE_RATE / 20]; // 50ms chunks

            while (isListening.get() && (!continuousMode
                    || ("dictation".equals(voicePhase) && suspendGeneration.get() == generation))) {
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
                boolean gatedLocal = continuousMode && VoiceAudioGate.isMicGated();
                long nowMs = System.currentTimeMillis();
                if (nowMs - lastVolumeEmitMs >= VOLUME_EMIT_INTERVAL_MS) {
                    lastVolumeEmitMs = nowMs;
                    emitVolumeRms(gatedLocal ? 0.0 : rms, nowMs - startMs);
                }

                if (continuousMode) {
                    // Half-duplex anti-echo: drain mic buffer while TTS is playing
                    // (plus tail guard), reset VAD so playback never triggers ASR,
                    // and do not reset the 30s auto-pause idle timer.
                    if (gatedLocal) {
                        inSpeech = false;
                        segLen = 0;
                        silenceChunks = 0;
                        preRollLen = 0;
                        preRollWrite = 0;
                        if (maybeAutoPause()) break;
                        continue;
                    }
                    // Speech-level RMS is the primary auto-pause activity
                    // signal; 30s without it auto-pauses (segment in
                    // flight is dropped, same as manual pause).
                    if (rms >= VAD_SPEECH_RMS) noteDictationActivity();
                    if (maybeAutoPause()) break;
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
                        emitSegmentAsync(segCache, segLen, cloudSeq.getAndIncrement());
                        segLen = 0;
                        inSpeech = false;
                        silenceChunks = 0;
                        preRollLen = 0;
                        preRollWrite = 0;
                    }
                }
            }

            if (continuousMode) {
                // Flush only on a real stop, not on pause/standby switch.
                if (!isListening.get() && inSpeech && segLen >= MIN_SEGMENT_SAMPLES) {
                    emitSegmentAsync(segCache, segLen, cloudSeq.getAndIncrement());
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
            if (finishAtEnd) finishRecord(record, timedOut);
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
     * Continuous conversation dispatcher: owns the AudioRecord and switches
     * between dictation (cloud, local fallback on failure) and wake watch
     * (local only, cloud disconnected) as voicePhase changes.
     */
    private void runContinuousLoop(AudioRecord record) {
        boolean cloudFailedOnce = false;
        try {
            while (isListening.get()) {
                if ("wake".equals(voicePhase)) {
                    if (!AsrModelDownloader.isModelReady(getContext())) {
                        // No local model: cannot wake-watch. End the loop;
                        // resumeDictation/startListening restarts on button.
                        break;
                    }
                    runWakeLoop(record);
                    // A fresh dictation entry retries cloud even if an
                    // earlier entry fell back to local.
                    cloudFailedOnce = false;
                    continue;
                }
                String currentKey = cloudApiKey();
                if (!currentKey.isEmpty() && !cloudFailedOnce) {
                    emitMode("cloud", "云端识别（百炼）");
                    int result = runCloudLoop(record, currentKey);
                    if (result == CLOUD_SUSPENDED) continue;
                    if (result == CLOUD_FALLBACK) {
                        cloudFailedOnce = true;
                        if (isListening.get() && "dictation".equals(voicePhase)) {
                            runAsrLoop(record, cloudSeq.get(), false);
                        }
                        continue;
                    }
                    break; // ended / stopped / unrecoverable failure
                }
                runAsrLoop(record, cloudSeq.get(), false);
            }
        } finally {
            finishRecord(record, reachedMaxDuration.get());
        }
    }

    /**
     * Standby/pause wake watch: RMS-endpointed segments through the local
     * SenseVoice model only. Nothing is uploaded and no segmentResult is
     * emitted — only wakeDetected for the full wake word 小周小周
     * (homophone-tolerant) or 小周继续. The host then resumes dictation, which
     * reconnects cloud. Detection runs on the ordered segment executor;
     * queued segments are re-checked against the phase before emitting so
     * a resume cannot double-fire.
     */
    private void runWakeLoop(AudioRecord record) {
        short[] segCache = new short[MAX_SEGMENT_SAMPLES];
        short[] preRoll = new short[VAD_PRE_ROLL_SAMPLES];
        int preRollLen = 0;
        int preRollWrite = 0;
        int segLen = 0;
        boolean inSpeech = false;
        int silenceChunks = 0;
        short[] shortBuf = new short[SAMPLE_RATE / 20]; // 50ms chunks
        try {
            while (isListening.get() && "wake".equals(voicePhase)) {
                int read = record.read(shortBuf, 0, shortBuf.length);
                if (read <= 0) continue;
                // Half-duplex anti-echo: drain buffer and clear VAD while TTS speaks
                // so playback can never self-trigger 小周小周 / 小周继续.
                if (VoiceAudioGate.isMicGated()) {
                    inSpeech = false;
                    segLen = 0;
                    silenceChunks = 0;
                    preRollLen = 0;
                    preRollWrite = 0;
                    continue;
                }
                double rms = computeRms(shortBuf, read);
                if (!inSpeech) {
                    if (rms >= VAD_SPEECH_RMS) {
                        inSpeech = true;
                        silenceChunks = 0;
                        segLen = 0;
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
                        if (segLen >= MIN_SEGMENT_SAMPLES) {
                            short[] copy = new short[segLen];
                            System.arraycopy(segCache, 0, copy, 0, segLen);
                            segmentExecutor.execute(() -> detectWake(copy));
                        }
                        segLen = 0;
                        inSpeech = false;
                        silenceChunks = 0;
                        preRollLen = 0;
                        preRollWrite = 0;
                    }
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "wake loop error", e);
        }
    }

    private void detectWake(short[] pcm) {
        if (!isListening.get() || !"wake".equals(voicePhase) || VoiceAudioGate.isMicGated()) return;
        String text = runOfflinePass(pcm, pcm.length);
        if (text.isEmpty()) return;
        // Homophone-tolerant full four-char match controls false wakes:
        // 小洲/小州/小粥 all fold to 小周 before matching 小周小周.
        String folded = text.replaceAll("[\\s，。,.、；;：:！!？?]", "")
            .replace('洲', '周').replace('州', '周').replace('粥', '周');
        String kind = null;
        if (folded.contains("小周小周")) kind = "wake";
        else if (folded.contains("小周继续")) kind = "resume";
        if (kind == null) return;
        if (!isListening.get() || !"wake".equals(voicePhase) || VoiceAudioGate.isMicGated()) return;
        JSObject ev = new JSObject();
        ev.put("kind", kind);
        ev.put("text", text);
        notifyListeners("wakeDetected", ev);
    }

    /**
     * Cloud streaming loop. Returns CLOUD_FALLBACK when the cloud path failed
     * while the user is still dictating (caller continues on local
     * SenseVoice), CLOUD_SUSPENDED when pause/standby disconnected cloud on
     * purpose (no error, no quota burn, wake watch takes over), and
     * CLOUD_ENDED when the session stopped or failed unrecoverably. The
     * record stays owned by the caller.
     */
    private int runCloudLoop(AudioRecord record, String apiKey) {
        final CountDownLatch finishedLatch = new CountDownLatch(1);
        final String[] errorRef = new String[1];
        DashScopeAsrClient client = new DashScopeAsrClient(new DashScopeAsrClient.Listener() {
            @Override public void onStarted() {}
            @Override public void onPartial(String text) {
                if (continuousMode && VoiceAudioGate.isMicGated()) return;
                // Recognized text: auxiliary auto-pause activity signal.
                if (text != null && !text.trim().isEmpty()) noteDictationActivity();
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
                if (continuousMode && VoiceAudioGate.isMicGated()) return;
                if (text != null && !text.trim().isEmpty()) noteDictationActivity();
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
        final int generation = suspendGeneration.get();
        client.start(apiKey);
        long startMs = System.currentTimeMillis();
        long lastVolumeEmitMs = 0L;
        byte[] byteBuf = new byte[SAMPLE_RATE / 10 * 2];
        boolean startTimedOut = false;
        try {
            while (isListening.get() && (!continuousMode
                    || ("dictation".equals(voicePhase) && suspendGeneration.get() == generation))) {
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
                double rms = computePcm16LeRms(byteBuf, read);
                boolean gatedCloud = continuousMode && VoiceAudioGate.isMicGated();
                if (nowMs - lastVolumeEmitMs >= VOLUME_EMIT_INTERVAL_MS) {
                    lastVolumeEmitMs = nowMs;
                    emitVolumeRms(gatedCloud ? 0.0 : rms, nowMs - startMs);
                }
                if (continuousMode) {
                    // Half-duplex anti-echo: keep draining AudioRecord so no stale
                    // echo buffer leaks out later, skip sendPcm (zero echo bytes
                    // uploaded to cloud), and do not reset the 30s idle timer.
                    if (gatedCloud) {
                        if (maybeAutoPause()) break;
                        continue;
                    }
                    // Speech-level RMS resets the idle timer (primary
                    // signal); 30s without effective input auto-pauses
                    // before this chunk is uploaded.
                    if (rms >= VAD_SPEECH_RMS) noteDictationActivity();
                    if (maybeAutoPause()) break;
                }
                if (!client.sendPcm(byteBuf, read)) break;
            }
        } catch (Exception e) {
            Log.e(TAG, "cloud ASR loop error", e);
            if (errorRef[0] == null) errorRef[0] = "云端语音异常: " + e.getMessage();
        }

        boolean userStopped = !isListening.get();
        boolean suspended = continuousMode && isListening.get()
            && (!"dictation".equals(voicePhase) || suspendGeneration.get() != generation);
        if (suspended) {
            // Pause/standby: disconnect immediately, no finish-task flush,
            // no error surface. Wake watch owns the record next.
            client.close();
            cloudClient = null;
            return CLOUD_SUSPENDED;
        }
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
            return CLOUD_ENDED;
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
            return CLOUD_ENDED;
        }
        if (!AsrModelDownloader.isModelReady(getContext())) {
            JSObject err = new JSObject();
            err.put("message", reason + "；本地离线模型未下载，无法回退，请在设置中下载");
            notifyListeners("asrError", err);
            isListening.set(false);
            return CLOUD_ENDED;
        }
        emitMode("local", reason + "，已回退本地识别");
        try {
            ensureRecognizer();
        } catch (Exception e) {
            JSObject err = new JSObject();
            err.put("message", reason + "；本地识别启动失败: " + e.getMessage());
            notifyListeners("asrError", err);
            isListening.set(false);
            return CLOUD_ENDED;
        }
        return CLOUD_FALLBACK;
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
        ev.put("voicePhase", voicePhase);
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
