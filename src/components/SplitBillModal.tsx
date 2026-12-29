import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  where,
} from 'firebase/firestore';
import { AlertTriangle, Plus, Split, Trash2, Users } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  SCHEMA_LIMITS,
  type Charge,
  type ChargeCategory,
  type Lease,
  type Payment,
  type UserProfile,
} from '../types';
import {
  CHARGE_CATEGORIES,
  buildCreditDeductionIdForNewCharge,
  buildSplitShareChargeId,
  clampStr,
  formatCurrency,
  formatShortDate,
  generateSafeId,
  getChargeAmountPaid,
  getChargeCreditApplied,
  getDaysUntilDue,
  isOpenChargeStatus,
  parseSplitPlan,
  todayISO,
  type EqualSplitPlan,
} from '../utils/format';
import { applyAvailableCreditToLeaseBills, computeCreditApplication } from '../utils/credit';
import { BottomSheet } from './BottomSheet';

interface SplitBillModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  charge: Charge | null;
  leases: Lease[];
  payments?: Payment[];
  onSplitComplete: (createdCount: number, originalTitle: string, totalCreditApplied?: number) => void;
}

interface SplitItemDraft {
  key: string;
  title: string;
  category: ChargeCategory;
  amount: string;
  dueDate: string;
  notes: string;
}

interface CreditRetryState {
  remainingChargeIds: string[];
  createdCount: number;
  appliedSoFar: number;
  originalTitle: string;
  currency: string;
}

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function isSplittableStatus(status: Charge['status']): boolean {
  return status === 'unpaid' || status === 'overdue' || status === 'rejected';
}

