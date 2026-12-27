import React, { useEffect, useState } from 'react';
import { Bell, BellRing, CheckCheck } from 'lucide-react';
import type { AppNotification, UserProfile } from '../types';
import { isStaffRole } from '../utils/format';
import {
  getNotificationPermission,
  requestNotificationPermission,
  showLocalNotification,
  syncNotificationPermission,
} from '../utils/notifications';

interface NotificationsViewProps {
  currentUser: UserProfile;
  notifications: AppNotification[];
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onMarkRead: (notif: AppNotification) => void;
  onMarkAllRead: () => void;
  onSendReminder: () => void;
}

export const NotificationsView: React.FC<NotificationsViewProps> = ({
  currentUser,
  notifications,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onMarkRead,
  onMarkAllRead,
  onSendReminder,
}) => {
  const isStaff = isStaffRole(currentUser.role);
  const [perm, setPerm] = useState(getNotificationPermission());
  const unreadCount = notifications.filter((n) => !n.read).length;

  useEffect(() => {
    void syncNotificationPermission().then((res) => setPerm(res));
  }, []);

  const handleEnableDeviceAlerts = async () => {
    const result = await requestNotificationPermission();
    setPerm(result);
    if (result === 'granted') {
      showLocalNotification(
        'Dwelling Alerts Enabled',
        'You will receive notifications for billing notices, due reminders, team chat, and app updates.',
      );
    }
  };

  const typeLabel = (type: AppNotification['type']): string => {
    const map: Record<AppNotification['type'], string> = {
      due_reminder: 'Reminder',
      billing_notice: 'Billing Notice',
      payment_submitted: 'Proof Submitted',
      payment_accepted: 'Payment Accepted',
      payment_rejected: 'Payment Rejected',
      charge_added: 'New Charge',
      chat_message: 'Team Chat',
      announcement: 'Notice',
    };
    return map[type] || 'Update';
  };

  const formatTimestamp = (n: AppNotification): string => {
    if (!n.createdAt || typeof n.createdAt.toDate !== 'function') return 'Just now';
    return n.createdAt.toDate().toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
            Notifications
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Upcoming rent dues, payment status updates, and reminders.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={onMarkAllRead}
              className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <CheckCheck className="w-4 h-4" />
              Mark all read
            </button>
          )}
          {isStaff && (
            <button
              type="button"
              onClick={onSendReminder}
              className="min-h-[42px] inline-flex items-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] cursor-pointer"
            >
              <BellRing className="w-4 h-4" />
              Send Reminder
            </button>
          )}
        </div>
      </div>

      {/* Browser / Android notification toggle */}
      {perm !== 'unsupported' && perm !== 'granted' && (
        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-slate-900">Enable device notifications</p>
            <p className="mt-0.5 text-xs text-slate-500">
              {perm === 'denied'
                ? 'Notifications are blocked in your browser settings. Enable them there to receive alerts on your phone.'
                : 'Allow Dwelling to alert you about upcoming rent dues and payment verifications.'}
            </p>
          </div>
          {perm === 'default' && (
            <button
              type="button"
              onClick={() => void handleEnableDeviceAlerts()}
              className="min-h-[42px] px-4 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] whitespace-nowrap shrink-0 cursor-pointer"
            >
              Turn On Alerts
            </button>
          )}
        </div>
      )}

      <div className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
        {notifications.length === 0 ? (
          <div className="p-10 text-center">
            <Bell className="w-6 h-6 text-slate-300 mx-auto" />
            <p className="mt-2 font-medium text-slate-900">No notifications yet</p>
            <p className="mt-1 text-sm text-slate-500">
              You will be notified when charges are issued, due dates approach, or payment proofs change status.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {notifications.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => onMarkRead(n)}
                className={`w-full px-5 py-4 text-left transition-colors cursor-pointer ${
                  n.read ? 'bg-white hover:bg-slate-50' : 'bg-[#F0FDF4]/60 hover:bg-[#F0FDF4]'
                }`}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-xs text-slate-500">
                      <span
                        className={`font-medium ${
                          n.type === 'payment_accepted'
                            ? 'text-[#166534]'
                            : n.type === 'payment_rejected'
                              ? 'text-[#B91C1C]'
                              : n.type === 'due_reminder' || n.type === 'billing_notice' || n.type === 'payment_submitted'
                                ? 'text-[#B45309]'
                                : 'text-slate-600'
                        }`}
                      >
                        {typeLabel(n.type)}
                      </span>
                      <span aria-hidden="true"> · </span>
                      <span>{n.senderName}</span>
                      <span aria-hidden="true"> · </span>
                      <span>{formatTimestamp(n)}</span>
                    </p>
                    <p className={`mt-1 text-sm ${n.read ? 'font-medium text-slate-800' : 'font-semibold text-slate-900'}`}>
                      {n.title}
                    </p>
                    <p className="mt-1 text-sm text-slate-600 leading-relaxed">{n.body}</p>
                  </div>
                  {!n.read && (
                    <span className="text-xs font-medium text-[#14532D] whitespace-nowrap shrink-0">New</span>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {hasMore && onLoadMore && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            disabled={loadingMore}
            onClick={onLoadMore}
            className="min-h-[42px] px-5 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
          >
            {loadingMore ? 'Loading...' : 'Load older notifications'}
          </button>
        </div>
      )}
    </div>
  );
};
