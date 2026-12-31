import type { PluginListenerHandle } from '@capacitor/core';

export interface CachedApkInfo {
  path: string;
  fileName: string;
  packageName: string;
  versionName: string;
  versionCode: number;
  sizeBytes: number;
}

export interface CleanupAndInspectResult {
  deletedCount: number;
  abandonedSessions: number;
  currentPackageName: string;
  currentVersionName: string;
  currentVersionCode: number;
  canInstallPackages: boolean;
  cachedApk: CachedApkInfo | null;
}

export interface DownloadProgressEvent {
  bytesReceived: number;
  totalBytes: number;
  percent: number;
  fileName: string;
}

export interface InstallStatusEvent {
  status: 'pending_user_action' | 'success' | 'cancelled' | 'error';
  code?: string;
  message: string;
  sessionId?: number;
}

export interface AppResumedEvent {
  canInstallPackages: boolean;
  cachedApk: CachedApkInfo | null;
}

export interface DownloadApkResult {
  cancelled: boolean;
  path?: string;
  fileName?: string;
  sizeBytes?: number;
}

export interface VerifyApkResult {
  valid: boolean;
  code?: string;
  reason?: string;
  apk?: CachedApkInfo;
}

export interface InstallApkResult {
  started: boolean;
  sessionId?: number;
  code?: string;
  message?: string;
}

export interface DwellingUpdaterPlugin {
  cleanupAndInspect(): Promise<CleanupAndInspectResult>;
  downloadApk(options: { url: string; fileName: string }): Promise<DownloadApkResult>;
  cancelDownload(): Promise<{ cancelled: boolean }>;
  verifyApk(options: { path: string }): Promise<VerifyApkResult>;
  deleteCachedApk(options: { path?: string }): Promise<{ deletedCount: number }>;
  canRequestPackageInstalls(): Promise<{ allowed: boolean }>;
  openInstallPermissionSettings(): Promise<{ opened: boolean }>;
  installApk(options: { path: string }): Promise<InstallApkResult>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (event: DownloadProgressEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'installStatus',
    listenerFunc: (event: InstallStatusEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'appResumed',
    listenerFunc: (event: AppResumedEvent) => void,
  ): Promise<PluginListenerHandle>;
}

export declare const DwellingUpdater: DwellingUpdaterPlugin;
