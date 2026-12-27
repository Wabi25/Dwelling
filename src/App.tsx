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
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  Bell,
  Building2,
  FileCheck2,
  Home,
  MessageSquare,
  Receipt,
  Settings,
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
  StaffMessage,
  UserProfile,
  UserRole,
  UtilitySchedule,
} from './types';
import {
  LEGACY_PROPERTY_IMAGE_MAP,
  formatCurrency,
  formatRoleLabel,
  getDaysUntilDue,
  getEffectiveChargeStatus,
  isManagerRole,
  isOwnerOrAdminRole,
  isOwnerRole,
  isStaffRole,
  normalizeEmail,
  resolvePropertyImagePath,
  todayISO,
} from './utils/format';
import { showLocalNotification, syncNotificationPermission } from './utils/notifications';
import {
  checkForGitHubUpdate,
  dismissVersionBanner,
  isVersionDismissed,
  markVersionNotified,
  wasVersionNotified,
  type AppUpdateInfo,
} from './utils/appUpdate';
import {
  applyThemeMode,
  loadNotificationPrefs,
  loadThemeMode,
  saveNotificationPrefs,
  saveThemeMode,
  type NotificationPrefs,
  type ThemeMode,
} from './utils/preferences';
import { AuthView, ensureUserProfile } from './components/AuthView';
import { DashboardView } from './components/DashboardView';
import { ChargesView } from './components/ChargesView';
import { PropertiesView } from './components/PropertiesView';
import { PaymentsView } from './components/PaymentsView';
import { StaffChatView } from './components/StaffChatView';
import { NotificationsView } from './components/NotificationsView';
import { AccountView } from './components/AccountView';
import { SettingsView } from './components/SettingsView';
import { UpdateBanner } from './components/UpdateBanner';
import { PropertyModal } from './components/PropertyModal';
import { DeletePropertyModal } from './components/DeletePropertyModal';
import { LeaseModal } from './components/LeaseModal';
import { ChargeModal, type ChargeModalScope } from './components/ChargeModal';
import { AutoElectricModal, getMonthKey, runEqualUtilitySplit } from './components/AutoElectricModal';
import { ChargeRemarksModal } from './components/ChargeRemarksModal';
import { DeleteChargeModal } from './components/DeleteChargeModal';
import { SplitBillModal } from './components/SplitBillModal';
import { StatementModal } from './components/StatementModal';
import { ManualPaymentModal } from './components/ManualPaymentModal';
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
  const [staffMessages, setStaffMessages] = useState<StaffMessage[]>([]);
  const [utilitySchedules, setUtilitySchedules] = useState<UtilitySchedule[]>([]);
  const [unreadChatCount, setUnreadChatCount] = useState(0);

  // User preferences (theme + notification toggles)
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadThemeMode());
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>(() => loadNotificationPrefs());

  // App update state (from GitHub Releases)
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  // Modal state
  const [propertyModalOpen, setPropertyModalOpen] = useState(false);
  const [editingProperty, setEditingProperty] = useState<Property | null>(null);
  const [deletingProperty, setDeletingProperty] = useState<Property | null>(null);

  const [leaseModalOpen, setLeaseModalOpen] = useState(false);
  const [defaultLeasePropertyId, setDefaultLeasePropertyId] = useState<string | undefined>(undefined);
  const [editingLease, setEditingLease] = useState<Lease | null>(null);

  const [chargeModalOpen, setChargeModalOpen] = useState(false);
  const [defaultChargeLeaseId, setDefaultChargeLeaseId] = useState<string | undefined>(undefined);
  const [defaultChargeScope, setDefaultChargeScope] = useState<ChargeModalScope>('single');
  const [defaultChargePropertyId, setDefaultChargePropertyId] = useState<string>('all');
  const [manualPayCharge, setManualPayCharge] = useState<Charge | null>(null);
  const [remarksCharge, setRemarksCharge] = useState<Charge | null>(null);
  const [splittingCharge, setSplittingCharge] = useState<Charge | null>(null);
  const [chargesToDelete, setChargesToDelete] = useState<Charge[]>([]);
  const [statementState, setStatementState] = useState<{ open: boolean; title: string; charges: Charge[] }>({
    open: false,
    title: '',
    charges: [],
  });

  const [proofUploadCharge, setProofUploadCharge] = useState<Charge | null>(null);
  const [reviewPayment, setReviewPayment] = useState<Payment | null>(null);

  const [reminderModalOpen, setReminderModalOpen] = useState(false);
  const [reminderTargetCharge, setReminderTargetCharge] = useState<Charge | null>(null);

  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [autoElectricModalOpen, setAutoElectricModalOpen] = useState(false);

  const seenNotifIds = useRef<Set<string>>(new Set());
  const firstNotifSnapshot = useRef(true);
  const seenChatIds = useRef<Set<string>>(new Set());
  const firstChatSnapshot = useRef(true);
  const activeTabRef = useRef<AppTab>('home');
  const linkedRecordIds = useRef<Set<string>>(new Set());
  const tenantAccessBackfillIds = useRef<Set<string>>(new Set());
  const migratedPropertyImageIds = useRef<Set<string>>(new Set());
  const autoAppliedScheduleIds = useRef<Set<string>>(new Set());
  const notifPrefsRef = useRef<NotificationPrefs>(notifPrefs);

  useEffect(() => {
    notifPrefsRef.current = notifPrefs;
  }, [notifPrefs]);

  useEffect(() => {
    applyThemeMode(themeMode);
    if (themeMode !== 'system' || typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => applyThemeMode('system');
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [themeMode]);

  const handleChangeTheme = useCallback((mode: ThemeMode) => {
    setThemeMode(mode);
    saveThemeMode(mode);
  }, []);

  const handleChangeNotifPrefs = useCallback((next: NotificationPrefs) => {
    setNotifPrefs(next);
    saveNotificationPrefs(next);
  }, []);

  useEffect(() => {
    activeTabRef.current = activeTab;
    if (activeTab === 'chat') {
      setUnreadChatCount(0);
    }
  }, [activeTab]);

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
      setStaffMessages([]);
      setUtilitySchedules([]);
      setUnreadChatCount(0);
      seenNotifIds.current.clear();
      firstNotifSnapshot.current = true;
      seenChatIds.current.clear();
      firstChatSnapshot.current = true;
      linkedRecordIds.current.clear();
      tenantAccessBackfillIds.current.clear();
      autoAppliedScheduleIds.current.clear();
    }
  }, [profile]);

  // Sync native notification permissions & check GitHub Releases for app updates
  const runUpdateCheck = useCallback(async (force = false): Promise<AppUpdateInfo | null> => {
    setCheckingUpdate(true);
    try {
      const info = await checkForGitHubUpdate(force);
      if (info) {
        setUpdateInfo(info);
        if (info.hasUpdate) {
          setBannerDismissed(!force && isVersionDismissed(info.latestVersion));
          if (notifPrefsRef.current.updateAlerts && !wasVersionNotified(info.latestVersion)) {
            markVersionNotified(info.latestVersion);
            showLocalNotification(
              `Dwelling update v${info.latestVersion} available`,
              `You are on v${info.currentVersion}. Tap to download the latest APK from GitHub.`,
              `app-update-${info.latestVersion}`,
            );
          }
        } else {
          setBannerDismissed(false);
        }
      }
      return info;
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  useEffect(() => {
    void syncNotificationPermission();
    void runUpdateCheck(false);
  }, [runUpdateCheck]);

  const uid = profile?.uid;
  const role = profile?.role;
  const email = profile?.email ? normalizeEmail(profile.email) : '';
  const isStaff = isStaffRole(role);
  const isOwner = isOwnerRole(role);
  const isAdmin = isOwnerOrAdminRole(role) && !isOwner;
  const isOwnerOrAdmin = isOwnerOrAdminRole(role);
  const isManager = isManagerRole(role);
  const assignedPropsKey = useMemo(
    () => Array.from(new Set((profile?.assignedPropertyIds || []).filter(Boolean))).slice(0, 20).sort().join(','),
    [profile?.assignedPropertyIds],
  );

  // Keep own user profile synced (picks up live role / property assignment updates)
  useEffect(() => {
    if (!uid) return;
    const unsub = onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (!snap.exists()) return;
        const fresh = snap.data() as UserProfile;
        setProfile((prev) => {
          if (!prev) return fresh;
          const prevAssigned = (prev.assignedPropertyIds || []).join(',');
          const nextAssigned = (fresh.assignedPropertyIds || []).join(',');
          const prevTenant = (prev.tenantPropertyIds || []).join(',');
          const nextTenant = (fresh.tenantPropertyIds || []).join(',');
          if (
            prev.role === fresh.role &&
            prev.status === fresh.status &&
            prev.fullName === fresh.fullName &&
            prev.phone === fresh.phone &&
            prevAssigned === nextAssigned &&
            prevTenant === nextTenant
          ) {
            return prev;
          }
          return fresh;
        });
      },
      (error) => handleFirestoreError(error, OperationType.GET, `users/${uid}`),
    );
    return unsub;
  }, [uid]);

  // Scoped Firestore listeners
  useEffect(() => {
    if (!uid || !email || !role) return;

    const unsubs: Array<() => void> = [];
    const assignedIds = assignedPropsKey ? assignedPropsKey.split(',').filter(Boolean).slice(0, 20) : [];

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
            const prefs = notifPrefsRef.current;
            for (const item of items) {
              if (!item.read && !seenNotifIds.current.has(item.id)) {
                const isPayment =
                  item.type === 'payment_submitted' ||
                  item.type === 'payment_accepted' ||
                  item.type === 'payment_rejected';
                const isChat = item.type === 'chat_message';
                const allowed = isPayment
                  ? prefs.paymentAlerts
                  : isChat
                    ? prefs.chatAlerts
                    : prefs.billingAlerts;
                if (allowed) {
                  showLocalNotification(item.title, item.body, item.id);
                }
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
      // Properties: owners/admins see all; managers see only assigned properties
      const propsQ = isOwnerOrAdmin
        ? query(collection(db, 'properties'), limit(50))
        : query(collection(db, 'properties'), where('managerIds', 'array-contains', uid), limit(50));

      unsubs.push(
        onSnapshot(
          propsQ,
          (snap) => {
            const nextProperties = snap.docs.map((d) => {
              const raw = d.data() as Property;
              const mappedImage = LEGACY_PROPERTY_IMAGE_MAP[raw.imagePath];
              if (mappedImage && !migratedPropertyImageIds.current.has(raw.id)) {
                migratedPropertyImageIds.current.add(raw.id);
                void updateDoc(doc(db, 'properties', raw.id), {
                  imagePath: mappedImage,
                  updatedAt: serverTimestamp(),
                }).catch((err) => {
                  migratedPropertyImageIds.current.delete(raw.id);
                  console.error('Could not migrate legacy property image path:', err);
                });
              }
              return {
                ...raw,
                imagePath: resolvePropertyImagePath(raw.imagePath),
              };
            });
            setProperties(nextProperties);
          },
          (error) => handleFirestoreError(error, OperationType.LIST, 'properties'),
        ),
      );

      // Leases, charges, payments, utilitySchedules: scoped by assignedPropertyIds for managers
      if (isOwnerOrAdmin || assignedIds.length > 0) {
        const leasesQ = isOwnerOrAdmin
          ? query(collection(db, 'leases'), limit(100))
          : query(collection(db, 'leases'), where('propertyId', 'in', assignedIds), limit(100));
        const chargesQ = isOwnerOrAdmin
          ? query(collection(db, 'charges'), limit(150))
          : query(collection(db, 'charges'), where('propertyId', 'in', assignedIds), limit(150));
        const paymentsQ = isOwnerOrAdmin
          ? query(collection(db, 'payments'), limit(100))
          : query(collection(db, 'payments'), where('propertyId', 'in', assignedIds), limit(100));
        const schedQ = isOwnerOrAdmin
          ? query(collection(db, 'utilitySchedules'), limit(40))
          : query(collection(db, 'utilitySchedules'), where('propertyId', 'in', assignedIds), limit(40));

        unsubs.push(
          onSnapshot(
            leasesQ,
            (snap) => setLeases(snap.docs.map((d) => d.data() as Lease)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'leases'),
          ),
        );
        unsubs.push(
          onSnapshot(
            chargesQ,
            (snap) => setCharges(snap.docs.map((d) => d.data() as Charge)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'charges'),
          ),
        );
        unsubs.push(
          onSnapshot(
            paymentsQ,
            (snap) => setPayments(snap.docs.map((d) => d.data() as Payment)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'payments'),
          ),
        );
        unsubs.push(
          onSnapshot(
            schedQ,
            (snap) => setUtilitySchedules(snap.docs.map((d) => d.data() as UtilitySchedule)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'utilitySchedules'),
          ),
        );
      } else {
        setLeases([]);
        setCharges([]);
        setPayments([]);
        setUtilitySchedules([]);
      }

      // Users list: strictly owner/admin (managers load co-staff via individual getDoc below)
      if (isOwnerOrAdmin) {
        unsubs.push(
          onSnapshot(
            query(collection(db, 'users'), limit(100)),
            (snap) => setAllUsers(snap.docs.map((d) => d.data() as UserProfile)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'users'),
          ),
        );
      }

      // Staff invites: owners see all; admins see only manager invites
      if (isOwner) {
        unsubs.push(
          onSnapshot(
            query(collection(db, 'staffInvites'), limit(50)),
            (snap) => setStaffInvites(snap.docs.map((d) => d.data() as StaffInvite)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'staffInvites'),
          ),
        );
      } else if (isAdmin) {
        unsubs.push(
          onSnapshot(
            query(collection(db, 'staffInvites'), where('role', '==', 'manager'), limit(50)),
            (snap) => setStaffInvites(snap.docs.map((d) => d.data() as StaffInvite)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'staffInvites'),
          ),
        );
      } else {
        setStaffInvites([]);
      }

      unsubs.push(
        onSnapshot(
          query(collection(db, 'staffMessages'), limit(80)),
          (snap) => {
            const list = snap.docs
              .map((d) => d.data() as StaffMessage)
              .sort((a, b) => {
                const ta = a.createdAt && typeof a.createdAt.toMillis === 'function' ? a.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
                const tb = b.createdAt && typeof b.createdAt.toMillis === 'function' ? b.createdAt.toMillis() : Number.MAX_SAFE_INTEGER;
                return ta - tb;
              });

            if (!firstChatSnapshot.current) {
              let newlyArrived = 0;
              for (const msg of list) {
                if (msg.senderUid !== uid && !seenChatIds.current.has(msg.id)) {
                  newlyArrived += 1;
                  if (activeTabRef.current !== 'chat' && notifPrefsRef.current.chatAlerts) {
                    showLocalNotification(
                      `${msg.senderName} (${formatRoleLabel(msg.senderRole)})`,
                      msg.text.slice(0, 140),
                      `chat-${msg.id}`,
                    );
                  }
                }
              }
              if (newlyArrived > 0 && activeTabRef.current !== 'chat') {
                setUnreadChatCount((prev) => prev + newlyArrived);
              }
            }
            firstChatSnapshot.current = false;
            for (const msg of list) seenChatIds.current.add(msg.id);
            setStaffMessages(list);
          },
          (error) => handleFirestoreError(error, OperationType.LIST, 'staffMessages'),
        ),
      );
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
  }, [uid, email, role, isStaff, isOwner, isAdmin, isOwnerOrAdmin, assignedPropsKey]);

  // Manager helper: load related co-staff profiles via individual getDoc (no users list query)
  const managerTeamUidsKey = useMemo(() => {
    if (!isManager) return '';
    const ids = new Set<string>();
    for (const p of properties) {
      if (p.ownerId) ids.add(p.ownerId);
      for (const mUid of p.managerIds || []) {
        if (mUid) ids.add(mUid);
      }
    }
    if (uid) ids.delete(uid);
    return Array.from(ids).sort().join(',');
  }, [isManager, properties, uid]);

  useEffect(() => {
    if (!isManager || !profile) return;
    const targetIds = managerTeamUidsKey ? managerTeamUidsKey.split(',').filter(Boolean) : [];
    if (targetIds.length === 0) {
      setAllUsers([profile]);
      return;
    }
    let cancelled = false;
    Promise.all(
      targetIds.map(async (memberUid) => {
        try {
          const snap = await getDoc(doc(db, 'users', memberUid));
          return snap.exists() ? (snap.data() as UserProfile) : null;
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (!cancelled) {
        const members = results.filter((u): u is UserProfile => u !== null);
        setAllUsers([profile, ...members]);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isManager, profile, managerTeamUidsKey]);

  // Tenant helper: fetch properties referenced by tenant's leases (backfilling tenantAccess for legacy linked leases)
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
          return snap.exists()
            ? {
                ...(snap.data() as Property),
                imagePath: resolvePropertyImagePath((snap.data() as Property).imagePath),
              }
            : null;
        } catch {
          // Legacy linked leases created before Phase 2 may lack a tenantAccess marker
          const matchingLease = leases.find((l) => l.propertyId === pid && l.tenantUid === uid && l.status !== 'ended');
          if (matchingLease && !tenantAccessBackfillIds.current.has(pid)) {
            tenantAccessBackfillIds.current.add(pid);
            try {
              await setDoc(doc(db, 'properties', pid, 'tenantAccess', uid), {
                propertyId: pid,
                tenantUid: uid,
                leaseId: matchingLease.id,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              const retrySnap = await getDoc(doc(db, 'properties', pid));
              return retrySnap.exists()
                ? {
                    ...(retrySnap.data() as Property),
                    imagePath: resolvePropertyImagePath((retrySnap.data() as Property).imagePath),
                  }
                : null;
            } catch {
              return null;
            }
          }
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
  }, [isStaff, tenantPropertyIdsKey, uid, leases]);

  // Tenant helper: automatically link pre-created leases, charges, and tenantAccess matching verified email
  useEffect(() => {
    if (isStaff || !uid || !email) return;
    const unlinkedLeases = leases.filter(
      (l) =>
        !l.tenantUid &&
        l.status !== 'ended' &&
        normalizeEmail(l.tenantEmail) === email &&
        !linkedRecordIds.current.has(`l:${l.id}`),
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
      batch.set(doc(db, 'properties', l.propertyId, 'tenantAccess', uid), {
        propertyId: l.propertyId,
        tenantUid: uid,
        leaseId: l.id,
        createdAt: serverTimestamp(),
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

  // Staff helper: auto-apply scheduled equal-split electricity/water charges once per month when enabled
  useEffect(() => {
    if (!isStaff || !profile || utilitySchedules.length === 0 || properties.length === 0 || leases.length === 0) return;
    const monthKey = getMonthKey();
    const todayDay = new Date().getDate();
    for (const sched of utilitySchedules) {
      const runKey = `${sched.id}:${monthKey}`;
      if (
        !sched.enabled ||
        !sched.autoApplyOnOpen ||
        sched.defaultTotalAmount <= 0 ||
        sched.lastAppliedMonth === monthKey ||
        todayDay < sched.dueDayOfMonth ||
        autoAppliedScheduleIds.current.has(runKey)
      ) {
        continue;
      }
      const prop = properties.find((p) => p.id === sched.propertyId);
      if (!prop) continue;
      autoAppliedScheduleIds.current.add(runKey);
      void runEqualUtilitySplit({
        property: prop,
        leases,
        existingCharges: charges,
        totalAmount: sched.defaultTotalAmount,
        category: sched.category,
        splitBasis: sched.splitBasis,
        dueDayOfMonth: sched.dueDayOfMonth,
        notes: sched.notes,
        currentUser: profile,
        scheduleId: sched.id,
      })
        .then((res) => {
          if (res.createdCount > 0) {
            showToast(`Auto-applied ${sched.category} split to ${res.createdCount} ${sched.splitBasis}(s) in ${prop.name}.`);
          }
        })
        .catch((err) => {
          console.error('Auto-apply utility schedule failed:', err);
        });
    }
  }, [isStaff, profile, utilitySchedules, properties, leases, charges, showToast]);

  // Tenant helper: fire a local/native push alert once per day for bills due within 3 days or overdue
  useEffect(() => {
    if (isStaff || !uid || charges.length === 0 || !notifPrefs.dailyDueReminder) return;
    const todayKey = `dwelling_due_alert_${uid}_${todayISO()}`;
    try {
      if (localStorage.getItem(todayKey) === '1') return;
    } catch {
      // ignore storage restrictions
    }

    const urgent = charges.filter((c) => {
      const eff = getEffectiveChargeStatus(c);
      if (eff !== 'unpaid' && eff !== 'overdue' && eff !== 'rejected') return false;
      const days = getDaysUntilDue(c.dueDate);
      return days !== null && days <= 3;
    });
    if (urgent.length === 0) return;

    const first = urgent[0];
    const body =
      urgent.length === 1
        ? `${first.title} (${formatCurrency(first.amount, first.currency)}) for ${first.unitLabel} is ${getDaysUntilDue(first.dueDate)! < 0 ? 'overdue' : 'due soon'}.`
        : `You have ${urgent.length} bills due soon or overdue. Open Dwelling to review and upload proof.`;

    showLocalNotification('Rent & billing reminder', body, todayKey);
    try {
      localStorage.setItem(todayKey, '1');
    } catch {
      // ignore
    }
  }, [isStaff, uid, charges, notifPrefs.dailyDueReminder]);

  const handleRunDueSchedule = async (sched: UtilitySchedule) => {
    if (!profile) return;
    const prop = properties.find((p) => p.id === sched.propertyId);
    if (!prop) return;
    try {
      const res = await runEqualUtilitySplit({
        property: prop,
        leases,
        existingCharges: charges,
        totalAmount: sched.defaultTotalAmount,
        category: sched.category,
        splitBasis: sched.splitBasis,
        dueDayOfMonth: sched.dueDayOfMonth,
        notes: sched.notes,
        currentUser: profile,
        scheduleId: sched.id,
      });
      if (res.createdCount === 0) {
        showToast(res.skippedDuplicates > 0 ? 'Already billed for this month.' : 'No active tenants found.');
      } else {
        showToast(`Applied equal ${sched.category} bill to ${res.createdCount} ${sched.splitBasis}(s).`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.WRITE, 'charges');
      }
      showToast('Could not apply scheduled split.');
    }
  };

  const unreadCount = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);
  const pendingProofCount = useMemo(() => payments.filter((p) => p.status === 'pending').length, [payments]);
  const staffMembers = useMemo(() => allUsers.filter((u) => isStaffRole(u.role)), [allUsers]);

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

  const handleMarkPaidManually = (charge: Charge) => {
    setManualPayCharge(charge);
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
          { id: 'chat', label: 'Team Chat', shortLabel: 'Chat', icon: MessageSquare, count: unreadChatCount },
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
            <>
              <button
                type="button"
                onClick={() => setActiveTab('notifications')}
                className={`w-full min-h-[44px] flex items-center justify-between gap-3 px-3.5 rounded-xl text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  activeTab === 'notifications'
                    ? 'bg-[#F0FDF4] text-[#14532D]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Bell className="w-[18px] h-[18px] shrink-0" />
                  <span>Notifications</span>
                </span>
                {unreadCount > 0 && (
                  <span className="font-mono text-xs font-semibold text-[#14532D] tabular-nums">{unreadCount}</span>
                )}
              </button>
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
            </>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className={`w-full min-h-[44px] flex items-center gap-3 px-3.5 rounded-xl text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'settings'
                ? 'bg-[#F0FDF4] text-[#14532D]'
                : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
            }`}
          >
            <Settings className="w-[18px] h-[18px] shrink-0" />
            <span>Settings</span>
          </button>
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

      {/* Mobile Top Bar (<= 56px + safe-area top) */}
      <header className="lg:hidden sticky top-0 z-30 min-h-[3.5rem] px-3.5 min-[400px]:px-4 bg-white/95 backdrop-blur-md border-b border-slate-200/80 flex items-center justify-between gap-2 pt-safe px-safe">
        <button
          type="button"
          onClick={() => setActiveTab('home')}
          className="flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer min-h-[44px]"
        >
          <img src="/icon.svg" alt="" className="w-7 h-7 rounded-lg" />
          <span className="font-display text-base font-semibold text-slate-900 tracking-tight">Dwelling</span>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          {isStaff && (
            <button
              type="button"
              onClick={() => setActiveTab('notifications')}
              className={`relative min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                activeTab === 'notifications' ? 'text-[#14532D] bg-[#F0FDF4]' : 'text-slate-600 hover:bg-slate-100'
              }`}
              aria-label="Open notifications"
            >
              <Bell className="w-5 h-5" />
              {unreadCount > 0 && (
                <span className="absolute top-2 right-2 min-w-[16px] h-4 px-1 rounded-full bg-[#14532D] text-white text-[10px] font-semibold flex items-center justify-center leading-none">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
              activeTab === 'settings' ? 'text-[#14532D] bg-[#F0FDF4]' : 'text-slate-600 hover:bg-slate-100'
            }`}
            aria-label="Open settings"
          >
            <Settings className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('account')}
            className="min-h-[44px] px-2 flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
            aria-label="Open account"
          >
            <span className="hidden min-[380px]:inline truncate max-w-[96px]">{formatRoleLabel(profile.role)}</span>
            <UserCircle2 className="w-5 h-5 text-slate-500 shrink-0" />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 lg:pl-64 pb-24 lg:pb-10">
        <div className="max-w-7xl mx-auto px-3.5 min-[400px]:px-4 sm:px-6 lg:px-8 xl:px-10 py-4 sm:py-7 px-safe">
          {updateInfo?.hasUpdate && !bannerDismissed && (
            <UpdateBanner
              update={updateInfo}
              onDismiss={() => {
                dismissVersionBanner(updateInfo.latestVersion);
                setBannerDismissed(true);
              }}
            />
          )}
          {activeTab === 'home' && (
            <DashboardView
              currentUser={profile}
              properties={properties}
              leases={leases}
              charges={charges}
              payments={payments}
              utilitySchedules={utilitySchedules}
              canAddProperty={isOwnerOrAdmin}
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
                setDefaultChargeScope('single');
                setDefaultChargePropertyId('all');
                setChargeModalOpen(true);
              }}
              onGenerateMonthRent={() => {
                setDefaultChargeLeaseId(undefined);
                setDefaultChargeScope('batch_rent');
                setDefaultChargePropertyId('all');
                setChargeModalOpen(true);
              }}
              onApplyElectricAll={() => {
                setDefaultChargeLeaseId(undefined);
                setDefaultChargeScope('batch_utility');
                setDefaultChargePropertyId('all');
                setChargeModalOpen(true);
              }}
              onOpenAutoElectric={() => setAutoElectricModalOpen(true)}
              onRunDueSchedule={(sched) => void handleRunDueSchedule(sched)}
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
              canAddProperty={isOwnerOrAdmin}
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
                setDefaultChargeScope('single');
                setDefaultChargePropertyId('all');
                setChargeModalOpen(true);
              }}
              onApplyElectricForProperty={(propId) => {
                setDefaultChargeLeaseId(undefined);
                setDefaultChargeScope('batch_utility');
                setDefaultChargePropertyId(propId);
                setChargeModalOpen(true);
              }}
            />
          )}

          {activeTab === 'charges' && (
            <ChargesView
              currentUser={profile}
              charges={charges}
              properties={properties}
              onAddCharge={() => {
                setDefaultChargeLeaseId(undefined);
                setDefaultChargeScope('single');
                setDefaultChargePropertyId('all');
                setChargeModalOpen(true);
              }}
              onApplyElectricAll={() => {
                setDefaultChargeLeaseId(undefined);
                setDefaultChargeScope('batch_utility');
                setDefaultChargePropertyId('all');
                setChargeModalOpen(true);
              }}
              onOpenAutoElectric={() => setAutoElectricModalOpen(true)}
              onOpenStatement={(list, label) =>
                setStatementState({ open: true, title: label, charges: list })
              }
              onUploadProof={(charge) => setProofUploadCharge(charge)}
              onSendReminder={(charge) => {
                setReminderTargetCharge(charge);
                setReminderModalOpen(true);
              }}
              onMarkPaidManually={(charge) => handleMarkPaidManually(charge)}
              onEditRemarks={(charge) => setRemarksCharge(charge)}
              onSplitCharge={(charge) => setSplittingCharge(charge)}
              onDeleteCharges={(targets) => setChargesToDelete(targets)}
            />
          )}

          {activeTab === 'payments' && (
            <PaymentsView
              currentUser={profile}
              payments={payments}
              onInspectPayment={(payment) => setReviewPayment(payment)}
            />
          )}

          {activeTab === 'chat' && isStaff && (
            <StaffChatView
              currentUser={profile}
              messages={staffMessages}
              staffMembers={staffMembers}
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
              properties={properties}
              staffInvites={staffInvites}
              updateInfo={updateInfo}
              checkingUpdate={checkingUpdate}
              onCheckForUpdates={() => runUpdateCheck(true)}
              onOpenSettings={() => setActiveTab('settings')}
              onInviteStaff={() => setInviteModalOpen(true)}
              onProfileUpdated={(updated) => {
                setProfile(updated);
                showToast('Profile saved.');
              }}
              onUserRoleUpdated={(_uid: string, nextRole: UserRole) => {
                showToast(`Account role updated to ${formatRoleLabel(nextRole)}.`);
              }}
              onAssignmentsUpdated={(msg) => showToast(msg)}
              onSignOut={() => void handleSignOut()}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              currentUser={profile}
              themeMode={themeMode}
              onChangeTheme={handleChangeTheme}
              notifPrefs={notifPrefs}
              onChangeNotifPrefs={handleChangeNotifPrefs}
              updateInfo={updateInfo}
              checkingUpdate={checkingUpdate}
              onCheckForUpdates={() => runUpdateCheck(true)}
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
        properties={properties}
        leases={leases}
        existingCharges={charges}
        defaultLeaseId={defaultChargeLeaseId}
        defaultScope={defaultChargeScope}
        defaultPropertyId={defaultChargePropertyId}
        onCreated={(created) =>
          showToast(
            created.length === 1
              ? 'Bill added.'
              : `Created ${created.length} bills.`,
          )
        }
      />

      <AutoElectricModal
        open={autoElectricModalOpen}
        onClose={() => setAutoElectricModalOpen(false)}
        currentUser={profile}
        properties={properties}
        leases={leases}
        charges={charges}
        schedules={utilitySchedules}
        onSaved={(msg) => showToast(msg)}
      />

      <ChargeRemarksModal
        open={!!remarksCharge}
        onClose={() => setRemarksCharge(null)}
        currentUser={profile}
        charge={remarksCharge}
        onSaved={(_updated, notified) =>
          showToast(notified ? 'Remarks saved & billing notice sent.' : 'Remarks saved.')
        }
      />

      <SplitBillModal
        open={!!splittingCharge}
        onClose={() => setSplittingCharge(null)}
        currentUser={profile}
        charge={splittingCharge}
        leases={leases}
        onSplitComplete={(count, originalTitle) =>
          showToast(`Split "${originalTitle}" into ${count} bills.`)
        }
      />

      <DeleteChargeModal
        open={chargesToDelete.length > 0}
        onClose={() => setChargesToDelete([])}
        chargesToDelete={chargesToDelete}
        payments={payments}
        canDeleteProtected={isOwnerOrAdmin}
        onDeleted={(ids) =>
          showToast(ids.length === 1 ? 'Bill erased.' : `Erased ${ids.length} bills.`)
        }
      />

      <StatementModal
        open={statementState.open}
        onClose={() => setStatementState((prev) => ({ ...prev, open: false }))}
        title={statementState.title}
        charges={statementState.charges}
        properties={properties}
      />

      <ManualPaymentModal
        open={!!manualPayCharge}
        onClose={() => setManualPayCharge(null)}
        currentUser={profile}
        charge={manualPayCharge}
        onRecorded={(_payment, updatedCharge) =>
          showToast(`${updatedCharge.unitLabel} bill declared paid.`)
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
          showToast(`Sent notice to ${count} ${count === 1 ? 'tenant' : 'tenants'}.`)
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
