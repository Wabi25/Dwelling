import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { isNativeApp } from './platform';

export type ShareOrDownloadResult = 'shared' | 'downloaded' | 'cancelled';

interface SaveFileOptions {
  filename: string;
  data: string;
  mimeType: string;
  /** Pass Encoding.UTF8 for plain text/CSV; omit for base64 binary data such as PDF. */
  encoding?: Encoding;
  title?: string;
  text?: string;
  dialogTitle?: string;
}

export function sanitizeFilename(raw: string, ext: string): string {
  const cleanExt = ext.startsWith('.') ? ext : `.${ext}`;
  const base = raw
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return `${base || 'dwelling-export'}${cleanExt}`;
}

function isShareCancelledError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes('cancel') || msg.includes('dismiss') || msg.includes('abort');
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function triggerBrowserDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function isNativeFileShareAvailable(): boolean {
  if (!isNativeApp()) return false;
  try {
    return (
      Capacitor.isPluginAvailable('Filesystem') &&
      Capacitor.isPluginAvailable('Share')
    );
  } catch {
    return false;
  }
}

export async function shareOrDownloadFile(options: SaveFileOptions): Promise<ShareOrDownloadResult> {
  const { filename, data, mimeType, encoding, title, text, dialogTitle } = options;

  if (isNativeFileShareAvailable()) {
    const written = await Filesystem.writeFile({
      path: filename,
      data,
      directory: Directory.Cache,
      ...(encoding ? { encoding } : {}),
    });

    try {
      await Share.share({
        title: title || filename,
        ...(text ? { text } : {}),
        url: written.uri,
        dialogTitle: dialogTitle || `Share ${filename}`,
      });
      return 'shared';
    } catch (err) {
      if (isShareCancelledError(err)) {
        return 'cancelled';
      }
      throw err;
    }
  }

  const blob = encoding ? new Blob([data], { type: mimeType }) : base64ToBlob(data, mimeType);
  triggerBrowserDownload(filename, blob);
  return 'downloaded';
}
