import React from 'react';
import { Download, X } from 'lucide-react';
import type { AppUpdateInfo } from '../utils/appUpdate';

interface UpdateBannerProps {
  update: AppUpdateInfo;
  onDismiss: () => void;
}

export const UpdateBanner: React.FC<UpdateBannerProps> = ({ update, onDismiss }) => {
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
};
