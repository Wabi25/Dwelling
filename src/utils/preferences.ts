export type ThemeMode = 'light' | 'dark' | 'system';

export interface NotificationPrefs {
  billingAlerts: boolean;
  paymentAlerts: boolean;
  chatAlerts: boolean;
  updateAlerts: boolean;
  dailyDueReminder: boolean;
}

const THEME_KEY = 'dwelling_theme_mode';
const NOTIF_PREFS_KEY = 'dwelling_notification_prefs';

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  billingAlerts: true,
  paymentAlerts: true,
  chatAlerts: true,
  updateAlerts: true,
  dailyDueReminder: true,
};

export function loadThemeMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // ignore storage errors
  }
  return 'light';
}

export function resolveEffectiveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function applyThemeMode(mode: ThemeMode): 'light' | 'dark' {
  const effective = resolveEffectiveTheme(mode);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.classList.toggle('dark', effective === 'dark');
    root.style.colorScheme = effective;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', effective === 'dark' ? '#0B1117' : '#14532D');
    }
  }
  return effective;
}

export function saveThemeMode(mode: ThemeMode): 'light' | 'dark' {
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {
    // ignore storage errors
  }
  return applyThemeMode(mode);
}

export function loadNotificationPrefs(): NotificationPrefs {
  try {
    const raw = localStorage.getItem(NOTIF_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NotificationPrefs>;
      return {
        billingAlerts: parsed.billingAlerts !== false,
        paymentAlerts: parsed.paymentAlerts !== false,
        chatAlerts: parsed.chatAlerts !== false,
        updateAlerts: parsed.updateAlerts !== false,
        dailyDueReminder: parsed.dailyDueReminder !== false,
      };
    }
  } catch {
    // ignore invalid JSON
  }
  return { ...DEFAULT_NOTIFICATION_PREFS };
}

export function saveNotificationPrefs(prefs: NotificationPrefs): void {
  try {
    localStorage.setItem(NOTIF_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}
