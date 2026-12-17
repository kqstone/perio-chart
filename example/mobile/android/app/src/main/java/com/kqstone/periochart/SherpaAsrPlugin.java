package com.kqstone.periochart;

import android.Manifest;
import android.annotation.SuppressLint;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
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
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Capacitor plugin providing offline streaming bilingual Chinese/English ASR via Sherpa-ONNX.
 * Borrows the on-device Zipformer OnlineRecognizer pipeline from voice-kiosk-relay, adapted for
 * push-to-dictate dental charting (no background wake-word service required).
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
    private final AtomicBoolean isDownloading = new AtomicBoolean(false);
    private final AtomicBoolean isListening = new AtomicBoolean(false);

    private OnlineRecognizer recognizer;
    private AudioRecord audioRecord;
    private Thread audioThread;
    private volatile String latestFullTranscript = "";

    @PluginMethod
    public void getStatus(PluginCall call) {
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

    @PluginMethod
    public void deleteModel(PluginCall call) {
        stopInternal(false);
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

        executor.execute(() -> {
            try {
                ensureRecognizer();
                int minBuf = AudioRecord.getMinBufferSize(
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT
                );
                int bufSize = Math.max(minBuf, (SAMPLE_RATE / 5) * 2);
                AudioRecord record = new AudioRecord(
                    MediaRecorder.AudioSource.MIC,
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
                latestFullTranscript = "";
                isListening.set(true);
                emitState(true);
                record.startRecording();

                audioThread = new Thread(() -> runAsrLoop(record), "SherpaAsrLoop");
                audioThread.start();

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

        FeatureConfig featConfig = new FeatureConfig();
        featConfig.setSampleRate(SAMPLE_RATE);
        featConfig.setFeatureDim(80);

        EndpointConfig endpointConfig = new EndpointConfig(
            new EndpointRule(false, 2.4f, 0.0f),
            new EndpointRule(true, 1.5f, 0.0f),
            new EndpointRule(false, 0.0f, 45.0f)
        );

        OnlineRecognizerConfig config = new OnlineRecognizerConfig();
        config.setFeatConfig(featConfig);
        config.setModelConfig(modelConfig);
        config.setEndpointConfig(endpointConfig);
        config.setEnableEndpoint(true);
        config.setDecodingMethod("greedy_search");
        config.setMaxActivePaths(4);

        recognizer = new OnlineRecognizer(null, config);
    }

    private void runAsrLoop(AudioRecord record) {
        OnlineStream stream = null;
        StringBuilder committed = new StringBuilder();
        String lastSegment = "";
        String lastEmitted = "";
        long startMs = System.currentTimeMillis();

        try {
            stream = recognizer.createStream("");
            short[] shortBuf = new short[SAMPLE_RATE / 10];

            while (isListening.get()) {
                if (System.currentTimeMillis() - startMs >= MAX_DICTATION_MS) {
                    isListening.set(false);
                    break;
                }
                int read = record.read(shortBuf, 0, shortBuf.length);
                if (read <= 0) continue;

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
                        if (committed.length() > 0) committed.append("，");
                        committed.append(currentSegment);
                    }
                    recognizer.reset(stream);
                    lastSegment = "";
                } else {
                    lastSegment = currentSegment;
                }

                String combined = combineSegments(committed, lastSegment);
                latestFullTranscript = combined;
                if (!combined.equals(lastEmitted)) {
                    lastEmitted = combined;
                    JSObject ev = new JSObject();
                    ev.put("text", combined);
                    notifyListeners("partialResult", ev);
                }
            }

            if (stream != null) {
                stream.inputFinished();
                while (recognizer.isReady(stream)) {
                    recognizer.decode(stream);
                }
                OnlineRecognizerResult finalRes = recognizer.getResult(stream);
                String tail = finalRes != null && finalRes.getText() != null ? finalRes.getText().trim() : "";
                latestFullTranscript = combineSegments(committed, tail);
            }
            if (!latestFullTranscript.trim().isEmpty()) {
                JSObject fin = new JSObject();
                fin.put("text", latestFullTranscript.trim());
                notifyListeners("finalResult", fin);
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

    private String stopInternal(boolean joinThread) {
        isListening.set(false);
        Thread t = audioThread;
        if (joinThread && t != null && t.isAlive()) {
            try {
                t.join(1500);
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
        notifyListeners("stateChange", ev);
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
        stopInternal(false);
        releaseRecognizer();
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
