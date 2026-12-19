package com.kqstone.periochart;

import android.content.Context;
import android.util.Log;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * On-demand downloader and SHA-256 verifier for the Sherpa-ONNX ASR models: the streaming
 * bilingual Zipformer (live preview, ~199MB) plus the offline SenseVoice int8 model
 * (second-pass re-recognition on release, ~240MB). Nothing is bundled in the APK.
 */
public final class AsrModelDownloader {
    private static final String TAG = "AsrModelDownloader";
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 60000;

    public static final String ASR_MODEL_DIR = "models/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20";
    public static final String ASR_TOKENS_FILENAME = "tokens.txt";
    public static final String ASR_ENCODER_FILENAME = "encoder-epoch-99-avg-1.int8.onnx";
    public static final String ASR_DECODER_FILENAME = "decoder-epoch-99-avg-1.int8.onnx";
    public static final String ASR_JOINER_FILENAME = "joiner-epoch-99-avg-1.int8.onnx";

    private static final String UPSTREAM_MODEL_NAME =
        "sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20";
    private static final String MODELSCOPE_BASE =
        "https://www.modelscope.cn/api/v1/models/pkufool/" + UPSTREAM_MODEL_NAME + "/repo?Revision=master&FilePath=";
    private static final String HF_MIRROR_BASE =
        "https://hf-mirror.com/csukuangfj/" + UPSTREAM_MODEL_NAME + "/resolve/main/";
    private static final String HF_BASE =
        "https://huggingface.co/csukuangfj/" + UPSTREAM_MODEL_NAME + "/resolve/main/";

    public static final String OFFLINE_MODEL_DIR =
        "models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17";
    public static final String OFFLINE_MODEL_FILENAME = "model.int8.onnx";
    public static final String OFFLINE_TOKENS_FILENAME = "tokens.txt";

    private static final String OFFLINE_UPSTREAM_NAME =
        "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17";
    private static final String OFFLINE_HF_MIRROR_BASE =
        "https://hf-mirror.com/csukuangfj/" + OFFLINE_UPSTREAM_NAME + "/resolve/main/";
    private static final String OFFLINE_HF_BASE =
        "https://huggingface.co/csukuangfj/" + OFFLINE_UPSTREAM_NAME + "/resolve/main/";
    // Mainland mirror (ModelScope CDN). Its q8 export differs by a few hundred bytes from the
    // sherpa int8 export, so both SHA-256 values are accepted for the offline model file.
    private static final String OFFLINE_MODELSCOPE_BASE =
        "https://www.modelscope.cn/api/v1/models/xiaowangge/sherpa-onnx-sense-voice-small/repo?Revision=master&FilePath=";

    public interface ProgressListener {
        void onProgress(int percent, String message, boolean ready);
    }

    private static final class ModelComponent {
        final String dirName;
        final String fileName;
        final String[] expectedSha256;
        final long approxBytes;
        final String[] urls;

        ModelComponent(String dirName, String fileName, String[] expectedSha256, long approxBytes, String[] urls) {
            this.dirName = dirName;
            this.fileName = fileName;
            this.expectedSha256 = expectedSha256;
            this.approxBytes = approxBytes;
            this.urls = urls;
        }
    }

    private static final ModelComponent[] REQUIRED_COMPONENTS = new ModelComponent[] {
        new ModelComponent(
            ASR_MODEL_DIR,
            ASR_TOKENS_FILENAME,
            new String[] { "a8e0e4ec53810e433789b54a5c0134a7eaa2ffca595a6334d54c00da858841d3" },
            56_317L,
            new String[] { MODELSCOPE_BASE + ASR_TOKENS_FILENAME, HF_MIRROR_BASE + ASR_TOKENS_FILENAME, HF_BASE + ASR_TOKENS_FILENAME }
        ),
        new ModelComponent(
            ASR_MODEL_DIR,
            ASR_ENCODER_FILENAME,
            new String[] { "8fa764187a261844f859d7143ebaa563af5d10adfece4c18a8f414c88cba2a9b" },
            181_895_032L,
            new String[] { MODELSCOPE_BASE + ASR_ENCODER_FILENAME, HF_MIRROR_BASE + ASR_ENCODER_FILENAME, HF_BASE + ASR_ENCODER_FILENAME }
        ),
        new ModelComponent(
            ASR_MODEL_DIR,
            ASR_DECODER_FILENAME,
            new String[] { "1a70c593d71e53f023f5f55b0b4cfff5055abb786ee3992e5f63dc2e273cc4fa" },
            13_091_040L,
            new String[] { MODELSCOPE_BASE + ASR_DECODER_FILENAME, HF_MIRROR_BASE + ASR_DECODER_FILENAME, HF_BASE + ASR_DECODER_FILENAME }
        ),
        new ModelComponent(
            ASR_MODEL_DIR,
            ASR_JOINER_FILENAME,
            new String[] { "1ed689c5ed19dbaa725d9d191bb4822b5f4855a39e1ffd28cbc1f340d25b2ee0" },
            3_228_404L,
            new String[] { MODELSCOPE_BASE + ASR_JOINER_FILENAME, HF_MIRROR_BASE + ASR_JOINER_FILENAME, HF_BASE + ASR_JOINER_FILENAME }
        )
    };

