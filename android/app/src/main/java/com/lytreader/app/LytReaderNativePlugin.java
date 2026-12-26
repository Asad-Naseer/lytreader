package com.lytreader.app;

import android.Manifest;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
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
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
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
}
