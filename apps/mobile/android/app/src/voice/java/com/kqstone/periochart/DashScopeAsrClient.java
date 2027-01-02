package com.kqstone.periochart;

import android.util.Log;
import java.util.ArrayDeque;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.json.JSONObject;

/**
 * Streaming client for Alibaba Cloud Bailian (DashScope) Paraformer-realtime-v2.
 *
 * Protocol (verified against the live service 2026-12-27):
 * wss://dashscope.aliyuncs.com/api-ws/v1/inference/ with an
 * "Authorization: Bearer <key>" header, a run-task JSON frame, raw 16 kHz
 * mono PCM binary frames, then a finish-task frame. The server streams
 * result-generated events; payload.output.sentence.sentence_end marks a
 * committed segment, otherwise it is a partial.
 *
 * The API key is supplied by the user in settings and stored on-device only;
 * it is never logged here.
 */
public class DashScopeAsrClient {
    private static final String TAG = "DashScopeAsrClient";
    private static final String WS_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/inference/";
    private static final String MODEL = "paraformer-realtime-v2";
    // Dental hotword vocabulary (v1, steadiest terms on the long clinic sample).
    private static final String VOCABULARY_ID = "vocab-perio4-dd2cacae4dac4e349ae27dd75fca0643";
    // Buffer at most ~5 s of PCM while the task is starting.
    private static final int MAX_QUEUED_BYTES = 16000 * 2 * 5;

    public interface Listener {
        void onStarted();
        void onPartial(String text);
        void onSegment(String text);
        /** Terminal failure: auth, quota, network or server task-failed. */
        void onError(String message);
        void onFinished();
    }

    private final Listener listener;
    private final String taskId = UUID.randomUUID().toString().replace("-", "");
    private final ArrayDeque<byte[]> pendingPcm = new ArrayDeque<>();
    private int pendingBytes = 0;
    private volatile boolean started = false;
    private volatile boolean failed = false;
    private volatile boolean finished = false;
    private volatile boolean finishSent = false;
    // Set by close() (pause/stop): suppress failure callbacks for a
    // deliberate disconnect so pausing never surfaces as a cloud error.
    private volatile boolean closedByUs = false;
    private WebSocket webSocket;
    private OkHttpClient httpClient;

    public DashScopeAsrClient(Listener listener) {
        this.listener = listener;
    }

    public boolean isStarted() { return started; }
    public boolean isFailed() { return failed; }
    public boolean isFinished() { return finished; }

    public void start(String apiKey) {
        httpClient = new OkHttpClient.Builder()
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .pingInterval(20, TimeUnit.SECONDS)
            .build();
        Request request = new Request.Builder()
            .url(WS_URL)
            .header("Authorization", "Bearer " + apiKey)
            .build();
        webSocket = httpClient.newWebSocket(request, new WebSocketListener() {
            @Override
            public void onOpen(WebSocket ws, Response response) {
                try {
                    JSONObject parameters = new JSONObject()
                        .put("format", "pcm")
                        .put("sample_rate", 16000)
                        .put("punctuation_prediction_enabled", true)
                        .put("inverse_text_normalization_enabled", true)
                        .put("vocabulary_id", VOCABULARY_ID);
                    JSONObject payload = new JSONObject()
                        .put("task_group", "audio")
                        .put("task", "asr")
                        .put("function", "recognition")
                        .put("model", MODEL)
                        .put("parameters", parameters)
                        .put("input", new JSONObject());
                    JSONObject frame = new JSONObject()
                        .put("header", new JSONObject()
                            .put("action", "run-task")
                            .put("task_id", taskId)
                            .put("streaming", "duplex"))
                        .put("payload", payload);
                    ws.send(frame.toString());
                } catch (Exception e) {
                    fail("云端语音任务启动失败: " + e.getMessage());
                }
            }

            @Override
            public void onMessage(WebSocket ws, String text) {
                handleMessage(text);
            }

            @Override
            public void onFailure(WebSocket ws, Throwable t, Response response) {
                if (finished || finishSent || closedByUs) return;
                int code = response != null ? response.code() : -1;
                if (code == 401 || code == 403) {
                    fail("云端语音鉴权失败（HTTP " + code + "），请检查百炼 API Key 或免费额度");
                } else if (code > 0) {
                    fail("云端语音连接失败（HTTP " + code + "）");
                } else {
                    fail("云端语音连接失败: " + (t != null ? t.getMessage() : "网络异常"));
                }
            }

            @Override
            public void onClosed(WebSocket ws, int code, String reason) {
                if (!finished && !failed && !finishSent && !closedByUs) {
                    fail("云端语音连接已关闭（" + code + "）");
                }
            }
        });
    }