    private static final ModelComponent[] OFFLINE_COMPONENTS = new ModelComponent[] {
        new ModelComponent(
            OFFLINE_MODEL_DIR,
            OFFLINE_TOKENS_FILENAME,
            new String[] { "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc" },
            315_894L,
            new String[] {
                OFFLINE_MODELSCOPE_BASE + OFFLINE_TOKENS_FILENAME,
                OFFLINE_HF_MIRROR_BASE + OFFLINE_TOKENS_FILENAME,
                OFFLINE_HF_BASE + OFFLINE_TOKENS_FILENAME
            }
        ),
        new ModelComponent(
            OFFLINE_MODEL_DIR,
            OFFLINE_MODEL_FILENAME,
            new String[] {
                "6887cdd6fc94c3e4cb5aea8b62dead45229643708d20b8ec8a4a736dfb45f6af",
                "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51"
            },
            239_233_841L,
            new String[] {
                OFFLINE_MODELSCOPE_BASE + "model_q8.onnx",
                OFFLINE_HF_MIRROR_BASE + OFFLINE_MODEL_FILENAME,
                OFFLINE_HF_BASE + OFFLINE_MODEL_FILENAME
            }
        )
    };

    private AsrModelDownloader() {}

    public static File getModelDir(Context context) {
        return new File(context.getFilesDir(), ASR_MODEL_DIR);
    }

    public static File getOfflineModelDir(Context context) {
        return new File(context.getFilesDir(), OFFLINE_MODEL_DIR);
    }

    private static boolean componentsReady(Context context, ModelComponent[] components) {
        for (ModelComponent comp : components) {
            File file = new File(new File(context.getFilesDir(), comp.dirName), comp.fileName);
            if (!file.exists() || file.length() <= 0 || !verifySha256(file, comp.expectedSha256)) {
                return false;
            }
        }
        return true;
    }

    /** Streaming preview model ready (required to start dictation). */
    public static boolean isModelReady(Context context) {
        return componentsReady(context, REQUIRED_COMPONENTS);
    }

    /** Offline SenseVoice second-pass model ready. */
    public static boolean isOfflineModelReady(Context context) {
        return componentsReady(context, OFFLINE_COMPONENTS);
    }

