import React from 'react';
import { Download, ExternalLink, Loader2, RotateCcw, ShieldAlert, X } from 'lucide-react';
import type { AppUpdateInfo } from '../utils/appUpdate';
import { CURRENT_APP_VERSION } from '../utils/appUpdate';
import { formatBytes, type AndroidUpdaterController } from '../hooks/useAndroidUpdater';
import { GITHUB_REPO } from '../types';

interface UpdateBannerProps {
  update: AppUpdateInfo | null;
  androidUpdater?: AndroidUpdaterController;
  onDismiss: () => void;
}

interface AndroidUpdateCardProps {
  update: AppUpdateInfo | null;
  androidUpdater: AndroidUpdaterController;
  showReleaseNotes?: boolean;
}

function getCachedMatchesUpdate(
  update: AppUpdateInfo | null,
  androidUpdater: AndroidUpdaterController,
): boolean {
  const cached = androidUpdater.cachedApk;
  if (!cached) return false;
  if (!update) return true;
  return cached.fileName === `Dwelling-v${update.latestVersion}.apk`;
}

function getFallbackUrl(update: AppUpdateInfo | null): string {
  if (update?.apkDownloadUrl) return update.apkDownloadUrl;
  if (update?.releaseUrl) return update.releaseUrl;
  return `https://github.com/${GITHUB_REPO}/releases`;
}

function getFallbackLabel(update: AppUpdateInfo | null): string {
  return update?.apkDownloadUrl ? 'Download in browser' : 'View release in browser';
}

function getVersionLabel(
  update: AppUpdateInfo | null,
  androidUpdater: AndroidUpdaterController,
): string {
  if (update?.hasUpdate) return update.latestVersion;
  const cached = androidUpdater.cachedApk;
  if (!cached) return '';
  if (cached.versionName) return cached.versionName;
  const match = cached.fileName.match(/^Dwelling-v(.+)\.apk$/);
  return match ? match[1] : '';
}

interface AndroidActionRowProps {
  update: AppUpdateInfo | null;
  androidUpdater: AndroidUpdaterController;
  tone: 'dark' | 'light';
}

