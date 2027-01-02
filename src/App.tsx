import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getAggregateFromServer,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  sum,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type QueryConstraint,
  type QueryDocumentSnapshot,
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
  ChargeCategory,
  ChargeFilterKey,
  ChargeStatus,
  CreditDeduction,
  Lease,
  Payment,
  PaymentFilterKey,
  PortfolioTotals,
  Property,
  StaffInvite,
  StaffMessage,
  UserProfile,
  UserRole,
  UtilitySchedule,
} from './types';
import { applyAvailableCreditToLeaseBills, applyCreditToUnpaidCharge } from './utils/credit';
import {
  LEGACY_PROPERTY_IMAGE_MAP,
  formatCurrency,
  formatRoleLabel,
  getChargeBalance,
  getDaysUntilDue,
  getEffectiveChargeStatus,
  isManagerRole,
  isOpenChargeStatus,
  isOwnerOrAdminRole,
  isOwnerRole,
  isStaffRole,
  normalizeEmail,
  resolvePropertyImagePath,
  roundMoney,
  todayISO,
} from './utils/format';
import {
  cancelAllScheduledNotifications,
  cancelDueRemindersForCharges,
  showLocalNotification,
  syncNotificationPermission,
  syncScheduledDueReminders,
} from './utils/notifications';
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
import { useAndroidUpdater } from './hooks/useAndroidUpdater';
import { fetchAllOpenChargesFromServer } from './utils/firestoreServerFetch';
import { computeReminderSyncSignature } from './utils/paginationCore';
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

const CHARGES_PAGE_SIZE = 25;
const PAYMENTS_PAGE_SIZE = 25;
const NOTIFS_PAGE_SIZE = 30;
const CHAT_PAGE_SIZE = 40;
const OPEN_CHARGE_STATUSES: ChargeStatus[] = ['unpaid', 'partially_paid', 'overdue', 'rejected'];
const OVERDUE_QUERY_STATUSES: ChargeStatus[] = ['unpaid', 'overdue'];

const EMPTY_TOTALS: PortfolioTotals = {
  totalBilled: 0,
  totalCollected: 0,
  totalOutstanding: 0,
  totalAdvanceCredit: 0,
  totalChargesCount: 0,
  openChargesCount: 0,
  partiallyPaidCount: 0,
  overdueChargesCount: 0,
  paidChargesCount: 0,
  pendingPaymentsCount: 0,
  acceptedPaymentsCount: 0,
  rejectedPaymentsCount: 0,
  totalPaymentsCount: 0,
  unreadNotificationsCount: 0,
  loaded: false,
};

