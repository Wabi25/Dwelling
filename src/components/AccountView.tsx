import React, { useState } from 'react';
import { arrayRemove, arrayUnion, doc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { Bell, Download, KeyRound, LogOut, RefreshCw, Settings, UserPlus } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SCHEMA_LIMITS, type Property, type StaffInvite, type UserProfile, type UserRole } from '../types';
import { clampStr, formatRoleLabel, isOwnerOrAdminRole, isOwnerRole } from '../utils/format';
import { CURRENT_APP_VERSION, type AppUpdateInfo } from '../utils/appUpdate';
import {
  getNotificationPermission,
  requestNotificationPermission,
  showLocalNotification,
} from '../utils/notifications';
import { PWAInstallButton } from './PWAInstallButton';
import type { AndroidUpdaterController } from '../hooks/useAndroidUpdater';
import { AndroidUpdateCard } from './UpdateBanner';

interface AccountViewProps {
  currentUser: UserProfile;
  allUsers: UserProfile[];
  properties?: Property[];
  staffInvites: StaffInvite[];
  updateInfo: AppUpdateInfo | null;
  checkingUpdate: boolean;
  androidUpdater?: AndroidUpdaterController;
  onCheckForUpdates: () => Promise<AppUpdateInfo | null>;
  onOpenSettings?: () => void;
  onInviteStaff: () => void;
  onProfileUpdated: (profile: UserProfile) => void;
  onUserRoleUpdated: (uid: string, role: UserRole) => void;
  onAssignmentsUpdated?: (message: string) => void;
  onSignOut: () => void;
}

