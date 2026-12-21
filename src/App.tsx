import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  Bell,
  Building2,
  FileCheck2,
  Home,
  Receipt,
  UserCircle2,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type {
  AppNotification,
  AppTab,
  Charge,
  Lease,
  Payment,
  Property,
  StaffInvite,
  UserProfile,
  UserRole,
} from './types';
import {
  formatRoleLabel,
  generateSafeId,
  isOwnerOrAdminRole,
  isStaffRole,
  normalizeEmail,
} from './utils/format';
import { showLocalNotification } from './utils/notifications';
import { AuthView, ensureUserProfile } from './components/AuthView';
import { DashboardView } from './components/DashboardView';
import { ChargesView } from './components/ChargesView';
import { PropertiesView } from './components/PropertiesView';
import { PaymentsView } from './components/PaymentsView';
import { NotificationsView } from './components/NotificationsView';
import { AccountView } from './components/AccountView';
import { PropertyModal } from './components/PropertyModal';
import { DeletePropertyModal } from './components/DeletePropertyModal';
import { LeaseModal } from './components/LeaseModal';
import { ChargeModal } from './components/ChargeModal';
import { ProofUploadModal } from './components/ProofUploadModal';
import { ProofReviewModal } from './components/ProofReviewModal';
import { ReminderModal } from './components/ReminderModal';
import { StaffInviteModal } from './components/StaffInviteModal';
import { OfflineIndicator } from './components/OfflineIndicator';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [pendingVerificationUser, setPendingVerificationUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [toast, setToast] = useState<string | null>(null);

  // Domain state synced from Firestore
  const [properties, setProperties] = useState<Property[]>([]);
  const [leases, setLeases] = useState<Lease[]>([]);
  const [charges, setCharges] = useState<Charge[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [staffInvites, setStaffInvites] = useState<StaffInvite[]>([]);

  // Modal state
  const [propertyModalOpen, setPropertyModalOpen] = useState(false);
  const [editingProperty, setEditingProperty] = useState<Property | null>(null);
  const [deletingProperty, setDeletingProperty] = useState<Property | null>(null);

  const [leaseModalOpen, setLeaseModalOpen] = useState(false);
  const [defaultLeasePropertyId, setDefaultLeasePropertyId] = useState<string | undefined>(undefined);
  const [editingLease, setEditingLease] = useState<Lease | null>(null);

  const [chargeModalOpen, setChargeModalOpen] = useState(false);
  const [defaultChargeLeaseId, setDefaultChargeLeaseId] = useState<string | undefined>(undefined);

  const [proofUploadCharge, setProofUploadCharge] = useState<Charge | null>(null);
  const [reviewPayment, setReviewPayment] = useState<Payment | null>(null);

  const [reminderModalOpen, setReminderModalOpen] = useState(false);
  const [reminderTargetCharge, setReminderTargetCharge] = useState<Charge | null>(null);

  const [inviteModalOpen, setInviteModalOpen] = useState(false);

  const seenNotifIds = useRef<Set<string>>(new Set());
  const firstNotifSnapshot = useRef(true);
  const linkedRecordIds = useRef<Set<string>>(new Set());

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3200);
  }, []);

  // Load/create user profile whenever Firebase auth changes
  const hydrateProfile = useCallback(async (user: User | null) => {
    if (!user) {
      setFirebaseUser(null);
      setPendingVerificationUser(null);
      setProfile(null);
      setProfileError(null);
      setAuthReady(true);
      return;
    }

    setFirebaseUser(user);
    if (!user.emailVerified) {
      setPendingVerificationUser(user);
      setProfile(null);
      setProfileError(null);
      setAuthReady(true);
      return;
    }

    setPendingVerificationUser(null);
    setProfileError(null);
    setProfileLoading(true);
    try {
      const loaded = await ensureUserProfile(user);
      setProfile(loaded);
    } catch (err) {
      console.error('Failed to load user profile:', err);
      const msg = err instanceof Error ? err.message : '';
      if (msg.toLowerCase().includes('offline') || msg.toLowerCase().includes('unavailable')) {
        setProfileError('Unable to reach the database right now. Check your internet connection and tap Retry.');
      } else {
        setProfileError('Could not finish loading your profile. Please tap Retry.');
      }
    } finally {
      setProfileLoading(false);
      setAuthReady(true);
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      void hydrateProfile(user);
    });
    return unsub;
  }, [hydrateProfile]);

  const handleVerificationRefresh = useCallback(async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    await hydrateProfile(auth.currentUser);
  }, [hydrateProfile]);

  // Clear local caches when signed out
  useEffect(() => {
    if (!profile) {
      setProperties([]);
      setLeases([]);
      setCharges([]);
      setPayments([]);
      setNotifications([]);
      setAllUsers([]);
      setStaffInvites([]);
      seenNotifIds.current.clear();
      firstNotifSnapshot.current = true;
      linkedRecordIds.current.clear();
    }
  }, [profile]);

  const uid = profile?.uid;
  const role = profile?.role;
  const email = profile?.email ? normalizeEmail(profile.email) : '';
  const isStaff = isStaffRole(role);
  const isOwnerOrAdmin = isOwnerOrAdminRole(role);

  // Scoped Firestore listeners
  useEffect(() => {
    if (!uid || !email || !role) return;

    const unsubs: Array<() => void> = [];

    // 1. Notifications listener (always scoped to recipientUid)
    const notifQ = query(
      collection(db, 'notifications'),
      where('recipientUid', '==', uid),
      limit(60),
    );
    unsubs.push(
      onSnapshot(
        notifQ,
        (snap) => {
          const items = snap.docs
            .map((d) => d.data() as AppNotification)
            .sort((a, b) => {
              const ta = a.createdAt && typeof a.createdAt.toMillis === 'function' ? a.createdAt.toMillis() : 0;
              const tb = b.createdAt && typeof b.createdAt.toMillis === 'function' ? b.createdAt.toMillis() : 0;
              return tb - ta;
            });

          if (!firstNotifSnapshot.current) {
            for (const item of items) {
              if (!item.read && !seenNotifIds.current.has(item.id)) {
                showLocalNotification(item.title, item.body, item.id);
              }
            }
          }
          firstNotifSnapshot.current = false;
          for (const item of items) seenNotifIds.current.add(item.id);
          setNotifications(items);
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'notifications'),
      ),
    );

    if (isStaff) {
      // Staff sees full managed portfolio
      unsubs.push(
        onSnapshot(
          query(collection(db, 'properties'), limit(50)),
          (snap) => setProperties(snap.docs.map((d) => d.data() as Property)),
          (error) => handleFirestoreError(error, OperationType.LIST, 'properties'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'leases'), limit(100)),
          (snap) => setLeases(snap.docs.map((d) => d.data() as Lease)),
          (error) => handleFirestoreError(error, OperationType.LIST, 'leases'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'charges'), limit(150)),
          (snap) => setCharges(snap.docs.map((d) => d.data() as Charge)),
          (error) => handleFirestoreError(error, OperationType.LIST, 'charges'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'payments'), limit(100)),
          (snap) => setPayments(snap.docs.map((d) => d.data() as Payment)),
          (error) => handleFirestoreError(error, OperationType.LIST, 'payments'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(100)),
          (snap) => setAllUsers(snap.docs.map((d) => d.data() as UserProfile)),
          (error) => handleFirestoreError(error, OperationType.LIST, 'users'),
        ),
      );
      if (isOwnerOrAdmin) {
        unsubs.push(
          onSnapshot(
            query(collection(db, 'staffInvites'), limit(50)),
            (snap) => setStaffInvites(snap.docs.map((d) => d.data() as StaffInvite)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'staffInvites'),
          ),
        );
      }
    } else {
      // Tenant listeners strictly scoped to own email/uid
      unsubs.push(
        onSnapshot(
          query(collection(db, 'leases'), where('tenantEmail', '==', email), limit(20)),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as Lease);
            setLeases(list);
          },
          (error) => handleFirestoreError(error, OperationType.LIST, 'leases'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'charges'), where('tenantEmail', '==', email), limit(100)),
          (snap) => setCharges(snap.docs.map((d) => d.data() as Charge)),
          (error) => handleFirestoreError(error, OperationType.LIST, 'charges'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'payments'), where('tenantUid', '==', uid), limit(60)),
          (snap) => setPayments(snap.docs.map((d) => d.data() as Payment)),
          (error) => handleFirestoreError(error, OperationType.LIST, 'payments'),
        ),
      );
    }

    return () => {
      for (const u of unsubs) u();
    };
  }, [uid, email, role, isStaff, isOwnerOrAdmin]);

  // Tenant helper: fetch properties referenced by tenant's leases (single getDoc per unique propertyId)
  const tenantPropertyIdsKey = useMemo(() => {
    if (isStaff) return '';
    return Array.from(new Set(leases.map((l) => l.propertyId))).sort().join(',');
  }, [isStaff, leases]);

  useEffect(() => {
    if (isStaff || !tenantPropertyIdsKey || !uid) return;
    const ids = tenantPropertyIdsKey.split(',').filter(Boolean);
    let cancelled = false;
    Promise.all(
      ids.map(async (pid) => {
        try {
          const snap = await getDoc(doc(db, 'properties', pid));
          return snap.exists() ? (snap.data() as Property) : null;
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (!cancelled) {
        setProperties(results.filter((p): p is Property => p !== null));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isStaff, tenantPropertyIdsKey, uid]);

  // Tenant helper: automatically link pre-created leases and charges matching verified email
  useEffect(() => {
    if (isStaff || !uid || !email) return;
    const unlinkedLeases = leases.filter(
      (l) => !l.tenantUid && normalizeEmail(l.tenantEmail) === email && !linkedRecordIds.current.has(`l:${l.id}`),
    );
    const unlinkedCharges = charges.filter(
      (c) => !c.tenantUid && normalizeEmail(c.tenantEmail) === email && !linkedRecordIds.current.has(`c:${c.id}`),
    );
    if (unlinkedLeases.length === 0 && unlinkedCharges.length === 0) return;

    const batch = writeBatch(db);
    for (const l of unlinkedLeases) {
      linkedRecordIds.current.add(`l:${l.id}`);
      batch.update(doc(db, 'leases', l.id), {
        tenantUid: uid,
        status: 'active',
        updatedAt: serverTimestamp(),
      });
    }
    for (const c of unlinkedCharges) {
      linkedRecordIds.current.add(`c:${c.id}`);
      batch.update(doc(db, 'charges', c.id), {
        tenantUid: uid,
        updatedAt: serverTimestamp(),
      });
    }
    void batch.commit().catch((err) => {
      console.error('Could not auto-link tenant records:', err);
    });
  }, [isStaff, uid, email, leases, charges]);

  const unreadCount = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);
  const pendingProofCount = useMemo(() => payments.filter((p) => p.status === 'pending').length, [payments]);

  const handleMarkNotifRead = async (notif: AppNotification) => {
    if (notif.read) return;
    try {
      await updateDoc(doc(db, 'notifications', notif.id), {
        read: true,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `notifications/${notif.id}`);
    }
  };

  const handleMarkAllRead = async () => {
    const unread = notifications.filter((n) => !n.read);
    if (unread.length === 0) return;
    try {
      const batch = writeBatch(db);
      for (const n of unread) {
        batch.update(doc(db, 'notifications', n.id), {
          read: true,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      showToast('All notifications marked read.');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'notifications');
    }
  };

  const handleMarkPaidManually = async (charge: Charge) => {
    if (!profile) return;
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'charges', charge.id), {
        status: 'paid',
        updatedAt: serverTimestamp(),
      });
      if (charge.tenantUid) {
        const notifId = generateSafeId('ntf');
        batch.set(doc(db, 'notifications', notifId), {
          id: notifId,
          recipientUid: charge.tenantUid,
          senderUid: profile.uid,
          senderName: profile.fullName,
          type: 'payment_accepted',
          title: `Marked paid: ${charge.title}`,
          body: `${profile.fullName} recorded your payment for ${charge.unitLabel} as paid.`,
          relatedId: charge.id,
          read: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      showToast(`${charge.unitLabel} bill marked as paid.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `charges/${charge.id}`);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setActiveTab('home');
  };

  if (!authReady || profileLoading) {
    return (
      <div className="min-h-screen bg-[#F6F7F8] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-slate-600">
          <img src="/icon.svg" alt="Dwelling" className="w-11 h-11 rounded-xl" />
          <p className="text-sm font-medium">Loading Dwelling...</p>
        </div>
      </div>
    );
  }

  if (firebaseUser && !pendingVerificationUser && !profile && profileError) {
    return (
      <div className="min-h-screen bg-[#F6F7F8] flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-6 text-center">
          <img src="/icon.svg" alt="Dwelling" className="w-11 h-11 rounded-xl mx-auto" />
          <h1 className="mt-4 font-display text-lg font-semibold text-slate-900">Connection interrupted</h1>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">{profileError}</p>
          <div className="mt-5 flex flex-col gap-2.5">
            <button
              type="button"
              onClick={() => void hydrateProfile(auth.currentUser)}
              className="min-h-[44px] w-full rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] transition-colors cursor-pointer"
            >
              Retry Connection
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white text-slate-700 text-sm font-medium hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </div>
        <OfflineIndicator />
      </div>
    );
  }

  if (!firebaseUser || pendingVerificationUser || !profile) {
    return (
      <>
        <AuthView
          pendingVerificationUser={pendingVerificationUser}
          onVerificationRefresh={handleVerificationRefresh}
          onProfileCreated={(created) => {
            setProfile(created);
            showToast(`Welcome, ${created.fullName}!`);
          }}
        />
        <OfflineIndicator />
      </>
    );
  }

  const navItems: { id: AppTab; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string; strokeWidth?: number }>; count?: number }[] =
    isStaff
      ? [
          { id: 'home', label: 'Overview', shortLabel: 'Home', icon: Home },
          { id: 'properties', label: 'Properties', shortLabel: 'Units', icon: Building2 },
          { id: 'charges', label: 'Charges', shortLabel: 'Charges', icon: Receipt },
          { id: 'payments', label: 'Verify Proofs', shortLabel: 'Proofs', icon: FileCheck2, count: pendingProofCount },
          { id: 'notifications', label: 'Notifications', shortLabel: 'Alerts', icon: Bell, count: unreadCount },
        ]
      : [
          { id: 'home', label: 'Home', shortLabel: 'Home', icon: Home },
          { id: 'charges', label: 'My Bills', shortLabel: 'Bills', icon: Receipt },
          { id: 'payments', label: 'Proofs', shortLabel: 'Proofs', icon: FileCheck2 },
          { id: 'notifications', label: 'Notifications', shortLabel: 'Alerts', icon: Bell, count: unreadCount },
          { id: 'account', label: 'Account', shortLabel: 'Account', icon: UserCircle2 },
        ];

  const proofProperty = proofUploadCharge
    ? properties.find((p) => p.id === proofUploadCharge.propertyId) || null
    : null;

  return (
    <div className="min-h-screen bg-[#F6F7F8] flex flex-col lg:flex-row">
      {/* Desktop Sidebar Rail */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white border-r border-slate-200/80 z-30">
        <div className="h-16 px-6 flex items-center gap-2.5 border-b border-slate-100">
          <img src="/icon.svg" alt="" className="w-8 h-8 rounded-lg" />
          <span className="font-display text-lg font-semibold text-slate-900 tracking-tight whitespace-nowrap">
            Dwelling
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full min-h-[44px] flex items-center justify-between gap-3 px-3.5 rounded-xl text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#F0FDF4] text-[#14532D]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="w-[18px] h-[18px] shrink-0" />
                  <span>{item.label}</span>
                </span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span className="font-mono text-xs font-semibold text-[#14532D] tabular-nums">{item.count}</span>
                )}
              </button>
            );
          })}
          {isStaff && (
            <button
              type="button"
              onClick={() => setActiveTab('account')}
              className={`w-full min-h-[44px] flex items-center gap-3 px-3.5 rounded-xl text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === 'account'
                  ? 'bg-[#F0FDF4] text-[#14532D]'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <UserCircle2 className="w-[18px] h-[18px] shrink-0" />
              <span>Account & Roles</span>
            </button>
          )}
        </nav>

        <div className="p-4 border-t border-slate-100">
          <button
            type="button"
            onClick={() => setActiveTab('account')}
            className="w-full text-left p-2 rounded-xl hover:bg-slate-50 transition-colors cursor-pointer"
          >
            <p className="text-sm font-medium text-slate-900 truncate">{profile.fullName}</p>
            <p className="text-xs text-slate-500 truncate">
              {formatRoleLabel(profile.role)} · {profile.email}
            </p>
          </button>
        </div>
      </aside>

      {/* Mobile Top Bar (<= 56px to respect 15% sticky cap with bottom nav) */}
      <header className="lg:hidden sticky top-0 z-30 h-14 px-4 bg-white/95 backdrop-blur-md border-b border-slate-200/80 flex items-center justify-between gap-4 pt-safe">
        <button
          type="button"
          onClick={() => setActiveTab('home')}
          className="flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <img src="/icon.svg" alt="" className="w-7 h-7 rounded-lg" />
          <span className="font-display text-base font-semibold text-slate-900 tracking-tight">Dwelling</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('account')}
          className="min-h-[44px] px-2 flex items-center gap-2 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
          aria-label="Open account"
        >
          <span className="truncate max-w-[110px]">{formatRoleLabel(profile.role)}</span>
          <UserCircle2 className="w-5 h-5 text-slate-500 shrink-0" />
        </button>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 lg:pl-64 pb-24 lg:pb-10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-10 py-5 sm:py-8">
          {activeTab === 'home' && (
            <DashboardView
              currentUser={profile}
              properties={properties}
              leases={leases}
              charges={charges}
              payments={payments}
              onNavigate={setActiveTab}
              onAddProperty={() => {
                setEditingProperty(null);
                setPropertyModalOpen(true);
              }}
              onAddLease={() => {
                setEditingLease(null);
                setDefaultLeasePropertyId(properties[0]?.id);
                setLeaseModalOpen(true);
              }}
              onAddCharge={() => {
                setDefaultChargeLeaseId(undefined);
                setChargeModalOpen(true);
              }}
              onSendReminder={(charge) => {
                setReminderTargetCharge(charge || null);
                setReminderModalOpen(true);
              }}
              onUploadProof={(charge) => setProofUploadCharge(charge)}
              onReviewPayment={(payment) => setReviewPayment(payment)}
            />
          )}

          {activeTab === 'properties' && isStaff && (
            <PropertiesView
              properties={properties}
              leases={leases}
              canDeleteProperty={isOwnerOrAdmin}
              onAddProperty={() => {
                setEditingProperty(null);
                setPropertyModalOpen(true);
              }}
              onEditProperty={(prop) => {
                setEditingProperty(prop);
                setPropertyModalOpen(true);
              }}
              onDeleteProperty={isOwnerOrAdmin ? (prop) => setDeletingProperty(prop) : undefined}
              onAddLease={(propId) => {
                setEditingLease(null);
                setDefaultLeasePropertyId(propId);
                setLeaseModalOpen(true);
              }}
              onEditLease={(lease) => {
                setEditingLease(lease);
                setDefaultLeasePropertyId(lease.propertyId);
                setLeaseModalOpen(true);
              }}
              onAddChargeForLease={(leaseId) => {
                setDefaultChargeLeaseId(leaseId);
                setChargeModalOpen(true);
              }}
            />
          )}

          {activeTab === 'charges' && (
            <ChargesView
              currentUser={profile}
              charges={charges}
              onAddCharge={() => {
                setDefaultChargeLeaseId(undefined);
                setChargeModalOpen(true);
              }}
              onUploadProof={(charge) => setProofUploadCharge(charge)}
              onSendReminder={(charge) => {
                setReminderTargetCharge(charge);
                setReminderModalOpen(true);
              }}
              onMarkPaidManually={(charge) => void handleMarkPaidManually(charge)}
            />
          )}

          {activeTab === 'payments' && (
            <PaymentsView
              currentUser={profile}
              payments={payments}
              onInspectPayment={(payment) => setReviewPayment(payment)}
            />
          )}

          {activeTab === 'notifications' && (
            <NotificationsView
              currentUser={profile}
              notifications={notifications}
              onMarkRead={(n) => void handleMarkNotifRead(n)}
              onMarkAllRead={() => void handleMarkAllRead()}
              onSendReminder={() => {
                setReminderTargetCharge(null);
                setReminderModalOpen(true);
              }}
            />
          )}

          {activeTab === 'account' && (
            <AccountView
              currentUser={profile}
              allUsers={allUsers}
              staffInvites={staffInvites}
              onInviteStaff={() => setInviteModalOpen(true)}
              onProfileUpdated={(updated) => {
                setProfile(updated);
                showToast('Profile saved.');
              }}
              onUserRoleUpdated={(_uid: string, nextRole: UserRole) => {
                showToast(`Account role updated to ${formatRoleLabel(nextRole)}.`);
              }}
              onSignOut={() => void handleSignOut()}
            />
          )}
        </div>
      </main>

      {/* Mobile Fixed Bottom Tab Bar (64px) */}
      <nav
        aria-label="Primary"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200/80 pb-safe"
      >
        <div className="grid grid-cols-5 h-16 items-center">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative min-h-[48px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
                  active ? 'text-[#14532D]' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Icon className="w-5 h-5" strokeWidth={active ? 2.25 : 1.75} />
                <span className="truncate max-w-full px-1">
                  {item.shortLabel}
                  {typeof item.count === 'number' && item.count > 0 ? ` (${item.count})` : ''}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Toast message */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-xl bg-slate-900 text-white px-4 py-2.5 text-sm font-medium shadow-lg whitespace-nowrap max-w-[92vw] truncate"
        >
          {toast}
        </div>
      )}

      <OfflineIndicator />

      {/* Modals & Bottom Sheets */}
      <PropertyModal
        open={propertyModalOpen}
        onClose={() => setPropertyModalOpen(false)}
        currentUser={profile}
        existing={editingProperty}
        onSaved={(prop) => showToast(`${prop.name} saved.`)}
        onRequestDelete={isOwnerOrAdmin ? (prop) => setDeletingProperty(prop) : undefined}
      />

      {isOwnerOrAdmin && (
        <DeletePropertyModal
          open={!!deletingProperty}
          onClose={() => setDeletingProperty(null)}
          property={deletingProperty}
          leases={leases}
          charges={charges}
          payments={payments}
          onDeleted={(prop) => showToast(`${prop.name} deleted.`)}
        />
      )}

      <LeaseModal
        open={leaseModalOpen}
        onClose={() => setLeaseModalOpen(false)}
        currentUser={profile}
        properties={properties}
        defaultPropertyId={defaultLeasePropertyId}
        existing={editingLease}
        knownUsers={allUsers}
        onSaved={(lease) => showToast(`${lease.unitLabel} tenant saved.`)}
      />

      <ChargeModal
        open={chargeModalOpen}
        onClose={() => setChargeModalOpen(false)}
        currentUser={profile}
        leases={leases}
        defaultLeaseId={defaultChargeLeaseId}
        onCreated={(created) =>
          showToast(created.length === 1 ? 'Charge added.' : `Generated ${created.length} rent bills.`)
        }
      />

      <ProofUploadModal
        open={!!proofUploadCharge}
        onClose={() => setProofUploadCharge(null)}
        currentUser={profile}
        charge={proofUploadCharge}
        property={proofProperty}
        onSubmitted={() => showToast('Proof submitted for verification.')}
      />

      <ProofReviewModal
        open={!!reviewPayment}
        onClose={() => setReviewPayment(null)}
        currentUser={profile}
        payment={reviewPayment}
        onUpdated={(p) =>
          showToast(p.status === 'accepted' ? 'Payment accepted.' : 'Payment proof rejected.')
        }
      />

      <ReminderModal
        open={reminderModalOpen}
        onClose={() => setReminderModalOpen(false)}
        currentUser={profile}
        leases={leases}
        charges={charges}
        targetCharge={reminderTargetCharge}
        onSent={(count) =>
          showToast(`Sent reminder to ${count} ${count === 1 ? 'tenant' : 'tenants'}.`)
        }
      />

      <StaffInviteModal
        open={inviteModalOpen}
        onClose={() => setInviteModalOpen(false)}
        currentUser={profile}
        properties={properties}
        onCreated={() => showToast('Staff access code generated.')}
      />
    </div>
  );
}