const AndroidActionContent: React.FC<AndroidActionRowProps> = ({
  update,
  androidUpdater,
  tone,
}) => {
  const { phase, bytesReceived, totalBytes, percent, message, busy, cachedApk } = androidUpdater;
  const cachedMatches = getCachedMatchesUpdate(update, androidUpdater);
  const canDownload = Boolean(update?.apkDownloadUrl);
  const fallbackUrl = getFallbackUrl(update);
  const fallbackLabel = getFallbackLabel(update);

  const primaryBtn =
    tone === 'dark'
      ? 'min-h-[40px] inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-white text-[#14532D] text-xs sm:text-sm font-semibold hover:bg-emerald-50 disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer'
      : 'min-h-[40px] inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-xs sm:text-sm font-semibold hover:bg-[#166534] disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer';

  const secondaryBtn =
    tone === 'dark'
      ? 'min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl border border-white/25 text-white text-xs sm:text-sm font-medium hover:bg-white/10 disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer'
      : 'min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs sm:text-sm font-medium hover:bg-slate-50 disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap cursor-pointer';

  const linkClass =
    tone === 'dark'
      ? 'min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 rounded-xl text-emerald-100 text-xs sm:text-sm font-medium hover:bg-white/10 hover:text-white transition-colors whitespace-nowrap'
      : 'min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 rounded-xl text-slate-700 text-xs sm:text-sm font-medium hover:bg-slate-100 transition-colors whitespace-nowrap';

  const trackClass = tone === 'dark' ? 'bg-white/20' : 'bg-emerald-200/70';
  const barClass = tone === 'dark' ? 'bg-white' : 'bg-[#14532D]';
  const metaTextClass = tone === 'dark' ? 'text-emerald-100' : 'text-slate-600';
  const statusTextClass =
    phase === 'error'
      ? tone === 'dark'
        ? 'text-red-200'
        : 'text-[#B91C1C]'
      : phase === 'needs_permission'
        ? tone === 'dark'
          ? 'text-amber-200'
          : 'text-[#B45309]'
        : metaTextClass;

  const progressKnown = totalBytes > 0 && percent >= 0;

  return (
    <div className="space-y-3 w-full">
      {phase === 'downloading' && (
        <div className="space-y-1.5">
          <div
            role="progressbar"
            aria-label="APK download progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressKnown ? percent : undefined}
            className={`h-2 w-full rounded-full overflow-hidden ${trackClass}`}
          >
            {progressKnown ? (
              <div
                className={`h-full rounded-full transition-[width] duration-150 ${barClass}`}
                style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
              />
            ) : (
              <div className={`h-full w-2/5 rounded-full animate-pulse ${barClass}`} />
            )}
          </div>
          <div className={`flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums ${metaTextClass}`}>
            <span>
              {formatBytes(bytesReceived)}
              {totalBytes > 0 ? ` / ${formatBytes(totalBytes)}` : ''}
            </span>
            <span>{progressKnown ? `${percent}%` : 'Downloading...'}</span>
          </div>
        </div>
      )}

      {message && (
        <p className={`text-xs leading-relaxed flex items-start gap-1.5 ${statusTextClass}`}>
          {(phase === 'needs_permission' || phase === 'error') && (
            <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          )}
          <span>{message}</span>
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {phase === 'downloading' && (
          <button
            type="button"
            onClick={() => void androidUpdater.cancelDownload()}
            className={secondaryBtn}
          >
            <X className="w-4 h-4" />
            Cancel
          </button>
        )}

        {(phase === 'verifying' || phase === 'installing' || phase === 'pending_user_action') && (
          <button type="button" disabled className={primaryBtn}>
            <Loader2 className="w-4 h-4 animate-spin" />
            {phase === 'verifying'
              ? 'Verifying...'
              : phase === 'pending_user_action'
                ? 'Waiting for confirmation...'
                : 'Installing...'}
          </button>
        )}

        {phase === 'needs_permission' && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void androidUpdater.openInstallSettings()}
              className={primaryBtn}
            >
              <ShieldAlert className="w-4 h-4" />
              Open Settings
            </button>
            {cachedMatches && cachedApk && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void androidUpdater.startInstall()}
                className={secondaryBtn}
              >
                <Download className="w-4 h-4" />
                Install update
              </button>
            )}
          </>
        )}

        {phase === 'ready' && cachedMatches && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void androidUpdater.startInstall()}
            className={primaryBtn}
          >
            <Download className="w-4 h-4" />
            Install update
          </button>
        )}

        {phase === 'ready' && !cachedMatches && canDownload && update && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void androidUpdater.startDownload(update)}
            className={primaryBtn}
          >
            <Download className="w-4 h-4" />
            Update Now
          </button>
        )}

        {phase === 'cancelled' && (
          <>
            {cachedMatches && cachedApk && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void androidUpdater.startInstall()}
                className={primaryBtn}
              >
                <Download className="w-4 h-4" />
                Install again
              </button>
            )}
            {canDownload && update && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void androidUpdater.startDownload(update)}
                className={cachedMatches ? secondaryBtn : primaryBtn}
              >
                <RotateCcw className="w-4 h-4" />
                {cachedMatches ? 'Retry download' : 'Retry'}
              </button>
            )}
          </>
        )}

        {phase === 'error' && (
          <>
            {cachedMatches && cachedApk && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void androidUpdater.startInstall()}
                className={primaryBtn}
              >
                <Download className="w-4 h-4" />
                Install again
              </button>
            )}
            {canDownload && update && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void androidUpdater.startDownload(update)}
                className={cachedMatches ? secondaryBtn : primaryBtn}
              >
                <RotateCcw className="w-4 h-4" />
                Retry
              </button>
            )}
          </>
        )}

        {(phase === 'idle' || phase === 'success') && !cachedMatches && canDownload && update && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void androidUpdater.startDownload(update)}
            className={primaryBtn}
          >
            <Download className="w-4 h-4" />
            Update Now
          </button>
        )}

        {(phase === 'idle' || phase === 'success') && cachedMatches && cachedApk && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void androidUpdater.startInstall()}
            className={primaryBtn}
          >
            <Download className="w-4 h-4" />
            Install update
          </button>
        )}

        <a
          href={fallbackUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={linkClass}
        >
          <ExternalLink className="w-4 h-4" />
          {fallbackLabel}
        </a>
      </div>
    </div>
  );
};

