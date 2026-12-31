package app.dwelling.apartments.updater;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;

public class InstallStatusReceiver extends BroadcastReceiver {
    public static final String ACTION_INSTALL_STATUS = "app.dwelling.apartments.updater.ACTION_INSTALL_STATUS";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION_INSTALL_STATUS.equals(intent.getAction())) {
            return;
        }

        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        int sessionId = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
        String extraMessage = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);

        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirmIntent = getConfirmIntent(intent);
            if (confirmIntent == null) {
                DwellingUpdaterPlugin.onInstallResult(
                    "error",
                    "CONFIRM_INTENT_MISSING",
                    "Android requested confirmation, but the installer screen could not be opened.",
                    sessionId
                );
                return;
            }

            DwellingUpdaterPlugin.onPendingUserAction(
                "Confirm the update prompt to finish installing Dwelling.",
                sessionId
            );

            try {
                Activity activity = DwellingUpdaterPlugin.getActiveActivity();
                if (activity != null && !activity.isFinishing() && !activity.isDestroyed()) {
                    confirmIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
                    activity.startActivity(confirmIntent);
                } else {
                    confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.getApplicationContext().startActivity(confirmIntent);
                }
            } catch (Exception e) {
                DwellingUpdaterPlugin.onInstallResult(
                    "error",
                    "CONFIRM_LAUNCH_FAILED",
                    "Could not open Android's install confirmation dialog. Try again or download in browser.",
                    sessionId
                );
            }
            return;
        }

        if (status == PackageInstaller.STATUS_SUCCESS) {
            DwellingUpdaterPlugin.onInstallResult(
                "success",
                "STATUS_SUCCESS",
                "Dwelling update installed.",
                sessionId
            );
            return;
        }

        if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            DwellingUpdaterPlugin.onInstallResult(
                "cancelled",
                "STATUS_FAILURE_ABORTED",
                "Installation was cancelled. Your downloaded update is still ready if you want to try again.",
                sessionId
            );
            return;
        }

        String code = mapStatusCode(status);
        String message = mapFailureMessage(status, extraMessage);
        DwellingUpdaterPlugin.onInstallResult("error", code, message, sessionId);
    }

    @SuppressWarnings("deprecation")
    private Intent getConfirmIntent(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
        }
        return intent.getParcelableExtra(Intent.EXTRA_INTENT);
    }

    private String mapStatusCode(int status) {
        switch (status) {
            case PackageInstaller.STATUS_FAILURE_BLOCKED:
                return "STATUS_FAILURE_BLOCKED";
            case PackageInstaller.STATUS_FAILURE_CONFLICT:
                return "STATUS_FAILURE_CONFLICT";
            case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                return "STATUS_FAILURE_INCOMPATIBLE";
            case PackageInstaller.STATUS_FAILURE_INVALID:
                return "STATUS_FAILURE_INVALID";
            case PackageInstaller.STATUS_FAILURE_STORAGE:
                return "STATUS_FAILURE_STORAGE";
            default:
                return "STATUS_FAILURE";
        }
    }

    private String mapFailureMessage(int status, String extraMessage) {
        switch (status) {
            case PackageInstaller.STATUS_FAILURE_BLOCKED:
                return "Installation was blocked by Android or device policy. You can try downloading in your browser.";
            case PackageInstaller.STATUS_FAILURE_CONFLICT:
                return "This update conflicts with the installed app (for example, a different signing key).";
            case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                return "This APK is not compatible with your device.";
            case PackageInstaller.STATUS_FAILURE_INVALID:
                return "The downloaded APK appears invalid or corrupted. Please retry the download.";
            case PackageInstaller.STATUS_FAILURE_STORAGE:
                return "Not enough storage space to install the update. Free some space and try again.";
            default:
                if (extraMessage != null && !extraMessage.trim().isEmpty()) {
                    return "Installation failed: " + extraMessage.trim();
                }
                return "Installation failed. Please try again or download in your browser.";
        }
    }
}
