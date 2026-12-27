import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';

function isNativeLocalNotificationsAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LocalNotifications');
  } catch {
    return false;
  }
}

export function canUseBrowserNotifications(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function canUseAnyNotifications(): boolean {
  return isNativeLocalNotificationsAvailable() || canUseBrowserNotifications();
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (isNativeLocalNotificationsAvailable()) {
    try {
      const cached = localStorage.getItem('dwelling_native_notif_perm');
      if (cached === 'granted' || cached === 'denied') return cached;
      return 'default';
    } catch {
      return 'default';
    }
  }
  if (!canUseBrowserNotifications()) return 'unsupported';
  return Notification.permission;
}

export async function syncNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (isNativeLocalNotificationsAvailable()) {
    try {
      const res = await LocalNotifications.checkPermissions();
      const mapped: NotificationPermission =
        res.display === 'granted' ? 'granted' : res.display === 'denied' ? 'denied' : 'default';
      try {
        localStorage.setItem('dwelling_native_notif_perm', mapped);
      } catch {
        // ignore storage errors
      }
      return mapped;
    } catch {
      return 'default';
    }
  }
  return getNotificationPermission();
}

export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (isNativeLocalNotificationsAvailable()) {
    try {
      const res = await LocalNotifications.requestPermissions();
      const mapped: NotificationPermission =
        res.display === 'granted' ? 'granted' : res.display === 'denied' ? 'denied' : 'default';
      try {
        localStorage.setItem('dwelling_native_notif_perm', mapped);
      } catch {
        // ignore storage errors
      }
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
  if (isNativeLocalNotificationsAvailable()) {
    try {
      void LocalNotifications.schedule({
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
