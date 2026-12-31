package app.dwelling.apartments.updater;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "DwellingUpdater")
public class DwellingUpdaterPlugin extends Plugin {
    private static final String UPDATES_DIR_NAME = "updates";
    private static final int MAX_REDIRECTS = 5;
    private static final int CONNECT_TIMEOUT_MS = 20_000;
    private static final int READ_TIMEOUT_MS = 30_000;
    private static final int BUFFER_SIZE = 32 * 1024;
    private static final Pattern APK_FILENAME_PATTERN = Pattern.compile("^Dwelling-v[0-9A-Za-z._-]+\\.apk$");

    private static WeakReference<DwellingUpdaterPlugin> instanceRef = new WeakReference<>(null);
    private static final AtomicBoolean installInProgress = new AtomicBoolean(false);
    private static volatile int activeSessionId = -1;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final ExecutorService cancelExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean downloadInProgress = new AtomicBoolean(false);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private volatile HttpURLConnection activeConnection = null;

    @Override
    public void load() {
        super.load();
        instanceRef = new WeakReference<>(this);
    }

    @Override
    protected void handleOnDestroy() {
        DwellingUpdaterPlugin current = instanceRef.get();
        if (current == this) {
            instanceRef.clear();
        }
        cancelRequested.set(true);
        disconnectActiveConnectionAsync();
        executor.shutdownNow();
        cancelExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        instanceRef = new WeakReference<>(this);
        executor.execute(() -> {
            try {
                Context context = getContext();
                if (context == null) return;
                boolean allowed = canInstallPackages(context);
                JSObject bestApk = findBestValidCachedApk(context, false);
                JSObject event = new JSObject();
                event.put("canInstallPackages", allowed);
                if (bestApk != null) {
                    event.put("cachedApk", bestApk);
                } else {
                    event.put("cachedApk", JSObject.NULL);
                }
                notifyListeners("appResumed", event);
            } catch (Exception ignored) {
                // Non-fatal resume sync
            }
        });
    }

    static Activity getActiveActivity() {
        DwellingUpdaterPlugin plugin = instanceRef.get();
        return plugin != null ? plugin.getActivity() : null;
    }

    static void onPendingUserAction(String message, int sessionId) {
        DwellingUpdaterPlugin plugin = instanceRef.get();
        if (plugin == null) return;
        JSObject event = new JSObject();
        event.put("status", "pending_user_action");
        event.put("message", message);
        event.put("sessionId", sessionId);
        plugin.notifyListeners("installStatus", event);
    }

    static void onInstallResult(String status, String code, String message, int sessionId) {
        if (activeSessionId == sessionId || activeSessionId == -1) {
            activeSessionId = -1;
            installInProgress.set(false);
        }
        DwellingUpdaterPlugin plugin = instanceRef.get();
        if (plugin == null) return;
        JSObject event = new JSObject();
        event.put("status", status);
        event.put("code", code);
        event.put("message", message);
        event.put("sessionId", sessionId);
        plugin.notifyListeners("installStatus", event);
    }

    @PluginMethod
    public void cleanupAndInspect(PluginCall call) {
        executor.execute(() -> {
            try {
                Context context = getContext();
                int abandonedSessions = abandonLeftoverSessions(context);
                activeSessionId = -1;
                installInProgress.set(false);

                CleanupResult cleanup = cleanUpdatesDirectory(context);
                PackageInfo current = getCurrentPackageInfo(context);

                JSObject result = new JSObject();
                result.put("deletedCount", cleanup.deletedCount);
                result.put("abandonedSessions", abandonedSessions);
                result.put("currentPackageName", context.getPackageName());
                result.put("currentVersionName", current.versionName != null ? current.versionName : "");
                result.put("currentVersionCode", getVersionCode(current));
                result.put("canInstallPackages", canInstallPackages(context));
                if (cleanup.bestApk != null) {
                    result.put("cachedApk", cleanup.bestApk);
                } else {
                    result.put("cachedApk", JSObject.NULL);
                }
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Failed to inspect cached updates: " + e.getMessage(), "CLEANUP_FAILED");
            }
        });
    }

