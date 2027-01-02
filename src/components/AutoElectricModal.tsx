import React, { useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { doc, runTransaction, serverTimestamp, setDoc } from 'firebase/firestore';
import { CalendarClock, Zap } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  SCHEMA_LIMITS,
  type Charge,
  type Lease,
  type Property,
  type UserProfile,
  type UtilitySchedule,
} from '../types';
import {
  buildCreditDeductionIdForNewCharge,
  buildUtilityChargeId,
  clampStr,
  formatCurrency,
  generateSafeId,
  getDaysUntilDue,
  getNextDueDateForDay,
  roundMoney,
  todayISO,
} from '../utils/format';
import { computeCreditApplication } from '../utils/credit';
import {
  assertOnline,
  computeEqualSplitShares,
  findDuplicateMonthlyChargeLeaseIds,
  getEqualUtilitySplitTargets,
} from '../utils/paginationCore';
import {
  fetchAllActiveLeasesFromServer,
  fetchAllScopedPropertiesFromServer,
  fetchChargesForMonthFromServer,
} from '../utils/firestoreServerFetch';
import { BottomSheet } from './BottomSheet';

interface AutoElectricModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  properties: Property[];
  leases: Lease[];
  charges: Charge[];
  schedules: UtilitySchedule[];
  onSaved: (message: string) => void;
}

export function getMonthKey(date = new Date()): string {
  return format(date, 'yyyy-MM');
}

export function getMonthlyTargets(
  leases: Lease[],
  propertyId: string,
  basis: 'tenant' | 'unit',
): Lease[] {
  return getEqualUtilitySplitTargets(leases, propertyId, basis);
}

