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

function parseSemver(v: string): { core: number[]; pre: string[] } {
  const cleaned = v.trim().replace(/^v/i, '').split('+')[0];
  const dashIdx = cleaned.indexOf('-');
  const coreStr = dashIdx === -1 ? cleaned : cleaned.slice(0, dashIdx);
  const preStr = dashIdx === -1 ? '' : cleaned.slice(dashIdx + 1);
  const core = coreStr.split('.').map((part) => {
    const n = parseInt(part, 10);
    return Number.isNaN(n) ? 0 : n;
  });
  const pre = preStr ? preStr.split('.') : [];
  return { core, pre };
}

export function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  const len = Math.max(a.core.length, b.core.length, 3);
  for (let i = 0; i < len; i++) {
    const av = a.core[i] ?? 0;
    const bv = b.core[i] ?? 0;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  if (a.pre.length === 0 && b.pre.length > 0) return true;
  if (a.pre.length > 0 && b.pre.length === 0) return false;
  const pLen = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < pLen; i++) {
    const ap = a.pre[i];
    const bp = b.pre[i];
    if (ap === undefined) return false;
    if (bp === undefined) return true;
    const an = /^\d+$/.test(ap) ? parseInt(ap, 10) : null;
    const bn = /^\d+$/.test(bp) ? parseInt(bp, 10) : null;
    if (an !== null && bn !== null) {
      if (an > bn) return true;
      if (an < bn) return false;
    } else if (ap !== bp) {
      return ap > bp;
    }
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
    const expectedApkName = `Dwelling-v${latestVersion}.apk`;
    const apkAsset = Array.isArray(data.assets)
      ? data.assets.find((a) => {
          if (a.name !== expectedApkName || !a.browser_download_url) return false;
          try {
            return new URL(a.browser_download_url).protocol === 'https:';
          } catch {
            return false;
          }
        })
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
