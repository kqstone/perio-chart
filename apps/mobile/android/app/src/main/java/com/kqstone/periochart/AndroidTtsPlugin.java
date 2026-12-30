package com.kqstone.periochart;

import android.content.Context;
import android.media.AudioAttributes;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/**
 * Offline Android system TextToSpeech Capacitor plugin for the standalone
 * voice-entry package. Zero network calls, zero extra dependencies.
 *
 * Lazily initializes TextToSpeech on first getStatus/speak call so the
 * standard package incurs zero TTS service binding overhead. Coordinates
 * half-duplex echo suppression with SherpaAsrPlugin via VoiceAudioGate.
 */
@CapacitorPlugin(name = "AndroidTts")
public class AndroidTtsPlugin extends Plugin {
    private static final String TAG = "AndroidTtsPlugin";
    private static final long INIT_TIMEOUT_MS = 2_000L;
    private static final long DEFAULT_TAIL_GUARD_MS = 280L;

    private final Object ttsLock = new Object();
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();

    private TextToSpeech tts;
    private volatile boolean initStarted = false;
    private volatile boolean initialized = false;
    private volatile boolean available = false;
    private volatile boolean zhSupported = false;
    private volatile boolean speaking = false;
    private volatile String unavailableReason = "";
    private volatile String activeUtteranceId = null;
    private volatile long activeTailGuardMs = DEFAULT_TAIL_GUARD_MS;
    private volatile CountDownLatch initLatch = new CountDownLatch(1);
    private volatile ScheduledFuture<?> watchdogFuture;

    private void ensureInitializedAsync() {
        synchronized (ttsLock) {
            if (initStarted) return;
            initStarted = true;
            initLatch = new CountDownLatch(1);
            Context appContext = getContext().getApplicationContext();
            try {
                tts = new TextToSpeech(appContext, status -> handleInit(status));
            } catch (Exception e) {
                Log.w(TAG, "TextToSpeech constructor failed", e);
                initialized = true;
                available = false;
                zhSupported = false;
                unavailableReason = "系统语音引擎不可用";
                initLatch.countDown();
            }
        }
    }

    private void handleInit(int status) {
        synchronized (ttsLock) {
            if (tts == null) {
                available = false;
                zhSupported = false;
                unavailableReason = "系统语音引擎已销毁";
                initialized = true;
                initLatch.countDown();
                return;
            }
            try {
                if (status != TextToSpeech.SUCCESS) {
                    available = false;
                    zhSupported = false;
                    unavailableReason = "系统语音引擎初始化失败";
                    return;
                }
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build();
                tts.setAudioAttributes(attrs);

                int langResult = tts.setLanguage(Locale.SIMPLIFIED_CHINESE);
                if (langResult == TextToSpeech.LANG_MISSING_DATA
                    || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                    langResult = tts.setLanguage(Locale.CHINESE);
                }

                if (langResult == TextToSpeech.LANG_MISSING_DATA) {
                    available = false;
                    zhSupported = false;
                    unavailableReason = "未安装中文语音包";
                } else if (langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                    available = false;
                    zhSupported = false;
                    unavailableReason = "系统语音引擎不支持中文";
                } else {
                    available = true;
                    zhSupported = true;
                    unavailableReason = "";
                    installProgressListener(tts);
                }
            } catch (Exception e) {
                Log.w(TAG, "TTS language setup failed", e);
                available = false;
                zhSupported = false;
                unavailableReason = "系统语音引擎配置失败";
            } finally {
                initialized = true;
                initLatch.countDown();
            }
        }
    }

    private void installProgressListener(TextToSpeech engine) {
        engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String utteranceId) {
                if (utteranceId == null || !utteranceId.equals(activeUtteranceId)) return;
                speaking = true;
                JSObject ev = new JSObject();
                ev.put("utteranceId", utteranceId);
                notifyListeners("speakStart", ev);
            }

            @Override
            public void onDone(String utteranceId) {
                finishUtterance(utteranceId, false, "");
            }

            @Override
            @Deprecated
            public void onError(String utteranceId) {
                finishUtterance(utteranceId, true, "语音播报失败");
            }

            @Override
            public void onError(String utteranceId, int errorCode) {
                finishUtterance(utteranceId, true, "语音播报失败(" + errorCode + ")");
            }