export const AndroidUpdateCard: React.FC<AndroidUpdateCardProps> = ({
  update,
  androidUpdater,
  showReleaseNotes = true,
}) => {
  const versionLabel = getVersionLabel(update, androidUpdater);
  if (!versionLabel && !androidUpdater.cachedApk) return null;

  return (
    <div className="rounded-xl bg-[#F0FDF4] border border-emerald-200 p-4 space-y-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-[#14532D]">
          {androidUpdater.cachedApk && getCachedMatchesUpdate(update, androidUpdater)
            ? `Update ready to install${versionLabel ? `: v${versionLabel}` : ''}`
            : `Update available${versionLabel ? `: v${versionLabel}` : ''}`}
        </p>
        {showReleaseNotes && update?.releaseNotes && (
          <p className="mt-1 text-xs text-slate-700 line-clamp-2">{update.releaseNotes}</p>
        )}
      </div>
      <AndroidActionContent update={update} androidUpdater={androidUpdater} tone="light" />
    </div>
  );
};

export const UpdateBanner: React.FC<UpdateBannerProps> = ({
  update,
  androidUpdater,
  onDismiss,
}) => {
  // Keep Web / PWA rendering identical to the original behavior
  if (!androidUpdater?.available) {
    if (!update?.hasUpdate) return null;
    const downloadHref = update.apkDownloadUrl || update.releaseUrl;
    return (
      <div
        role="region"
        aria-label="App update available"
        className="mb-4 sm:mb-6 rounded-2xl bg-[#14532D] text-white px-4 py-3.5 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="min-w-0">
          <p className="text-sm font-semibold tracking-tight">
            Update available · v{update.latestVersion}
          </p>
          <p className="mt-0.5 text-xs text-emerald-100 leading-relaxed">
            You are on v{update.currentVersion}. A newer Dwelling release is ready on GitHub.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <a
            href={downloadHref}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-white text-[#14532D] text-xs sm:text-sm font-semibold hover:bg-emerald-50 transition-colors whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            {update.apkDownloadUrl ? 'Download APK' : 'View Release'}
          </a>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss update banner"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-emerald-100 hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  const versionLabel = getVersionLabel(update, androidUpdater);
  if (!versionLabel && !androidUpdater.cachedApk) return null;

  const isCachedReady = Boolean(
    androidUpdater.cachedApk && getCachedMatchesUpdate(update, androidUpdater),
  );
  const currentVersion = update?.currentVersion || CURRENT_APP_VERSION;

  return (
    <div
      role="region"
      aria-label="App update available"
      className="mb-4 sm:mb-6 rounded-2xl bg-[#14532D] text-white px-4 py-3.5 sm:px-5 space-y-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold tracking-tight">
            {isCachedReady
              ? `Update ready to install${versionLabel ? ` · v${versionLabel}` : ''}`
              : `Update available${versionLabel ? ` · v${versionLabel}` : ''}`}
          </p>
          <p className="mt-0.5 text-xs text-emerald-100 leading-relaxed">
            You are on v{currentVersion}.{' '}
            {isCachedReady
              ? 'The verified APK is saved on this device.'
              : 'A newer Dwelling release is ready on GitHub.'}
          </p>
        </div>
        {!androidUpdater.busy && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss update banner"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-emerald-100 hover:bg-white/10 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <AndroidActionContent update={update} androidUpdater={androidUpdater} tone="dark" />
    </div>
  );
};
