package com.kqstone.periochart;

/**
 * Standard-flavor no-op stub for DashScopeAsrClient (D9A).
 *
 * Isolates OkHttp and cloud Bailian WebSocket ASR exclusively inside the
 * {@code voice} product flavor (`voiceImplementation`) so the {@code standard}
 * APK carries zero OkHttp / cloud ASR dependencies while keeping
 * {@link SherpaAsrPlugin} unchanged.
 */
public class DashScopeAsrClient {
    public interface Listener {
        void onStarted();
        void onPartial(String text);
        void onSegment(String text);
        void onError(String message);
        void onFinished();
    }

    private final Listener listener;
    private volatile boolean failed = false;
    private volatile boolean finished = false;

    public DashScopeAsrClient(Listener listener) {
        this.listener = listener;
    }

    public boolean isStarted() {
        return false;
    }

    public boolean isFailed() {
        return failed;
    }

    public boolean isFinished() {
        return finished;
    }

    public void start(String apiKey) {
        failed = true;
        if (listener != null) {
            listener.onError("当前标准版不含云端语音模块");
        }
    }

    public boolean sendPcm(byte[] pcm, int length) {
        return false;
    }

    public void finish() {
        finished = true;
    }

    public void close() {
        finished = true;
    }
}
