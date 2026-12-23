import { GITHUB_REPO } from '../types';

declare const __APP_VERSION__: string | undefined;

export const CURRENT_APP_VERSION =
  typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? __APP_VERSION__ : '1.1.0';

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  apkDownloadUrl: string | null;
  releaseName: string;
  releaseNotes: string;
  publishedAt: string | null;
  checkedAt: number;
}

const CACHE_KEY = 'dwelling_update_check_cache';
const NOTIFIED_KEY = 'dwelling_update_notified_version';
const DISMISSED_KEY = 'dwelling_update_dismissed_version';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function parseVersion(v: string): number[] {
  return v
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => {
      const n = parseInt(part, 10);
      return Number.isNaN(n) ? 0 : n;
    });
}

export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  return false;
}

export function wasVersionNotified(version: string): boolean {
  try {
    return localStorage.getItem(NOTIFIED_KEY) === version;
  } catch {
    return false;
  }
}

export function markVersionNotified(version: string): void {
  try {
    localStorage.setItem(NOTIFIED_KEY, version);
  } catch {
    // ignore storage errors
  }
}

export function isVersionDismissed(version: string): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === version;
  } catch {
    return false;
  }
}

export function dismissVersionBanner(version: string): void {
  try {
    localStorage.setItem(DISMISSED_KEY, version);
  } catch {
    // ignore storage errors
  }
}

export async function checkForGitHubUpdate(force = false): Promise<AppUpdateInfo | null> {
  if (!force) {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (raw) {
        const cached = JSON.parse(raw) as AppUpdateInfo;
        if (
          cached.checkedAt &&
          Date.now() - cached.checkedAt < CACHE_TTL_MS &&
          cached.currentVersion === CURRENT_APP_VERSION
        ) {
          return cached;
        }
      }
    } catch {
      // ignore invalid cache
    }
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      html_url?: string;
      published_at?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };

    const rawTag = String(data.tag_name || '').trim();
    if (!rawTag) return null;

    const latestVersion = rawTag.replace(/^v/i, '');
    const apkAsset = Array.isArray(data.assets)
      ? data.assets.find((a) => String(a.name || '').toLowerCase().endsWith('.apk'))
      : undefined;

    const info: AppUpdateInfo = {
      currentVersion: CURRENT_APP_VERSION,
      latestVersion,
      hasUpdate: isNewerVersion(latestVersion, CURRENT_APP_VERSION),
      releaseUrl: data.html_url || `https://github.com/${GITHUB_REPO}/releases`,
      apkDownloadUrl: apkAsset?.browser_download_url || null,
      releaseName: data.name || `Dwelling v${latestVersion}`,
      releaseNotes: String(data.body || '').slice(0, 280),
      publishedAt: data.published_at || null,
      checkedAt: Date.now(),
    };

    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(info));
    } catch {
      // ignore storage quota errors
    }
    return info;
  } catch {
    return null;
  }
}
