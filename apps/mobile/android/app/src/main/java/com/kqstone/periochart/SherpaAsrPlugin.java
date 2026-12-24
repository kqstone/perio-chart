package com.kqstone.periochart;

import android.Manifest;
import android.annotation.SuppressLint;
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
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Capacitor plugin providing offline Chinese ASR via Sherpa-ONNX SenseVoice for push-to-dictate
 * dental charting. Records mono 16kHz PCM with throttled volumeLevel events (~10Hz) and runs a
 * single offline SenseVoice pass on release.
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

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Object recognizerLock = new Object();
    private final Object sessionLock = new Object();
    private final AtomicBoolean isDownloading = new AtomicBoolean(false);
    private final AtomicBoolean isListening = new AtomicBoolean(false);
    private final AtomicBoolean reachedMaxDuration = new AtomicBoolean(false);
    private final AtomicBoolean legacyCleanupInFlight = new AtomicBoolean(false);
    private final AtomicInteger sessionSeq = new AtomicInteger(0);

    private OfflineRecognizer recognizer;
    private Thread audioThread;
    private volatile String latestTranscript = "";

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

    /** Preload SenseVoice so release transcription responds without cold-start delay. */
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
            call.reject("需要麦克风权限才能进行离线语音录入");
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
        if (!AsrModelDownloader.isModelReady(getContext())) {
            call.reject("离线语音模型尚未下载，请先在设置中下载");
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
                    reachedMaxDuration.set(false);
                    isListening.set(true);
                    emitState(true, false);
                    activeRecord.startRecording();
                    audioThread = new Thread(() -> runAsrLoop(activeRecord), "SherpaAsrLoop");
                    audioThread.start();
                }
                // Preload SenseVoice in parallel while the user is speaking.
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

    /** Single offline SenseVoice pass over the recorded utterance. */
    private String runOfflinePass(short[] pcm, int pcmLen) {
        if (pcmLen < SAMPLE_RATE / 4) return "";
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

    private void emitVolumeLevel(short[] buf, int count, long elapsedMs) {
        if (count <= 0) return;
        double sumSq = 0.0;
        for (int i = 0; i < count; i++) {
            double s = buf[i] / 32768.0;
            sumSq += s * s;
        }
        double rms = Math.sqrt(sumSq / count);
        // Map roughly -50 dBFS .. -10 dBFS to 0 .. 1 for a responsive mic meter.
        double db = rms > 1e-6 ? 20.0 * Math.log10(rms) : -100.0;
        double level = Math.max(0.0, Math.min(1.0, (db + 50.0) / 40.0));

        JSObject ev = new JSObject();
        ev.put("rms", rms);
        ev.put("level", level);
        ev.put("elapsedMs", elapsedMs);
        notifyListeners("volumeLevel", ev);
    }

    private void runAsrLoop(AudioRecord record) {
        long startMs = System.currentTimeMillis();
        long lastVolumeEmitMs = 0L;
        boolean timedOut = false;

        short[] pcmCache = new short[MAX_PCM_SAMPLES];
        int pcmLen = 0;
        try {
            short[] shortBuf = new short[SAMPLE_RATE / 20]; // 50ms chunks

            while (isListening.get()) {
                long elapsedMs = System.currentTimeMillis() - startMs;
                if (elapsedMs >= MAX_DICTATION_MS || pcmLen >= pcmCache.length) {
                    timedOut = true;
                    reachedMaxDuration.set(true);
                    isListening.set(false);
                    break;
                }
                int read = record.read(shortBuf, 0, shortBuf.length);
                if (read <= 0) continue;

                int cacheRoom = Math.min(read, pcmCache.length - pcmLen);
                if (cacheRoom > 0) {
                    System.arraycopy(shortBuf, 0, pcmCache, pcmLen, cacheRoom);
                    pcmLen += cacheRoom;
                }

                long nowMs = System.currentTimeMillis();
                if (nowMs - lastVolumeEmitMs >= VOLUME_EMIT_INTERVAL_MS) {
                    lastVolumeEmitMs = nowMs;
                    emitVolumeLevel(shortBuf, read, nowMs - startMs);
                }
            }

            String text = runOfflinePass(pcmCache, pcmLen);
            latestTranscript = text;
            if (!text.isEmpty()) {
                JSObject fin = new JSObject();
                fin.put("text", text);
                notifyListeners("finalResult", fin);
            }
        } catch (Exception e) {
            Log.e(TAG, "ASR loop error", e);
            JSObject err = new JSObject();
            err.put("message", "离线识别异常: " + e.getMessage());
            notifyListeners("asrError", err);
        } finally {
            try {
                record.stop();
            } catch (Exception ignored) {}
            try {
                record.release();
            } catch (Exception ignored) {}
            isListening.set(false);
            emitState(false, timedOut);
        }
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
        stopInternal(false);
        releaseRecognizer();
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