    public static void deleteModel(Context context) {
        for (String dirName : new String[] { ASR_MODEL_DIR, OFFLINE_MODEL_DIR }) {
            File dir = new File(context.getFilesDir(), dirName);
            if (!dir.exists()) continue;
            File[] files = dir.listFiles();
            if (files != null) {
                for (File f : files) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
            //noinspection ResultOfMethodCallIgnored
            dir.delete();
        }
    }

    public static boolean ensureModelDownloaded(Context context, ProgressListener listener) {
        for (String dirName : new String[] { ASR_MODEL_DIR, OFFLINE_MODEL_DIR }) {
            File dir = new File(context.getFilesDir(), dirName);
            if (!dir.exists() && !dir.mkdirs()) {
                listener.onProgress(-1, "无法创建模型存储目录", false);
                return false;
            }
        }

        if (isModelReady(context) && isOfflineModelReady(context)) {
            listener.onProgress(100, "离线语音模型已校验就绪", true);
            return true;
        }

        ModelComponent[] all = new ModelComponent[REQUIRED_COMPONENTS.length + OFFLINE_COMPONENTS.length];
        System.arraycopy(REQUIRED_COMPONENTS, 0, all, 0, REQUIRED_COMPONENTS.length);
        System.arraycopy(OFFLINE_COMPONENTS, 0, all, REQUIRED_COMPONENTS.length, OFFLINE_COMPONENTS.length);

        long totalBytes = 0L;
        for (ModelComponent comp : all) {
            totalBytes += comp.approxBytes;
        }
        totalBytes = Math.max(1L, totalBytes);

        long completedBytes = 0L;
        listener.onProgress(0, "开始下载离线语音模型 (0%)...", false);

        for (ModelComponent comp : all) {
            File dir = new File(context.getFilesDir(), comp.dirName);
            File targetFile = new File(dir, comp.fileName);
            if (targetFile.exists() && verifySha256(targetFile, comp.expectedSha256)) {
                completedBytes += comp.approxBytes;
                int pct = (int) Math.min(99L, (completedBytes * 100L) / totalBytes);
                listener.onProgress(pct, "已校验 " + comp.fileName + " (" + pct + "%)", false);
                continue;
            }

            boolean ok = false;
            for (String url : comp.urls) {
                for (int attempt = 0; attempt < 2 && !ok; attempt++) {
                    if (attempt > 0) {
                        try {
                            Thread.sleep(1500L);
                        } catch (InterruptedException ignored) {
                            Thread.currentThread().interrupt();
                        }
                    }
                    File tmpFile = new File(dir, comp.fileName + ".tmp");
                    if (tmpFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        tmpFile.delete();
                    }

                    if (downloadFileWithProgress(url, tmpFile, completedBytes, totalBytes, comp.fileName, listener)) {
                        if (verifySha256(tmpFile, comp.expectedSha256)) {
                            if (targetFile.exists()) {
                                //noinspection ResultOfMethodCallIgnored
                                targetFile.delete();
                            }
                            if (tmpFile.renameTo(targetFile)) {
                                ok = true;
                                break;
                            }
                        } else {
                            Log.w(TAG, "SHA256 mismatch for " + comp.fileName + " from " + url);
                            //noinspection ResultOfMethodCallIgnored
                            tmpFile.delete();
                        }
                    } else {
                        //noinspection ResultOfMethodCallIgnored
                        tmpFile.delete();
                    }
                }
                if (ok) break;
            }

            if (!ok) {
                listener.onProgress(-1, "下载 " + comp.fileName + " 失败，请检查网络后重试", false);
                return false;
            }

            completedBytes += comp.approxBytes;
        }

        listener.onProgress(100, "离线语音模型下载并校验完成", true);
        return true;
    }

    private static boolean downloadFileWithProgress(
        String urlStr,
        File destFile,
        long baseCompletedBytes,
        long totalBytes,
        String fileName,
        ProgressListener listener
    ) {
        HttpURLConnection conn = null;
        try {
            String currentUrl = urlStr;
            for (int redirects = 0; redirects < 5; redirects++) {
                URL url = new URL(currentUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("User-Agent", "PerioChartMobile/0.1.0");
                int code = conn.getResponseCode();
                if (code >= 300 && code <= 399) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null || loc.trim().isEmpty()) return false;
                    currentUrl = loc;
                    continue;
                }
                if (code != HttpURLConnection.HTTP_OK) {
                    Log.w(TAG, "HTTP " + code + " from " + currentUrl);
                    conn.disconnect();
                    return false;
                }
                break;
            }

            if (conn == null) return false;
            try (InputStream in = conn.getInputStream();
                 FileOutputStream out = new FileOutputStream(destFile)) {
                byte[] buffer = new byte[32 * 1024];
                long fileDownloaded = 0L;
                int lastPct = -1;
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                    fileDownloaded += read;
                    long currentTotal = baseCompletedBytes + fileDownloaded;
                    int pct = (int) Math.min(99L, Math.max(0L, (currentTotal * 100L) / totalBytes));
                    if (pct != lastPct) {
                        lastPct = pct;
                        listener.onProgress(pct, "正在下载 " + fileName + " (" + pct + "%)...", false);
                    }
                }
                out.flush();
            }
            return true;
        } catch (Exception e) {
            Log.w(TAG, "Download error from " + urlStr + ": " + e.getMessage());
            return false;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    public static boolean verifySha256(File file, String... expectedHexes) {
        if (!file.exists()) return false;
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (FileInputStream fis = new FileInputStream(file)) {
                byte[] buffer = new byte[32 * 1024];
                int read;
                while ((read = fis.read(buffer)) != -1) {
                    digest.update(buffer, 0, read);
                }
            }
            byte[] hash = digest.digest();
            StringBuilder sb = new StringBuilder(hash.length * 2);
            for (byte b : hash) {
                sb.append(String.format(Locale.ROOT, "%02x", b));
            }
            String actual = sb.toString();
            for (String expectedHex : expectedHexes) {
                if (actual.equalsIgnoreCase(expectedHex)) return true;
            }
            return false;
        } catch (Exception e) {
            Log.e(TAG, "SHA256 verification error", e);
            return false;
        }
    }
}