export async function runEqualUtilitySplit(params: {
  property: Property;
  leases: Lease[];
  existingCharges: Charge[];
  totalAmount: number;
  category: 'electricity' | 'water';
  splitBasis: 'tenant' | 'unit';
  dueDayOfMonth: number;
  notes: string;
  currentUser: UserProfile;
  scheduleId?: string;
}): Promise<{ createdCount: number; skippedDuplicates: number; totalCreditApplied: number }> {
  const {
    property,
    totalAmount,
    category,
    splitBasis,
    dueDayOfMonth,
    notes,
    currentUser,
    scheduleId,
  } = params;

  const monthKey = getMonthKey();
  const monthLabel = format(new Date(), 'MMMM yyyy');
  const title = `${monthLabel} ${category === 'electricity' ? 'Electricity Bill' : 'Water Bill'}`;
  const dueDate = getNextDueDateForDay(dueDayOfMonth, 0);
  const days = getDaysUntilDue(dueDate);
  const status: 'unpaid' | 'overdue' = days !== null && days < 0 ? 'overdue' : 'unpaid';

  // Always read complete active leases and existing monthly charges from the server
  // so partial caches or offline state can never skew split shares or create duplicates.
  const [serverLeases, serverMonthCharges] = await Promise.all([
    fetchAllActiveLeasesFromServer({ user: currentUser, propertyId: property.id }),
    fetchChargesForMonthFromServer({
      user: currentUser,
      propertyId: property.id,
      category,
      monthKey,
    }),
  ]);

  const targets = getEqualUtilitySplitTargets(serverLeases, property.id, splitBasis);
  if (targets.length === 0) return { createdCount: 0, skippedDuplicates: 0, totalCreditApplied: 0 };

  const duplicateLeaseIds = findDuplicateMonthlyChargeLeaseIds(
    serverMonthCharges,
    category,
    monthKey,
    title,
  );
  const shareAmounts = computeEqualSplitShares(totalAmount, targets.length);

  // Check fixed IDs (lease + category + month) and apply lease advance credit inside a transaction
  const appliedDate = todayISO();
  let createdCount = 0;
  let skippedDuplicates = 0;
  let totalCreditApplied = 0;
  const CHUNK_SIZE = 100;

  for (let start = 0; start < targets.length; start += CHUNK_SIZE) {
    const chunk = targets.slice(start, start + CHUNK_SIZE);
    const isLastChunk = start + CHUNK_SIZE >= targets.length;

    const chunkResult = await runTransaction(db, async (tx) => {
      const candidateRefs = chunk.map((lease, offset) => {
        const idx = start + offset;
        const chargeId = buildUtilityChargeId(lease.id, category, monthKey);
        return {
          lease,
          idx,
          chargeId,
          ref: doc(db, 'charges', chargeId),
        };
      });

      const uniqueLeaseIds = Array.from(new Set(chunk.map((l) => l.id)));
      const leaseRefs = uniqueLeaseIds.map((lid) => doc(db, 'leases', lid));
      const schedRef = isLastChunk && scheduleId ? doc(db, 'utilitySchedules', scheduleId) : null;

      // All reads MUST happen before any writes in a Firestore transaction
      const [chargeSnaps, leaseSnaps, schedSnap] = await Promise.all([
        Promise.all(candidateRefs.map((item) => tx.get(item.ref))),
        Promise.all(leaseRefs.map((ref) => tx.get(ref))),
        schedRef ? tx.get(schedRef) : Promise.resolve(null),
      ]);

      const remainingCredit = new Map<string, number>();
      const initialCredit = new Map<string, number>();
      for (let i = 0; i < uniqueLeaseIds.length; i += 1) {
        const liveCredit = leaseSnaps[i].exists()
          ? Math.max(0, roundMoney(Number((leaseSnaps[i].data() as Lease).creditBalance || 0)))
          : 0;
        remainingCredit.set(uniqueLeaseIds[i], liveCredit);
        initialCredit.set(uniqueLeaseIds[i], liveCredit);
      }

      let chunkCreated = 0;
      let chunkSkipped = 0;
      let chunkCreditApplied = 0;

      for (let i = 0; i < candidateRefs.length; i += 1) {
        const { lease, idx, chargeId, ref } = candidateRefs[i];
        if (chargeSnaps[i].exists() || duplicateLeaseIds.has(lease.id)) {
          chunkSkipped += 1;
          continue;
        }
        const shareAmt = roundMoney(shareAmounts[idx]);
        const avail = remainingCredit.get(lease.id) || 0;
        const calc = computeCreditApplication(avail, shareAmt, 0, status);
        if (calc.applied > 0) {
          remainingCredit.set(lease.id, calc.nextCredit);
          chunkCreditApplied = roundMoney(chunkCreditApplied + calc.applied);
        }

        const autoNote = clampStr(
          `Auto equal split (${targets.length} ${splitBasis === 'unit' ? 'units' : 'tenants'}) of ${formatCurrency(totalAmount, property.currency)}${notes.trim() ? ` · ${notes.trim()}` : ''}`,
          SCHEMA_LIMITS.notesMax,
        );
        const curr = lease.currency || property.currency;

        tx.set(ref, {
          id: chargeId,
          propertyId: property.id,
          propertyName: property.name,
          leaseId: lease.id,
          unitLabel: lease.unitLabel,
          tenantUid: lease.tenantUid,
          tenantName: lease.tenantName,
          tenantEmail: lease.tenantEmail,
          title: clampStr(title, SCHEMA_LIMITS.titleMax),
          category,
          amount: shareAmt,
          amountPaid: calc.nextAmountPaid,
          balance: calc.nextBalance,
          creditApplied: calc.applied,
          currency: curr,
          dueDate,
          notes: autoNote,
          status: calc.nextStatus,
          latestPaymentId: '',
          createdByUid: currentUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (calc.applied > 0) {
          const dedId = buildCreditDeductionIdForNewCharge(chargeId);
          tx.set(doc(db, 'creditDeductions', dedId), {
            id: dedId,
            propertyId: property.id,
            leaseId: lease.id,
            chargeId,
            chargeTitle: clampStr(title, SCHEMA_LIMITS.titleMax),
            unitLabel: lease.unitLabel,
            tenantUid: lease.tenantUid || '',
            tenantName: lease.tenantName,
            tenantEmail: lease.tenantEmail,
            amount: calc.applied,
            currency: curr,
            source: 'auto_utility_bill',
            appliedDate,
            appliedByUid: currentUser.uid,
            appliedByName: currentUser.fullName,
            createdAt: serverTimestamp(),
          });
        }

        if (lease.tenantUid) {
          const notifId = generateSafeId('ntf');
          const creditNote =
            calc.applied > 0
              ? ` Advance credit applied: -${formatCurrency(calc.applied, curr)}. Balance due: ${formatCurrency(calc.nextBalance, curr)}.`
              : '';
          tx.set(doc(db, 'notifications', notifId), {
            id: notifId,
            recipientUid: lease.tenantUid,
            senderUid: currentUser.uid,
            senderName: currentUser.fullName,
            type: 'billing_notice',
            title: clampStr(`New bill: ${title}`, SCHEMA_LIMITS.notifTitleMax),
            body: clampStr(
              `Your equal share for ${lease.unitLabel} is ${formatCurrency(shareAmt, curr)}, due ${dueDate}.${creditNote}`,
              SCHEMA_LIMITS.notifBodyMax,
            ),
            relatedId: chargeId,
            read: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        chunkCreated += 1;
      }

      for (let i = 0; i < uniqueLeaseIds.length; i += 1) {
        const lid = uniqueLeaseIds[i];
        const nextCred = remainingCredit.get(lid) || 0;
        const prevCred = initialCredit.get(lid) || 0;
        if (leaseSnaps[i].exists() && nextCred < prevCred) {
          tx.update(leaseRefs[i], {
            creditBalance: nextCred,
            updatedAt: serverTimestamp(),
          });
        }
      }

      if (schedRef && schedSnap?.exists()) {
        tx.update(schedRef, {
          lastAppliedMonth: monthKey,
          updatedByUid: currentUser.uid,
          updatedAt: serverTimestamp(),
        });
      }

      return { chunkCreated, chunkSkipped, chunkCreditApplied };
    });

    createdCount += chunkResult.chunkCreated;
    skippedDuplicates += chunkResult.chunkSkipped;
    totalCreditApplied = roundMoney(totalCreditApplied + chunkResult.chunkCreditApplied);
  }

  return { createdCount, skippedDuplicates, totalCreditApplied };
}

export const AutoElectricModal: React.FC<AutoElectricModalProps> = ({
  open,
  onClose,
  currentUser,
  properties,
  leases,
  charges,
  schedules,
  onSaved,
}) => {
  const [propertyId, setPropertyId] = useState('');
  const [category, setCategory] = useState<'electricity' | 'water'>('electricity');
  const [splitBasis, setSplitBasis] = useState<'tenant' | 'unit'>('tenant');
  const [defaultTotal, setDefaultTotal] = useState('');
  const [dueDay, setDueDay] = useState('15');
  const [enabled, setEnabled] = useState(true);
  const [autoApplyOnOpen, setAutoApplyOnOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverProperties, setServerProperties] = useState<Property[]>([]);
  const [serverLeases, setServerLeases] = useState<Lease[]>([]);
  const [loadingServerData, setLoadingServerData] = useState(false);
  const [serverLoadError, setServerLoadError] = useState<string | null>(null);

  const effectiveProperties = serverProperties.length > 0 ? serverProperties : properties;
  const currentSchedule = useMemo(
    () => schedules.find((s) => s.propertyId === propertyId && s.category === category) || null,
    [schedules, propertyId, category],
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    setServerLoadError(null);
    setLoadingServerData(true);
    fetchAllScopedPropertiesFromServer(currentUser)
      .then((props) => {
        if (cancelled) return;
        setServerProperties(props);
        setPropertyId((prev) =>
          prev && props.some((p) => p.id === prev) ? prev : props[0]?.id || '',
        );
      })
      .catch((err) => {
        if (cancelled) return;
        setServerProperties([]);
        setServerLoadError(
          err instanceof Error
            ? err.message
            : 'Could not load all properties from the server.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingServerData(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, currentUser]);

  useEffect(() => {
    if (!open || !propertyId) {
      setServerLeases([]);
      return;
    }
    let cancelled = false;
    setServerLoadError(null);
    setLoadingServerData(true);
    fetchAllActiveLeasesFromServer({ user: currentUser, propertyId })
      .then((list) => {
        if (cancelled) return;
        setServerLeases(list);
      })
      .catch((err) => {
        if (cancelled) return;
        setServerLeases([]);
        setServerLoadError(
          err instanceof Error
            ? err.message
            : 'Could not load all active leases from the server.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingServerData(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, propertyId, currentUser]);

  useEffect(() => {
    if (!open || !propertyId) return;
    if (currentSchedule) {
      setSplitBasis(currentSchedule.splitBasis);
      setDefaultTotal(currentSchedule.defaultTotalAmount > 0 ? String(currentSchedule.defaultTotalAmount) : '');
      setDueDay(String(currentSchedule.dueDayOfMonth));
      setEnabled(currentSchedule.enabled);
      setAutoApplyOnOpen(currentSchedule.autoApplyOnOpen);
      setNotes(currentSchedule.notes || '');
    } else {
      setSplitBasis('tenant');
      setDefaultTotal('');
      setDueDay('15');
      setEnabled(true);
      setAutoApplyOnOpen(false);
      setNotes('');
    }
  }, [open, propertyId, category, currentSchedule?.id]);

  const selectedProperty = effectiveProperties.find((p) => p.id === propertyId) || null;
  const targets = useMemo(
    () => (selectedProperty ? getMonthlyTargets(serverLeases, selectedProperty.id, splitBasis) : []),
    [serverLeases, selectedProperty, splitBasis],
  );

  const totalNum = Number(defaultTotal);
  const perShare =
    targets.length > 0 && Number.isFinite(totalNum) && totalNum > 0
      ? roundMoney(totalNum / targets.length)
      : 0;

  const saveSchedule = async (alsoRunNow: boolean) => {
    setError(null);
    if (!selectedProperty) {
      setError('Add a property first.');
      return;
    }
    const amt = Number(defaultTotal);
    if (Number.isNaN(amt) || amt <= 0) {
      setError('Enter a total monthly bill amount greater than zero.');
      return;
    }
    const due = Math.min(31, Math.max(1, Number(dueDay) || 15));

    setSaving(true);
    try {
      if (alsoRunNow) {
        assertOnline();
      }
      const scheduleId = currentSchedule?.id || `usch_${selectedProperty.id}_${category}`;
      const cleanNotes = clampStr(notes, SCHEMA_LIMITS.notesMax);
      const lastApplied = currentSchedule?.lastAppliedMonth || '';

      await setDoc(doc(db, 'utilitySchedules', scheduleId), {
        id: scheduleId,
        propertyId: selectedProperty.id,
        propertyName: selectedProperty.name,
        category,
        splitBasis,
        defaultTotalAmount: roundMoney(amt),
        dueDayOfMonth: due,
        enabled,
        autoApplyOnOpen,
        lastAppliedMonth: lastApplied,
        notes: cleanNotes,
        updatedByUid: currentUser.uid,
        createdAt: currentSchedule?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (alsoRunNow) {
        const res = await runEqualUtilitySplit({
          property: selectedProperty,
          leases,
          existingCharges: charges,
          totalAmount: roundMoney(amt),
          category,
          splitBasis,
          dueDayOfMonth: due,
          notes: cleanNotes,
          currentUser,
          scheduleId,
        });
        if (res.createdCount === 0) {
          onSaved(
            res.skippedDuplicates > 0
              ? 'Schedule saved. All tenants were already billed for this month.'
              : 'Schedule saved. No active tenants found in this building.',
          );
        } else {
          onSaved(
            `Schedule saved & applied equal ${category} bill to ${res.createdCount} ${splitBasis === 'unit' ? 'unit(s)' : 'tenant(s)'}.`,
          );
        }
      } else {
        onSaved(`Auto ${category} schedule saved for ${selectedProperty.name}.`);
      }
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.WRITE, 'utilitySchedules');
      }
      setError(err instanceof Error ? err.message : 'Could not save auto-electricity schedule.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={() => !saving && onClose()}
      title="Auto-Split Electricity & Water"
      subtitle="Automatically divide a monthly utility bill equally across every active tenant or unit."
      maxWidthClass="sm:max-w-lg"
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}
        {serverLoadError && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900">
            {serverLoadError} Splitting is blocked until the complete list loads from the server.
          </div>
        )}
        {loadingServerData && !serverLoadError && (
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2 text-xs text-slate-600">
            Verifying full property and active lease list from the server...
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Property</label>
            <select
              value={propertyId}
              onChange={(e) => setPropertyId(e.target.value)}
              disabled={loadingServerData}
              className="w-full h-10 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            >
              {effectiveProperties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Utility</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as 'electricity' | 'water')}
              className="w-full h-10 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            >
              <option value="electricity">Electricity</option>
              <option value="water">Water</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Divide equally by</label>
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
            <button
              type="button"
              onClick={() => setSplitBasis('tenant')}
              className={`min-h-[38px] rounded-lg text-xs sm:text-sm font-medium cursor-pointer ${
                splitBasis === 'tenant' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Each Tenant ({selectedProperty && !loadingServerData && !serverLoadError ? getMonthlyTargets(serverLeases, selectedProperty.id, 'tenant').length : '—'})
            </button>
            <button
              type="button"
              onClick={() => setSplitBasis('unit')}
              className={`min-h-[38px] rounded-lg text-xs sm:text-sm font-medium cursor-pointer ${
                splitBasis === 'unit' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Each Unit ({selectedProperty && !loadingServerData && !serverLoadError ? getMonthlyTargets(serverLeases, selectedProperty.id, 'unit').length : '—'})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Total monthly bill ({selectedProperty?.currency || 'PHP'})
            </label>
            <input
              type="number"
              min="0.01"
              step="0.01"
              value={defaultTotal}
              onChange={(e) => setDefaultTotal(e.target.value)}
              placeholder="e.g. 12000"
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Monthly due day (1–31)</label>
            <input
              type="number"
              min="1"
              max="31"
              value={dueDay}
              onChange={(e) => setDueDay(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
        </div>

        {perShare > 0 && (
          <div className="rounded-xl bg-[#F0FDF4] border border-emerald-200 p-3.5 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-[#14532D]">
                Estimated equal share ({targets.length} {splitBasis === 'unit' ? 'units' : 'tenants'})
              </p>
              <p className="mt-0.5 font-mono text-xl font-semibold text-[#14532D] tabular-nums">
                {formatCurrency(perShare, selectedProperty?.currency || 'PHP')} each
              </p>
            </div>
            <Zap className="w-6 h-6 text-[#14532D] shrink-0" />
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Default remarks (optional)</label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={SCHEMA_LIMITS.notesMax}
            placeholder="e.g. Main Meralco meter divided equally"
            className="w-full h-10 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>

        <div className="space-y-2.5 rounded-xl border border-slate-200/80 p-3.5 text-xs">
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded accent-[#14532D]"
            />
            <span className="text-slate-700">
              <strong className="text-slate-900">Enable monthly schedule</strong> — remember this equal-split setup for future months (shared with all management accounts).
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={autoApplyOnOpen}
              onChange={(e) => setAutoApplyOnOpen(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded accent-[#14532D]"
            />
            <span className="text-slate-700">
              <strong className="text-slate-900">Auto-apply on open</strong> — automatically post the equal-split charge once per month when management opens Dwelling (duplicate-safe).
            </span>
          </label>
        </div>

        {currentSchedule?.lastAppliedMonth && (
          <p className="text-xs text-slate-500 flex items-center gap-1.5">
            <CalendarClock className="w-3.5 h-3.5" />
            Last applied for billing month: <span className="font-mono font-medium">{currentSchedule.lastAppliedMonth}</span>
          </p>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void saveSchedule(false)}
            className="min-h-[44px] px-4 rounded-xl border border-emerald-200 bg-[#F0FDF4] text-[#14532D] text-sm font-medium hover:bg-emerald-100/70 disabled:opacity-60 cursor-pointer"
          >
            Save Schedule
          </button>
          <button
            type="button"
            disabled={saving || loadingServerData || Boolean(serverLoadError) || !selectedProperty}
            onClick={() => void saveSchedule(true)}
            className="min-h-[44px] px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
          >
            {saving ? 'Applying...' : 'Save & Split Now'}
          </button>
        </div>
      </div>
    </BottomSheet>
  );
};