export const AccountView: React.FC<AccountViewProps> = ({
  currentUser,
  allUsers,
  properties = [],
  staffInvites,
  updateInfo,
  checkingUpdate,
  androidUpdater,
  onCheckForUpdates,
  onOpenSettings,
  onInviteStaff,
  onProfileUpdated,
  onUserRoleUpdated,
  onAssignmentsUpdated,
  onSignOut,
}) => {
  const canManageRoles = isOwnerOrAdminRole(currentUser.role);
  const isOwner = isOwnerRole(currentUser.role);
  const [updatingUid, setUpdatingUid] = useState<string | null>(null);
  const [fullName, setFullName] = useState(currentUser.fullName);
  const [phone, setPhone] = useState(currentUser.phone);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');
  const [error, setError] = useState('');
  const [updateMsg, setUpdateMsg] = useState('');
  const [notifPerm, setNotifPerm] = useState(getNotificationPermission());

  const handleManualUpdateCheck = async () => {
    setUpdateMsg('');
    const result = await onCheckForUpdates();
    if (!result) {
      setUpdateMsg('Could not reach GitHub releases right now. Please try again later.');
    } else if (result.hasUpdate) {
      setUpdateMsg(`Version ${result.latestVersion} is available to download.`);
    } else {
      setUpdateMsg(`You are up to date (v${CURRENT_APP_VERSION}).`);
    }
  };

  const handleToggleAlerts = async () => {
    const res = await requestNotificationPermission();
    setNotifPerm(res);
    if (res === 'granted') {
      showLocalNotification(
        'Dwelling Push Alerts Active',
        'You will be alerted about upcoming rent dues, billing notices, and app updates.',
      );
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavedMsg('');
    setError('');
    const cleanName = clampStr(fullName, SCHEMA_LIMITS.fullNameMax);
    if (!cleanName) {
      setError('Full name cannot be empty.');
      return;
    }
    setSaving(true);
    try {
      await updateDoc(doc(db, 'users', currentUser.uid), {
        fullName: cleanName,
        phone: clampStr(phone, SCHEMA_LIMITS.phoneMax),
        updatedAt: serverTimestamp(),
      });
      onProfileUpdated({ ...currentUser, fullName: cleanName, phone: clampStr(phone, SCHEMA_LIMITS.phoneMax) });
      setSavedMsg('Profile saved.');
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${currentUser.uid}`);
      }
      setError(err instanceof Error ? err.message : 'Could not update profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleRoleChange = async (target: UserProfile, nextRole: UserRole) => {
    setError('');
    if (!isOwner && (target.role === 'owner' || target.role === 'admin' || nextRole === 'owner' || nextRole === 'admin')) {
      setError('Only owners may grant, change, or remove Owner or Admin roles.');
      return;
    }
    setUpdatingUid(target.uid);
    try {
      const batch = writeBatch(db);
      const userRef = doc(db, 'users', target.uid);
      if (target.role === 'manager' && nextRole === 'tenant') {
        batch.update(userRef, {
          role: nextRole,
          assignedPropertyIds: [],
          updatedAt: serverTimestamp(),
        });
        for (const prop of properties) {
          if (prop.managerIds?.includes(target.uid)) {
            batch.update(doc(db, 'properties', prop.id), {
              managerIds: arrayRemove(target.uid),
              updatedAt: serverTimestamp(),
            });
          }
        }
      } else {
        batch.update(userRef, {
          role: nextRole,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      onUserRoleUpdated(target.uid, nextRole);
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${target.uid}`);
      }
      setError(err instanceof Error ? err.message : 'Could not change user role.');
    } finally {
      setUpdatingUid(null);
    }
  };

  const handleToggleManagerProperty = async (target: UserProfile, prop: Property) => {
    setError('');
    const currentAssigned = target.assignedPropertyIds || [];
    const isAssigned = currentAssigned.includes(prop.id) || (prop.managerIds || []).includes(target.uid);
    if (!isAssigned && currentAssigned.length >= 20) {
      setError('A manager can be assigned to at most 20 properties.');
      return;
    }
    setUpdatingUid(target.uid);
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', target.uid), {
        assignedPropertyIds: isAssigned ? arrayRemove(prop.id) : arrayUnion(prop.id),
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'properties', prop.id), {
        managerIds: isAssigned ? arrayRemove(target.uid) : arrayUnion(target.uid),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      onAssignmentsUpdated?.(
        isAssigned
          ? `Removed ${target.fullName} from ${prop.name}.`
          : `Assigned ${target.fullName} to ${prop.name}.`,
      );
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.UPDATE, `properties/${prop.id}`);
      }
      setError(err instanceof Error ? err.message : 'Could not update property assignment.');
    } finally {
      setUpdatingUid(null);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
            Account & Access
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {currentUser.email} <span aria-hidden="true">·</span> {formatRoleLabel(currentUser.role)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PWAInstallButton variant="subtle" />
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Settings className="w-4 h-4" />
              Settings
            </button>
          )}
          <button
            type="button"
            onClick={onSignOut}
            className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </div>

      {/* Personal profile form */}
      <section className="bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-6">
        <h2 className="font-display text-base font-semibold text-slate-900">Your Profile</h2>
        {error && (
          <div className="mt-3 rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}
        {savedMsg && (
          <div className="mt-3 rounded-xl bg-[#F0FDF4] border border-emerald-200 px-3.5 py-2.5 text-sm text-[#14532D]">
            {savedMsg}
          </div>
        )}
        <form onSubmit={(e) => void handleSaveProfile(e)} className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Full name</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              maxLength={SCHEMA_LIMITS.fullNameMax}
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Phone number</label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              maxLength={SCHEMA_LIMITS.phoneMax}
              placeholder="+63 917 000 0000"
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
          <div className="sm:col-span-2 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
            >
              {saving ? 'Saving...' : 'Save Profile'}
            </button>
          </div>
        </form>
      </section>

      {/* App updates & push notifications */}
      <section className="bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">App Updates & Notifications</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Installed version <span className="font-mono font-medium text-slate-700">v{CURRENT_APP_VERSION}</span>
              {updateInfo?.hasUpdate ? ` · Latest release v${updateInfo.latestVersion}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {notifPerm !== 'unsupported' && notifPerm !== 'granted' && (
              <button
                type="button"
                onClick={() => void handleToggleAlerts()}
                className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                Enable Alerts
              </button>
            )}
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={() => void handleManualUpdateCheck()}
              className="min-h-[42px] inline-flex items-center gap-1.5 px-3.5 rounded-xl border border-slate-200 bg-white text-xs sm:text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${checkingUpdate ? 'animate-spin' : ''}`} />
              {checkingUpdate ? 'Checking...' : 'Check for Updates'}
            </button>
            {!androidUpdater?.available && updateInfo?.hasUpdate && (
              <a
                href={updateInfo.apkDownloadUrl || updateInfo.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[42px] inline-flex items-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-xs sm:text-sm font-medium hover:bg-[#166534] whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                {updateInfo.apkDownloadUrl ? 'Download APK' : 'View Release'}
              </a>
            )}
          </div>
        </div>
        {androidUpdater?.available && (updateInfo?.hasUpdate || androidUpdater.cachedApk) && (
          <AndroidUpdateCard
            update={updateInfo}
            androidUpdater={androidUpdater}
            showReleaseNotes={false}
          />
        )}
        {updateMsg && (
          <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200/70 rounded-xl px-3.5 py-2.5">
            {updateMsg}
          </p>
        )}
      </section>

      {/* Owner / Admin: Staff credentials & user roles */}
      {canManageRoles && (
        <>
          <section className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Staff Access Codes
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {isOwner
                    ? 'Create credentials so managers, admins, and co-owners can register with their own email and password.'
                    : 'Create credentials so property managers can register with their own email and password.'}
                </p>
              </div>
              <button
                type="button"
                onClick={onInviteStaff}
                className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                Invite Staff
              </button>
            </div>
            {staffInvites.length === 0 ? (
              <div className="p-6 text-sm text-slate-500 flex items-center gap-2.5">
                <KeyRound className="w-4 h-4 text-slate-400 shrink-0" />
                <span>No staff access codes created yet.</span>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {staffInvites.map((inv) => (
                  <div key={inv.inviteCode} className="px-5 py-3.5 flex items-center justify-between gap-4 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 truncate">
                        {inv.fullName} · <span className="capitalize">{inv.role}</span>
                      </p>
                      <p className="text-xs text-slate-500 truncate">
                        {inv.email} <span aria-hidden="true">·</span> {inv.used ? 'Claimed' : 'Unused'}
                      </p>
                    </div>
                    <span className="font-mono text-xs text-slate-700 shrink-0 select-all">{inv.inviteCode}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100">
              <h2 className="font-display text-base font-semibold text-slate-900">Registered Accounts</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isOwner
                  ? 'Manage access roles and assign properties to managers.'
                  : 'Manage tenant and manager accounts. Only owners can edit Admin or Owner roles.'}
              </p>
            </div>
            <div className="divide-y divide-slate-100">
              {allUsers.map((u) => {
                const isProtectedFromAdmin = !isOwner && (u.role === 'owner' || u.role === 'admin');
                const disableSelect = u.uid === currentUser.uid || isProtectedFromAdmin || updatingUid === u.uid;
                const roleOptions: UserRole[] = isOwner || isProtectedFromAdmin
                  ? ['tenant', 'manager', 'admin', 'owner']
                  : ['tenant', 'manager'];

                return (
                  <div key={u.uid} className="px-5 py-3.5 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 truncate">{u.fullName}</p>
                        <p className="text-xs text-slate-500 truncate">{u.email}</p>
                      </div>
                      <select
                        aria-label={`Role for ${u.fullName}`}
                        value={u.role}
                        disabled={disableSelect}
                        onChange={(e) => void handleRoleChange(u, e.target.value as UserRole)}
                        className="h-10 px-3 rounded-xl bg-white border border-slate-200 text-sm disabled:bg-slate-50 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                      >
                        {roleOptions.map((r) => (
                          <option key={r} value={r}>
                            {formatRoleLabel(r)}
                          </option>
                        ))}
                      </select>
                    </div>
                    {u.role === 'manager' && properties.length > 0 && (
                      <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-3.5 py-2.5">
                        <p className="text-xs font-medium text-slate-600 mb-2">Assigned properties</p>
                        <div className="flex flex-wrap gap-x-4 gap-y-2">
                          {properties.map((prop) => {
                            const checked =
                              (u.assignedPropertyIds || []).includes(prop.id) ||
                              (prop.managerIds || []).includes(u.uid);
                            return (
                              <label
                                key={prop.id}
                                className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={updatingUid === u.uid}
                                  onChange={() => void handleToggleManagerProperty(u, prop)}
                                  className="w-4 h-4 accent-[#14532D] rounded"
                                />
                                <span className="truncate max-w-[180px]">{prop.name}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
};