export const SplitBillModal: React.FC<SplitBillModalProps> = ({
  open,
  onClose,
  currentUser,
  charge,
  leases,
  payments = [],
  onSplitComplete,
}) => {
  const [mode, setMode] = useState<'items' | 'tenants'>('items');
  const [items, setItems] = useState<SplitItemDraft[]>([]);
  const [requireExactSum, setRequireExactSum] = useState(true);
  const [selectedLeaseIds, setSelectedLeaseIds] = useState<string[]>([]);
  const [notifyTenants, setNotifyTenants] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [persistedPlan, setPersistedPlan] = useState<EqualSplitPlan | null>(null);
  const [creditRetry, setCreditRetry] = useState<CreditRetryState | null>(null);

  const activeLeases = useMemo(
    () => leases.filter((l) => l.status !== 'ended'),
    [leases],
  );

  const initialLockedPlan = useMemo(
    () => parseSplitPlan(charge?.splitPlanJson),
    [charge?.splitPlanJson],
  );

  const activeLockedPlan = persistedPlan || initialLockedPlan;

  useEffect(() => {
    if (!open || !charge) return;
    const plan = parseSplitPlan(charge.splitPlanJson);
    setPersistedPlan(plan);
    setCreditRetry(null);
    setError(null);
    setRequireExactSum(true);

    if (plan) {
      setMode('tenants');
      setSelectedLeaseIds(plan.leaseIds);
      setNotifyTenants(plan.notifyTenants);
    } else {
      setMode('items');
      setNotifyTenants(true);
      setSelectedLeaseIds([charge.leaseId]);
    }

    const baseTitle = charge.title.replace(/\s*(bill|charge|total|rent)$/i, '').trim() || charge.title;
    const isRent = charge.category === 'rent';
    setItems([
      {
        key: 'a',
        title: isRent ? `${baseTitle} Rent` : charge.title,
        category: charge.category,
        amount: String(charge.amount),
        dueDate: charge.dueDate,
        notes: charge.notes || '',
      },
      {
        key: 'b',
        title: isRent ? `${baseTitle} Electricity` : `${baseTitle} Rent`,
        category: isRent ? 'electricity' : 'rent',
        amount: '',
        dueDate: charge.dueDate,
        notes: '',
      },
    ]);
  }, [open, charge]);

  const itemTotal = useMemo(
    () =>
      roundMoney(
        items.reduce((sum, item) => {
          const val = Number(item.amount);
          return sum + (Number.isFinite(val) && val > 0 ? val : 0);
        }, 0),
      ),
    [items],
  );

  const remaining = charge ? roundMoney(charge.amount - itemTotal) : 0;

  // Leases sorted with same property first
  const candidateLeases = useMemo(() => {
    if (!charge) return activeLeases;
    return [...activeLeases].sort((a, b) => {
      const aSame = a.propertyId === charge.propertyId ? 0 : 1;
      const bSame = b.propertyId === charge.propertyId ? 0 : 1;
      if (aSame !== bSame) return aSame - bSame;
      return a.unitLabel.localeCompare(b.unitLabel);
    });
  }, [activeLeases, charge]);

  const equalShares = useMemo(() => {
    if (!charge) return [];
    if (activeLockedPlan) {
      return activeLockedPlan.leaseIds.map((lid, idx) => ({
        leaseId: lid,
        amount: activeLockedPlan.amounts[idx],
      }));
    }
    if (selectedLeaseIds.length === 0) return [];
    const count = selectedLeaseIds.length;
    const base = Math.floor((charge.amount * 100) / count) / 100;
    const totalBaseCents = Math.round(base * 100) * count;
    const remainderCents = Math.round(charge.amount * 100) - totalBaseCents;
    return selectedLeaseIds.map((lid, idx) => ({
      leaseId: lid,
      amount: roundMoney(base + (idx < remainderCents ? 0.01 : 0)),
    }));
  }, [charge, selectedLeaseIds, activeLockedPlan]);

  if (!charge) return null;

  const hasLocalPaymentOrProof = payments.some(
    (p) => p.chargeId === charge.id && (p.status === 'pending' || p.status === 'accepted'),
  );

  const canModifyOriginal =
    isSplittableStatus(charge.status) &&
    getChargeAmountPaid(charge) <= 0 &&
    getChargeCreditApplied(charge) <= 0 &&
    !hasLocalPaymentOrProof;

  const assertNoPaymentsInFirestore = async (origCharge: Charge) => {
    const paySnap = await getDocs(
      query(
        collection(db, 'payments'),
        where('propertyId', '==', origCharge.propertyId),
        where('chargeId', '==', origCharge.id),
      ),
    );
    const hasBlockingPayment = paySnap.docs.some((d) => {
      const p = d.data() as Payment;
      return p.status === 'pending' || p.status === 'accepted';
    });
    if (hasBlockingPayment) {
      throw new Error(
        'This bill cannot be split because it has a pending or accepted payment. Review or reject pending proofs first.',
      );
    }
  };

  const assertOriginalSplittable = (liveOrig: Charge) => {
    if (
      !isSplittableStatus(liveOrig.status) ||
      !isOpenChargeStatus(liveOrig.status) ||
      getChargeAmountPaid(liveOrig) > 0 ||
      getChargeCreditApplied(liveOrig) > 0
    ) {
      throw new Error(
        'This bill can no longer be split because a payment or advance credit was recorded, or it is under review.',
      );
    }
  };

  const addItemRow = (presetCategory?: ChargeCategory) => {
    const cat: ChargeCategory = presetCategory || 'other';
    const label = CHARGE_CATEGORIES.find((c) => c.value === cat)?.label || 'Other Charge';
    const autoFill = remaining > 0 ? String(remaining) : '';
    setItems((prev) => [
      ...prev,
      {
        key: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: label,
        category: cat,
        amount: autoFill,
        dueDate: charge.dueDate,
        notes: '',
      },
    ]);
  };

  const updateItem = (key: string, patch: Partial<SplitItemDraft>) => {
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...patch } : it)));
  };

  const removeItem = (key: string) => {
    setItems((prev) => (prev.length > 2 ? prev.filter((it) => it.key !== key) : prev));
  };

  const autoBalanceFirstRow = () => {
    if (items.length < 2) return;
    const othersSum = roundMoney(
      items.slice(1).reduce((s, it) => s + (Number(it.amount) > 0 ? Number(it.amount) : 0), 0),
    );
    const firstAmt = roundMoney(Math.max(0, charge.amount - othersSum));
    updateItem(items[0].key, { amount: firstAmt > 0 ? String(firstAmt) : '' });
  };

  const toggleLeaseSelection = (leaseId: string) => {
    if (activeLockedPlan) return;
    setSelectedLeaseIds((prev) =>
      prev.includes(leaseId) ? prev.filter((id) => id !== leaseId) : [...prev, leaseId],
    );
  };

  const handleRetryCredit = async () => {
    if (!creditRetry || !charge) return;
    setError(null);
    setSaving(true);
    try {
      const creditRes = await applyAvailableCreditToLeaseBills({
        propertyId: charge.propertyId,
        leaseId: charge.leaseId,
        currentUser,
        source: 'auto_split_bill',
        chargeIds: creditRetry.remainingChargeIds,
      });
      const totalApplied = roundMoney(creditRetry.appliedSoFar + creditRes.totalApplied);
      if (creditRes.failedChargeIds.length > 0) {
        setCreditRetry({
          ...creditRetry,
          remainingChargeIds: creditRes.failedChargeIds,
          appliedSoFar: totalApplied,
        });
        setError(
          `Applied ${formatCurrency(creditRes.totalApplied, creditRetry.currency)} in this retry, but ${creditRes.failedChargeIds.length} replacement bill(s) still failed. Please retry again.`,
        );
        return;
      }
      onSplitComplete(creditRetry.createdCount, creditRetry.originalTitle, totalApplied);
      setCreditRetry(null);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not finish applying advance credit. Please try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creditRetry) {
      await handleRetryCredit();
      return;
    }

    setError(null);

    if (!canModifyOriginal) {
      setError(
        'Bills with any payment, applied credit, or pending payment proof cannot be split.',
      );
      return;
    }

    setSaving(true);
    try {
      const appliedDate = todayISO();

      if (mode === 'items' && !activeLockedPlan) {
        const validItems = items.filter((it) => Number(it.amount) > 0 && it.title.trim());
        if (validItems.length < 2) {
          setError('Enter at least 2 bill items with amounts greater than zero.');
          setSaving(false);
          return;
        }
        if (requireExactSum && Math.abs(remaining) > 0.01) {
          setError(
            `Split items must equal ${formatCurrency(charge.amount, charge.currency)} (currently off by ${formatCurrency(Math.abs(remaining), charge.currency)}). Use "Auto-adjust" or turn off exact-total check.`,
          );
          setSaving(false);
          return;
        }

        // Re-check Firestore for any pending or accepted payment on the original bill
        await assertNoPaymentsInFirestore(charge);

        // Step 1: Atomically replace the original bill with unpaid replacement bills
        const createdIds = await runTransaction(db, async (tx) => {
          const origRef = doc(db, 'charges', charge.id);
          const origSnap = await tx.get(origRef);

          if (!origSnap.exists()) {
            throw new Error('The original bill no longer exists.');
          }
          const liveOrig = origSnap.data() as Charge;
          assertOriginalSplittable(liveOrig);
          if (parseSplitPlan(liveOrig.splitPlanJson)) {
            throw new Error(
              'An equal split across units is already in progress for this bill. Finish that split first.',
            );
          }

          tx.delete(origRef);

          const newIds: string[] = [];
          const breakdownParts: string[] = [];
          for (const it of validItems) {
            const id = generateSafeId('chg');
            const due = it.dueDate || charge.dueDate;
            const days = getDaysUntilDue(due);
            const baseStatus: 'unpaid' | 'overdue' = days !== null && days < 0 ? 'overdue' : 'unpaid';
            const amt = roundMoney(Number(it.amount));
            const cleanTitle = clampStr(it.title, SCHEMA_LIMITS.titleMax);

            tx.set(doc(db, 'charges', id), {
              id,
              propertyId: charge.propertyId,
              propertyName: charge.propertyName,
              leaseId: charge.leaseId,
              unitLabel: charge.unitLabel,
              tenantUid: charge.tenantUid,
              tenantName: charge.tenantName,
              tenantEmail: charge.tenantEmail,
              title: cleanTitle,
              category: it.category,
              amount: amt,
              amountPaid: 0,
              balance: amt,
              creditApplied: 0,
              currency: charge.currency,
              dueDate: due,
              notes: clampStr(it.notes || `Split from ${charge.title}`, SCHEMA_LIMITS.notesMax),
              status: baseStatus,
              latestPaymentId: '',
              latestCreditDeductionId: '',
              createdByUid: currentUser.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            newIds.push(id);
            breakdownParts.push(`${it.title.trim()}: ${formatCurrency(amt, charge.currency)}`);
          }

          if (notifyTenants && charge.tenantUid) {
            const notifId = generateSafeId('ntf');
            tx.set(doc(db, 'notifications', notifId), {
              id: notifId,
              recipientUid: charge.tenantUid,
              senderUid: currentUser.uid,
              senderName: currentUser.fullName,
              type: 'billing_notice',
              title: `Bill itemized: ${charge.title}`,
              body: clampStr(
                `Your bill for ${charge.unitLabel} was split into ${validItems.length} items — ${breakdownParts.join(', ')}.`,
                SCHEMA_LIMITS.notifBodyMax,
              ),
              relatedId: '',
              read: false,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }

          return newIds;
        });

        // Step 2: Apply available lease credit to the newly created unpaid bills (1 tx per bill)
        try {
          const creditRes = await applyAvailableCreditToLeaseBills({
            propertyId: charge.propertyId,
            leaseId: charge.leaseId,
            currentUser,
            source: 'auto_split_bill',
            chargeIds: createdIds,
          });
          if (creditRes.failedChargeIds.length > 0) {
            setCreditRetry({
              remainingChargeIds: creditRes.failedChargeIds,
              createdCount: createdIds.length,
              appliedSoFar: creditRes.totalApplied,
              originalTitle: charge.title,
              currency: charge.currency,
            });
            setError(
              `Original bill was deleted and ${createdIds.length} replacement bill(s) were created, but applying advance credit failed for ${creditRes.failedChargeIds.length} bill(s). Use Retry Applying Credit below — no bills will be duplicated.`,
            );
            setSaving(false);
            return;
          }
          onSplitComplete(createdIds.length, charge.title, creditRes.totalApplied);
          onClose();
        } catch (creditErr) {
          setCreditRetry({
            remainingChargeIds: createdIds,
            createdCount: createdIds.length,
            appliedSoFar: 0,
            originalTitle: charge.title,
            currency: charge.currency,
          });
          setError(
            `Original bill was deleted and ${createdIds.length} replacement bill(s) were created, but applying advance credit failed (${creditErr instanceof Error ? creditErr.message : 'unknown error'}). Use Retry Applying Credit below — no bills will be duplicated.`,
          );
          setSaving(false);
          return;
        }
      } else {
        // Equal split mode across units/tenants with persisted splitPlanJson lock + 1 tx per share
        const plan: EqualSplitPlan = activeLockedPlan || {
          leaseIds: equalShares.map((s) => s.leaseId),
          amounts: equalShares.map((s) => s.amount),
          notifyTenants,
        };

        if (plan.leaseIds.length < 2) {
          setError('Select at least 2 units or tenants to split this bill across.');
          setSaving(false);
          return;
        }

        const planJson = JSON.stringify(plan);
        if (planJson.length > 4000) {
          setError('Too many units selected to save the split plan safely. Split across fewer units.');
          setSaving(false);
          return;
        }

        // Re-check Firestore for any pending or accepted payment on the original bill
        await assertNoPaymentsInFirestore(charge);

        // Step 1: Lock the original bill with splitPlanJson (blocks payments across all devices)
        if (!activeLockedPlan) {
          const lockedPlanResult = await runTransaction(db, async (tx) => {
            const origRef = doc(db, 'charges', charge.id);
            const origSnap = await tx.get(origRef);
            if (!origSnap.exists()) {
              throw new Error('The original bill no longer exists.');
            }
            const liveOrig = origSnap.data() as Charge;
            assertOriginalSplittable(liveOrig);

            const existingPlan = parseSplitPlan(liveOrig.splitPlanJson);
            if (existingPlan) {
              return existingPlan;
            }

            tx.update(origRef, {
              splitPlanJson: planJson,
              updatedAt: serverTimestamp(),
            });
            return plan;
          });
          setPersistedPlan(lockedPlanResult);
          setSelectedLeaseIds(lockedPlanResult.leaseIds);
          setNotifyTenants(lockedPlanResult.notifyTenants);
        }

        const activePlan = activeLockedPlan || plan;
        const totalShares = activePlan.leaseIds.length;
        let createdCount = 0;
        let skippedExisting = 0;
        let totalCreditApplied = 0;
        const failed: { label: string; message: string }[] = [];

        // Step 2: Create each share in its own transaction with fixed split_ ID and splitFromChargeId lock
        for (let idx = 0; idx < activePlan.leaseIds.length; idx += 1) {
          const targetLeaseId = activePlan.leaseIds[idx];
          const shareAmount = activePlan.amounts[idx];
          const targetLease = leases.find((l) => l.id === targetLeaseId) || null;
          if (!targetLease) {
            failed.push({ label: targetLeaseId, message: 'Lease not found.' });
            continue;
          }

          const shareId = buildSplitShareChargeId(charge.id, targetLease.id);
          const days = getDaysUntilDue(charge.dueDate);
          const baseStatus: 'unpaid' | 'overdue' = days !== null && days < 0 ? 'overdue' : 'unpaid';
          const curr = targetLease.currency || charge.currency;
          const shareTitle = clampStr(
            `${charge.title} (Split ${idx + 1}/${totalShares})`,
            SCHEMA_LIMITS.titleMax,
          );

          try {
            const txRes = await runTransaction(db, async (tx) => {
              const shareRef = doc(db, 'charges', shareId);
              const leaseRef = doc(db, 'leases', targetLease.id);
              const [shareSnap, leaseSnap] = await Promise.all([
                tx.get(shareRef),
                tx.get(leaseRef),
              ]);

              if (shareSnap.exists()) {
                return { created: false, skipped: true, applied: 0 };
              }

              const liveCredit = leaseSnap.exists()
                ? Math.max(0, roundMoney(Number((leaseSnap.data() as Lease).creditBalance || 0)))
                : 0;
              const calc = computeCreditApplication(liveCredit, shareAmount, 0, baseStatus);
              const dedId =
                calc.applied > 0 && leaseSnap.exists()
                  ? buildCreditDeductionIdForNewCharge(shareId)
                  : '';

              tx.set(shareRef, {
                id: shareId,
                propertyId: targetLease.propertyId,
                propertyName: targetLease.propertyName,
                leaseId: targetLease.id,
                unitLabel: targetLease.unitLabel,
                tenantUid: targetLease.tenantUid,
                tenantName: targetLease.tenantName,
                tenantEmail: targetLease.tenantEmail,
                title: shareTitle,
                category: charge.category,
                amount: shareAmount,
                amountPaid: calc.nextAmountPaid,
                balance: calc.nextBalance,
                creditApplied: calc.applied,
                currency: curr,
                dueDate: charge.dueDate,
                notes: clampStr(
                  `Equal split (${totalShares} ways) of ${formatCurrency(charge.amount, charge.currency)}${charge.notes ? ` · ${charge.notes}` : ''}`,
                  SCHEMA_LIMITS.notesMax,
                ),
                status: calc.nextStatus,
                latestPaymentId: '',
                latestCreditDeductionId: dedId,
                splitFromChargeId: charge.id,
                createdByUid: currentUser.uid,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });

              if (dedId && leaseSnap.exists()) {
                tx.set(doc(db, 'creditDeductions', dedId), {
                  id: dedId,
                  propertyId: targetLease.propertyId,
                  leaseId: targetLease.id,
                  chargeId: shareId,
                  chargeTitle: shareTitle,
                  unitLabel: targetLease.unitLabel,
                  tenantUid: targetLease.tenantUid || '',
                  tenantName: targetLease.tenantName,
                  tenantEmail: targetLease.tenantEmail,
                  amount: calc.applied,
                  currency: curr,
                  source: 'auto_split_bill',
                  appliedDate,
                  appliedByUid: currentUser.uid,
                  appliedByName: currentUser.fullName,
                  createdAt: serverTimestamp(),
                });
                tx.update(leaseRef, {
                  creditBalance: calc.nextCredit,
                  lastCreditDeductionId: dedId,
                  updatedAt: serverTimestamp(),
                });
              }

              if (activePlan.notifyTenants && targetLease.tenantUid) {
                const notifId = generateSafeId('ntf');
                const creditNote =
                  calc.applied > 0
                    ? ` Advance credit applied: -${formatCurrency(calc.applied, curr)}. Balance due: ${formatCurrency(calc.nextBalance, curr)}.`
                    : '';
                tx.set(doc(db, 'notifications', notifId), {
                  id: notifId,
                  recipientUid: targetLease.tenantUid,
                  senderUid: currentUser.uid,
                  senderName: currentUser.fullName,
                  type: 'billing_notice',
                  title: `Shared bill: ${charge.title}`,
                  body: clampStr(
                    `Your share for ${targetLease.unitLabel} is ${formatCurrency(shareAmount, curr)} (split ${totalShares} ways), due ${formatShortDate(charge.dueDate)}.${creditNote}`,
                    SCHEMA_LIMITS.notifBodyMax,
                  ),
                  relatedId: shareId,
                  read: false,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                });
              }

              return { created: true, skipped: false, applied: calc.applied };
            });

            if (txRes.skipped) {
              skippedExisting += 1;
            } else if (txRes.created) {
              createdCount += 1;
              totalCreditApplied = roundMoney(totalCreditApplied + txRes.applied);
            }
          } catch (err) {
            failed.push({
              label: `${targetLease.unitLabel} (${targetLease.tenantName})`,
              message: err instanceof Error ? err.message : 'Transaction failed.',
            });
          }
        }

        if (failed.length > 0) {
          const names = failed.map((f) => f.label).join(', ');
          setError(
            `Original bill is still open and locked against payments (shares created: ${createdCount}, already existed: ${skippedExisting}). Failed for: ${names}. Retry to finish with the exact same tenants and amounts.`,
          );
          setSaving(false);
          return;
        }

        // Step 3: Delete original bill ONLY after all shares exist, unlocking shares for payment
        await runTransaction(db, async (tx) => {
          const origRef = doc(db, 'charges', charge.id);
          const origSnap = await tx.get(origRef);
          if (!origSnap.exists()) return;
          const liveOrig = origSnap.data() as Charge;
          assertOriginalSplittable(liveOrig);
          tx.delete(origRef);
        });

        onSplitComplete(totalShares, charge.title, totalCreditApplied);
        onClose();
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.UPDATE, `charges/${charge.id}`);
      }
      setError(err instanceof Error ? err.message : 'Could not split bill.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={() => {
        if (saving) return;
        if (creditRetry) {
          onSplitComplete(creditRetry.createdCount, creditRetry.originalTitle, creditRetry.appliedSoFar);
        }
        onClose();
      }}
      title="Split Bill"
      subtitle={`Original: ${charge.title} · ${formatCurrency(charge.amount, charge.currency)} (${charge.unitLabel})`}
      maxWidthClass="sm:max-w-xl"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        {creditRetry ? (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3.5 space-y-2 text-sm text-amber-900">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">Replacement bills created — credit step pending</p>
                <p className="text-xs leading-relaxed">
                  The original bill was removed and {creditRetry.createdCount} replacement bill(s) are saved.{' '}
                  {creditRetry.remainingChargeIds.length} bill(s) still need advance credit checked/applied.
                  Retrying only runs the credit step and will not duplicate any bills.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <>
            {!canModifyOriginal && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  This bill cannot be split because it has a payment, applied advance credit, or pending payment proof.
                </span>
              </div>
            )}

            {activeLockedPlan && (
              <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-3 text-xs text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  <strong>Original bill is still open:</strong> an equal split is already in progress.
                  Payments are blocked on both the original bill and its shares until every share finishes.
                  Retrying uses the exact same tenants and amounts.
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
              <button
                type="button"
                disabled={!!activeLockedPlan}
                onClick={() => setMode('items')}
                className={`min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors ${
                  activeLockedPlan ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                } ${
                  mode === 'items' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Split className="w-4 h-4 shrink-0" />
                Rent & Utilities
              </button>
              <button
                type="button"
                onClick={() => setMode('tenants')}
                className={`min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer ${
                  mode === 'tenants' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Users className="w-4 h-4 shrink-0" />
                Split by Units
              </button>
            </div>

            {mode === 'items' ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => addItemRow('electricity')}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
                    >
                      + Electric
                    </button>
                    <button
                      type="button"
                      onClick={() => addItemRow('water')}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
                    >
                      + Water
                    </button>
                    <button
                      type="button"
                      onClick={() => addItemRow('parking')}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
                    >
                      + Parking
                    </button>
                    <button
                      type="button"
                      onClick={() => addItemRow('other')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Line
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={autoBalanceFirstRow}
                    className="text-[#14532D] font-medium hover:underline cursor-pointer"
                  >
                    Auto-adjust 1st line
                  </button>
                </div>

                <div className="space-y-2.5 max-h-72 overflow-y-auto pr-0.5">
                  {items.map((item, idx) => (
                    <div key={item.key} className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Bill Part {idx + 1}
                        </span>
                        {items.length > 2 && (
                          <button
                            type="button"
                            onClick={() => removeItem(item.key)}
                            className="text-slate-400 hover:text-[#B91C1C] cursor-pointer"
                            aria-label={`Remove line ${idx + 1}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                        <input
                          type="text"
                          required
                          value={item.title}
                          onChange={(e) => updateItem(item.key, { title: e.target.value })}
                          maxLength={SCHEMA_LIMITS.titleMax}
                          placeholder="Label (e.g. Monthly Rent)"
                          className="sm:col-span-5 h-10 px-3 rounded-lg bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                        />
                        <select
                          value={item.category}
                          onChange={(e) => updateItem(item.key, { category: e.target.value as ChargeCategory })}
                          className="sm:col-span-4 h-10 px-2.5 rounded-lg bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                        >
                          {CHARGE_CATEGORIES.map((c) => (
                            <option key={c.value} value={c.value}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          required
                          value={item.amount}
                          onChange={(e) => updateItem(item.key, { amount: e.target.value })}
                          placeholder="0.00"
                          className="sm:col-span-3 h-10 px-3 rounded-lg bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                        />
                      </div>
                      <input
                        type="text"
                        value={item.notes}
                        onChange={(e) => updateItem(item.key, { notes: e.target.value })}
                        maxLength={SCHEMA_LIMITS.notesMax}
                        placeholder="Optional note / meter reading"
                        className="w-full h-9 px-3 rounded-lg bg-white border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                      />
                    </div>
                  ))}
                </div>

                <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Original total</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                      {formatCurrency(charge.amount, charge.currency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Split items sum</span>
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        Math.abs(remaining) <= 0.01 ? 'text-[#166534]' : 'text-[#B45309]'
                      }`}
                    >
                      {formatCurrency(itemTotal, charge.currency)}
                      {Math.abs(remaining) > 0.01
                        ? remaining > 0
                          ? ` (${formatCurrency(remaining, charge.currency)} left)`
                          : ` (${formatCurrency(Math.abs(remaining), charge.currency)} over)`
                        : ' (Exact match)'}
                    </span>
                  </div>
                  <label className="pt-1 flex items-center gap-2 text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={requireExactSum}
                      onChange={(e) => setRequireExactSum(e.target.checked)}
                      className="h-4 w-4 rounded accent-[#14532D]"
                    />
                    <span>Require split total to match original bill</span>
                  </label>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-slate-600 leading-relaxed">
                  {activeLockedPlan
                    ? 'These tenants and share amounts are locked from the started split:'
                    : (
                      <>
                        Choose the units or tenants who will share{' '}
                        <strong className="text-slate-900">{formatCurrency(charge.amount, charge.currency)}</strong> equally.
                      </>
                    )}
                </p>

                <div className="rounded-xl border border-slate-200/80 bg-white max-h-60 overflow-y-auto divide-y divide-slate-100">
                  {candidateLeases.map((lease) => {
                    const checked = activeLockedPlan
                      ? activeLockedPlan.leaseIds.includes(lease.id)
                      : selectedLeaseIds.includes(lease.id);
                    const share = equalShares.find((s) => s.leaseId === lease.id);
                    return (
                      <label
                        key={lease.id}
                        className={`flex items-center justify-between gap-3 px-3.5 py-3 text-sm transition-colors ${
                          activeLockedPlan ? 'cursor-not-allowed opacity-90' : 'cursor-pointer'
                        } ${checked ? 'bg-[#F0FDF4]/60' : 'hover:bg-slate-50'}`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={!!activeLockedPlan}
                            onChange={() => toggleLeaseSelection(lease.id)}
                            className="h-4 w-4 rounded accent-[#14532D] shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 truncate">
                              {lease.unitLabel} · {lease.tenantName}
                            </p>
                            <p className="text-xs text-slate-500 truncate">{lease.propertyName}</p>
                          </div>
                        </div>
                        {checked && share && (
                          <span className="font-mono text-xs font-semibold text-[#14532D] tabular-nums shrink-0">
                            {formatCurrency(share.amount, charge.currency)}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={notifyTenants}
                disabled={!!activeLockedPlan}
                onChange={(e) => setNotifyTenants(e.target.checked)}
                className="h-4 w-4 rounded accent-[#14532D]"
              />
              <span>Send billing notice notification to linked tenant(s)</span>
            </label>
          </>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              if (creditRetry) {
                onSplitComplete(creditRetry.createdCount, creditRetry.originalTitle, creditRetry.appliedSoFar);
              }
              onClose();
            }}
            className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {creditRetry ? 'Close' : 'Cancel'}
          </button>
          <button
            type="submit"
            disabled={saving || (!creditRetry && !canModifyOriginal)}
            className="min-h-[44px] px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
          >
            {saving
              ? creditRetry
                ? 'Applying Credit...'
                : 'Splitting...'
              : creditRetry
                ? 'Retry Applying Credit'
                : activeLockedPlan
                  ? `Retry Split (${activeLockedPlan.leaseIds.length} Units)`
                  : mode === 'items'
                    ? 'Replace with Split Bills'
                    : `Split Across ${selectedLeaseIds.length} Units`}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
