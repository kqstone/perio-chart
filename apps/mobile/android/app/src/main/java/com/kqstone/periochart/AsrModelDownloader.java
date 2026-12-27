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
 * On-demand downloader and SHA-256 verifier for the offline Sherpa-ONNX SenseVoice int8 model
 * (~240MB). Nothing is bundled in the APK. Legacy streaming Zipformer artifacts are silently
 * cleaned up via an explicit whitelist.
 */
public final class AsrModelDownloader {
    private static final String TAG = "AsrModelDownloader";
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 60000;

    // Explicit legacy whitelist removed during single-model upgrade.
    private static final String LEGACY_STREAMING_MODEL_DIR =
        "models/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20";
    private static final String LEGACY_HOTWORDS_FILENAME = "perio-hotwords.txt";

    public static final String MODEL_DIR =
        "models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17";
    public static final String MODEL_FILENAME = "model.int8.onnx";
    public static final String TOKENS_FILENAME = "tokens.txt";

    private static final String UPSTREAM_NAME =
        "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17";
    private static final String HF_MIRROR_BASE =
        "https://hf-mirror.com/csukuangfj/" + UPSTREAM_NAME + "/resolve/main/";
    private static final String HF_BASE =
        "https://huggingface.co/csukuangfj/" + UPSTREAM_NAME + "/resolve/main/";
    // Mainland mirror (ModelScope CDN). Its q8 export differs by a few hundred bytes from the
    // sherpa int8 export, so both SHA-256 values are accepted for the model file.
    private static final String MODELSCOPE_BASE =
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

    private static final ModelComponent[] MODEL_COMPONENTS = new ModelComponent[] {
        new ModelComponent(
            MODEL_DIR,
            TOKENS_FILENAME,
            new String[] { "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc" },
            315_894L,
            new String[] {
                MODELSCOPE_BASE + TOKENS_FILENAME,
                HF_MIRROR_BASE + TOKENS_FILENAME,
                HF_BASE + TOKENS_FILENAME
            }
        ),
        new ModelComponent(
            MODEL_DIR,
            MODEL_FILENAME,
            new String[] {
                "6887cdd6fc94c3e4cb5aea8b62dead45229643708d20b8ec8a4a736dfb45f6af",
                "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51"
            },
            239_233_841L,
            new String[] {
                MODELSCOPE_BASE + "model_q8.onnx",
                HF_MIRROR_BASE + MODEL_FILENAME,
                HF_BASE + MODEL_FILENAME
            }
        )
    };

    private AsrModelDownloader() {}

    public static File getModelDir(Context context) {
        return new File(context.getFilesDir(), MODEL_DIR);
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

    /** Returns true when the SenseVoice model files are present and pass SHA-256 verification. */
    public static boolean isModelReady(Context context) {
        return componentsReady(context, MODEL_COMPONENTS);
    }

    /**
     * Silently remove legacy streaming Zipformer directory and hotwords file using an explicit
     * whitelist. Never throws or blocks callers on failure.
     */
    public static void cleanupLegacyStreamingArtifacts(Context context) {
        try {
            File filesDir = context.getFilesDir();
            if (filesDir == null) return;

            File legacyDir = new File(filesDir, LEGACY_STREAMING_MODEL_DIR);
            if (legacyDir.exists()) {
                deleteRecursively(legacyDir);
            }

            File legacyHotwords = new File(filesDir, LEGACY_HOTWORDS_FILENAME);
            if (legacyHotwords.exists() && legacyHotwords.isFile()) {
                if (!legacyHotwords.delete()) {
                    Log.w(TAG, "Failed to delete legacy hotwords file: " + legacyHotwords.getAbsolutePath());
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Legacy streaming artifact cleanup failed (ignored)", e);
        }
    }

    private static void deleteRecursively(File target) {
        if (target == null || !target.exists()) return;
        File[] children = target.listFiles();
        if (children != null) {
            for (File child : children) {
                if (child.isDirectory()) {
                    deleteRecursively(child);
                } else {
                    //noinspection ResultOfMethodCallIgnored
                    child.delete();
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }

    public static void deleteModel(Context context) {
        cleanupLegacyStreamingArtifacts(context);
        File dir = new File(context.getFilesDir(), MODEL_DIR);
        if (dir.exists()) {
            deleteRecursively(dir);
        }
    }

    public static boolean ensureModelDownloaded(Context context, ProgressListener listener) {
        cleanupLegacyStreamingArtifacts(context);

        File dir = new File(context.getFilesDir(), MODEL_DIR);
        if (!dir.exists() && !dir.mkdirs()) {
            listener.onProgress(-1, "无法创建模型存储目录", false);
            return false;
        }

        if (isModelReady(context)) {
            listener.onProgress(100, "离线语音模型已校验就绪", true);
            return true;
        }

        long totalBytes = 0L;
        for (ModelComponent comp : MODEL_COMPONENTS) {
            totalBytes += comp.approxBytes;
        }
        totalBytes = Math.max(1L, totalBytes);

        long completedBytes = 0L;
        listener.onProgress(0, "开始下载离线语音模型 (0%)...", false);

        for (ModelComponent comp : MODEL_COMPONENTS) {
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
