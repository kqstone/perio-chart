package com.kqstone.periochart;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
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
import com.k2fsa.sherpa.onnx.EndpointConfig;
import com.k2fsa.sherpa.onnx.EndpointRule;
import com.k2fsa.sherpa.onnx.FeatureConfig;
import com.k2fsa.sherpa.onnx.OnlineModelConfig;
import com.k2fsa.sherpa.onnx.OnlineRecognizer;
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OnlineRecognizerResult;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.OfflineModelConfig;
import com.k2fsa.sherpa.onnx.OfflineRecognizer;
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OfflineSenseVoiceModelConfig;
import com.k2fsa.sherpa.onnx.OfflineStream;
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Capacitor plugin providing Chinese ASR for push-to-dictate dental charting.
 *
 * Primary path (when the user has entered a Bailian API key in settings):
 * Alibaba Cloud Paraformer-realtime-v2 streaming over WebSocket, partials and
 * sentence-end finals mapped onto the same events/seq semantics as local.
 * Fallback path: offline Sherpa-ONNX streaming Zipformer preview plus a
 * SenseVoice second pass. Cloud failure is surfaced to the UI and switches
 * to the local path mid-session; it never fails silently.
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

    private final ExecutorService executor = Executors.newCachedThreadPool();
    // Ordered queue for continuous-mode segment re-recognition (must not block
    // the audio loop, segments must emit in spoken order).
    private final ExecutorService segmentExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean isDownloading = new AtomicBoolean(false);
    private final AtomicBoolean isListening = new AtomicBoolean(false);

    // Dental dictation hotwords (contextual biasing, modified_beam_search only).
    private static final String[] HOTWORDS = {
        "左上", "右上", "左下", "右下", "上颌", "下颌", "牙周袋", "探诊", "探诊深度",
        "邻面", "颊侧", "舌侧", "近中", "远中", "出血", "菌斑", "松动", "根分叉",
        "退缩", "缺失", "余牙", "毫米", "牙龈", "附着丧失", "深度", "种植", "牙冠",
        "小周小周", "腭侧", "阳性", "阴性", "撤销", "暂停", "继续", "结束录入"
    };

    private OnlineRecognizer recognizer;
    private OfflineRecognizer offlineRecognizer;
    private AudioRecord audioRecord;
    private Thread audioThread;
    private volatile String latestFullTranscript = "";
    // Continuous conversation mode: endpoint segments are emitted as they
    // finish, no 60s cap, no offline second pass over the whole session.
    private volatile boolean continuousMode = false;
    // Cloud (Bailian) state. The API key lives in on-device SharedPreferences
    // only (entered in settings), never in the APK, repo or logs.
    private static final String PREFS_NAME = "perio_voice_cloud";
    private static final String PREF_CLOUD_API_KEY = "dashscope_api_key";
    private volatile String activeMode = "local";
    private volatile DashScopeAsrClient cloudClient;
    private final AtomicInteger cloudSeq = new AtomicInteger(1);
    private final StringBuilder cloudCommitted = new StringBuilder();

    private String cloudApiKey() {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String key = prefs.getString(PREF_CLOUD_API_KEY, "");
        return key != null ? key.trim() : "";
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("nativeSupported", true);
        ret.put("modelReady", AsrModelDownloader.isModelReady(getContext()));
        ret.put("offlineModelReady", AsrModelDownloader.isOfflineModelReady(getContext()));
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

    /** Preload recognizers so the first dictation does not lose its opening syllables. */
    @PluginMethod
    public void warmUp(PluginCall call) {
        executor.execute(() -> {
            try {
                if (AsrModelDownloader.isModelReady(getContext())) ensureRecognizer();
                // Offline model loads lazily at dictation start to limit idle memory.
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
        stopInternal(false);
        releaseRecognizer();
        releaseOfflineRecognizer();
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
        final String apiKey = cloudApiKey();
        final boolean useCloud = !apiKey.isEmpty();
        if (!useCloud && !AsrModelDownloader.isModelReady(getContext())) {
            call.reject("尚未填写百炼 API Key，请先在设置中填写（或下载离线语音模型）");
            return;
        }

        executor.execute(() -> {
            try {
                if (!useCloud) ensureRecognizer();
                int minBuf = AudioRecord.getMinBufferSize(
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT
                );
                int bufSize = Math.max(minBuf, (SAMPLE_RATE / 5) * 2);
                AudioRecord record = new AudioRecord(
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

                audioRecord = record;
                attachAudioEffects(record);
                latestFullTranscript = "";
                synchronized (cloudCommitted) { cloudCommitted.setLength(0); }
                cloudSeq.set(1);
                activeMode = useCloud ? "cloud" : "local";
                isListening.set(true);
                emitState(true);
                emitMode(activeMode, useCloud ? "云端识别（百炼）" : "本地识别（离线模型）");
                record.startRecording();

                audioThread = new Thread(() -> {
                    if (useCloud) {
                        boolean fellBack = runCloudLoop(record, apiKey);
                        if (fellBack && isListening.get()) {
                            // Cloud failed mid-session: keep the same AudioRecord
                            // and seq counter, continue on the local path.
                            runAsrLoop(record, cloudSeq.get());
                            return;
                        }
                        finishRecord(record);
                    } else {
                        runAsrLoop(record, 1);
                    }
                }, "SherpaAsrLoop");
                audioThread.start();
                if (!useCloud) {
                    // Load the offline second-pass model while the user is speaking.
                    executor.execute(() -> {
                        try {
                            if (AsrModelDownloader.isOfflineModelReady(getContext())) ensureOfflineRecognizer();
                        } catch (Exception e) {
                            Log.w(TAG, "offline recognizer preload failed", e);
                        }
                    });
                }

                JSObject ret = new JSObject();
                ret.put("started", true);
                call.resolve(ret);
            } catch (Exception e) {
                Log.e(TAG, "Failed to start listening", e);
                isListening.set(false);
                emitState(false);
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
            call.resolve(ret);
        });
    }

    private synchronized void ensureRecognizer() {
        if (recognizer != null) return;
        // Degrade gracefully: hotwords must never take dictation down entirely.
        try {
            recognizer = createRecognizer(true);
        } catch (Exception e) {
            Log.w(TAG, "recognizer with hotwords failed, retrying without", e);
            try {
                recognizer = createRecognizer(false);
            } catch (Exception e2) {
                Log.w(TAG, "beam search recognizer failed, falling back to greedy", e2);
                recognizer = createRecognizerGreedy();
            }
        }
    }

    private OnlineRecognizer createRecognizer(boolean useHotwords) {
        return buildRecognizer("modified_beam_search", useHotwords);
    }

    private OnlineRecognizer createRecognizerGreedy() {
        return buildRecognizer("greedy_search", false);
    }

    private OnlineRecognizer buildRecognizer(String decodingMethod, boolean useHotwords) {
        File dir = AsrModelDownloader.getModelDir(getContext());

        OnlineTransducerModelConfig transducer = new OnlineTransducerModelConfig();
        transducer.setEncoder(new File(dir, AsrModelDownloader.ASR_ENCODER_FILENAME).getAbsolutePath());
        transducer.setDecoder(new File(dir, AsrModelDownloader.ASR_DECODER_FILENAME).getAbsolutePath());
        transducer.setJoiner(new File(dir, AsrModelDownloader.ASR_JOINER_FILENAME).getAbsolutePath());

        OnlineModelConfig modelConfig = new OnlineModelConfig();
        modelConfig.setTransducer(transducer);
        modelConfig.setTokens(new File(dir, AsrModelDownloader.ASR_TOKENS_FILENAME).getAbsolutePath());
        modelConfig.setNumThreads(2);
        modelConfig.setDebug(false);
        modelConfig.setProvider("cpu");
        modelConfig.setModelType("zipformer");
        // Hotwords are all Chinese characters present as single tokens. cjkchar+bpe would
        // additionally require bpe.model via setBpeVocab; without it native creation fails.
        modelConfig.setModelingUnit("cjkchar");

        FeatureConfig featConfig = new FeatureConfig();
        featConfig.setSampleRate(SAMPLE_RATE);
        featConfig.setFeatureDim(80);

        EndpointConfig endpointConfig = new EndpointConfig(
            new EndpointRule(false, 2.4f, 0.0f),
            new EndpointRule(true, 2.2f, 0.0f),
            new EndpointRule(false, 0.0f, 45.0f)
        );

        OnlineRecognizerConfig config = new OnlineRecognizerConfig();
        config.setFeatConfig(featConfig);
        config.setModelConfig(modelConfig);
        config.setEndpointConfig(endpointConfig);
        config.setEnableEndpoint(true);
        config.setDecodingMethod(decodingMethod);
        config.setMaxActivePaths(4);
        if (useHotwords) {
            String hotwordsPath = writeHotwordsFile();
            if (hotwordsPath != null) {
                config.setHotwordsFile(hotwordsPath);
                config.setHotwordsScore(2.0f);
            }
        }

        return new OnlineRecognizer(null, config);
    }

    private String writeHotwordsFile() {
        try {
            File file = new File(getContext().getFilesDir(), "perio-hotwords.txt");
            StringBuilder sb = new StringBuilder();
            for (String word : HOTWORDS) {
                // cjkchar modeling unit: Chinese characters separated by spaces.
                for (int i = 0; i < word.length(); i++) {
                    if (i > 0) sb.append(' ');
                    sb.append(word.charAt(i));
                }
                sb.append('\n');
            }
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(sb.toString().getBytes(StandardCharsets.UTF_8));
            }
            return file.getAbsolutePath();
        } catch (Exception e) {
            Log.w(TAG, "writeHotwordsFile failed", e);
            return null;
        }
    }

    private synchronized void ensureOfflineRecognizer() {
        if (offlineRecognizer != null) return;
        File dir = AsrModelDownloader.getOfflineModelDir(getContext());

        OfflineSenseVoiceModelConfig senseVoice = new OfflineSenseVoiceModelConfig();
        senseVoice.setModel(new File(dir, AsrModelDownloader.OFFLINE_MODEL_FILENAME).getAbsolutePath());
        senseVoice.setLanguage("zh");
        senseVoice.setUseInverseTextNormalization(true);

        OfflineModelConfig modelConfig = new OfflineModelConfig();
        modelConfig.setSenseVoice(senseVoice);
        modelConfig.setTokens(new File(dir, AsrModelDownloader.OFFLINE_TOKENS_FILENAME).getAbsolutePath());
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

        offlineRecognizer = new OfflineRecognizer(null, config);
    }

    /** Second pass over the whole utterance; returns "" when unavailable or empty. */
    private String runOfflinePass(short[] pcm, int pcmLen) {
        if (pcmLen < SAMPLE_RATE / 2) return "";
        if (!AsrModelDownloader.isOfflineModelReady(getContext())) return "";
        OfflineStream stream = null;
        try {
            ensureOfflineRecognizer();
            int pad = SAMPLE_RATE / 4;
            float[] floats = new float[pad + pcmLen + pad];
            for (int i = 0; i < pcmLen; i++) {
                floats[pad + i] = pcm[i] / 32768.0f;
            }
            stream = offlineRecognizer.createStream();
            stream.acceptWaveform(floats, SAMPLE_RATE);
            offlineRecognizer.decode(stream);
            String text = offlineRecognizer.getResult(stream).getText();
            return text != null ? text.trim() : "";
        } catch (Exception e) {
            Log.w(TAG, "offline second pass failed, keeping streaming text", e);
            return "";
        } finally {
            if (stream != null) {
                try {
                    stream.release();
                } catch (Exception ignored) {}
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

    private void emitSegmentAsync(short[] segCache, int segLen, String streamingText, int seq) {
        short[] copy = new short[segLen];
        System.arraycopy(segCache, 0, copy, 0, segLen);
        segmentExecutor.execute(() -> {
            String clean = runOfflinePass(copy, copy.length);
            JSObject seg = new JSObject();
            seg.put("text", clean.isEmpty() ? streamingText : clean);
            seg.put("seq", seq);
            notifyListeners("segmentResult", seg);
        });
    }

    private void runAsrLoop(AudioRecord record, int startSeq) {
        OnlineStream stream = null;
        StringBuilder committed = new StringBuilder();
        String lastSegment = "";
        String lastEmitted = "";
        long startMs = System.currentTimeMillis();

        short[] pcmCache = new short[(int) (MAX_DICTATION_MS / 1000) * SAMPLE_RATE];
        int pcmLen = 0;
        // Continuous mode: buffer each endpoint segment's PCM so SenseVoice can
        // re-recognize it. Raw streaming zipformer output duplicates tokens
        // badly on digit dictation (三四三 -> 三三四四三三); the offline pass
        // is clean, same as hold-to-talk release.
        short[] segCache = new short[45 * SAMPLE_RATE];
        int segLen = 0;
        // Monotonic segment sequence: partials and their segment final share
        // a seq so the UI can align previews and commit idempotently.
        int segmentSeq = startSeq;
        try {
            stream = recognizer.createStream("");
            short[] shortBuf = new short[SAMPLE_RATE / 10];

            while (isListening.get()) {
                if (!continuousMode && System.currentTimeMillis() - startMs >= MAX_DICTATION_MS) {
                    isListening.set(false);
                    break;
                }
                int read = record.read(shortBuf, 0, shortBuf.length);
                if (read <= 0) continue;
                int cacheRoom = continuousMode ? 0 : Math.min(read, pcmCache.length - pcmLen);
                if (cacheRoom > 0) {
                    System.arraycopy(shortBuf, 0, pcmCache, pcmLen, cacheRoom);
                    pcmLen += cacheRoom;
                }
                if (continuousMode) {
                    int segRoom = Math.min(read, segCache.length - segLen);
                    if (segRoom > 0) {
                        System.arraycopy(shortBuf, 0, segCache, segLen, segRoom);
                        segLen += segRoom;
                    }
                }

                float[] floats = new float[read];
                for (int i = 0; i < read; i++) {
                    floats[i] = shortBuf[i] / 32768.0f;
                }

                stream.acceptWaveform(floats, SAMPLE_RATE);
                while (recognizer.isReady(stream)) {
                    recognizer.decode(stream);
                }

                OnlineRecognizerResult res = recognizer.getResult(stream);
                String currentSegment = res != null && res.getText() != null ? res.getText().trim() : "";

                if (recognizer.isEndpoint(stream)) {
                    if (!currentSegment.isEmpty()) {
                        if (continuousMode) {
                            emitSegmentAsync(segCache, segLen, currentSegment, segmentSeq);
                        } else {
                            if (committed.length() > 0) committed.append("，");
                            committed.append(currentSegment);
                        }
                    }
                    recognizer.reset(stream);
                    lastSegment = "";
                    segLen = 0;
                    segmentSeq++;
                } else {
                    lastSegment = currentSegment;
                }

                String combined = continuousMode ? lastSegment : combineSegments(committed, lastSegment);
                latestFullTranscript = combined;
                if (!combined.equals(lastEmitted)) {
                    lastEmitted = combined;
                    JSObject ev = new JSObject();
                    ev.put("text", combined);
                    ev.put("seq", segmentSeq);
                    notifyListeners("partialResult", ev);
                }
            }

            if (stream != null) {
                // Tail silence so the streaming model can flush the last syllables.
                stream.acceptWaveform(new float[(int) (SAMPLE_RATE * 0.6f)], SAMPLE_RATE);
                while (recognizer.isReady(stream)) {
                    recognizer.decode(stream);
                }
                stream.inputFinished();
                while (recognizer.isReady(stream)) {
                    recognizer.decode(stream);
                }
                OnlineRecognizerResult finalRes = recognizer.getResult(stream);
                String tail = finalRes != null && finalRes.getText() != null ? finalRes.getText().trim() : "";
                latestFullTranscript = combineSegments(committed, tail);
            }
            if (continuousMode) {
                String tailText = latestFullTranscript.trim();
                if (!tailText.isEmpty()) {
                    emitSegmentAsync(segCache, segLen, tailText, segmentSeq);
                }
            } else {
                String offlineText = runOfflinePass(pcmCache, pcmLen);
                if (!offlineText.isEmpty()) {
                    latestFullTranscript = offlineText;
                }
                if (!latestFullTranscript.trim().isEmpty()) {
                    JSObject fin = new JSObject();
                    fin.put("text", latestFullTranscript.trim());
                    notifyListeners("finalResult", fin);
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "ASR loop error", e);
            JSObject err = new JSObject();
            err.put("message", "离线识别异常: " + e.getMessage());
            notifyListeners("asrError", err);
        } finally {
            if (stream != null) {
                try {
                    stream.release();
                } catch (Exception ignored) {}
            }
            try {
                record.stop();
            } catch (Exception ignored) {}
            try {
                record.release();
            } catch (Exception ignored) {}
            audioRecord = null;
            isListening.set(false);
            emitState(false);
        }
    }

    private void finishRecord(AudioRecord record) {
        try { record.stop(); } catch (Exception ignored) {}
        try { record.release(); } catch (Exception ignored) {}
        audioRecord = null;
        isListening.set(false);
        emitState(false);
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
     * user is still dictating and the caller should fall back to local ASR on
     * the same AudioRecord; false when the session ended normally (record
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
                    latestFullTranscript = cloudCommitted.length() == 0
                        ? text : cloudCommitted + text;
                }
            }
            @Override public void onSegment(String text) {
                int seq = cloudSeq.getAndIncrement();
                synchronized (cloudCommitted) { cloudCommitted.append(text); }
                latestFullTranscript = cloudCommitted.toString();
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
        byte[] byteBuf = new byte[SAMPLE_RATE / 10 * 2];
        boolean startTimedOut = false;
        try {
            while (isListening.get()) {
                if (!continuousMode && System.currentTimeMillis() - startMs >= MAX_DICTATION_MS) {
                    isListening.set(false);
                    break;
                }
                if (client.isFailed()) break;
                if (!client.isStarted()
                    && System.currentTimeMillis() - startMs > 10_000L) {
                    startTimedOut = true;
                    break;
                }
                int read = record.read(byteBuf, 0, byteBuf.length);
                if (read <= 0) continue;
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
                String text = latestFullTranscript != null ? latestFullTranscript.trim() : "";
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
        isListening.set(false);
        Thread t = audioThread;
        if (joinThread && t != null && t.isAlive()) {
            try {
                t.join(30000);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        audioThread = null;
        return latestFullTranscript != null ? latestFullTranscript.trim() : "";
    }

    private String combineSegments(StringBuilder committed, String currentSegment) {
        if (committed.length() == 0) return currentSegment;
        if (currentSegment.isEmpty()) return committed.toString();
        return committed + "，" + currentSegment;
    }

    private void emitState(boolean listening) {
        JSObject ev = new JSObject();
        ev.put("listening", listening);
        ev.put("mode", activeMode);
        notifyListeners("stateChange", ev);
    }

    private synchronized void releaseOfflineRecognizer() {
        if (offlineRecognizer != null) {
            try {
                offlineRecognizer.release();
            } catch (Exception ignored) {}
            offlineRecognizer = null;
        }
    }

    private synchronized void releaseRecognizer() {
        if (recognizer != null) {
            try {
                recognizer.release();
            } catch (Exception ignored) {}
            recognizer = null;
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (cloudClient != null) cloudClient.close();
        stopInternal(false);
        releaseRecognizer();
        releaseOfflineRecognizer();
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
