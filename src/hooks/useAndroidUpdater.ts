import { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { DwellingUpdater, type CachedApkInfo } from 'dwelling-updater';
import type { AppUpdateInfo } from '../utils/appUpdate';

export type AndroidUpdatePhase =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'needs_permission'
  | 'installing'
  | 'pending_user_action'
  | 'cancelled'
  | 'error'
  | 'success';

export interface AndroidUpdaterController {
  available: boolean;
  phase: AndroidUpdatePhase;
  bytesReceived: number;
  totalBytes: number;
  percent: number;
  cachedApk: CachedApkInfo | null;
  canInstallPackages: boolean | null;
  message: string | null;
  busy: boolean;
  startDownload: (target: AppUpdateInfo) => Promise<void>;
  cancelDownload: () => Promise<void>;
  startInstall: () => Promise<void>;
  openInstallSettings: () => Promise<void>;
}

export function isNativeAndroidUpdaterAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return (
      Capacitor.isNativePlatform() &&
      Capacitor.getPlatform() === 'android' &&
      Capacitor.isPluginAvailable('DwellingUpdater')
    );
  } catch {
    return false;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = String((err as { message?: unknown }).message || '').trim();
    if (msg) return msg;
  }
  return fallback;
}

function getErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code?: unknown }).code || '');
  }
  return '';
}

function isExpectedHttpsApk(info: AppUpdateInfo): { ok: true; url: string; fileName: string } | { ok: false; reason: string } {
  const url = info.apkDownloadUrl;
  const fileName = `Dwelling-v${info.latestVersion}.apk`;
  if (!url) {
    return { ok: false, reason: `Release v${info.latestVersion} does not include ${fileName}.` };
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') {
      return { ok: false, reason: 'Only HTTPS APK downloads are allowed.' };
    }
    if (!parsed.pathname.endsWith(`/${fileName}`) && !parsed.pathname.endsWith(fileName)) {
      return { ok: false, reason: `Only the official ${fileName} asset can be installed in-app.` };
    }
  } catch {
    return { ok: false, reason: 'The APK download URL is invalid.' };
  }
  return { ok: true, url, fileName };
}

