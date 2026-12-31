import React, { useEffect, useState } from 'react';
import {
  Bell,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Info,
  Monitor,
  Moon,
  RefreshCw,
  Scale,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { GITHUB_REPO, type UserProfile } from '../types';
import { formatRoleLabel, isStaffRole } from '../utils/format';
import { CURRENT_APP_VERSION, type AppUpdateInfo } from '../utils/appUpdate';
import { isNativeApp } from '../utils/platform';
import {
  getNotificationPermission,
  requestNotificationPermission,
  showLocalNotification,
  syncNotificationPermission,
} from '../utils/notifications';
import type { NotificationPrefs, ThemeMode } from '../utils/preferences';
import type { AndroidUpdaterController } from '../hooks/useAndroidUpdater';
import { AndroidUpdateCard } from './UpdateBanner';

interface SettingsViewProps {
  currentUser: UserProfile;
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  notifPrefs: NotificationPrefs;
  onChangeNotifPrefs: (next: NotificationPrefs) => void;
  updateInfo: AppUpdateInfo | null;
  checkingUpdate: boolean;
  androidUpdater?: AndroidUpdaterController;
  onCheckForUpdates: () => Promise<AppUpdateInfo | null>;
}

const OPEN_SOURCE_LICENSES: Array<{
  name: string;
  license: string;
  description: string;
  url: string;
}> = [
  {
    name: 'React & React DOM',
    license: 'MIT License',
    description: 'User interface rendering and component architecture.',
    url: 'https://react.dev',
  },
  {
    name: 'Firebase JavaScript SDK',
    license: 'Apache License 2.0',
    description: 'Authentication, Cloud Firestore real-time database, and Cloud Storage.',
    url: 'https://firebase.google.com',
  },
  {
    name: 'Tailwind CSS',
    license: 'MIT License',
    description: 'Utility-first responsive styling and dark mode design system.',
    url: 'https://tailwindcss.com',
  },
  {
    name: 'Lucide Icons',
    license: 'ISC License',
    description: 'Clean, consistent interface iconography.',
    url: 'https://lucide.dev',
  },
  {
    name: 'date-fns',
    license: 'MIT License',
    description: 'Calendar date formatting and due-date calculations.',
    url: 'https://date-fns.org',
  },
  {
    name: 'Vite & vite-plugin-pwa',
    license: 'MIT License',
    description: 'Build toolchain and offline Progressive Web App support.',
    url: 'https://vitejs.dev',
  },
  {
    name: 'Capacitor & Local Notifications',
    license: 'MIT License',
    description: 'Android native app shell and device notification delivery.',
    url: 'https://capacitorjs.com',
  },
  {
    name: 'Plus Jakarta Sans, DM Sans & JetBrains Mono',
    license: 'SIL Open Font License 1.1',
    description: 'Display, body, and tabular numeric typography.',
    url: 'https://fonts.google.com',
  },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  currentUser,
  themeMode,
  onChangeTheme,
  notifPrefs,
  onChangeNotifPrefs,
  updateInfo,
  checkingUpdate,
  androidUpdater,
  onCheckForUpdates,
}) => {
  const isStaff = isStaffRole(currentUser.role);
  const [perm, setPerm] = useState(getNotificationPermission());
  const [updateMsg, setUpdateMsg] = useState('');
  const [showLicenses, setShowLicenses] = useState(false);

  useEffect(() => {
    void syncNotificationPermission().then((res) => setPerm(res));
  }, []);

  const handleEnableNotifications = async () => {
    const res = await requestNotificationPermission();
    setPerm(res);
    if (res === 'granted') {
      showLocalNotification(
        'Dwelling notifications enabled',
        'You will receive alerts for bills, reminders, updates, and team mentions.',
        'dwelling-test-alert',
      );
    }
  };

  const handleTestNotification = () => {
    showLocalNotification(
      'Test notification from Dwelling',
      'Your device notifications are working properly.',
      `test-${Date.now()}`,
    );
  };

  const handleManualUpdateCheck = async () => {
    setUpdateMsg('');
    const result = await onCheckForUpdates();
    if (!result) {
      setUpdateMsg('Could not reach GitHub releases right now. Check your connection and try again.');
    } else if (result.hasUpdate) {
      setUpdateMsg(`New release v${result.latestVersion} is ready to download.`);
    } else {
      setUpdateMsg(`You are running the latest version (v${CURRENT_APP_VERSION}).`);
    }
  };

  const togglePref = (key: keyof NotificationPrefs) => {
    onChangeNotifPrefs({ ...notifPrefs, [key]: !notifPrefs[key] });
  };

  const themeOptions: Array<{
    value: ThemeMode;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
    { value: 'system', label: 'System', icon: Monitor },
  ];

  const notifToggleItems: Array<{
    key: keyof NotificationPrefs;
    label: string;
    desc: string;
    staffOnly?: boolean;
  }> = [
    {
      key: 'billingAlerts',
      label: 'Billing notices & new charges',
      desc: 'Alert when rent, electricity, or split bills are issued or updated.',
    },
    {
      key: 'paymentAlerts',
      label: 'Payment proofs & confirmations',
      desc: 'Alert when proofs are submitted, accepted, rejected, or marked paid.',
    },
    {
      key: 'dailyDueReminder',
      label: 'Daily upcoming-due reminder',
      desc: 'Remind tenants once daily for bills due within 3 days or overdue.',
    },
    {
      key: 'chatAlerts',
      label: 'Management chat & @mentions',
      desc: 'Notify when teammates send a message or mention you in chat.',
      staffOnly: true,
    },
    {
      key: 'updateAlerts',
      label: 'GitHub app update alerts',
      desc: `Notify when a newer release is published in ${GITHUB_REPO}.`,
    },
  ];

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
          Settings
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Customize appearance, notifications, app updates, licenses, and user notices.
        </p>
      </div>

      {/* Appearance / Theme */}
      <section className="bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">Appearance</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Choose between Light mode, Dark mode, or match your device setting automatically.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          {themeOptions.map((opt) => {
            const Icon = opt.icon;
            const active = themeMode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onChangeTheme(opt.value)}
                className={`min-h-[68px] flex flex-col items-center justify-center gap-1.5 rounded-xl border text-xs sm:text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'border-[#14532D] bg-[#F0FDF4] text-[#14532D]'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Notification Settings */}
      <section className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">Notification Settings</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Device permission:{' '}
              <span
                className={`font-medium ${
                  perm === 'granted'
                    ? 'text-[#166534]'
                    : perm === 'denied'
                      ? 'text-[#B91C1C]'
                      : 'text-slate-700'
                }`}
              >
                {perm === 'granted'
                  ? 'Allowed'
                  : perm === 'denied'
                    ? 'Blocked in system settings'
                    : perm === 'unsupported'
                      ? 'Not supported in this browser'
                      : 'Not yet enabled'}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {perm === 'granted' ? (
              <button
                type="button"
                onClick={handleTestNotification}
                className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                Send Test Alert
              </button>
            ) : (
              perm !== 'unsupported' &&
              perm !== 'denied' && (
                <button
                  type="button"
                  onClick={() => void handleEnableNotifications()}
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-xs sm:text-sm font-medium hover:bg-[#166534] cursor-pointer"
                >
                  <Bell className="w-4 h-4" />
                  Enable Alerts
                </button>
              )
            )}
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {notifToggleItems
            .filter((item) => !item.staffOnly || isStaff)
            .map((item) => {
              const enabled = notifPrefs[item.key];
              return (
                <label
                  key={item.key}
                  className="px-5 sm:px-6 py-4 flex items-center justify-between gap-4 cursor-pointer hover:bg-slate-50 transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900">{item.label}</p>
                    <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{item.desc}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    onClick={(e) => {
                      e.preventDefault();
                      togglePref(item.key);
                    }}
                    className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                      enabled ? 'bg-[#14532D]' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-sm transform transition-transform ${
                        enabled ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </label>
              );
            })}
        </div>
      </section>

      {/* About & App Updates */}
      <section className="bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <img src="/icon.svg" alt="Dwelling" className="w-12 h-12 rounded-2xl shrink-0" />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-display text-base font-semibold text-slate-900">About Dwelling</h2>
                <span className="font-mono text-xs font-medium text-[#14532D] bg-[#F0FDF4] border border-emerald-200 px-2 py-0.5 rounded-md">
                  v{CURRENT_APP_VERSION}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Signed in as {formatRoleLabel(currentUser.role)} · {isNativeApp() ? 'Android App' : 'Web / PWA'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={() => void handleManualUpdateCheck()}
              className="min-h-[42px] inline-flex items-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-xs sm:text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${checkingUpdate ? 'animate-spin' : ''}`} />
              {checkingUpdate ? 'Checking...' : 'Check for Updates'}
            </button>
            <a
              href={`https://github.com/${GITHUB_REPO}/releases`}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <ExternalLink className="w-4 h-4" />
              GitHub Releases
            </a>
          </div>
        </div>

        <p className="text-sm text-slate-600 leading-relaxed">
          Dwelling is an apartment management workspace for tenants, managers, admins, and owners. Track rent schedules, auto-divide electricity charges, split bills, review payment proofs, export statements, and coordinate via private management chat.
        </p>

        {updateMsg && (
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-4 py-3 text-xs sm:text-sm text-slate-700">
            {updateMsg}
          </div>
        )}

        {androidUpdater?.available && (updateInfo?.hasUpdate || androidUpdater.cachedApk) ? (
          <AndroidUpdateCard
            update={updateInfo}
            androidUpdater={androidUpdater}
            showReleaseNotes
          />
        ) : (
          updateInfo?.hasUpdate && (
            <div className="rounded-xl bg-[#F0FDF4] border border-emerald-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#14532D]">
                  Update available: v{updateInfo.latestVersion}
                </p>
                {updateInfo.releaseNotes && (
                  <p className="mt-1 text-xs text-slate-700 line-clamp-2">{updateInfo.releaseNotes}</p>
                )}
              </div>
              <a
                href={updateInfo.apkDownloadUrl || updateInfo.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-xs sm:text-sm font-medium hover:bg-[#166534] whitespace-nowrap shrink-0"
              >
                <Download className="w-4 h-4" />
                {updateInfo.apkDownloadUrl ? 'Download APK' : 'View Release'}
              </a>
            </div>
          )
        )}
      </section>

      {/* Essential Notices for Users */}
      <section className="bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-[#14532D] shrink-0" />
          <h2 className="font-display text-base font-semibold text-slate-900">
            Essential Notices & Usage Guidelines
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs leading-relaxed">
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-4 space-y-1">
            <p className="font-semibold text-slate-900">Privacy & Account Access</p>
            <p className="text-slate-600">
              Access is strictly separated by role. Tenants can only view their own linked unit, bills, payment proofs, and notifications. Management chat and batch billing tools are private to managers, admins, and owners.
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-4 space-y-1">
            <p className="font-semibold text-slate-900">Payment Proofs & Verification</p>
            <p className="text-slate-600">
              When uploading receipts, ensure the amount, date, and reference number are clearly visible. Always confirm with building management if a payment stays in review for more than 48 hours.
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-4 space-y-1">
            <p className="font-semibold text-slate-900">Offline Support & Data Sync</p>
            <p className="text-slate-600">
              Dwelling caches recent records locally so you can open bills during brief connectivity drops. New charges, remarks, and messages sync automatically once you are back online.
            </p>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200/70 p-4 space-y-1">
            <p className="font-semibold text-slate-900">Official App Updates</p>
            <p className="text-slate-600">
              Only install APK updates downloaded from the official <span className="font-mono">{GITHUB_REPO}</span> GitHub Releases page. Keep notifications enabled to be alerted whenever a new release is posted.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/80 px-4 py-3 flex items-start gap-2.5 text-xs text-slate-600">
          <Info className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
          <p>
            Dwelling serves as a record-keeping and communication tool between tenants and property management. For official receipts, lease agreements, or billing disputes, always refer to your signed contract and building owner/admin.
          </p>
        </div>
      </section>

      {/* Open Source Licenses */}
      <section className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowLicenses((prev) => !prev)}
          className="w-full px-5 sm:px-6 py-4 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors cursor-pointer"
        >
          <span className="flex items-center gap-2.5">
            <Scale className="w-5 h-5 text-[#14532D] shrink-0" />
            <span>
              <span className="block font-display text-base font-semibold text-slate-900">
                Open Source Licenses
              </span>
              <span className="block text-xs text-slate-500">
                Third-party libraries and fonts used in Dwelling ({OPEN_SOURCE_LICENSES.length})
              </span>
            </span>
          </span>
          {showLicenses ? (
            <ChevronUp className="w-5 h-5 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-5 h-5 text-slate-400 shrink-0" />
          )}
        </button>

        {showLicenses && (
          <div className="border-t border-slate-100 divide-y divide-slate-100">
            {OPEN_SOURCE_LICENSES.map((lib) => (
              <div key={lib.name} className="px-5 sm:px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <a
                    href={lib.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-slate-900 hover:text-[#14532D] hover:underline"
                  >
                    {lib.name}
                  </a>
                  <p className="text-slate-500 mt-0.5">{lib.description}</p>
                </div>
                <span className="font-mono text-[11px] font-medium text-slate-600 bg-slate-100 px-2.5 py-1 rounded-md shrink-0 w-fit">
                  {lib.license}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