    @PluginMethod
    public void downloadApk(PluginCall call) {
        String rawUrl = call.getString("url");
        String rawFileName = call.getString("fileName");

        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("Missing APK download URL.", "INVALID_URL");
            return;
        }
        if (!isHttpsUrl(rawUrl.trim())) {
            call.reject("APK download URL must use HTTPS.", "INSECURE_URL");
            return;
        }

        String safeFileName = sanitizeApkFileName(rawFileName);
        if (safeFileName == null) {
            call.reject("Only official Dwelling-v{version}.apk assets can be downloaded.", "INVALID_FILENAME");
            return;
        }

        if (!downloadInProgress.compareAndSet(false, true)) {
            call.reject("An update download is already in progress.", "DOWNLOAD_IN_PROGRESS");
            return;
        }
        if (installInProgress.get()) {
            downloadInProgress.set(false);
            call.reject("An update installation is currently in progress.", "INSTALL_IN_PROGRESS");
            return;
        }

        cancelRequested.set(false);

        executor.execute(() -> {
            File partFile = null;
            HttpURLConnection conn = null;
            try {
                Context context = getContext();
                File updatesDir = ensureUpdatesDir(context);
                File finalFile = new File(updatesDir, safeFileName);
                partFile = new File(updatesDir, safeFileName + ".part");
                deleteFileQuietly(partFile);

                conn = openHttpsConnectionFollowingRedirects(rawUrl.trim());
                activeConnection = conn;

                int responseCode = conn.getResponseCode();
                if (responseCode < 200 || responseCode >= 300) {
                    throw new IOException("Server returned HTTP " + responseCode + " while downloading update.");
                }

                long totalBytes = getContentLength(conn);
                long bytesReceived = 0L;
                int lastPercent = -2;
                long lastEmitMs = 0L;

                emitDownloadProgress(safeFileName, 0L, totalBytes, totalBytes > 0 ? 0 : -1);

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     OutputStream out = new FileOutputStream(partFile, false)) {
                    byte[] buffer = new byte[BUFFER_SIZE];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        if (cancelRequested.get() || Thread.currentThread().isInterrupted()) {
                            deleteFileQuietly(partFile);
                            JSObject cancelled = new JSObject();
                            cancelled.put("cancelled", true);
                            call.resolve(cancelled);
                            return;
                        }
                        out.write(buffer, 0, read);
                        bytesReceived += read;

                        int percent = totalBytes > 0
                            ? (int) Math.min(100L, (bytesReceived * 100L) / totalBytes)
                            : -1;
                        long now = System.currentTimeMillis();
                        if (percent != lastPercent || now - lastEmitMs >= 140L) {
                            emitDownloadProgress(safeFileName, bytesReceived, totalBytes, percent);
                            lastPercent = percent;
                            lastEmitMs = now;
                        }
                    }
                    out.flush();
                }

                if (cancelRequested.get()) {
                    deleteFileQuietly(partFile);
                    JSObject cancelled = new JSObject();
                    cancelled.put("cancelled", true);
                    call.resolve(cancelled);
                    return;
                }

                if (totalBytes > 0 && bytesReceived != totalBytes) {
                    throw new IOException("Download ended early (" + bytesReceived + " of " + totalBytes + " bytes).");
                }
                if (bytesReceived <= 0) {
                    throw new IOException("Downloaded file is empty.");
                }

                emitDownloadProgress(safeFileName, bytesReceived, totalBytes, 100);

                if (finalFile.exists()) {
                    deleteFileQuietly(finalFile);
                }
                if (!partFile.renameTo(finalFile)) {
                    copyFile(partFile, finalFile);
                    deleteFileQuietly(partFile);
                }

                JSObject result = new JSObject();
                result.put("cancelled", false);
                result.put("path", finalFile.getAbsolutePath());
                result.put("fileName", safeFileName);
                result.put("sizeBytes", finalFile.length());
                call.resolve(result);
            } catch (Exception e) {
                if (partFile != null) {
                    deleteFileQuietly(partFile);
                }
                if (cancelRequested.get()) {
                    JSObject cancelled = new JSObject();
                    cancelled.put("cancelled", true);
                    call.resolve(cancelled);
                    return;
                }
                call.reject(
                    e.getMessage() != null && !e.getMessage().isEmpty()
                        ? e.getMessage()
                        : "Failed to download the update.",
                    "DOWNLOAD_FAILED"
                );
            } finally {
                activeConnection = null;
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                        // Ignore disconnect cleanup error
                    }
                }
                cancelRequested.set(false);
                downloadInProgress.set(false);
            }
        });
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        boolean wasDownloading = downloadInProgress.get();
        cancelRequested.set(true);
        disconnectActiveConnectionAsync();
        JSObject result = new JSObject();
        result.put("cancelled", wasDownloading);
        call.resolve(result);
    }

    @PluginMethod
    public void verifyApk(PluginCall call) {
        String path = call.getString("path");
        executor.execute(() -> {
            try {
                Context context = getContext();
                File apkFile = resolveSafeUpdatesFile(context, path);
                if (apkFile == null || !apkFile.exists() || !apkFile.isFile()) {
                    JSObject res = new JSObject();
                    res.put("valid", false);
                    res.put("code", "FILE_MISSING");
                    res.put("reason", "Downloaded APK file could not be found. Please download it again.");
                    call.resolve(res);
                    return;
                }
                VerificationResult check = verifyApkFile(context, apkFile);
                if (!check.valid) {
                    deleteFileQuietly(apkFile);
                    JSObject res = new JSObject();
                    res.put("valid", false);
                    res.put("code", check.code);
                    res.put("reason", check.reason);
                    call.resolve(res);
                    return;
                }

                JSObject res = new JSObject();
                res.put("valid", true);
                res.put("apk", check.apkJson);
                call.resolve(res);
            } catch (Exception e) {
                JSObject res = new JSObject();
                res.put("valid", false);
                res.put("code", "VERIFY_ERROR");
                res.put("reason", "Could not verify the downloaded APK.");
                call.resolve(res);
            }
        });
    }

    @PluginMethod
    public void deleteCachedApk(PluginCall call) {
        String path = call.getString("path");
        executor.execute(() -> {
            try {
                Context context = getContext();
                int deleted = 0;
                if (path != null && !path.trim().isEmpty()) {
                    File file = resolveSafeUpdatesFile(context, path);
                    if (file != null && file.exists() && file.delete()) {
                        deleted++;
                    }
                } else {
                    File updatesDir = new File(context.getCacheDir(), UPDATES_DIR_NAME);
                    File[] files = updatesDir.listFiles();
                    if (files != null) {
                        for (File file : files) {
                            if (file.isFile() && file.delete()) {
                                deleted++;
                            }
                        }
                    }
                }
                JSObject res = new JSObject();
                res.put("deletedCount", deleted);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Failed to delete cached APK.", "DELETE_FAILED");
            }
        });
    }

    @PluginMethod
    public void canRequestPackageInstalls(PluginCall call) {
        JSObject res = new JSObject();
        res.put("allowed", canInstallPackages(getContext()));
        call.resolve(res);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        try {
            Context context = getContext();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName())
                );
                Activity activity = getActivity();
                if (activity != null && !activity.isFinishing() && !activity.isDestroyed()) {
                    activity.startActivity(intent);
                } else {
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(intent);
                }
            }
            JSObject res = new JSObject();
            res.put("opened", true);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Could not open Android install permission settings.", "SETTINGS_OPEN_FAILED");
        }
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        String path = call.getString("path");
        if (downloadInProgress.get()) {
            call.reject("Wait for the current download to finish before installing.", "DOWNLOAD_IN_PROGRESS");
            return;
        }
        if (!installInProgress.compareAndSet(false, true)) {
            call.reject("An update installation is already in progress.", "INSTALL_IN_PROGRESS");
            return;
        }

        executor.execute(() -> {
            PackageInstaller.Session session = null;
            int sessionId = -1;
            try {
                Context context = getContext();
                File apkFile = resolveSafeUpdatesFile(context, path);
                if (apkFile == null || !apkFile.exists() || !apkFile.isFile()) {
                    installInProgress.set(false);
                    call.reject("Downloaded APK file could not be found. Please download it again.", "FILE_MISSING");
                    return;
                }

                // Always re-verify package name and versionCode right before creating the session
                VerificationResult check = verifyApkFile(context, apkFile);
                if (!check.valid) {
                    deleteFileQuietly(apkFile);
                    installInProgress.set(false);
                    call.reject(check.reason, check.code);
                    return;
                }

                if (!canInstallPackages(context)) {
                    installInProgress.set(false);
                    JSObject res = new JSObject();
                    res.put("started", false);
                    res.put("code", "PERMISSION_REQUIRED");
                    res.put("message", "Allow Dwelling to install unknown apps in Android Settings to continue.");
                    call.resolve(res);
                    return;
                }

                PackageInstaller installer = context.getPackageManager().getPackageInstaller();
                abandonLeftoverSessions(context);

                PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                    PackageInstaller.SessionParams.MODE_FULL_INSTALL
                );
                params.setAppPackageName(context.getPackageName());
                params.setSize(apkFile.length());

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                }

                sessionId = installer.createSession(params);
                activeSessionId = sessionId;
                session = installer.openSession(sessionId);

                try (InputStream in = new BufferedInputStream(new FileInputStream(apkFile));
                     OutputStream out = session.openWrite("dwelling_update.apk", 0, apkFile.length())) {
                    byte[] buffer = new byte[BUFFER_SIZE];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                    }
                    session.fsync(out);
                }

                Intent statusIntent = new Intent(context, InstallStatusReceiver.class);
                statusIntent.setAction(InstallStatusReceiver.ACTION_INSTALL_STATUS);
                statusIntent.setPackage(context.getPackageName());

                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    flags |= PendingIntent.FLAG_MUTABLE;
                }

                PendingIntent pendingIntent = PendingIntent.getBroadcast(
                    context,
                    sessionId,
                    statusIntent,
                    flags
                );

                session.commit(pendingIntent.getIntentSender());
                session.close();
                session = null;

                JSObject res = new JSObject();
                res.put("started", true);
                res.put("sessionId", sessionId);
                call.resolve(res);
            } catch (Exception e) {
                if (session != null) {
                    try {
                        session.abandon();
                    } catch (Exception ignored) {
                        // Ignore abandon failure
                    }
                    try {
                        session.close();
                    } catch (Exception ignored) {
                        // Ignore close failure
                    }
                } else if (sessionId != -1) {
                    try {
                        getContext().getPackageManager().getPackageInstaller().abandonSession(sessionId);
                    } catch (Exception ignored) {
                        // Ignore abandon failure
                    }
                }
                activeSessionId = -1;
                installInProgress.set(false);
                call.reject(
                    e.getMessage() != null && !e.getMessage().isEmpty()
                        ? "Could not start installer: " + e.getMessage()
                        : "Could not start Android installer.",
                    "INSTALL_START_FAILED"
                );
            }
        });
    }

    private void emitDownloadProgress(String fileName, long bytesReceived, long totalBytes, int percent) {
        JSObject data = new JSObject();
        data.put("fileName", fileName);
        data.put("bytesReceived", bytesReceived);
        data.put("totalBytes", totalBytes);
        data.put("percent", percent);
        notifyListeners("downloadProgress", data);
    }

    private void disconnectActiveConnectionAsync() {
        final HttpURLConnection conn = activeConnection;
        if (conn == null) return;
        cancelExecutor.execute(() -> {
            try {
                conn.disconnect();
            } catch (Exception ignored) {
                // Ignore disconnect errors on cancellation
            }
        });
    }

    private HttpURLConnection openHttpsConnectionFollowingRedirects(String startUrl) throws IOException {
        String currentUrl = startUrl;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!isHttpsUrl(currentUrl)) {
                throw new IOException("Blocked non-HTTPS download URL.");
            }
            URL url = new URL(currentUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setRequestProperty("Accept", "application/vnd.android.package-archive, application/octet-stream, */*");
            conn.setRequestProperty("User-Agent", "Dwelling-Android-Updater");
            conn.connect();

            int code = conn.getResponseCode();
            if (code == HttpURLConnection.HTTP_MOVED_PERM
                || code == HttpURLConnection.HTTP_MOVED_TEMP
                || code == HttpURLConnection.HTTP_SEE_OTHER
                || code == 307
                || code == 308) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || location.trim().isEmpty()) {
                    throw new IOException("Download redirect had no target URL.");
                }
                URL resolved = new URL(url, location.trim());
                currentUrl = resolved.toString();
                if (!isHttpsUrl(currentUrl)) {
                    throw new IOException("Blocked redirect to a non-HTTPS URL.");
                }
                continue;
            }
            return conn;
        }
        throw new IOException("Too many redirects while downloading update.");
    }

    private long getContentLength(HttpURLConnection conn) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            return conn.getContentLengthLong();
        }
        return conn.getContentLength();
    }

    private boolean isHttpsUrl(String value) {
        try {
            Uri uri = Uri.parse(value);
            return uri != null
                && "https".equalsIgnoreCase(uri.getScheme())
                && uri.getHost() != null
                && !uri.getHost().trim().isEmpty();
        } catch (Exception e) {
            return false;
        }
    }

    private String sanitizeApkFileName(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        String base = new File(trimmed).getName();
        if (!base.equals(trimmed)) return null;
        if (!APK_FILENAME_PATTERN.matcher(base).matches()) return null;
        return base;
    }

    private File ensureUpdatesDir(Context context) throws IOException {
        File dir = new File(context.getCacheDir(), UPDATES_DIR_NAME);
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Could not create private update cache directory.");
        }
        return dir;
    }

    private File resolveSafeUpdatesFile(Context context, String path) {
        if (path == null || path.trim().isEmpty()) return null;
        try {
            File updatesDir = new File(context.getCacheDir(), UPDATES_DIR_NAME);
            File target = new File(path);
            String dirCanonical = updatesDir.getCanonicalPath() + File.separator;
            String fileCanonical = target.getCanonicalPath();
            if (!fileCanonical.startsWith(dirCanonical)) {
                return null;
            }
            return target;
        } catch (IOException e) {
            return null;
        }
    }

    private int abandonLeftoverSessions(Context context) {
        int count = 0;
        try {
            PackageInstaller installer = context.getPackageManager().getPackageInstaller();
            List<PackageInstaller.SessionInfo> sessions = installer.getMySessions();
            for (PackageInstaller.SessionInfo info : sessions) {
                try {
                    installer.abandonSession(info.getSessionId());
                    count++;
                } catch (Exception ignored) {
                    // Session may already be finalized
                }
            }
        } catch (Exception ignored) {
            // Non-fatal cleanup
        }
        return count;
    }

    private CleanupResult cleanUpdatesDirectory(Context context) {
        CleanupResult result = new CleanupResult();
        File updatesDir = new File(context.getCacheDir(), UPDATES_DIR_NAME);
        if (!updatesDir.exists() || !updatesDir.isDirectory()) {
            return result;
        }
        File[] files = updatesDir.listFiles();
        if (files == null || files.length == 0) {
            return result;
        }

        File bestFile = null;
        long bestVersionCode = -1L;
        long bestModified = -1L;
        JSObject bestJson = null;

        for (File file : files) {
            if (!file.isFile()) continue;
            String name = file.getName();
            if (name.endsWith(".part") || !name.endsWith(".apk") || !APK_FILENAME_PATTERN.matcher(name).matches()) {
                if (file.delete()) result.deletedCount++;
                continue;
            }

            VerificationResult check = verifyApkFile(context, file);
            if (!check.valid) {
                if (file.delete()) result.deletedCount++;
                continue;
            }

            boolean isBetter = check.versionCode > bestVersionCode
                || (check.versionCode == bestVersionCode && file.lastModified() > bestModified);

            if (isBetter) {
                if (bestFile != null && bestFile.delete()) {
                    result.deletedCount++;
                }
                bestFile = file;
                bestVersionCode = check.versionCode;
                bestModified = file.lastModified();
                bestJson = check.apkJson;
            } else {
                if (file.delete()) result.deletedCount++;
            }
        }

        result.bestApk = bestJson;
        return result;
    }

    private JSObject findBestValidCachedApk(Context context, boolean deleteInvalid) {
        File updatesDir = new File(context.getCacheDir(), UPDATES_DIR_NAME);
        if (!updatesDir.exists() || !updatesDir.isDirectory()) {
            return null;
        }
        File[] files = updatesDir.listFiles();
        if (files == null) return null;

        long bestVersionCode = -1L;
        long bestModified = -1L;
        JSObject bestJson = null;

        for (File file : files) {
            if (!file.isFile()) continue;
            String name = file.getName();
            if (!name.endsWith(".apk") || !APK_FILENAME_PATTERN.matcher(name).matches()) {
                if (deleteInvalid) deleteFileQuietly(file);
                continue;
            }
            VerificationResult check = verifyApkFile(context, file);
            if (!check.valid) {
                if (deleteInvalid) deleteFileQuietly(file);
                continue;
            }
            if (check.versionCode > bestVersionCode
                || (check.versionCode == bestVersionCode && file.lastModified() > bestModified)) {
                bestVersionCode = check.versionCode;
                bestModified = file.lastModified();
                bestJson = check.apkJson;
            }
        }
        return bestJson;
    }

    private VerificationResult verifyApkFile(Context context, File apkFile) {
        PackageManager pm = context.getPackageManager();
        PackageInfo archiveInfo = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), 0);
        if (archiveInfo == null || archiveInfo.packageName == null) {
            return VerificationResult.invalid("CORRUPT_APK", "The downloaded file is not a valid Android APK.");
        }

        String ownPackage = context.getPackageName();
        if (!ownPackage.equals(archiveInfo.packageName)) {
            return VerificationResult.invalid(
                "PACKAGE_MISMATCH",
                "The downloaded APK does not match Dwelling's package name."
            );
        }

        PackageInfo currentInfo;
        try {
            currentInfo = getCurrentPackageInfo(context);
        } catch (PackageManager.NameNotFoundException e) {
            return VerificationResult.invalid("CURRENT_INFO_ERROR", "Could not read the installed app version.");
        }

        long currentCode = getVersionCode(currentInfo);
        long candidateCode = getVersionCode(archiveInfo);
        if (candidateCode <= currentCode) {
            return VerificationResult.invalid(
                "VERSION_NOT_NEWER",
                "The downloaded APK is not newer than the currently installed version."
            );
        }

        JSObject apkJson = new JSObject();
        apkJson.put("path", apkFile.getAbsolutePath());
        apkJson.put("fileName", apkFile.getName());
        apkJson.put("packageName", archiveInfo.packageName);
        apkJson.put("versionName", archiveInfo.versionName != null ? archiveInfo.versionName : "");
        apkJson.put("versionCode", candidateCode);
        apkJson.put("sizeBytes", apkFile.length());
        return VerificationResult.valid(candidateCode, apkJson);
    }

    private PackageInfo getCurrentPackageInfo(Context context) throws PackageManager.NameNotFoundException {
        return context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
    }

    @SuppressWarnings("deprecation")
    private long getVersionCode(PackageInfo info) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return info.getLongVersionCode();
        }
        return info.versionCode;
    }

    private boolean canInstallPackages(Context context) {
        if (context == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return context.getPackageManager().canRequestPackageInstalls();
        }
        return true;
    }

    private void deleteFileQuietly(File file) {
        try {
            if (file != null && file.exists()) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        } catch (Exception ignored) {
            // Ignore cleanup failure
        }
    }

    private void copyFile(File src, File dst) throws IOException {
        try (InputStream in = new FileInputStream(src);
             OutputStream out = new FileOutputStream(dst, false)) {
            byte[] buffer = new byte[BUFFER_SIZE];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
            out.flush();
        }
    }

    private static final class CleanupResult {
        int deletedCount = 0;
        JSObject bestApk = null;
    }

    private static final class VerificationResult {
        final boolean valid;
        final String code;
        final String reason;
        final long versionCode;
        final JSObject apkJson;

        private VerificationResult(boolean valid, String code, String reason, long versionCode, JSObject apkJson) {
            this.valid = valid;
            this.code = code;
            this.reason = reason;
            this.versionCode = versionCode;
            this.apkJson = apkJson;
        }

        static VerificationResult valid(long versionCode, JSObject apkJson) {
            return new VerificationResult(true, null, null, versionCode, apkJson);
        }

        static VerificationResult invalid(String code, String reason) {
            return new VerificationResult(false, code, reason, -1L, null);
        }
    }
}