export function useAndroidUpdater(): AndroidUpdaterController {
  const [available] = useState(() => isNativeAndroidUpdaterAvailable());
  const [phase, setPhase] = useState<AndroidUpdatePhase>('idle');
  const [bytesReceived, setBytesReceived] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [percent, setPercent] = useState(-1);
  const [cachedApk, setCachedApk] = useState<CachedApkInfo | null>(null);
  const [canInstallPackages, setCanInstallPackages] = useState<boolean | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const actionLockRef = useRef(false);
  const phaseRef = useRef<AndroidUpdatePhase>('idle');
  const cachedApkRef = useRef<CachedApkInfo | null>(null);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    cachedApkRef.current = cachedApk;
  }, [cachedApk]);

  // Run selective cleanup + session abandonment on launch and bind native listeners
  useEffect(() => {
    if (!available) return;

    let cancelled = false;
    const handles: PluginListenerHandle[] = [];

    const setup = async () => {
      try {
        const progressHandle = await DwellingUpdater.addListener('downloadProgress', (ev) => {
          if (cancelled) return;
          setBytesReceived(ev.bytesReceived);
          setTotalBytes(ev.totalBytes);
          setPercent(ev.percent);
        });
        handles.push(progressHandle);

        const installHandle = await DwellingUpdater.addListener('installStatus', (ev) => {
          if (cancelled) return;
          if (ev.status === 'pending_user_action') {
            setPhase('pending_user_action');
            setMessage(ev.message);
            return;
          }
          actionLockRef.current = false;
          if (ev.status === 'success') {
            setPhase('success');
            setMessage(ev.message);
            return;
          }
          if (ev.status === 'cancelled') {
            setPhase('cancelled');
            setMessage(ev.message);
            return;
          }
          setPhase('error');
          setMessage(ev.message);
        });
        handles.push(installHandle);

        const resumeHandle = await DwellingUpdater.addListener('appResumed', (ev) => {
          if (cancelled) return;
          setCanInstallPackages(ev.canInstallPackages);
          const activePhase = phaseRef.current;
          const isBusy =
            activePhase === 'downloading' ||
            activePhase === 'verifying' ||
            activePhase === 'installing' ||
            activePhase === 'pending_user_action';
          if (isBusy) return;

          if (ev.cachedApk) {
            setCachedApk(ev.cachedApk);
            if (activePhase === 'needs_permission' && ev.canInstallPackages) {
              setPhase('ready');
              setMessage('Install permission enabled. Tap Install update to continue.');
            } else if (activePhase === 'ready' && !ev.canInstallPackages) {
              setPhase('needs_permission');
              setMessage('Allow Dwelling to install unknown apps in Settings to continue.');
            } else if (activePhase === 'idle') {
              setPhase(ev.canInstallPackages ? 'ready' : 'needs_permission');
              setMessage(
                ev.canInstallPackages
                  ? `Update v${ev.cachedApk.versionName || 'ready'} is downloaded and ready to install.`
                  : 'Allow Dwelling to install unknown apps in Settings to finish updating.',
              );
            }
          } else if (cachedApkRef.current) {
            setCachedApk(null);
            if (activePhase === 'ready' || activePhase === 'needs_permission' || activePhase === 'cancelled') {
              setPhase('idle');
              setMessage(null);
            }
          }
        });
        handles.push(resumeHandle);

        const snapshot = await DwellingUpdater.cleanupAndInspect();
        if (cancelled) return;
        setCanInstallPackages(snapshot.canInstallPackages);
        if (snapshot.cachedApk) {
          setCachedApk(snapshot.cachedApk);
          setPhase(snapshot.canInstallPackages ? 'ready' : 'needs_permission');
          setMessage(
            snapshot.canInstallPackages
              ? `Update v${snapshot.cachedApk.versionName || 'new'} is downloaded and ready to install.`
              : 'Allow Dwelling to install unknown apps in Settings to finish updating.',
          );
        } else {
          setCachedApk(null);
        }
      } catch {
        // Non-fatal: browser fallback stays available
      }
    };

    void setup();

    return () => {
      cancelled = true;
      for (const handle of handles) {
        void handle.remove();
      }
    };
  }, [available]);

  const runInstallForPath = useCallback(async (apkPath: string) => {
    setPhase('verifying');
    setMessage('Verifying downloaded update...');

    const check = await DwellingUpdater.verifyApk({ path: apkPath });
    if (!check.valid || !check.apk) {
      setCachedApk(null);
      setPhase('error');
      setMessage(check.reason || 'The downloaded APK failed verification. Please retry.');
      actionLockRef.current = false;
      return;
    }

    setCachedApk(check.apk);

    const perm = await DwellingUpdater.canRequestPackageInstalls();
    setCanInstallPackages(perm.allowed);
    if (!perm.allowed) {
      setPhase('needs_permission');
      setMessage('Allow Dwelling to install unknown apps in Settings, then come back to install.');
      actionLockRef.current = false;
      return;
    }

    setPhase('installing');
    setMessage('Preparing Android installer...');

    try {
      const result = await DwellingUpdater.installApk({ path: check.apk.path });
      if (!result.started) {
        actionLockRef.current = false;
        if (result.code === 'PERMISSION_REQUIRED') {
          setCanInstallPackages(false);
          setPhase('needs_permission');
          setMessage(
            result.message || 'Allow Dwelling to install unknown apps in Settings to continue.',
          );
          return;
        }
        setPhase('error');
        setMessage(result.message || 'Could not start Android installer.');
      }
      // When result.started is true, lock remains held until installStatus callback fires
    } catch (err) {
      const code = getErrorCode(err);
      if (code === 'INSTALL_IN_PROGRESS') {
        return;
      }
      actionLockRef.current = false;
      if (code === 'PACKAGE_MISMATCH' || code === 'VERSION_NOT_NEWER' || code === 'CORRUPT_APK' || code === 'FILE_MISSING') {
        setCachedApk(null);
      }
      setPhase('error');
      setMessage(getErrorMessage(err, 'Could not start Android installer.'));
    }
  }, []);

  const startDownload = useCallback(
    async (target: AppUpdateInfo) => {
      if (!available || actionLockRef.current) return;

      const asset = isExpectedHttpsApk(target);
      if (!asset.ok) {
        setPhase('error');
        setMessage(asset.reason);
        return;
      }

      actionLockRef.current = true;
      setBytesReceived(0);
      setTotalBytes(0);
      setPercent(0);
      setPhase('downloading');
      setMessage(`Downloading ${asset.fileName}...`);

      try {
        const result = await DwellingUpdater.downloadApk({
          url: asset.url,
          fileName: asset.fileName,
        });

        if (result.cancelled || !result.path) {
          actionLockRef.current = false;
          setBytesReceived(0);
          setTotalBytes(0);
          setPercent(-1);
          setPhase(cachedApkRef.current ? 'cancelled' : 'idle');
          setMessage(
            cachedApkRef.current
              ? 'Download cancelled. Your previously downloaded update is still ready.'
              : 'Download cancelled.',
          );
          return;
        }

        await runInstallForPath(result.path);
      } catch (err) {
        const code = getErrorCode(err);
        if (code === 'DOWNLOAD_IN_PROGRESS' || code === 'INSTALL_IN_PROGRESS') {
          return;
        }
        actionLockRef.current = false;
        setPhase('error');
        setMessage(getErrorMessage(err, 'Download failed. Check your connection and try again.'));
      }
    },
    [available, runInstallForPath],
  );

  const cancelDownload = useCallback(async () => {
    if (!available) return;
    try {
      await DwellingUpdater.cancelDownload();
    } catch {
      // Ignore cancel errors; downloadApk promise handles cleanup
    }
  }, [available]);

  const startInstall = useCallback(async () => {
    if (!available || actionLockRef.current) return;
    const apk = cachedApkRef.current;
    if (!apk?.path) {
      setPhase('error');
      setMessage('No downloaded update is cached. Download the update again.');
      return;
    }

    actionLockRef.current = true;
    try {
      await runInstallForPath(apk.path);
    } catch (err) {
      actionLockRef.current = false;
      setPhase('error');
      setMessage(getErrorMessage(err, 'Could not verify or install the update.'));
    }
  }, [available, runInstallForPath]);

  const openInstallSettings = useCallback(async () => {
    if (!available) return;
    try {
      await DwellingUpdater.openInstallPermissionSettings();
    } catch (err) {
      setMessage(getErrorMessage(err, 'Could not open Android Settings.'));
    }
  }, [available]);

  const busy =
    phase === 'downloading' ||
    phase === 'verifying' ||
    phase === 'installing' ||
    phase === 'pending_user_action';

  return {
    available,
    phase,
    bytesReceived,
    totalBytes,
    percent,
    cachedApk,
    canInstallPackages,
    message,
    busy,
    startDownload,
    cancelDownload,
    startInstall,
    openInstallSettings,
  };
}
