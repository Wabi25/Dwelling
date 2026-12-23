interface NativeLocalNotificationsPlugin {
  checkPermissions?: () => Promise<{ display?: string }>;
  requestPermissions?: () => Promise<{ display?: string }>;
  schedule?: (options: {
    notifications: Array<{
      id: number;
      title: string;
      body: string;
      schedule?: { at: Date };
      extra?: Record<string, string>;
    }>;
  }) => Promise<void>;
}

function getNativeNotificationsPlugin(): NativeLocalNotificationsPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as {
    Capacitor?: { Plugins?: { LocalNotifications?: NativeLocalNotificationsPlugin } };
  }).Capacitor;
  return cap?.Plugins?.LocalNotifications ?? null;
}

export function canUseBrowserNotifications(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function canUseAnyNotifications(): boolean {
  return Boolean(getNativeNotificationsPlugin()) || canUseBrowserNotifications();
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (getNativeNotificationsPlugin()) {
    // Synchronous fallback; async check is performed when requesting
    return typeof localStorage !== 'undefined' && localStorage.getItem('dwelling_native_notif_perm') === 'granted'
      ? 'granted'
      : 'default';
  }
  if (!canUseBrowserNotifications()) return 'unsupported';
  return Notification.permission;
}

export async function syncNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  const native = getNativeNotificationsPlugin();
  if (native?.checkPermissions) {
    try {
      const res = await native.checkPermissions();
      const mapped: NotificationPermission =
        res.display === 'granted' ? 'granted' : res.display === 'denied' ? 'denied' : 'default';
      localStorage.setItem('dwelling_native_notif_perm', mapped);
      return mapped;
    } catch {
      return 'default';
    }
  }
  return getNotificationPermission();
}

export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  const native = getNativeNotificationsPlugin();
  if (native?.requestPermissions) {
    try {
      const res = await native.requestPermissions();
      const mapped: NotificationPermission =
        res.display === 'granted' ? 'granted' : res.display === 'denied' ? 'denied' : 'default';
      localStorage.setItem('dwelling_native_notif_perm', mapped);
      return mapped;
    } catch {
      return 'default';
    }
  }
  if (!canUseBrowserNotifications()) return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

function hashTagToId(tag?: string): number {
  const str = tag || `dwelling-${Date.now()}`;
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash % 2000000000) || 1;
}

export function showLocalNotification(title: string, body: string, tag?: string): void {
  const native = getNativeNotificationsPlugin();
  if (native?.schedule) {
    try {
      void native.schedule({
        notifications: [
          {
            id: hashTagToId(tag),
            title,
            body,
            schedule: { at: new Date(Date.now() + 250) },
            extra: tag ? { tag } : undefined,
          },
        ],
      });
      return;
    } catch {
      // Fall through to web notification if native scheduling fails
    }
  }

  if (!canUseBrowserNotifications() || Notification.permission !== 'granted') return;
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.ready
        .then((reg) => {
          void reg.showNotification(title, {
            body,
            icon: '/pwa-192x192.png',
            badge: '/pwa-192x192.png',
            tag: tag || 'dwelling-alert',
          });
        })
        .catch(() => {
          new Notification(title, { body, icon: '/pwa-192x192.png', tag });
        });
    } else {
      new Notification(title, { body, icon: '/pwa-192x192.png', tag });
    }
  } catch {
    // Ignore in restricted iframe contexts
  }
}
