package com.lytreader.app;

import android.Manifest;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Rect;
import android.content.Intent;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.webkit.WebView;
import androidx.core.view.WindowCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "LytReaderNative",
    permissions = {
        @Permission(
            alias = "storage",
            strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }
        )
    }
)
public class LytReaderNativePlugin extends Plugin {

    private static final String TAG = "LytReaderNative";
    private volatile boolean downloadInProgress = false;
    private volatile File downloadedApkFile = null;
    private volatile boolean dictionaryDownloadInProgress = false;

    private static String sanitizeFileName(String raw, String fallback) {
        if (raw == null || raw.trim().isEmpty()) {
            return fallback;
        }
        String cleaned = raw.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        if (cleaned.isEmpty() || cleaned.equals(".") || cleaned.equals("..")) {
            return fallback;
        }
        return cleaned;
    }

    private static String sanitizeFolderName(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            return "Untitled";
        }
        String cleaned = raw
            .replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_")
            .trim();
        if (cleaned.isEmpty() || cleaned.equals(".") || cleaned.equals("..")) {
            return "Untitled";
        }
        if (cleaned.length() > 120) {
            cleaned = cleaned.substring(0, 120).trim();
        }
        return cleaned.isEmpty() ? "Untitled" : cleaned;
    }

    private static byte[] decodeBase64Payload(String data) {
        if (data == null) {
            throw new IllegalArgumentException("Missing file data.");
        }
        int comma = data.indexOf(',');
        String payload = (data.startsWith("data:") && comma >= 0) ? data.substring(comma + 1) : data;
        return Base64.decode(payload, Base64.DEFAULT);
    }

    private static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format("%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static String readStreamToString(InputStream input) throws IOException {
        try (InputStream in = input; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int n;
            while ((n = in.read(buffer)) > 0) {
                out.write(buffer, 0, n);
            }
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    private void resolveOnMain(PluginCall call, JSObject result) {
        getBridge().executeOnMainThread(() -> call.resolve(result));
    }

    private void rejectOnMain(PluginCall call, String message) {
        getBridge().executeOnMainThread(() -> call.reject(message));
    }

    private void emitDownloadProgress(long loaded, long total) {
        JSObject data = new JSObject();
        data.put("loaded", loaded);
        data.put("total", total);
        int percent = total > 0 ? (int) Math.round((loaded * 100.0) / total) : 0;
        data.put("percent", Math.max(0, Math.min(100, percent)));
        getBridge().executeOnMainThread(() -> notifyListeners("downloadProgress", data));
    }

    /* ---------------------------------------------------------------------- */
    /* Offline dictionary storage                                             */
    /* ---------------------------------------------------------------------- */

    private File dictionaryDirectory() {
        return new File(getContext().getFilesDir(), "dictionary");
    }

    private File dictionaryPackFile() {
        return new File(dictionaryDirectory(), "pack.bin");
    }

    private File dictionaryMetaFile() {
        return new File(dictionaryDirectory(), "meta.json");
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursively(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }

    private JSObject currentDictionaryStatus() {
        JSObject ret = new JSObject();
        ret.put("installed", false);
        try {
            File pack = dictionaryPackFile();
            File metaFile = dictionaryMetaFile();
            if (!pack.isFile() || !metaFile.isFile() || pack.length() <= 0) {
                return ret;
            }
            String rawMeta;
            try (FileInputStream input = new FileInputStream(metaFile)) {
                rawMeta = readStreamToString(input);
            }
            JSONObject meta = new JSONObject(rawMeta);
            long size = pack.length();
            if (meta.optLong("size", -1) != size) {
                return ret;
            }
            String version = meta.optString("version", "");
            String sha256 = meta.optString("sha256", "");
            if (version.isEmpty() || sha256.isEmpty()) {
                return ret;
            }
            ret.put("installed", true);
            ret.put("version", version);
            ret.put("size", size);
            ret.put("sha256", sha256);
            ret.put("installedAt", meta.optLong("installedAt", 0L));
        } catch (Exception ignored) {
            // Unreadable/incomplete metadata is treated as not installed.
        }
        return ret;
    }

    private void emitDictionaryProgress(long loaded, long total) {
        JSObject data = new JSObject();
        data.put("loaded", loaded);
        data.put("total", total);
        int percent = total > 0 ? (int) Math.round((loaded * 100.0) / total) : 0;
        data.put("percent", Math.max(0, Math.min(100, percent)));
        getBridge().executeOnMainThread(() -> notifyListeners("dictionaryProgress", data));
    }

    @PluginMethod
    public void dictionaryStatus(PluginCall call) {
        call.resolve(currentDictionaryStatus());
    }

    @PluginMethod
    public void downloadDictionary(PluginCall call) {
        if (dictionaryDownloadInProgress) {
            call.reject("A dictionary download is already in progress.");
            return;
        }

        final String urlString = call.getString("url");
        final String version = call.getString("version", "").trim();
        final String expectedSha = call.getString("sha256", "").trim().toLowerCase();
        final long expectedSize = call.getData().optLong("size", -1L);

        if (urlString == null || urlString.trim().isEmpty()) {
            call.reject("Missing dictionary download URL.");
            return;
        }
        if (version.isEmpty()) {
            call.reject("Missing dictionary version.");
            return;
        }
        if (!expectedSha.matches("^[0-9a-f]{64}$")) {
            call.reject("Invalid dictionary checksum.");
            return;
        }
        if (expectedSize <= 0 || expectedSize > 500L * 1024L * 1024L) {
            call.reject("Invalid dictionary size.");
            return;
        }

        dictionaryDownloadInProgress = true;

        new Thread(() -> {
            HttpURLConnection connection = null;
            File tempFile = null;
            File metaTempFile = null;
            try {
                URL url = new URL(urlString);
                String protocol = url.getProtocol();
                if (!"https".equals(protocol) && !"http".equals(protocol)) {
                    throw new IOException("Unsupported dictionary download URL.");
                }

                File dir = dictionaryDirectory();
                if (!dir.exists() && !dir.mkdirs()) {
                    throw new IOException("Could not create the dictionary directory.");
                }

                File outputFile = dictionaryPackFile();
                tempFile = new File(dir, "pack.part");
                if (tempFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tempFile.delete();
                }

                long total = expectedSize;
                connection = (HttpURLConnection) url.openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(30000);
                connection.setReadTimeout(60000);
                connection.setRequestProperty("Accept", "application/octet-stream");
                connection.setRequestProperty("Accept-Encoding", "identity");
                connection.setRequestProperty("User-Agent", "LytReader/1.0");

                int code = connection.getResponseCode();
                if (code != HttpURLConnection.HTTP_OK) {
                    throw new IOException("Dictionary download failed (HTTP " + code + ").");
                }

                long remoteTotal = connection.getContentLengthLong();
                if (remoteTotal > 0) total = remoteTotal;
                InputStream sourceInput = connection.getInputStream();
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                byte[] buffer = new byte[64 * 1024];
                long loaded = 0;
                long lastEmit = 0;
                emitDictionaryProgress(0, total);

                try (
                    InputStream input = sourceInput;
                    FileOutputStream output = new FileOutputStream(tempFile, false)
                ) {
                    int read;
                    while ((read = input.read(buffer)) > 0) {
                        output.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        loaded += read;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 100) {
                            lastEmit = now;
                            emitDictionaryProgress(loaded, total);
                        }
                    }
                    output.flush();
                }

                if (loaded != expectedSize) {
                    throw new IOException("Dictionary download was incomplete.");
                }

                String actualSha = toHex(digest.digest());
                if (!actualSha.equalsIgnoreCase(expectedSha)) {
                    throw new IOException("Downloaded dictionary failed its integrity check. Please try again.");
                }

                if (outputFile.exists() && !outputFile.delete()) {
                    throw new IOException("Could not replace the previous dictionary file.");
                }
                if (!tempFile.renameTo(outputFile)) {
                    throw new IOException("Could not finalize the downloaded dictionary.");
                }
                tempFile = null;

                JSONObject meta = new JSONObject();
                meta.put("version", version);
                meta.put("size", loaded);
                meta.put("sha256", expectedSha);
                meta.put("installedAt", System.currentTimeMillis());
                metaTempFile = new File(dir, "meta.part.json");
                try (FileOutputStream metaOut = new FileOutputStream(metaTempFile, false)) {
                    metaOut.write(meta.toString().getBytes(StandardCharsets.UTF_8));
                    metaOut.flush();
                }
                File metaFile = dictionaryMetaFile();
                if (metaFile.exists() && !metaFile.delete()) {
                    throw new IOException("Could not replace the dictionary metadata.");
                }
                if (!metaTempFile.renameTo(metaFile)) {
                    throw new IOException("Could not finalize the dictionary metadata.");
                }
                metaTempFile = null;

                dictionaryDownloadInProgress = false;
                emitDictionaryProgress(loaded, loaded);
                resolveOnMain(call, currentDictionaryStatus());
            } catch (Exception error) {
                dictionaryDownloadInProgress = false;
                if (tempFile != null && tempFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tempFile.delete();
                }
                if (metaTempFile != null && metaTempFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    metaTempFile.delete();
                }
                rejectOnMain(
                    call,
                    error.getMessage() != null ? error.getMessage() : "Could not download the offline dictionary."
                );
            } finally {
                if (connection != null) {
                    connection.disconnect();
                }
            }
        }).start();
    }

    @PluginMethod
    public void readDictionaryRange(PluginCall call) {
        final long offsetValue = call.getData().optLong("offset", -1L);
        final long lengthValue = call.getData().optLong("length", -1L);
        if (offsetValue < 0 || lengthValue < 0) {
            call.reject("Invalid dictionary read range.");
            return;
        }
        if (lengthValue > 16L * 1024L * 1024L) {
            call.reject("Dictionary read range is too large.");
            return;
        }
        new Thread(() -> {
            try {
                File pack = dictionaryPackFile();
                if (!pack.isFile()) {
                    throw new IOException("Dictionary is not installed.");
                }
                int length = (int) lengthValue;
                byte[] bytes = new byte[length];
                if (length > 0) {
                    try (RandomAccessFile raf = new RandomAccessFile(pack, "r")) {
                        if (offsetValue + lengthValue > raf.length()) {
                            throw new IOException("Dictionary read range is out of bounds.");
                        }
                        raf.seek(offsetValue);
                        raf.readFully(bytes);
                    }
                }
                JSObject ret = new JSObject();
                ret.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
                resolveOnMain(call, ret);
            } catch (Exception error) {
                rejectOnMain(
                    call,
                    error.getMessage() != null ? error.getMessage() : "Could not read the offline dictionary."
                );
            }
        }).start();
    }

    @PluginMethod
    public void removeDictionary(PluginCall call) {
        if (dictionaryDownloadInProgress) {
            call.reject("A dictionary download is in progress.");
            return;
        }
        deleteRecursively(dictionaryDirectory());
        call.resolve(currentDictionaryStatus());
    }

    /* ---------------------------------------------------------------------- */
    /* Save image into the device Downloads folder                            */
    /* ---------------------------------------------------------------------- */

    @PluginMethod
    public void saveImage(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storagePermissionCallback");
            return;
        }
        saveImageInternal(call);
    }

    @PermissionCallback
    private void storagePermissionCallback(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            saveImageInternal(call);
        } else {
            call.reject("Storage permission is required to save images on this Android version.");
        }
    }

    private void saveImageInternal(PluginCall call) {
        final String fileName = sanitizeFileName(call.getString("fileName"), "lytreader-image.png");
        final String folderName = sanitizeFolderName(call.getString("folderName"));
        final String mimeType = call.getString("mimeType", "image/png");
        final String data = call.getString("data");

        new Thread(() -> {
            try {
                byte[] bytes = decodeBase64Payload(data);
                if (bytes.length == 0) {
                    throw new IOException("Image data is empty.");
                }

                JSObject ret = new JSObject();
                String relativeFolder = "LytReader/" + folderName + "/";
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContext().getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.DISPLAY_NAME, fileName);
                    values.put(MediaStore.Images.Media.MIME_TYPE, mimeType);
                    values.put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_PICTURES + "/" + relativeFolder
                    );
                    values.put(MediaStore.Images.Media.IS_PENDING, 1);

                    Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) {
                        throw new IOException("Could not create a file in Pictures.");
                    }

                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null) {
                            throw new IOException("Could not open Pictures file for writing.");
                        }
                        out.write(bytes);
                        out.flush();
                    }

                    ContentValues done = new ContentValues();
                    done.put(MediaStore.Images.Media.IS_PENDING, 0);
                    resolver.update(uri, done, null, null);

                    ret.put("uri", uri.toString());
                    ret.put("location", "Pictures/" + relativeFolder + fileName);
                } else {
                    File baseDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES);
                    File dir = new File(baseDir, relativeFolder);
                    if (!dir.exists() && !dir.mkdirs()) {
                        throw new IOException("Could not create the Pictures folder.");
                    }
                    File outFile = new File(dir, fileName);
                    try (FileOutputStream out = new FileOutputStream(outFile, false)) {
                        out.write(bytes);
                        out.flush();
                    }
                    MediaScannerConnection.scanFile(
                        getContext(),
                        new String[] { outFile.getAbsolutePath() },
                        new String[] { mimeType },
                        null
                    );
                    ret.put("uri", Uri.fromFile(outFile).toString());
                    ret.put("location", "Pictures/" + relativeFolder + fileName);
                }

                resolveOnMain(call, ret);
            } catch (Exception error) {
                rejectOnMain(call, error.getMessage() != null ? error.getMessage() : "Could not save image.");
            }
        }).start();
    }

    /* ---------------------------------------------------------------------- */
    /* Copy image to clipboard via a FileProvider content URI                  */
    /* ---------------------------------------------------------------------- */

    @PluginMethod
    public void copyImage(PluginCall call) {
        final String mimeType = call.getString("mimeType", "image/png");
        final String data = call.getString("data");

        new Thread(() -> {
            try {
                byte[] bytes = decodeBase64Payload(data);
                if (bytes.length == 0) {
                    throw new IOException("Image data is empty.");
                }

                String normalizedMime = mimeType != null ? mimeType.toLowerCase() : "image/png";
                String extension = "png";
                if ("image/jpeg".equals(normalizedMime) || "image/jpg".equals(normalizedMime)) {
                    extension = "jpg";
                } else if ("image/webp".equals(normalizedMime)) {
                    extension = "webp";
                } else {
                    normalizedMime = "image/png";
                }

                File cacheDir = new File(getContext().getCacheDir(), "clipboard");
                if (!cacheDir.exists() && !cacheDir.mkdirs()) {
                    throw new IOException("Could not prepare clipboard cache.");
                }
                File[] existing = cacheDir.listFiles();
                if (existing != null) {
                    long cutoff = System.currentTimeMillis() - 24L * 60L * 60L * 1000L;
                    for (File old : existing) {
                        if (old.lastModified() < cutoff) {
                            //noinspection ResultOfMethodCallIgnored
                            old.delete();
                        }
                    }
                }

                File outFile = new File(cacheDir, "lytreader-clipboard-" + System.currentTimeMillis() + "." + extension);
                try (FileOutputStream out = new FileOutputStream(outFile, false)) {
                    out.write(bytes);
                    out.flush();
                }

                Uri uri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    outFile
                );
                getBridge().executeOnMainThread(() -> {
                    try {
                        ClipboardManager clipboard = (ClipboardManager) getContext()
                            .getSystemService(Context.CLIPBOARD_SERVICE);
                        if (clipboard == null) {
                            rejectOnMain(call, "Clipboard is unavailable.");
                            return;
                        }
                        ClipData clip = ClipData.newUri(getContext().getContentResolver(), "LytReader image", uri);
                        clipboard.setPrimaryClip(clip);
                        JSObject ret = new JSObject();
                        ret.put("copied", true);
                        call.resolve(ret);
                    } catch (Exception error) {
                        rejectOnMain(
                            call,
                            error.getMessage() != null ? error.getMessage() : "Could not copy image."
                        );
                    }
                });
            } catch (Exception error) {
                rejectOnMain(
                    call,
                    error.getMessage() != null ? error.getMessage() : "Could not copy image."
                );
            }
        }).start();
    }

    /* ---------------------------------------------------------------------- */
    /* Native window background + system bar appearance                       */
    /* ---------------------------------------------------------------------- */

    @PluginMethod
    public void setSystemBarsTheme(PluginCall call) {
        final boolean isLight = call.getBoolean("isLight", false);
        final String rawBackground = call.getString("backgroundColor", isLight ? "#f4ecd8" : "#121212");
        getBridge().executeOnMainThread(() -> {
            try {
                int background;
                try {
                    background = Color.parseColor(rawBackground);
                } catch (Exception ignored) {
                    background = Color.parseColor(isLight ? "#f4ecd8" : "#121212");
                }
                if (getActivity() == null) {
                    call.resolve();
                    return;
                }
                View decor = getActivity().getWindow().getDecorView();
                decor.setBackgroundColor(background);
                View content = getActivity().findViewById(android.R.id.content);
                if (content != null) {
                    content.setBackgroundColor(background);
                }
                WindowCompat.getInsetsController(getActivity().getWindow(), decor)
                    .setAppearanceLightStatusBars(isLight);
                WindowCompat.getInsetsController(getActivity().getWindow(), decor)
                    .setAppearanceLightNavigationBars(isLight);
                call.resolve();
            } catch (Exception error) {
                call.reject(
                    error.getMessage() != null ? error.getMessage() : "Could not update system bars theme."
                );
            }
        });
    }

    /* ---------------------------------------------------------------------- */
    /* Themed in-app browser (Chrome Custom Tabs)                             */
    /* ---------------------------------------------------------------------- */

    @PluginMethod
    public void openBrowser(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("Missing URL.");
            return;
        }
        try {
            Uri parsed = Uri.parse(url);
            String scheme = parsed.getScheme();
            if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) {
                call.reject("Unsupported URL protocol.");
                return;
            }
        } catch (Exception error) {
            call.reject("Invalid URL.");
            return;
        }

        final String theme = call.getString("theme", "dark");
        final String mode = call.getString("mode", "web");
        try {
            Class<?> target = "auth".equals(mode)
                ? ThemedBrowserActivity.class
                : InAppWebBrowserActivity.class;
            Intent intent = new Intent(getContext(), target);
            intent.putExtra("url", url);
            intent.putExtra("theme", theme);
            intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject(
                error.getMessage() != null ? error.getMessage() : "Could not open browser."
            );
        }
    }

    @PluginMethod
    public void closeBrowser(PluginCall call) {
        InAppWebBrowserActivity.finishActive();
        try {
            Intent intent = new Intent(getContext(), ThemedBrowserActivity.class);
            intent.putExtra("close", true);
            intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        } catch (Exception ignored) {
            // Browser activity may already be gone.
        }
        call.resolve();
    }

    /* ---------------------------------------------------------------------- */
    /* Native JSON fetch (avoids WebView CORS restrictions)                   */
    /* ---------------------------------------------------------------------- */

    @PluginMethod
    public void fetchJson(PluginCall call) {
        final String urlString = call.getString("url");
        if (urlString == null || urlString.trim().isEmpty()) {
            call.reject("Missing URL.");
            return;
        }

        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                URL url = new URL(urlString);
                String protocol = url.getProtocol();
                if (!"https".equals(protocol) && !"http".equals(protocol)) {
                    throw new IOException("Unsupported URL protocol.");
                }
                connection = (HttpURLConnection) url.openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(20000);
                connection.setReadTimeout(20000);
                connection.setRequestProperty("Accept", "application/json");
                connection.setRequestProperty("User-Agent", "LytReader-Updater/1.0");

                int code = connection.getResponseCode();
                if (code < 200 || code >= 300) {
                    throw new IOException("Update server returned HTTP " + code + ".");
                }

                String body = readStreamToString(connection.getInputStream());
                JSONObject json = new JSONObject(body);
                resolveOnMain(call, new JSObject(json.toString()));
            } catch (Exception error) {
                rejectOnMain(
                    call,
                    error.getMessage() != null ? error.getMessage() : "Could not fetch update metadata."
                );
            } finally {
                if (connection != null) {
                    connection.disconnect();
                }
            }
        }).start();
    }

    /* ---------------------------------------------------------------------- */
    /* APK update download + installer                                        */
    /* ---------------------------------------------------------------------- */

    @PluginMethod
    public void downloadApk(PluginCall call) {
        if (downloadInProgress) {
            call.reject("An update download is already in progress.");
            return;
        }

        final String urlString = call.getString("url");
        final String fileName = sanitizeFileName(call.getString("fileName"), "lytreader-update.apk");
        final String expectedSha = call.getString("sha256", "").trim().toLowerCase();

        if (urlString == null || urlString.trim().isEmpty()) {
            call.reject("Missing update download URL.");
            return;
        }
        if (!expectedSha.matches("^[0-9a-f]{64}$")) {
            call.reject("Update metadata is missing a valid SHA-256 checksum.");
            return;
        }
        if (!fileName.toLowerCase().endsWith(".apk")) {
            call.reject("Invalid update file name.");
            return;
        }

        downloadInProgress = true;

        new Thread(() -> {
            HttpURLConnection connection = null;
            File tempFile = null;
            try {
                URL url = new URL(urlString);
                String protocol = url.getProtocol();
                if (!"https".equals(protocol) && !"http".equals(protocol)) {
                    throw new IOException("Unsupported download URL protocol.");
                }

                File baseDir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (baseDir == null) {
                    throw new IOException("External storage is unavailable.");
                }
                File updatesDir = new File(baseDir, "updates");
                if (!updatesDir.exists() && !updatesDir.mkdirs()) {
                    throw new IOException("Could not create the updates directory.");
                }

                File outputFile = new File(updatesDir, fileName);
                tempFile = new File(updatesDir, fileName + ".part");
                if (tempFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tempFile.delete();
                }

                connection = (HttpURLConnection) url.openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(30000);
                connection.setReadTimeout(30000);
                connection.setRequestProperty("Accept", "application/octet-stream");
                connection.setRequestProperty("User-Agent", "LytReader-Updater/1.0");

                int code = connection.getResponseCode();
                if (code != HttpURLConnection.HTTP_OK) {
                    throw new IOException("Update download failed (HTTP " + code + ").");
                }

                long total = connection.getContentLengthLong();
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                byte[] buffer = new byte[64 * 1024];
                long loaded = 0;
                long lastEmit = 0;

                try (
                    InputStream input = connection.getInputStream();
                    FileOutputStream output = new FileOutputStream(tempFile, false)
                ) {
                    int read;
                    while ((read = input.read(buffer)) > 0) {
                        output.write(buffer, 0, read);
                        digest.update(buffer, 0, read);
                        loaded += read;
                        long now = System.currentTimeMillis();
                        if (now - lastEmit >= 100) {
                            lastEmit = now;
                            emitDownloadProgress(loaded, total);
                        }
                    }
                    output.flush();
                }

                if (total > 0 && loaded != total) {
                    throw new IOException("Update download was incomplete.");
                }

                String actualSha = toHex(digest.digest());
                if (!actualSha.equalsIgnoreCase(expectedSha)) {
                    throw new IOException("Downloaded update failed integrity check (SHA-256 mismatch).");
                }

                if (outputFile.exists() && !outputFile.delete()) {
                    throw new IOException("Could not replace the previous update file.");
                }
                if (!tempFile.renameTo(outputFile)) {
                    throw new IOException("Could not finalize the downloaded update.");
                }

                tempFile = null;
                downloadedApkFile = outputFile;
                downloadInProgress = false;
                emitDownloadProgress(loaded, Math.max(total, loaded));

                JSObject ret = new JSObject();
                ret.put("filePath", outputFile.getAbsolutePath());
                ret.put("fileName", outputFile.getName());
                resolveOnMain(call, ret);
            } catch (Exception error) {
                downloadInProgress = false;
                if (tempFile != null && tempFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tempFile.delete();
                }
                rejectOnMain(
                    call,
                    error.getMessage() != null ? error.getMessage() : "Could not download the update."
                );
            } finally {
                if (connection != null) {
                    connection.disconnect();
                }
            }
        }).start();
    }

    @PluginMethod
    public void canInstallPackages(PluginCall call) {
        JSObject ret = new JSObject();
        boolean allowed =
            Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            getContext().getPackageManager().canRequestPackageInstalls();
        ret.put("allowed", allowed);
        call.resolve(ret);
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        File apk = downloadedApkFile;
        if (apk == null || !apk.exists() || apk.length() == 0) {
            call.reject("No downloaded update is ready to install.");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent settingsIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(settingsIntent);

            JSObject ret = new JSObject();
            ret.put("launched", false);
            ret.put("needsPermission", true);
            call.resolve(ret);
            return;
        }

        try {
            Uri apkUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                apk
            );
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            installIntent.setClipData(ClipData.newRawUri("apk", apkUri));
            getActivity().startActivity(installIntent);

            JSObject ret = new JSObject();
            ret.put("launched", true);
            ret.put("needsPermission", false);
            call.resolve(ret);
        } catch (Exception error) {
            call.reject(
                "Could not open the Android installer: " +
                (error.getMessage() != null ? error.getMessage() : "unknown error")
            );
        }
    }

    @PluginMethod
    public void setSelectionGestureExclusion(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.resolve();
            return;
        }
        final JSONArray rects = call.getData().optJSONArray("rects");
        final double viewportWidth = call.getData().optDouble("viewportWidth", 0);
        final double viewportHeight = call.getData().optDouble("viewportHeight", 0);
        getBridge().executeOnMainThread(() -> {
            try {
                WebView webView = getBridge().getWebView();
                if (webView == null) {
                    call.resolve();
                    return;
                }
                List<Rect> out = new ArrayList<>();
                int width = webView.getWidth();
                int height = webView.getHeight();
                if (rects != null && viewportWidth > 0 && viewportHeight > 0 && width > 0 && height > 0) {
                    double scaleX = width / viewportWidth;
                    double scaleY = height / viewportHeight;
                    for (int i = 0; i < rects.length(); i++) {
                        JSONObject rect = rects.optJSONObject(i);
                        if (rect == null) continue;
                        int left = (int) Math.round(rect.optDouble("left", 0) * scaleX);
                        int top = (int) Math.round(rect.optDouble("top", 0) * scaleY);
                        int right = (int) Math.round(rect.optDouble("right", 0) * scaleX);
                        int bottom = (int) Math.round(rect.optDouble("bottom", 0) * scaleY);
                        left = Math.max(0, Math.min(width, left));
                        right = Math.max(0, Math.min(width, right));
                        top = Math.max(0, Math.min(height, top));
                        bottom = Math.max(0, Math.min(height, bottom));
                        if (right > left && bottom > top) {
                            out.add(new Rect(left, top, right, bottom));
                        }
                    }
                }
                webView.setSystemGestureExclusionRects(out);
            } catch (Exception ignored) {
                // Gesture exclusion is best-effort.
            }
            call.resolve();
        });
    }
}