    private void handleMessage(String text) {
        try {
            JSONObject root = new JSONObject(text);
            JSONObject header = root.optJSONObject("header");
            String event = header != null ? header.optString("event") : "";
            switch (event) {
                case "task-started": {
                    synchronized (pendingPcm) {
                        started = true;
                        byte[] chunk;
                        while ((chunk = pendingPcm.poll()) != null) {
                            if (webSocket != null) webSocket.send(ByteString.of(chunk));
                        }
                        pendingBytes = 0;
                    }
                    listener.onStarted();
                    break;
                }
                case "result-generated": {
                    JSONObject sentence = root.optJSONObject("payload") != null
                        ? root.optJSONObject("payload").optJSONObject("output") != null
                            ? root.optJSONObject("payload").optJSONObject("output").optJSONObject("sentence")
                            : null
                        : null;
                    if (sentence == null) return;
                    String sentenceText = sentence.optString("text", "").trim();
                    if (sentenceText.isEmpty()) return;
                    if (sentence.optBoolean("sentence_end", false)) {
                        listener.onSegment(sentenceText);
                    } else {
                        listener.onPartial(sentenceText);
                    }
                    break;
                }
                case "task-failed": {
                    String code = header.optString("error_code", "");
                    String message = header.optString("error_message", "");
                    if (code.contains("AllocationQuota") || message.contains("quota")) {
                        fail("百炼免费额度已用完（" + code + "）");
                    } else {
                        fail("云端语音识别失败" + (code.isEmpty() ? "" : "（" + code + "）")
                            + (message.isEmpty() ? "" : ": " + message));
                    }
                    break;
                }
                case "task-finished": {
                    finished = true;
                    listener.onFinished();
                    break;
                }
                default:
                    break;
            }
        } catch (Exception e) {
            Log.w(TAG, "unparseable server frame", e);
        }
    }

    /** Queue/send one PCM chunk. Returns false once the task has failed. */
    public boolean sendPcm(byte[] pcm, int length) {
        if (failed || finished || closedByUs) return false;
        byte[] copy = new byte[length];
        System.arraycopy(pcm, 0, copy, 0, length);
        synchronized (pendingPcm) {
            if (!started) {
                if (pendingBytes + length <= MAX_QUEUED_BYTES) {
                    pendingPcm.add(copy);
                    pendingBytes += length;
                }
                return true;
            }
        }
        return webSocket != null && webSocket.send(ByteString.of(copy));
    }

    public void finish() {
        if (finishSent || failed) return;
        finishSent = true;
        try {
            JSONObject frame = new JSONObject()
                .put("header", new JSONObject()
                    .put("action", "finish-task")
                    .put("task_id", taskId)
                    .put("streaming", "duplex"))
                .put("payload", new JSONObject().put("input", new JSONObject()));
            if (webSocket != null) webSocket.send(frame.toString());
        } catch (Exception e) {
            Log.w(TAG, "finish-task send failed", e);
        }
    }

    public void close() {
        closedByUs = true;
        try {
            if (webSocket != null) webSocket.close(1000, "done");
        } catch (Exception ignored) {}
        if (httpClient != null) {
            httpClient.dispatcher().executorService().shutdown();
            httpClient.connectionPool().evictAll();
        }
    }

    private void fail(String message) {
        if (failed || finished || closedByUs) return;
        failed = true;
        listener.onError(message);
    }
}
