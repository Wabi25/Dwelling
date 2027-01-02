import React, { useEffect, useMemo, useState } from 'react';
import { doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { Plus, Split, Trash2, Users } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  SCHEMA_LIMITS,
  type Charge,
  type ChargeCategory,
  type Lease,
  type UserProfile,
} from '../types';
import {
  CHARGE_CATEGORIES,
  buildCreditDeductionIdForNewCharge,
  clampStr,
  formatCurrency,
  formatShortDate,
  generateSafeId,
  getChargeAmountPaid,
  getDaysUntilDue,
  isOpenChargeStatus,
  todayISO,
} from '../utils/format';
import { computeCreditApplication } from '../utils/credit';
import { computeEqualSplitShares } from '../utils/paginationCore';
import { fetchAllActiveLeasesFromServer } from '../utils/firestoreServerFetch';
import { BottomSheet } from './BottomSheet';

interface SplitBillModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  charge: Charge | null;
  leases: Lease[];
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

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export const SplitBillModal: React.FC<SplitBillModalProps> = ({
  open,
  onClose,
  currentUser,
  charge,
  leases,
  onSplitComplete,
}) => {
  const [mode, setMode] = useState<'items' | 'tenants'>('items');
  const [items, setItems] = useState<SplitItemDraft[]>([]);
  const [requireExactSum, setRequireExactSum] = useState(true);
  const [selectedLeaseIds, setSelectedLeaseIds] = useState<string[]>([]);
  const [notifyTenants, setNotifyTenants] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverLeases, setServerLeases] = useState<Lease[] | null>(null);
  const [loadingLeases, setLoadingLeases] = useState(false);
  const [leaseLoadError, setLeaseLoadError] = useState<string | null>(null);

  const activeLeases = useMemo(
    () => (serverLeases ?? []).filter((l) => l.status !== 'ended'),
    [serverLeases],
  );

  useEffect(() => {
    if (!open || !charge || mode !== 'tenants') return;
    let cancelled = false;
    setLoadingLeases(true);
    setLeaseLoadError(null);
    fetchAllActiveLeasesFromServer({ user: currentUser })
      .then((list) => {
        if (!cancelled) setServerLeases(list);
      })
      .catch((err) => {
        if (!cancelled) {
          setServerLeases(null);
          setLeaseLoadError(
            err instanceof Error
              ? err.message
              : 'Could not load all active leases from the server.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingLeases(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, charge?.id, mode, currentUser]);

  useEffect(() => {
    if (!open || !charge) return;
    setMode('items');
    setError(null);
    setRequireExactSum(true);
    setNotifyTenants(true);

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

    // Pre-select the original lease (plus roommates/units in same property if splitting by tenant)
    setSelectedLeaseIds([charge.leaseId]);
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
    if (!charge || selectedLeaseIds.length === 0) return [];
    const shares = computeEqualSplitShares(charge.amount, selectedLeaseIds.length);
    return selectedLeaseIds.map((lid, idx) => ({
      leaseId: lid,
      amount: roundMoney(shares[idx]),
    }));
  }, [charge, selectedLeaseIds]);

  if (!charge) return null;

  const canModifyOriginal =
    (charge.status === 'unpaid' || charge.status === 'overdue' || charge.status === 'rejected') &&
    getChargeAmountPaid(charge) <= 0;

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
    setSelectedLeaseIds((prev) =>
      prev.includes(leaseId) ? prev.filter((id) => id !== leaseId) : [...prev, leaseId],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!canModifyOriginal) {
      setError('Paid, partially paid, or in-review bills cannot be split.');
      return;
    }

    setSaving(true);
    try {
      const appliedDate = todayISO();

      if (mode === 'items') {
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

        const outcome = await runTransaction(db, async (tx) => {
          const origRef = doc(db, 'charges', charge.id);
          const leaseRef = doc(db, 'leases', charge.leaseId);
          const [origSnap, leaseSnap] = await Promise.all([tx.get(origRef), tx.get(leaseRef)]);

          if (!origSnap.exists()) {
            throw new Error('The original bill no longer exists.');
          }
          const liveOrig = origSnap.data() as Charge;
          if (!isOpenChargeStatus(liveOrig.status) || getChargeAmountPaid(liveOrig) > 0) {
            throw new Error('This bill can no longer be split because a payment was already recorded or it is under review.');
          }

          const initialCredit = leaseSnap.exists()
            ? Math.max(0, roundMoney(Number((leaseSnap.data() as Lease).creditBalance || 0)))
            : 0;
          let runningCredit = initialCredit;
          let totalCreditApplied = 0;

          tx.delete(origRef);

          const breakdownParts: string[] = [];
          for (const it of validItems) {
            const id = generateSafeId('chg');
            const due = it.dueDate || charge.dueDate;
            const days = getDaysUntilDue(due);
            const baseStatus: 'unpaid' | 'overdue' = days !== null && days < 0 ? 'overdue' : 'unpaid';
            const amt = roundMoney(Number(it.amount));
            const cleanTitle = clampStr(it.title, SCHEMA_LIMITS.titleMax);

            const calc = computeCreditApplication(runningCredit, amt, 0, baseStatus);
            if (calc.applied > 0) {
              runningCredit = calc.nextCredit;
              totalCreditApplied = roundMoney(totalCreditApplied + calc.applied);
            }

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
              amountPaid: calc.nextAmountPaid,
              balance: calc.nextBalance,
              creditApplied: calc.applied,
              currency: charge.currency,
              dueDate: due,
              notes: clampStr(it.notes || `Split from ${charge.title}`, SCHEMA_LIMITS.notesMax),
              status: calc.nextStatus,
              latestPaymentId: '',
              createdByUid: currentUser.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            if (calc.applied > 0) {
              const dedId = buildCreditDeductionIdForNewCharge(id);
              tx.set(doc(db, 'creditDeductions', dedId), {
                id: dedId,
                propertyId: charge.propertyId,
                leaseId: charge.leaseId,
                chargeId: id,
                chargeTitle: cleanTitle,
                unitLabel: charge.unitLabel,
                tenantUid: charge.tenantUid || '',
                tenantName: charge.tenantName,
                tenantEmail: charge.tenantEmail,
                amount: calc.applied,
                currency: charge.currency,
                source: 'auto_split_bill',
                appliedDate,
                appliedByUid: currentUser.uid,
                appliedByName: currentUser.fullName,
                createdAt: serverTimestamp(),
              });
            }

            breakdownParts.push(
              `${it.title.trim()}: ${formatCurrency(amt, charge.currency)}${calc.applied > 0 ? ` (-${formatCurrency(calc.applied, charge.currency)} credit)` : ''}`,
            );
          }

          if (leaseSnap.exists() && runningCredit < initialCredit) {
            tx.update(leaseRef, {
              creditBalance: runningCredit,
              updatedAt: serverTimestamp(),
            });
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

          return { createdCount: validItems.length, totalCreditApplied };
        });

        onSplitComplete(outcome.createdCount, charge.title, outcome.totalCreditApplied);
        onClose();
      } else {
        if (selectedLeaseIds.length < 2) {
          setError('Select at least 2 units or tenants to split this bill across.');
          setSaving(false);
          return;
        }

        // Re-fetch complete active leases from the server right before executing the split
        const freshActiveLeases = await fetchAllActiveLeasesFromServer({ user: currentUser });
        const freshLeaseMap = new Map(freshActiveLeases.map((l) => [l.id, l]));
        const totalShares = selectedLeaseIds.length;
        const shareEntries = equalShares
          .map((share, idx) => ({
            share,
            idx,
            targetLease: freshLeaseMap.get(share.leaseId) || null,
          }))
          .filter((entry): entry is { share: (typeof equalShares)[number]; idx: number; targetLease: Lease } => entry.targetLease !== null);

        if (shareEntries.length < 2 || shareEntries.length !== totalShares) {
          setServerLeases(freshActiveLeases);
          setError('One or more selected leases are no longer active. Review your selection and try again.');
          setSaving(false);
          return;
        }

        const outcome = await runTransaction(db, async (tx) => {
          const origRef = doc(db, 'charges', charge.id);
          const uniqueLeaseIds = Array.from(new Set(shareEntries.map((e) => e.targetLease.id)));
          const leaseRefs = uniqueLeaseIds.map((lid) => doc(db, 'leases', lid));

          const [origSnap, leaseSnaps] = await Promise.all([
            tx.get(origRef),
            Promise.all(leaseRefs.map((ref) => tx.get(ref))),
          ]);

          if (!origSnap.exists()) {
            throw new Error('The original bill no longer exists.');
          }
          const liveOrig = origSnap.data() as Charge;
          if (!isOpenChargeStatus(liveOrig.status) || getChargeAmountPaid(liveOrig) > 0) {
            throw new Error('This bill can no longer be split because a payment was already recorded or it is under review.');
          }

          const remainingCredit = new Map<string, number>();
          const initialCredit = new Map<string, number>();
          for (let i = 0; i < uniqueLeaseIds.length; i += 1) {
            const liveCredit = leaseSnaps[i].exists()
              ? Math.max(0, roundMoney(Number((leaseSnaps[i].data() as Lease).creditBalance || 0)))
              : 0;
            remainingCredit.set(uniqueLeaseIds[i], liveCredit);
            initialCredit.set(uniqueLeaseIds[i], liveCredit);
          }

          tx.delete(origRef);
          let createdCount = 0;
          let totalCreditApplied = 0;

          for (const { share, idx, targetLease } of shareEntries) {
            const id = generateSafeId('chg');
            const days = getDaysUntilDue(charge.dueDate);
            const baseStatus: 'unpaid' | 'overdue' = days !== null && days < 0 ? 'overdue' : 'unpaid';
            const curr = targetLease.currency || charge.currency;
            const shareTitle = clampStr(
              `${charge.title} (Split ${idx + 1}/${totalShares})`,
              SCHEMA_LIMITS.titleMax,
            );
            const avail = remainingCredit.get(targetLease.id) || 0;
            const calc = computeCreditApplication(avail, share.amount, 0, baseStatus);
            if (calc.applied > 0) {
              remainingCredit.set(targetLease.id, calc.nextCredit);
              totalCreditApplied = roundMoney(totalCreditApplied + calc.applied);
            }

            tx.set(doc(db, 'charges', id), {
              id,
              propertyId: targetLease.propertyId,
              propertyName: targetLease.propertyName,
              leaseId: targetLease.id,
              unitLabel: targetLease.unitLabel,
              tenantUid: targetLease.tenantUid,
              tenantName: targetLease.tenantName,
              tenantEmail: targetLease.tenantEmail,
              title: shareTitle,
              category: charge.category,
              amount: share.amount,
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
              createdByUid: currentUser.uid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            if (calc.applied > 0) {
              const dedId = buildCreditDeductionIdForNewCharge(id);
              tx.set(doc(db, 'creditDeductions', dedId), {
                id: dedId,
                propertyId: targetLease.propertyId,
                leaseId: targetLease.id,
                chargeId: id,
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
            }

            createdCount += 1;

            if (notifyTenants && targetLease.tenantUid) {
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
                  `Your share for ${targetLease.unitLabel} is ${formatCurrency(share.amount, curr)} (split ${totalShares} ways), due ${formatShortDate(charge.dueDate)}.${creditNote}`,
                  SCHEMA_LIMITS.notifBodyMax,
                ),
                relatedId: id,
                read: false,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }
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

          return { createdCount, totalCreditApplied };
        });

        onSplitComplete(outcome.createdCount, charge.title, outcome.totalCreditApplied);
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
      onClose={() => !saving && onClose()}
      title="Split Bill"
      subtitle={`Original: ${charge.title} · ${formatCurrency(charge.amount, charge.currency)} (${charge.unitLabel})`}
      maxWidthClass="sm:max-w-xl"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
          <button
            type="button"
            onClick={() => setMode('items')}
            className={`min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer ${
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
              Choose the units or tenants who will share{' '}
              <strong className="text-slate-900">{formatCurrency(charge.amount, charge.currency)}</strong> equally.
            </p>

            <div className="rounded-xl border border-slate-200/80 bg-white max-h-60 overflow-y-auto divide-y divide-slate-100">
              {candidateLeases.map((lease) => {
                const checked = selectedLeaseIds.includes(lease.id);
                const share = equalShares.find((s) => s.leaseId === lease.id);
                return (
                  <label
                    key={lease.id}
                    className={`flex items-center justify-between gap-3 px-3.5 py-3 text-sm cursor-pointer transition-colors ${
                      checked ? 'bg-[#F0FDF4]/60' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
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
            onChange={(e) => setNotifyTenants(e.target.checked)}
            className="h-4 w-4 rounded accent-[#14532D]"
          />
          <span>Send billing notice notification to linked tenant(s)</span>
        </label>

        {mode === 'tenants' && leaseLoadError && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900">
            {leaseLoadError} Splitting across tenants is blocked until the complete list loads from the server.
          </div>
        )}
        {mode === 'tenants' && loadingLeases && !leaseLoadError && (
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2 text-xs text-slate-600">
            Loading complete active lease list from the server...
          </div>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={
              saving ||
              !canModifyOriginal ||
              (mode === 'tenants' && (loadingLeases || Boolean(leaseLoadError) || serverLeases === null))
            }
            className="min-h-[44px] px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
          >
            {saving
              ? 'Splitting...'
              : mode === 'items'
                ? 'Replace with Split Bills'
                : `Split Across ${selectedLeaseIds.length} Units`}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