function mergeById<T extends { id: string }>(first: T[], second: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of first) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  for (const item of second) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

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
  const [chargesPage1, setChargesPage1] = useState<Charge[]>([]);
  const [chargesExtra, setChargesExtra] = useState<Charge[]>([]);
  const [chargesCursor, setChargesCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMoreCharges, setHasMoreCharges] = useState(false);
  const [loadingMoreCharges, setLoadingMoreCharges] = useState(false);
  const [chargeFilter, setChargeFilter] = useState<ChargeFilterKey>('all');
  const [chargeCategoryFilter, setChargeCategoryFilter] = useState<'all' | ChargeCategory>('all');
  const [chargePropertyFilter, setChargePropertyFilter] = useState<string>('all');
  const [fanoutChargesLimit, setFanoutChargesLimit] = useState<number>(CHARGES_PAGE_SIZE);

  const [paymentsPage1, setPaymentsPage1] = useState<Payment[]>([]);
  const [paymentsExtra, setPaymentsExtra] = useState<Payment[]>([]);
  const [paymentsCursor, setPaymentsCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMorePayments, setHasMorePayments] = useState(false);
  const [loadingMorePayments, setLoadingMorePayments] = useState(false);
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilterKey>('all');

  const [upcomingChargesPreview, setUpcomingChargesPreview] = useState<Charge[]>([]);
  const [pendingPaymentsPreview, setPendingPaymentsPreview] = useState<Payment[]>([]);
  const [totals, setTotals] = useState<PortfolioTotals>(EMPTY_TOTALS);
  const [totalRefreshKey, setTotalRefreshKey] = useState(0);
  const [reminderSyncKey, setReminderSyncKey] = useState(0);

  const [notificationsPage1, setNotificationsPage1] = useState<AppNotification[]>([]);
  const [notificationsExtra, setNotificationsExtra] = useState<AppNotification[]>([]);
  const [notifCursor, setNotifCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMoreNotifs, setHasMoreNotifs] = useState(false);
  const [loadingMoreNotifs, setLoadingMoreNotifs] = useState(false);

  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [staffInvites, setStaffInvites] = useState<StaffInvite[]>([]);
  const [staffMessages, setStaffMessages] = useState<StaffMessage[]>([]);
  const [utilitySchedules, setUtilitySchedules] = useState<UtilitySchedule[]>([]);
  const [creditDeductions, setCreditDeductions] = useState<CreditDeduction[]>([]);
  const [unreadChatCount, setUnreadChatCount] = useState(0);

  const bumpTotals = useCallback(() => {
    setTotalRefreshKey((k) => k + 1);
  }, []);

  const bumpReminderSync = useCallback(() => {
    setReminderSyncKey((k) => k + 1);
  }, []);

  const charges = useMemo(() => mergeById(chargesPage1, chargesExtra), [chargesPage1, chargesExtra]);
  const payments = useMemo(() => mergeById(paymentsPage1, paymentsExtra), [paymentsPage1, paymentsExtra]);
  const notifications = useMemo(
    () => mergeById(notificationsPage1, notificationsExtra),
    [notificationsPage1, notificationsExtra],
  );

  // User preferences (theme + notification toggles)
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => loadThemeMode());
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>(() => loadNotificationPrefs());

  // App update state (from GitHub Releases)
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const androidUpdater = useAndroidUpdater();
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
  const profileRef = useRef<UserProfile | null>(profile);
  const lastTenantLiveBillsSigRef = useRef<string | null>(null);
  const lastSyncedReminderSigRef = useRef<string | null>(null);

  useEffect(() => {
    notifPrefsRef.current = notifPrefs;
  }, [notifPrefs]);

  useEffect(() => {
    profileRef.current = profile;
  }, [profile]);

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
      setChargesPage1([]);
      setChargesExtra([]);
      setChargesCursor(null);
      setHasMoreCharges(false);
      setChargeFilter('all');
      setChargeCategoryFilter('all');
      setChargePropertyFilter('all');
      setFanoutChargesLimit(CHARGES_PAGE_SIZE);
      setPaymentsPage1([]);
      setPaymentsExtra([]);
      setPaymentsCursor(null);
      setHasMorePayments(false);
      setPaymentFilter('all');
      setUpcomingChargesPreview([]);
      setPendingPaymentsPreview([]);
      setTotals(EMPTY_TOTALS);
      setNotificationsPage1([]);
      setNotificationsExtra([]);
      setNotifCursor(null);
      setHasMoreNotifs(false);
      setAllUsers([]);
      setStaffInvites([]);
      setStaffMessages([]);
      setUtilitySchedules([]);
      setCreditDeductions([]);
      setUnreadChatCount(0);
      seenNotifIds.current.clear();
      firstNotifSnapshot.current = true;
      seenChatIds.current.clear();
      firstChatSnapshot.current = true;
      linkedRecordIds.current.clear();
      tenantAccessBackfillIds.current.clear();
      autoAppliedScheduleIds.current.clear();
      lastTenantLiveBillsSigRef.current = null;
      lastSyncedReminderSigRef.current = null;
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
  const assignedIdsList = useMemo(
    () => (assignedPropsKey ? assignedPropsKey.split(',').filter(Boolean).slice(0, 20) : []),
    [assignedPropsKey],
  );

  // Default verification queue filter for staff
  useEffect(() => {
    if (!role) return;
    setPaymentFilter(isStaffRole(role) ? 'pending' : 'all');
  }, [role]);

  // Reset pagination when charge/payment filters change
  const handleChargeFilterChange = useCallback((next: ChargeFilterKey) => {
    setChargeFilter(next);
    setChargesExtra([]);
    setChargesCursor(null);
    setFanoutChargesLimit(CHARGES_PAGE_SIZE);
  }, []);

  const handleChargeCategoryFilterChange = useCallback((next: 'all' | ChargeCategory) => {
    setChargeCategoryFilter(next);
    setChargesExtra([]);
    setChargesCursor(null);
    setFanoutChargesLimit(CHARGES_PAGE_SIZE);
  }, []);

  const handleChargePropertyFilterChange = useCallback((next: string) => {
    setChargePropertyFilter(next);
    setChargesExtra([]);
    setChargesCursor(null);
    setFanoutChargesLimit(CHARGES_PAGE_SIZE);
  }, []);

  const handlePaymentFilterChange = useCallback((next: PaymentFilterKey) => {
    setPaymentFilter(next);
    setPaymentsExtra([]);
    setPaymentsCursor(null);
  }, []);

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

  // Scoped base Firestore listeners (ordered, matching firestore.indexes.json)
  useEffect(() => {
    if (!uid || !email || !role) return;

    const unsubs: Array<() => void> = [];
    const assignedIds = assignedIdsList;

    // 1. Notifications listener (ordered newest first, paginated)
    const notifQ = query(
      collection(db, 'notifications'),
      where('recipientUid', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(NOTIFS_PAGE_SIZE),
    );
    unsubs.push(
      onSnapshot(
        notifQ,
        (snap) => {
          const items = snap.docs.map((d) => d.data() as AppNotification);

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
          setNotificationsPage1(items);
          setNotifCursor((prev) => prev || snap.docs[snap.docs.length - 1] || null);
          setHasMoreNotifs(snap.docs.length === NOTIFS_PAGE_SIZE);
          bumpTotals();
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'notifications'),
      ),
    );

    if (isStaff) {
      // Properties: owners/admins see all; managers see only assigned properties
      const propsQ = isOwnerOrAdmin
        ? query(collection(db, 'properties'), orderBy('name', 'asc'), limit(50))
        : query(
            collection(db, 'properties'),
            where('managerIds', 'array-contains', uid),
            orderBy('name', 'asc'),
            limit(50),
          );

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

      // Leases & utilitySchedules: scoped by assignedPropertyIds for managers
      if (isOwnerOrAdmin || assignedIds.length > 0) {
        const leasesQ = isOwnerOrAdmin
          ? query(collection(db, 'leases'), orderBy('unitLabel', 'asc'), limit(100))
          : query(
              collection(db, 'leases'),
              where('propertyId', 'in', assignedIds),
              orderBy('unitLabel', 'asc'),
              limit(100),
            );
        const schedQ = isOwnerOrAdmin
          ? query(collection(db, 'utilitySchedules'), orderBy('propertyName', 'asc'), limit(40))
          : query(
              collection(db, 'utilitySchedules'),
              where('propertyId', 'in', assignedIds),
              orderBy('propertyName', 'asc'),
              limit(40),
            );
        const pendingPayQ = isOwnerOrAdmin
          ? query(collection(db, 'payments'), where('status', '==', 'pending'), orderBy('paidDate', 'desc'), limit(6))
          : query(
              collection(db, 'payments'),
              where('propertyId', 'in', assignedIds),
              where('status', '==', 'pending'),
              orderBy('paidDate', 'desc'),
              limit(6),
            );

        const creditDedQ = isOwnerOrAdmin
          ? query(collection(db, 'creditDeductions'), orderBy('appliedDate', 'desc'), limit(100))
          : query(
              collection(db, 'creditDeductions'),
              where('propertyId', 'in', assignedIds),
              orderBy('appliedDate', 'desc'),
              limit(100),
            );

        unsubs.push(
          onSnapshot(
            leasesQ,
            (snap) => {
              setLeases(snap.docs.map((d) => d.data() as Lease));
              bumpTotals();
            },
            (error) => handleFirestoreError(error, OperationType.LIST, 'leases'),
          ),
        );
        unsubs.push(
          onSnapshot(
            schedQ,
            (snap) => setUtilitySchedules(snap.docs.map((d) => d.data() as UtilitySchedule)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'utilitySchedules'),
          ),
        );
        unsubs.push(
          onSnapshot(
            pendingPayQ,
            (snap) => {
              setPendingPaymentsPreview(snap.docs.map((d) => d.data() as Payment));
              bumpTotals();
            },
            (error) => handleFirestoreError(error, OperationType.LIST, 'payments'),
          ),
        );
        unsubs.push(
          onSnapshot(
            creditDedQ,
            (snap) => setCreditDeductions(snap.docs.map((d) => d.data() as CreditDeduction)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'creditDeductions'),
          ),
        );
      } else {
        setLeases([]);
        setUtilitySchedules([]);
        setPendingPaymentsPreview([]);
        setCreditDeductions([]);
      }

      // Users list: strictly owner/admin (managers load co-staff via individual getDoc below)
      if (isOwnerOrAdmin) {
        unsubs.push(
          onSnapshot(
            query(collection(db, 'users'), orderBy('fullName', 'asc'), limit(100)),
            (snap) => setAllUsers(snap.docs.map((d) => d.data() as UserProfile)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'users'),
          ),
        );
      }

      // Staff invites: owners see all; admins see only manager invites
      if (isOwner) {
        unsubs.push(
          onSnapshot(
            query(collection(db, 'staffInvites'), orderBy('createdAt', 'desc'), limit(50)),
            (snap) => setStaffInvites(snap.docs.map((d) => d.data() as StaffInvite)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'staffInvites'),
          ),
        );
      } else if (isAdmin) {
        unsubs.push(
          onSnapshot(
            query(
              collection(db, 'staffInvites'),
              where('role', '==', 'manager'),
              orderBy('createdAt', 'desc'),
              limit(50),
            ),
            (snap) => setStaffInvites(snap.docs.map((d) => d.data() as StaffInvite)),
            (error) => handleFirestoreError(error, OperationType.LIST, 'staffInvites'),
          ),
        );
      } else {
        setStaffInvites([]);
      }

      unsubs.push(
        onSnapshot(
          query(collection(db, 'staffMessages'), orderBy('createdAt', 'desc'), limit(CHAT_PAGE_SIZE)),
          (snap) => {
            const list = snap.docs.map((d) => d.data() as StaffMessage).reverse();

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
          query(collection(db, 'leases'), where('tenantEmail', '==', email), orderBy('unitLabel', 'asc'), limit(20)),
          (snap) => {
            setLeases(snap.docs.map((d) => d.data() as Lease));
            bumpTotals();
          },
          (error) => handleFirestoreError(error, OperationType.LIST, 'leases'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'payments'),
            where('tenantUid', '==', uid),
            where('status', '==', 'pending'),
            orderBy('paidDate', 'desc'),
            limit(6),
          ),
          (snap) => {
            setPendingPaymentsPreview(snap.docs.map((d) => d.data() as Payment));
            bumpTotals();
          },
          (error) => handleFirestoreError(error, OperationType.LIST, 'payments'),
        ),
      );
      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'creditDeductions'),
            where('tenantEmail', '==', email),
            orderBy('appliedDate', 'desc'),
            limit(100),
          ),
          (snap) => {
            setCreditDeductions(snap.docs.map((d) => d.data() as CreditDeduction));
            bumpReminderSync();
          },
          (error) => handleFirestoreError(error, OperationType.LIST, 'creditDeductions'),
        ),
      );
    }

    return () => {
      for (const u of unsubs) u();
    };
  }, [uid, email, role, isStaff, isOwner, isAdmin, isOwnerOrAdmin, assignedIdsList, bumpTotals, bumpReminderSync]);

  // Lightweight live preview for Dashboard upcoming dues (top 6 open bills)
  useEffect(() => {
    if (!uid || !email || !role) return;
    if (isManager && assignedIdsList.length === 0) {
      setUpcomingChargesPreview([]);
      return;
    }

    const unsubs: Array<() => void> = [];
    if (isManager && assignedIdsList.length > 1) {
      // Firestore disallows two 'in' clauses; subscribe per assigned property and merge
      const buckets = new Map<string, Charge[]>();
      const pushMerged = () => {
        const merged: Charge[] = [];
        for (const list of buckets.values()) merged.push(...list);
        merged.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
        setUpcomingChargesPreview(merged.slice(0, 6));
      };
      for (const pid of assignedIdsList) {
        const q = query(
          collection(db, 'charges'),
          where('propertyId', '==', pid),
          where('status', 'in', OPEN_CHARGE_STATUSES),
          orderBy('dueDate', 'asc'),
          limit(6),
        );
        unsubs.push(
          onSnapshot(
            q,
            (snap) => {
              buckets.set(pid, snap.docs.map((d) => d.data() as Charge));
              pushMerged();
            },
            (error) => handleFirestoreError(error, OperationType.LIST, 'charges'),
          ),
        );
      }
    } else {
      const constraints: QueryConstraint[] = [];
      if (isManager) constraints.push(where('propertyId', '==', assignedIdsList[0]));
      else if (!isStaff) constraints.push(where('tenantEmail', '==', email));
      constraints.push(where('status', 'in', OPEN_CHARGE_STATUSES));
      constraints.push(orderBy('dueDate', 'asc'));
      constraints.push(limit(isStaff ? 6 : 100));
      unsubs.push(
        onSnapshot(
          query(collection(db, 'charges'), ...constraints),
          (snap) => {
            const docs = snap.docs.map((d) => d.data() as Charge);
            setUpcomingChargesPreview(docs.slice(0, 6));
            if (!isStaff) {
              const sig = computeReminderSyncSignature(docs);
              if (sig !== lastTenantLiveBillsSigRef.current) {
                lastTenantLiveBillsSigRef.current = sig;
                bumpReminderSync();
              }
            }
          },
          (error) => handleFirestoreError(error, OperationType.LIST, 'charges'),
        ),
      );
    }

    return () => {
      for (const u of unsubs) u();
    };
  }, [uid, email, role, isStaff, isManager, assignedIdsList, bumpReminderSync]);

  // Build reusable filter constraints for Charges pagination
  const needsChargeFanout =
    isManager &&
    assignedIdsList.length > 1 &&
    chargePropertyFilter === 'all' &&
    (chargeFilter === 'open' || chargeFilter === 'overdue');

  const buildChargeConstraints = useCallback(
    (overridePropertyId?: string): QueryConstraint[] => {
      const constraints: QueryConstraint[] = [];
      if (isStaff) {
        if (overridePropertyId) {
          constraints.push(where('propertyId', '==', overridePropertyId));
        } else if (chargePropertyFilter !== 'all') {
          if (isManager && !assignedIdsList.includes(chargePropertyFilter)) {
            constraints.push(where('propertyId', 'in', assignedIdsList));
          } else {
            constraints.push(where('propertyId', '==', chargePropertyFilter));
          }
        } else if (isManager) {
          constraints.push(
            assignedIdsList.length === 1
              ? where('propertyId', '==', assignedIdsList[0])
              : where('propertyId', 'in', assignedIdsList),
          );
        }
      } else {
        constraints.push(where('tenantEmail', '==', email));
      }

      if (chargeFilter === 'open') {
        constraints.push(where('status', 'in', OPEN_CHARGE_STATUSES));
      } else if (chargeFilter === 'overdue') {
        constraints.push(where('status', 'in', OVERDUE_QUERY_STATUSES));
        constraints.push(where('dueDate', '<', todayISO()));
      } else if (chargeFilter !== 'all') {
        constraints.push(where('status', '==', chargeFilter));
      }

      if (chargeCategoryFilter !== 'all') {
        constraints.push(where('category', '==', chargeCategoryFilter));
      }

      constraints.push(orderBy('dueDate', 'asc'));
      return constraints;
    },
    [isStaff, isManager, assignedIdsList, email, chargePropertyFilter, chargeFilter, chargeCategoryFilter],
  );

  // Ordered, filtered, paginated Charges listener (page 1 live)
  useEffect(() => {
    if (!uid || !email || !role) return;
    if (isManager && assignedIdsList.length === 0) {
      setChargesPage1([]);
      setChargesExtra([]);
      setChargesCursor(null);
      setHasMoreCharges(false);
      return;
    }

    if (needsChargeFanout) {
      const unsubs: Array<() => void> = [];
      const buckets = new Map<string, Charge[]>();
      const pushMerged = () => {
        const merged: Charge[] = [];
        for (const list of buckets.values()) merged.push(...list);
        merged.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
        setChargesPage1(merged.slice(0, fanoutChargesLimit));
        setChargesExtra([]);
        setChargesCursor(null);
        setHasMoreCharges(merged.length > fanoutChargesLimit);
      };
      for (const pid of assignedIdsList) {
        const q = query(collection(db, 'charges'), ...buildChargeConstraints(pid), limit(fanoutChargesLimit + 1));
        unsubs.push(
          onSnapshot(
            q,
            (snap) => {
              buckets.set(pid, snap.docs.map((d) => d.data() as Charge));
              pushMerged();
              bumpTotals();
            },
            (error) => handleFirestoreError(error, OperationType.LIST, 'charges'),
          ),
        );
      }
      return () => {
        for (const u of unsubs) u();
      };
    }

    const page1Q = query(collection(db, 'charges'), ...buildChargeConstraints(), limit(CHARGES_PAGE_SIZE));
    const unsub = onSnapshot(
      page1Q,
      (snap) => {
        const items = snap.docs.map((d) => d.data() as Charge);
        setChargesPage1(items);
        setChargesCursor((prev) => prev || snap.docs[snap.docs.length - 1] || null);
        setHasMoreCharges(snap.docs.length === CHARGES_PAGE_SIZE);
        bumpTotals();
      },
      (error) => handleFirestoreError(error, OperationType.LIST, 'charges'),
    );
    return unsub;
  }, [
    uid,
    email,
    role,
    isManager,
    assignedIdsList,
    needsChargeFanout,
    fanoutChargesLimit,
    buildChargeConstraints,
    bumpTotals,
  ]);

  const handleLoadMoreCharges = useCallback(async () => {
    if (needsChargeFanout) {
      setFanoutChargesLimit((prev) => prev + CHARGES_PAGE_SIZE);
      return;
    }
    if (!chargesCursor || loadingMoreCharges) return;
    setLoadingMoreCharges(true);
    try {
      const nextQ = query(
        collection(db, 'charges'),
        ...buildChargeConstraints(),
        startAfter(chargesCursor),
        limit(CHARGES_PAGE_SIZE),
      );
      const snap = await getDocs(nextQ);
      const items = snap.docs.map((d) => d.data() as Charge);
      setChargesExtra((prev) => mergeById(prev, items));
      if (snap.docs.length > 0) setChargesCursor(snap.docs[snap.docs.length - 1]);
      setHasMoreCharges(snap.docs.length === CHARGES_PAGE_SIZE);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'charges');
    } finally {
      setLoadingMoreCharges(false);
    }
  }, [needsChargeFanout, chargesCursor, loadingMoreCharges, buildChargeConstraints]);

  // Build reusable filter constraints for Payments pagination
  const buildPaymentConstraints = useCallback((): QueryConstraint[] => {
    const constraints: QueryConstraint[] = [];
    if (isStaff) {
      if (isManager) {
        constraints.push(
          assignedIdsList.length === 1
            ? where('propertyId', '==', assignedIdsList[0])
            : where('propertyId', 'in', assignedIdsList),
        );
      }
    } else {
      constraints.push(where('tenantUid', '==', uid));
    }

    if (paymentFilter !== 'all') {
      constraints.push(where('status', '==', paymentFilter));
    }

    constraints.push(orderBy('paidDate', 'desc'));
    return constraints;
  }, [isStaff, isManager, assignedIdsList, uid, paymentFilter]);

  // Ordered, filtered, paginated Payments listener (page 1 live)
  useEffect(() => {
    if (!uid || !email || !role) return;
    if (isManager && assignedIdsList.length === 0) {
      setPaymentsPage1([]);
      setPaymentsExtra([]);
      setPaymentsCursor(null);
      setHasMorePayments(false);
      return;
    }

    const page1Q = query(collection(db, 'payments'), ...buildPaymentConstraints(), limit(PAYMENTS_PAGE_SIZE));
    const unsub = onSnapshot(
      page1Q,
      (snap) => {
        const items = snap.docs.map((d) => d.data() as Payment);
        setPaymentsPage1(items);
        setPaymentsCursor((prev) => prev || snap.docs[snap.docs.length - 1] || null);
        setHasMorePayments(snap.docs.length === PAYMENTS_PAGE_SIZE);
        bumpTotals();
      },
      (error) => handleFirestoreError(error, OperationType.LIST, 'payments'),
    );
    return unsub;
  }, [uid, email, role, isManager, assignedIdsList, buildPaymentConstraints, bumpTotals]);

  const handleLoadMorePayments = useCallback(async () => {
    if (!paymentsCursor || loadingMorePayments) return;
    setLoadingMorePayments(true);
    try {
      const nextQ = query(
        collection(db, 'payments'),
        ...buildPaymentConstraints(),
        startAfter(paymentsCursor),
        limit(PAYMENTS_PAGE_SIZE),
      );
      const snap = await getDocs(nextQ);
      const items = snap.docs.map((d) => d.data() as Payment);
      setPaymentsExtra((prev) => mergeById(prev, items));
      if (snap.docs.length > 0) setPaymentsCursor(snap.docs[snap.docs.length - 1]);
      setHasMorePayments(snap.docs.length === PAYMENTS_PAGE_SIZE);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'payments');
    } finally {
      setLoadingMorePayments(false);
    }
  }, [paymentsCursor, loadingMorePayments, buildPaymentConstraints]);

  const handleLoadMoreNotifs = useCallback(async () => {
    if (!uid || !notifCursor || loadingMoreNotifs) return;
    setLoadingMoreNotifs(true);
    try {
      const nextQ = query(
        collection(db, 'notifications'),
        where('recipientUid', '==', uid),
        orderBy('createdAt', 'desc'),
        startAfter(notifCursor),
        limit(NOTIFS_PAGE_SIZE),
      );
      const snap = await getDocs(nextQ);
      const items = snap.docs.map((d) => d.data() as AppNotification);
      setNotificationsExtra((prev) => mergeById(prev, items));
      if (snap.docs.length > 0) setNotifCursor(snap.docs[snap.docs.length - 1]);
      setHasMoreNotifs(snap.docs.length === NOTIFS_PAGE_SIZE);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'notifications');
    } finally {
      setLoadingMoreNotifs(false);
    }
  }, [uid, notifCursor, loadingMoreNotifs]);

  // Full-portfolio server aggregations (covers ALL records, not just the loaded page)
  useEffect(() => {
    if (!uid || !email || !role) return;
    if (isManager && assignedIdsList.length === 0) {
      setTotals({ ...EMPTY_TOTALS, loaded: true });
      return;
    }

    let cancelled = false;
    const scopeChargeBase = (): QueryConstraint[] => {
      if (isOwnerOrAdmin) return [];
      if (isManager) {
        return assignedIdsList.length === 1
          ? [where('propertyId', '==', assignedIdsList[0])]
          : [where('propertyId', 'in', assignedIdsList)];
      }
      return [where('tenantEmail', '==', email)];
    };
    const scopeLeaseBase = (): QueryConstraint[] => {
      if (isOwnerOrAdmin) return [];
      if (isManager) {
        return assignedIdsList.length === 1
          ? [where('propertyId', '==', assignedIdsList[0])]
          : [where('propertyId', 'in', assignedIdsList)];
      }
      return [where('tenantEmail', '==', email)];
    };
    const scopePayBase = (): QueryConstraint[] => {
      if (isOwnerOrAdmin) return [];
      if (isManager) {
        return assignedIdsList.length === 1
          ? [where('propertyId', '==', assignedIdsList[0])]
          : [where('propertyId', 'in', assignedIdsList)];
      }
      return [where('tenantUid', '==', uid)];
    };

    const runAggregations = async () => {
      try {
        const cBase = scopeChargeBase();
        const lBase = scopeLeaseBase();
        const pBase = scopePayBase();
        const todayStr = todayISO();

        const overdueCountPromise =
          isManager && assignedIdsList.length > 1
            ? Promise.all(
                assignedIdsList.map((pid) =>
                  getCountFromServer(
                    query(
                      collection(db, 'charges'),
                      where('propertyId', '==', pid),
                      where('status', 'in', OVERDUE_QUERY_STATUSES),
                      where('dueDate', '<', todayStr),
                    ),
                  ),
                ),
              ).then((snaps) => snaps.reduce((acc, s) => acc + s.data().count, 0))
            : getCountFromServer(
                query(
                  collection(db, 'charges'),
                  ...cBase,
                  where('status', 'in', OVERDUE_QUERY_STATUSES),
                  where('dueDate', '<', todayStr),
                ),
              ).then((s) => s.data().count);

        const [
          billedAgg,
          paidFullAgg,
          partialPaidAgg,
          pendingPartialAgg,
          creditAgg,
          totalChargesSnap,
          unpaidCountSnap,
          partialCountSnap,
          overdueStoredCountSnap,
          rejectedChargeCountSnap,
          paidCountSnap,
          overdueEffectiveCount,
          pendingPaySnap,
          acceptedPaySnap,
          rejectedPaySnap,
          totalPaySnap,
          unreadNotifSnap,
        ] = await Promise.all([
          getAggregateFromServer(query(collection(db, 'charges'), ...cBase), { total: sum('amount') }),
          getAggregateFromServer(
            query(collection(db, 'charges'), ...cBase, where('status', '==', 'paid')),
            { total: sum('amount') },
          ),
          getAggregateFromServer(
            query(collection(db, 'charges'), ...cBase, where('status', '==', 'partially_paid')),
            { total: sum('amountPaid') },
          ),
          getAggregateFromServer(
            query(collection(db, 'charges'), ...cBase, where('status', '==', 'pending_verification')),
            { total: sum('amountPaid') },
          ),
          getAggregateFromServer(query(collection(db, 'leases'), ...lBase), { total: sum('creditBalance') }),
          getCountFromServer(query(collection(db, 'charges'), ...cBase)),
          getCountFromServer(query(collection(db, 'charges'), ...cBase, where('status', '==', 'unpaid'))),
          getCountFromServer(query(collection(db, 'charges'), ...cBase, where('status', '==', 'partially_paid'))),
          getCountFromServer(query(collection(db, 'charges'), ...cBase, where('status', '==', 'overdue'))),
          getCountFromServer(query(collection(db, 'charges'), ...cBase, where('status', '==', 'rejected'))),
          getCountFromServer(query(collection(db, 'charges'), ...cBase, where('status', '==', 'paid'))),
          overdueCountPromise,
          getCountFromServer(query(collection(db, 'payments'), ...pBase, where('status', '==', 'pending'))),
          getCountFromServer(query(collection(db, 'payments'), ...pBase, where('status', '==', 'accepted'))),
          getCountFromServer(query(collection(db, 'payments'), ...pBase, where('status', '==', 'rejected'))),
          getCountFromServer(query(collection(db, 'payments'), ...pBase)),
          getCountFromServer(
            query(collection(db, 'notifications'), where('recipientUid', '==', uid), where('read', '==', false)),
          ),
        ]);

        if (cancelled) return;

        const totalBilled = roundMoney(Number(billedAgg.data().total || 0));
        const totalCollected = roundMoney(
          Number(paidFullAgg.data().total || 0) +
            Number(partialPaidAgg.data().total || 0) +
            Number(pendingPartialAgg.data().total || 0),
        );
        const totalOutstanding = Math.max(0, roundMoney(totalBilled - totalCollected));
        const totalAdvanceCredit = roundMoney(Number(creditAgg.data().total || 0));

        const unpaidCount = unpaidCountSnap.data().count;
        const partiallyPaidCount = partialCountSnap.data().count;
        const overdueStoredCount = overdueStoredCountSnap.data().count;
        const rejectedCount = rejectedChargeCountSnap.data().count;

        setTotals({
          totalBilled,
          totalCollected,
          totalOutstanding,
          totalAdvanceCredit,
          totalChargesCount: totalChargesSnap.data().count,
          openChargesCount: unpaidCount + partiallyPaidCount + overdueStoredCount + rejectedCount,
          partiallyPaidCount,
          overdueChargesCount: overdueEffectiveCount,
          paidChargesCount: paidCountSnap.data().count,
          pendingPaymentsCount: pendingPaySnap.data().count,
          acceptedPaymentsCount: acceptedPaySnap.data().count,
          rejectedPaymentsCount: rejectedPaySnap.data().count,
          totalPaymentsCount: totalPaySnap.data().count,
          unreadNotificationsCount: unreadNotifSnap.data().count,
          loaded: true,
        });
      } catch (err) {
        console.warn('Could not compute portfolio aggregates (deploy firestore.indexes.json if missing index):', err);
      }
    };

    void runAggregations();
    return () => {
      cancelled = true;
    };
  }, [uid, email, role, isOwnerOrAdmin, isManager, assignedIdsList, totalRefreshKey]);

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
            const creditNote =
              res.totalCreditApplied > 0
                ? ` (${formatCurrency(res.totalCreditApplied, prop.currency)} credit applied)`
                : '';
            const ambigNote =
              res.ambiguousCount > 0
                ? ` ${res.ambiguousCount} ambiguous bill(s) need review in Auto-Split.`
                : '';
            showToast(
              `Auto-applied ${sched.category} split to ${res.createdCount} ${sched.splitBasis}(s) in ${prop.name}.${creditNote}${ambigNote}`,
            );
          } else if (res.ambiguousCount > 0) {
            showToast(
              `Skipped auto-${sched.category} for ${res.ambiguousCount} unit(s) in ${prop.name} — review ambiguous bills in Auto-Split.`,
            );
          }
        })
        .catch((err) => {
          autoAppliedScheduleIds.current.delete(runKey);
          console.error('Auto-apply utility schedule failed:', err);
          if (err instanceof Error && err.name === 'OfflineDataError') {
            showToast(`Skipped auto-${sched.category} for ${prop.name}: offline.`);
          }
        });
    }
  }, [isStaff, profile, utilitySchedules, properties, leases, charges, showToast]);

  // Retry tenant reminder sync whenever the browser comes back online
  useEffect(() => {
    if (isStaff || !uid || !notifPrefs.dailyDueReminder) return;
    const handleOnline = () => bumpReminderSync();
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [isStaff, uid, notifPrefs.dailyDueReminder, bumpReminderSync]);

  // Keep advance native local due-date notifications synced with ALL open tenant bills
  // fetched from the server. Debounced so simultaneous writes (pay + credit + notice)
  // trigger one full server fetch. If offline or fetch fails, existing scheduled alarms
  // are preserved untouched (never cancelled or replaced with partial data).
  useEffect(() => {
    if (!uid || !profileRef.current) return;
    if (isStaff || !notifPrefs.dailyDueReminder) {
      lastSyncedReminderSigRef.current = null;
      void syncScheduledDueReminders([], { enabled: false });
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      const currentProfile = profileRef.current;
      if (!currentProfile || cancelled) return;
      fetchAllOpenChargesFromServer({ user: currentProfile })
        .then(async (allOpenCharges) => {
          if (cancelled) return;
          const nextSig = computeReminderSyncSignature(allOpenCharges);
          if (nextSig === lastSyncedReminderSigRef.current) return;
          await syncScheduledDueReminders(allOpenCharges, { enabled: true });
          if (!cancelled) {
            lastSyncedReminderSigRef.current = nextSig;
          }
        })
        .catch((err) => {
          console.warn('Keeping existing scheduled reminders (full server charge fetch failed):', err);
        });
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isStaff, uid, totalRefreshKey, reminderSyncKey, notifPrefs.dailyDueReminder]);

  // Tenant helper: fire a local/native push alert once per day for bills due within 3 days or overdue
  useEffect(() => {
    const candidateCharges = upcomingChargesPreview.length > 0 ? upcomingChargesPreview : charges;
    if (isStaff || !uid || candidateCharges.length === 0 || !notifPrefs.dailyDueReminder) return;
    const todayKey = `dwelling_due_alert_${uid}_${todayISO()}`;
    try {
      if (localStorage.getItem(todayKey) === '1') return;
    } catch {
      // ignore storage restrictions
    }

    const urgent = candidateCharges.filter((c) => {
      const eff = getEffectiveChargeStatus(c);
      if (!isOpenChargeStatus(eff)) return false;
      const days = getDaysUntilDue(c.dueDate);
      return days !== null && days <= 3;
    });
    if (urgent.length === 0) return;

    const first = urgent[0];
    const body =
      urgent.length === 1
        ? `${first.title} (${formatCurrency(getChargeBalance(first), first.currency)} due) for ${first.unitLabel} is ${getDaysUntilDue(first.dueDate)! < 0 ? 'overdue' : 'due soon'}.`
        : `You have ${urgent.length} bills due soon or overdue. Open Dwelling to review and upload proof.`;

    showLocalNotification('Rent & billing reminder', body, todayKey);
    try {
      localStorage.setItem(todayKey, '1');
    } catch {
      // ignore
    }
  }, [isStaff, uid, upcomingChargesPreview, charges, notifPrefs.dailyDueReminder]);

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
        bumpTotals();
        const creditNote =
          res.totalCreditApplied > 0
            ? ` (${formatCurrency(res.totalCreditApplied, prop.currency)} credit applied)`
            : '';
        showToast(`Applied equal ${sched.category} bill to ${res.createdCount} ${sched.splitBasis}(s).${creditNote}`);
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.WRITE, 'charges');
      }
      showToast('Could not apply scheduled split.');
    }
  };

  const unreadCount = totals.loaded
    ? totals.unreadNotificationsCount
    : notifications.filter((n) => !n.read).length;
  const pendingProofCount = totals.loaded
    ? totals.pendingPaymentsCount
    : pendingPaymentsPreview.length;
  const staffMembers = useMemo(() => allUsers.filter((u) => isStaffRole(u.role)), [allUsers]);

  const matchingChargesCount = useMemo(() => {
    if (!totals.loaded || chargeCategoryFilter !== 'all' || chargePropertyFilter !== 'all') return undefined;
    switch (chargeFilter) {
      case 'all':
        return totals.totalChargesCount;
      case 'open':
        return totals.openChargesCount;
      case 'partially_paid':
        return totals.partiallyPaidCount;
      case 'overdue':
        return totals.overdueChargesCount;
      case 'paid':
        return totals.paidChargesCount;
      default:
        return undefined;
    }
  }, [totals, chargeFilter, chargeCategoryFilter, chargePropertyFilter]);

  const matchingPaymentsCount = useMemo(() => {
    if (!totals.loaded) return undefined;
    switch (paymentFilter) {
      case 'all':
        return totals.totalPaymentsCount;
      case 'pending':
        return totals.pendingPaymentsCount;
      case 'accepted':
        return totals.acceptedPaymentsCount;
      case 'rejected':
        return totals.rejectedPaymentsCount;
      default:
        return undefined;
    }
  }, [totals, paymentFilter]);

  const statementAdvanceCredit = useMemo(() => {
    if (!isStaff) {
      return roundMoney(leases.reduce((s, l) => s + (l.creditBalance || 0), 0));
    }
    if (chargePropertyFilter !== 'all') {
      return roundMoney(
        leases
          .filter((l) => l.propertyId === chargePropertyFilter)
          .reduce((s, l) => s + (l.creditBalance || 0), 0),
      );
    }
    return totals.loaded
      ? totals.totalAdvanceCredit
      : roundMoney(leases.reduce((s, l) => s + (l.creditBalance || 0), 0));
  }, [isStaff, leases, chargePropertyFilter, totals]);

  const handleMarkNotifRead = async (notif: AppNotification) => {
    if (notif.read) return;
    try {
      await updateDoc(doc(db, 'notifications', notif.id), {
        read: true,
        updatedAt: serverTimestamp(),
      });
      bumpTotals();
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
      bumpTotals();
      showToast('All notifications marked read.');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'notifications');
    }
  };

  const statementCreditDeductions = useMemo(() => {
    if (!statementState.open) return [];
    const chargeIds = new Set(statementState.charges.map((c) => c.id));
    const leaseIds = new Set(statementState.charges.map((c) => c.leaseId));
    return creditDeductions.filter((d) => {
      if (chargeIds.has(d.chargeId)) return true;
      if (chargePropertyFilter !== 'all' && d.propertyId !== chargePropertyFilter) return false;
      if (chargeFilter === 'all' && chargeCategoryFilter === 'all') {
        return !isStaff || chargePropertyFilter === 'all' || d.propertyId === chargePropertyFilter;
      }
      return leaseIds.has(d.leaseId);
    });
  }, [statementState.open, statementState.charges, creditDeductions, chargePropertyFilter, chargeFilter, chargeCategoryFilter, isStaff]);

  const handleApplyCreditToCharge = async (charge: Charge) => {
    if (!profile) return;
    try {
      const res = await applyCreditToUnpaidCharge({
        chargeId: charge.id,
        leaseId: charge.leaseId,
        currentUser: profile,
        source: 'manual_apply',
      });
      if (res.applied <= 0) {
        showToast('No available advance credit to apply.');
      } else {
        if (res.updatedStatus === 'paid') {
          void cancelDueRemindersForCharges([charge.id]);
        }
        bumpTotals();
        showToast(
          `Applied ${formatCurrency(res.applied, charge.currency)} credit to ${charge.title}.`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.UPDATE, `charges/${charge.id}`);
      }
      showToast('Could not apply advance credit.');
    }
  };

  const handleApplyCreditToLease = async (lease: Lease) => {
    if (!profile) return;
    try {
      const res = await applyAvailableCreditToLeaseBills({
        propertyId: lease.propertyId,
        leaseId: lease.id,
        currentUser: profile,
        source: 'manual_apply',
      });
      if (res.totalApplied <= 0) {
        showToast(`No unpaid bills found for ${lease.unitLabel}.`);
      } else {
        bumpTotals();
        showToast(
          `Applied ${formatCurrency(res.totalApplied, lease.currency)} credit across ${res.billsUpdated} ${res.billsUpdated === 1 ? 'bill' : 'bills'}.`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.UPDATE, `leases/${lease.id}`);
      }
      showToast('Could not apply advance credit.');
    }
  };

  const handleMarkPaidManually = (charge: Charge) => {
    setManualPayCharge(charge);
  };

  const handleSignOut = async () => {
    await cancelAllScheduledNotifications();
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
          {((updateInfo?.hasUpdate && !bannerDismissed) ||
            (androidUpdater.available &&
              Boolean(androidUpdater.cachedApk) &&
              (!bannerDismissed || androidUpdater.busy))) && (
            <UpdateBanner
              update={updateInfo}
              androidUpdater={androidUpdater}
              onDismiss={() => {
                if (updateInfo?.latestVersion) {
                  dismissVersionBanner(updateInfo.latestVersion);
                }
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
              upcomingChargesPreview={upcomingChargesPreview}
              pendingPaymentsPreview={pendingPaymentsPreview}
              totals={totals}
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
              onApplyLeaseCredit={(lease) => void handleApplyCreditToLease(lease)}
            />
          )}

          {activeTab === 'charges' && (
            <ChargesView
              currentUser={profile}
              charges={charges}
              properties={properties}
              leases={leases}
              filter={chargeFilter}
              categoryFilter={chargeCategoryFilter}
              propertyFilter={chargePropertyFilter}
              onFilterChange={handleChargeFilterChange}
              onCategoryFilterChange={handleChargeCategoryFilterChange}
              onPropertyFilterChange={handleChargePropertyFilterChange}
              hasMore={hasMoreCharges}
              loadingMore={loadingMoreCharges}
              onLoadMore={() => void handleLoadMoreCharges()}
              totalMatchingCount={matchingChargesCount}
              totals={totals}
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
              onApplyCredit={(charge) => void handleApplyCreditToCharge(charge)}
              onEditRemarks={(charge) => setRemarksCharge(charge)}
              onSplitCharge={(charge) => setSplittingCharge(charge)}
              onDeleteCharges={(targets) => setChargesToDelete(targets)}
            />
          )}

          {activeTab === 'payments' && (
            <PaymentsView
              currentUser={profile}
              payments={payments}
              filter={paymentFilter}
              onFilterChange={handlePaymentFilterChange}
              counts={
                totals.loaded
                  ? {
                      pending: totals.pendingPaymentsCount,
                      accepted: totals.acceptedPaymentsCount,
                      rejected: totals.rejectedPaymentsCount,
                      all: totals.totalPaymentsCount,
                    }
                  : undefined
              }
              hasMore={hasMorePayments}
              loadingMore={loadingMorePayments}
              onLoadMore={() => void handleLoadMorePayments()}
              totalMatchingCount={matchingPaymentsCount}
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
              hasMore={hasMoreNotifs}
              loadingMore={loadingMoreNotifs}
              onLoadMore={() => void handleLoadMoreNotifs()}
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
              androidUpdater={androidUpdater}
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
              androidUpdater={androidUpdater}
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
          onDeleted={(prop) => {
            bumpTotals();
            showToast(`${prop.name} deleted.`);
          }}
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
        onSaved={(lease) => {
          bumpTotals();
          showToast(`${lease.unitLabel} tenant saved.`);
        }}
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
        onCreated={(created, skippedDuplicates = 0, totalCreditApplied = 0) => {
          bumpTotals();
          if (created.length === 0 && skippedDuplicates > 0) {
            showToast(`Skipped ${skippedDuplicates} duplicate bill(s) already issued for this month.`);
            return;
          }
          const skipNote = skippedDuplicates > 0 ? ` (${skippedDuplicates} duplicate(s) skipped)` : '';
          const creditNote =
            totalCreditApplied > 0
              ? ` · ${formatCurrency(totalCreditApplied, created[0]?.currency || 'PHP')} credit applied`
              : '';
          showToast(
            created.length === 1
              ? `Bill added.${creditNote}${skipNote}`
              : `Created ${created.length} bills.${creditNote}${skipNote}`,
          );
        }}
      />

      <AutoElectricModal
        open={autoElectricModalOpen}
        onClose={() => setAutoElectricModalOpen(false)}
        currentUser={profile}
        properties={properties}
        leases={leases}
        charges={charges}
        schedules={utilitySchedules}
        onSaved={(msg) => {
          bumpTotals();
          showToast(msg);
        }}
      />

      <ChargeRemarksModal
        open={!!remarksCharge}
        onClose={() => setRemarksCharge(null)}
        currentUser={profile}
        charge={remarksCharge}
        onSaved={(_updated, notified) => {
          bumpTotals();
          showToast(notified ? 'Remarks saved & billing notice sent.' : 'Remarks saved.');
        }}
      />

      <SplitBillModal
        open={!!splittingCharge}
        onClose={() => setSplittingCharge(null)}
        currentUser={profile}
        charge={splittingCharge}
        leases={leases}
        onSplitComplete={(count, originalTitle, totalCreditApplied = 0) => {
          bumpTotals();
          const creditNote =
            totalCreditApplied > 0
              ? ` (${formatCurrency(totalCreditApplied, splittingCharge?.currency || 'PHP')} credit applied)`
              : '';
          showToast(`Split "${originalTitle}" into ${count} bills.${creditNote}`);
        }}
      />

      <DeleteChargeModal
        open={chargesToDelete.length > 0}
        onClose={() => setChargesToDelete([])}
        chargesToDelete={chargesToDelete}
        payments={payments}
        canDeleteProtected={isOwnerOrAdmin}
        onDeleted={(ids) => {
          void cancelDueRemindersForCharges(ids);
          setChargesExtra((prev) => prev.filter((c) => !ids.includes(c.id)));
          bumpTotals();
          showToast(ids.length === 1 ? 'Bill erased.' : `Erased ${ids.length} bills.`);
        }}
      />

      <StatementModal
        open={statementState.open}
        onClose={() => setStatementState((prev) => ({ ...prev, open: false }))}
        title={statementState.title}
        charges={statementState.charges}
        properties={properties}
        advanceCredit={statementAdvanceCredit}
        creditDeductions={statementCreditDeductions}
      />

      <ManualPaymentModal
        open={!!manualPayCharge}
        onClose={() => setManualPayCharge(null)}
        currentUser={profile}
        charge={manualPayCharge}
        onRecorded={(payment, updatedCharge, autoCreditApplied = 0) => {
          if (updatedCharge.status === 'paid' || getChargeBalance(updatedCharge) <= 0) {
            void cancelDueRemindersForCharges([updatedCharge.id]);
          }
          bumpTotals();
          const credit = payment.creditAmount || 0;
          const rcpNote = payment.receiptNumber ? ` (${payment.receiptNumber})` : '';
          const appliedNote =
            autoCreditApplied > 0
              ? ` · ${formatCurrency(autoCreditApplied, payment.currency)} applied to unpaid bills`
              : '';
          if (credit > 0) {
            showToast(
              `${updatedCharge.unitLabel} bill paid${rcpNote} (+${formatCurrency(credit, payment.currency)} advance credit${appliedNote}).`,
            );
          } else if (updatedCharge.status === 'paid') {
            showToast(`${updatedCharge.unitLabel} bill declared paid${rcpNote}.`);
          } else {
            showToast(
              `Partial payment recorded${rcpNote}. Balance: ${formatCurrency(getChargeBalance(updatedCharge), updatedCharge.currency)}.`,
            );
          }
        }}
      />

      <ProofUploadModal
        open={!!proofUploadCharge}
        onClose={() => setProofUploadCharge(null)}
        currentUser={profile}
        charge={proofUploadCharge}
        property={proofProperty}
        onSubmitted={() => {
          bumpTotals();
          showToast('Proof submitted for verification.');
        }}
      />

      <ProofReviewModal
        open={!!reviewPayment}
        onClose={() => setReviewPayment(null)}
        currentUser={profile}
        payment={reviewPayment}
        onUpdated={(p, autoCreditApplied = 0) => {
          bumpTotals();
          if (p.status === 'accepted') {
            const credit = p.creditAmount || 0;
            const rcpNote = p.receiptNumber ? ` (${p.receiptNumber})` : '';
            const appliedNote =
              autoCreditApplied > 0
                ? ` · ${formatCurrency(autoCreditApplied, p.currency)} applied to unpaid bills`
                : '';
            showToast(
              credit > 0
                ? `Payment accepted${rcpNote} (+${formatCurrency(credit, p.currency)} advance credit${appliedNote}).`
                : `Payment accepted${rcpNote}.`,
            );
          } else {
            showToast('Payment proof rejected.');
          }
        }}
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