            @Override
            public void onStop(String utteranceId, boolean interrupted) {
                finishUtterance(utteranceId, false, interrupted ? "interrupted" : "");
            }
        });
    }

    private void cancelWatchdog() {
        ScheduledFuture<?> future = watchdogFuture;
        if (future != null) {
            future.cancel(false);
            watchdogFuture = null;
        }
    }

    private void finishUtterance(String utteranceId, boolean isError, String reason) {
        long tailMs;
        synchronized (ttsLock) {
            if (utteranceId == null || !utteranceId.equals(activeUtteranceId)) {
                return;
            }
            cancelWatchdog();
            activeUtteranceId = null;
            speaking = false;
            tailMs = isError ? 0L : activeTailGuardMs;
            VoiceAudioGate.markSpeakEnd(tailMs);
        }
        JSObject ev = new JSObject();
        ev.put("utteranceId", utteranceId);
        ev.put("tailGuardMs", tailMs);
        if (isError) ev.put("error", true);
        if (reason != null && !reason.isEmpty()) ev.put("reason", reason);
        notifyListeners("speakEnd", ev);
    }

    private void waitForInit() {
        ensureInitializedAsync();
        if (initialized) return;
        try {
            initLatch.await(INIT_TIMEOUT_MS, TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        scheduler.execute(() -> {
            waitForInit();
            JSObject ret = new JSObject();
            ret.put("nativeSupported", true);
            ret.put("initialized", initialized);
            ret.put("available", available);
            ret.put("zhSupported", zhSupported);
            ret.put("speaking", speaking);
            ret.put("reason", initialized ? unavailableReason : "系统语音引擎初始化中");
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void speak(PluginCall call) {
        final String rawText = call.getString("text", "");
        final String text = rawText != null ? rawText.trim() : "";
        final String reqId = call.getString("utteranceId", "");
        final String utteranceId = (reqId != null && !reqId.isEmpty())
            ? reqId
            : UUID.randomUUID().toString();
        final double rateOpt = call.getDouble("rate", 1.25);
        final double volumeOpt = call.getDouble("volume", 1.0);
        final int tailOpt = call.getInt("tailGuardMs", (int) DEFAULT_TAIL_GUARD_MS);
        final String queueModeOpt = call.getString("queueMode", "flush");

        if (text.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("spoken", false);
            ret.put("utteranceId", utteranceId);
            ret.put("reason", "播报内容为空");
            call.resolve(ret);
            return;
        }

        scheduler.execute(() -> {
            waitForInit();
            if (!available || !zhSupported || tts == null) {
                JSObject ret = new JSObject();
                ret.put("spoken", false);
                ret.put("utteranceId", utteranceId);
                ret.put("reason", unavailableReason.isEmpty() ? "未安装中文语音包" : unavailableReason);
                call.resolve(ret);
                return;
            }

            float rate = (float) Math.max(0.8, Math.min(1.6, rateOpt));
            float volume = (float) Math.max(0.0, Math.min(1.0, volumeOpt));
            long tailMs = Math.max(0L, Math.min(1_500L, (long) tailOpt));
            long watchdogMs = Math.max(4_000L, Math.min(12_000L, text.length() * 600L));
            int queueMode = "add".equals(queueModeOpt)
                ? TextToSpeech.QUEUE_ADD
                : TextToSpeech.QUEUE_FLUSH;

            int result;
            synchronized (ttsLock) {
                cancelWatchdog();
                activeUtteranceId = utteranceId;
                activeTailGuardMs = tailMs;
                speaking = true;
                VoiceAudioGate.markSpeakStart(watchdogMs);

                Bundle params = new Bundle();
                params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, volume);
                try {
                    tts.setSpeechRate(rate);
                    result = tts.speak(text, queueMode, params, utteranceId);
                } catch (Exception e) {
                    Log.w(TAG, "tts.speak threw", e);
                    result = TextToSpeech.ERROR;
                }

                if (result == TextToSpeech.ERROR) {
                    activeUtteranceId = null;
                    speaking = false;
                    VoiceAudioGate.markSpeakEnd(0L);
                } else {
                    watchdogFuture = scheduler.schedule(
                        () -> finishUtterance(utteranceId, true, "timeout"),
                        watchdogMs,
                        TimeUnit.MILLISECONDS
                    );
                }
            }

            if (result == TextToSpeech.ERROR) {
                JSObject ret = new JSObject();
                ret.put("spoken", false);
                ret.put("utteranceId", utteranceId);
                ret.put("reason", "语音播报调用失败");
                call.resolve(ret);
                return;
            }

            JSObject startEv = new JSObject();
            startEv.put("utteranceId", utteranceId);
            notifyListeners("speakStart", startEv);

            JSObject ret = new JSObject();
            ret.put("spoken", true);
            ret.put("utteranceId", utteranceId);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        String prevId;
        long tailMs;
        synchronized (ttsLock) {
            cancelWatchdog();
            prevId = activeUtteranceId;
            tailMs = activeTailGuardMs;
            activeUtteranceId = null;
            speaking = false;
            if (tts != null) {
                try {
                    tts.stop();
                } catch (Exception ignored) {}
            }
            VoiceAudioGate.markSpeakEnd(prevId != null ? tailMs : 0L);
        }
        if (prevId != null) {
            JSObject ev = new JSObject();
            ev.put("utteranceId", prevId);
            ev.put("tailGuardMs", tailMs);
            ev.put("reason", "stopped");
            notifyListeners("speakEnd", ev);
        }
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (ttsLock) {
            cancelWatchdog();
            activeUtteranceId = null;
            speaking = false;
            available = false;
            zhSupported = false;
            VoiceAudioGate.reset();
            if (tts != null) {
                try {
                    tts.stop();
                } catch (Exception ignored) {}
                try {
                    tts.shutdown();
                } catch (Exception ignored) {}
                tts = null;
            }
            initialized = true;
            initLatch.countDown();
        }
        scheduler.shutdownNow();
        super.handleOnDestroy();
    }
}
