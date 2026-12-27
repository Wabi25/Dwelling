import { Capacitor } from '@capacitor/core';
import { LocalNotifications, type LocalNotificationSchema } from '@capacitor/local-notifications';
import type { Charge } from '../types';
import { formatCurrency, getChargeBalance, getEffectiveChargeStatus, isOpenChargeStatus } from './format';

const REMINDER_CHANNEL_ID = 'dwelling_billing_reminders';
const SCHEDULED_MAP_KEY = 'dwelling_scheduled_due_notifs_v1';
const MAX_SCHEDULED_REMINDERS = 60;
const MAX_DAYS_AHEAD = 90;
const REMINDER_OFFSETS = [3, 1, 0] as const;

type ScheduledEntry = {
  id: number;
  chargeId: string;
  atMs: number;
  signature: string;
};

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

let channelEnsured = false;

async function ensureReminderChannel(): Promise<void> {
  if (!isNativeLocalNotificationsAvailable() || channelEnsured) return;
  try {
    await LocalNotifications.createChannel({
      id: REMINDER_CHANNEL_ID,
      name: 'Billing & Due Date Reminders',
      description: 'Advance reminders for upcoming apartment rent and utility bills.',
      importance: 4,
      visibility: 1,
      vibration: true,
    });
    channelEnsured = true;
  } catch {
    // Ignore on platforms where channels are not supported
  }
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
      if (mapped === 'granted') {
        await ensureReminderChannel();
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
      if (mapped === 'granted') {
        await ensureReminderChannel();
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
  return (Math.abs(hash % 90000000) + 1) | 0;
}

export function getDueReminderNotificationId(chargeId: string, daysBefore: number): number {
  const key = `due:${chargeId}:${daysBefore}`;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  // Keep due reminder IDs in a dedicated range so they never collide with instant alerts
  return (100000000 + Math.abs(hash % 1800000000)) | 0;
}

function loadScheduledMap(): Record<string, ScheduledEntry> {
  try {
    const raw = localStorage.getItem(SCHEDULED_MAP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, ScheduledEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveScheduledMap(map: Record<string, ScheduledEntry>): void {
  try {
    localStorage.setItem(SCHEDULED_MAP_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

function buildReminderTriggerDate(dueDateISO: string, daysBefore: number): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDateISO)) return null;
  const [y, m, d] = dueDateISO.split('-').map(Number);
  if (!y || !m || !d) return null;
  // Schedule at 9:00 AM local time so reminders arrive at a reasonable hour
  const dt = new Date(y, m - 1, d - daysBefore, 9, 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function buildDueReminderCopy(
  charge: Charge,
  remainingBalance: number,
  daysBefore: number,
): { title: string; body: string } {
  const balanceText = formatCurrency(remainingBalance, charge.currency);
  const status = getEffectiveChargeStatus(charge);
  const partialTag = status === 'partially_paid' ? ' remaining' : ' due';
  if (daysBefore === 0) {
    return {
      title: `Bill due today: ${charge.title}`,
      body: `${charge.unitLabel} — ${balanceText}${partialTag}. Open Dwelling to pay or upload proof.`,
    };
  }
  if (daysBefore === 1) {
    return {
      title: `Bill due tomorrow: ${charge.title}`,
      body: `${charge.unitLabel} — ${balanceText}${partialTag}.`,
    };
  }
  return {
    title: `Bill due in ${daysBefore} days: ${charge.title}`,
    body: `${charge.unitLabel} — ${balanceText}${partialTag} on ${charge.dueDate}.`,
  };
}

export async function cancelDueRemindersForCharges(chargeIds: string[]): Promise<void> {
  if (chargeIds.length === 0) return;
  const idSet = new Set(chargeIds);
  const existingMap = loadScheduledMap();
  const idsToCancel = new Set<number>();

  for (const [key, entry] of Object.entries(existingMap)) {
    if (idSet.has(entry.chargeId)) {
      idsToCancel.add(entry.id);
      delete existingMap[key];
    }
  }
  for (const chargeId of chargeIds) {
    for (const offset of REMINDER_OFFSETS) {
      idsToCancel.add(getDueReminderNotificationId(chargeId, offset));
    }
  }
  saveScheduledMap(existingMap);

  if (!isNativeLocalNotificationsAvailable() || idsToCancel.size === 0) return;
  try {
    await LocalNotifications.cancel({
      notifications: Array.from(idsToCancel).map((id) => ({ id })),
    });
  } catch {
    // Ignore cancellation failures on unavailable plugins
  }
}

export async function cancelAllScheduledNotifications(): Promise<void> {
  const existingMap = loadScheduledMap();
  const idsToCancel = new Set<number>(Object.values(existingMap).map((e) => e.id));
  saveScheduledMap({});

  if (!isNativeLocalNotificationsAvailable()) return;
  try {
    const pending = await LocalNotifications.getPending();
    for (const n of pending.notifications) {
      idsToCancel.add(n.id);
    }
    if (idsToCancel.size > 0) {
      await LocalNotifications.cancel({
        notifications: Array.from(idsToCancel).map((id) => ({ id })),
      });
    }
  } catch {
    // Ignore cancellation errors on sign-out
  }
}

export async function syncScheduledDueReminders(
  charges: Charge[],
  options: { enabled: boolean },
): Promise<void> {
  if (!isNativeLocalNotificationsAvailable()) return;

  if (!options.enabled) {
    await cancelAllDueRemindersOnly();
    return;
  }

  try {
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== 'granted') return;
    await ensureReminderChannel();

    const nowMs = Date.now();
    const minTriggerMs = nowMs + 60 * 1000;
    const maxTriggerMs = nowMs + MAX_DAYS_AHEAD * 24 * 60 * 60 * 1000;

    type Candidate = {
      key: string;
      entry: ScheduledEntry;
      schema: LocalNotificationSchema;
    };

    const candidates: Candidate[] = [];
    for (const charge of charges) {
      const status = getEffectiveChargeStatus(charge);
      const balance = getChargeBalance(charge);
      // Skip paid, pending verification, or bills fully covered by credit
      if (!isOpenChargeStatus(status) || balance <= 0) continue;

      for (const offset of REMINDER_OFFSETS) {
        const triggerDate = buildReminderTriggerDate(charge.dueDate, offset);
        if (!triggerDate) continue;
        const atMs = triggerDate.getTime();
        if (atMs <= minTriggerMs || atMs > maxTriggerMs) continue;

        const id = getDueReminderNotificationId(charge.id, offset);
        const { title, body } = buildDueReminderCopy(charge, balance, offset);
        const signature = `${atMs}|${balance.toFixed(2)}|${charge.title}|${charge.unitLabel}|${status}`;
        candidates.push({
          key: String(id),
          entry: { id, chargeId: charge.id, atMs, signature },
          schema: {
            id,
            title,
            body,
            channelId: REMINDER_CHANNEL_ID,
            schedule: { at: triggerDate, allowWhileIdle: true },
            extra: { type: 'due_reminder', chargeId: charge.id, daysBefore: offset },
          },
        });
      }
    }

    // Keep the soonest reminders within Android alarm limits
    candidates.sort((a, b) => a.entry.atMs - b.entry.atMs);
    const desired = candidates.slice(0, MAX_SCHEDULED_REMINDERS);
    const desiredByKey = new Map<string, Candidate>();
    for (const item of desired) {
      desiredByKey.set(item.key, item);
    }

    const prevMap = loadScheduledMap();
    const cancelIds = new Set<number>();

    // Cancel stale tracked entries (paid, covered by credit, deleted, or modified)
    for (const [key, prev] of Object.entries(prevMap)) {
      const next = desiredByKey.get(key);
      if (!next || next.entry.signature !== prev.signature) {
        cancelIds.add(prev.id);
      }
    }

    // Also clean up any untracked pending due reminders (e.g. after storage reset)
    const pending = await LocalNotifications.getPending();
    const pendingById = new Set<number>();
    for (const p of pending.notifications) {
      const isDueReminder =
        p.id >= 100000000 ||
        (p.extra && typeof p.extra === 'object' && (p.extra as { type?: string }).type === 'due_reminder');
      if (!isDueReminder) continue;
      pendingById.add(p.id);
      if (!desiredByKey.has(String(p.id))) {
        cancelIds.add(p.id);
      }
    }

    if (cancelIds.size > 0) {
      await LocalNotifications.cancel({
        notifications: Array.from(cancelIds).map((id) => ({ id })),
      });
    }

    const toSchedule: LocalNotificationSchema[] = [];
    const nextMap: Record<string, ScheduledEntry> = {};

    for (const item of desired) {
      nextMap[item.key] = item.entry;
      const prev = prevMap[item.key];
      const alreadyPending = pendingById.has(item.entry.id);
      if (!prev || prev.signature !== item.entry.signature || !alreadyPending) {
        toSchedule.push(item.schema);
      }
    }

    if (toSchedule.length > 0) {
      await LocalNotifications.schedule({ notifications: toSchedule });
    }

    saveScheduledMap(nextMap);
  } catch {
    // Non-fatal: avoid breaking app state if alarm scheduling is unavailable
  }
}

async function cancelAllDueRemindersOnly(): Promise<void> {
  const prevMap = loadScheduledMap();
  const cancelIds = new Set<number>(Object.values(prevMap).map((e) => e.id));
  saveScheduledMap({});

  if (!isNativeLocalNotificationsAvailable()) return;
  try {
    const pending = await LocalNotifications.getPending();
    for (const p of pending.notifications) {
      const isDueReminder =
        p.id >= 100000000 ||
        (p.extra && typeof p.extra === 'object' && (p.extra as { type?: string }).type === 'due_reminder');
      if (isDueReminder) cancelIds.add(p.id);
    }
    if (cancelIds.size > 0) {
      await LocalNotifications.cancel({
        notifications: Array.from(cancelIds).map((id) => ({ id })),
      });
    }
  } catch {
    // Ignore cancellation failures
  }
}

export function showLocalNotification(title: string, body: string, tag?: string): void {
  if (isNativeLocalNotificationsAvailable()) {
    try {
      void ensureReminderChannel().then(() =>
        LocalNotifications.schedule({
          notifications: [
            {
              id: hashTagToId(tag),
              title,
              body,
              channelId: REMINDER_CHANNEL_ID,
              schedule: { at: new Date(Date.now() + 250) },
              extra: tag ? { tag } : undefined,
            },
          ],
        }),
      );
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
