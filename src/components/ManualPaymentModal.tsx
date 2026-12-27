import React, { useEffect, useState } from 'react';
import { doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { CheckCircle2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  SCHEMA_LIMITS,
  type Charge,
  type Lease,
  type Payment,
  type PaymentMethod,
  type UserProfile,
} from '../types';
import {
  clampStr,
  formatCurrency,
  formatMethodLabel,
  generateSafeId,
  getChargeAmountPaid,
  getChargeBalance,
  PAYMENT_METHODS,
  roundMoney,
  todayISO,
} from '../utils/format';
import { applyAvailableCreditToLeaseBills } from '../utils/credit';
import { buildReceiptCounterId, buildReceiptNumber } from '../utils/receipts';
import { BottomSheet } from './BottomSheet';

interface ManualPaymentModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  charge: Charge | null;
  onRecorded: (payment: Payment, charge: Charge, autoCreditApplied?: number) => void;
}

export const ManualPaymentModal: React.FC<ManualPaymentModalProps> = ({
  open,
  onClose,
  currentUser,
  charge,
  onRecorded,
}) => {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [paidDate, setPaidDate] = useState(todayISO());
  const [referenceNumber, setReferenceNumber] = useState('');
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !charge) return;
    const bal = getChargeBalance(charge);
    setAmount(String(bal > 0 ? bal : charge.amount));
    setMethod('cash');
    setPaidDate(todayISO());
    setReferenceNumber('');
    setRemarks('');
    setError(null);
  }, [open, charge]);

  if (!charge) return null;

  const currentPaid = getChargeAmountPaid(charge);
  const currentBalance = getChargeBalance(charge);
  const parsedAmt = Number(amount);
  const isPartial = Number.isFinite(parsedAmt) && parsedAmt > 0 && parsedAmt < currentBalance;
  const isOverpay = Number.isFinite(parsedAmt) && parsedAmt > currentBalance && currentBalance > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const amt = roundMoney(Number(amount));
    if (Number.isNaN(amt) || amt <= 0) {
      setError('Enter a payment amount greater than zero.');
      return;
    }
    if (!paidDate) {
      setError('Please select the payment date.');
      return;
    }

    setSaving(true);
    try {
      const paymentId = generateSafeId('pay');
      const cleanRef = clampStr(referenceNumber, SCHEMA_LIMITS.referenceMax);
      const cleanRemarks = clampStr(
        remarks || `Recorded manually by ${currentUser.fullName} (no proof uploaded).`,
        SCHEMA_LIMITS.notesMax,
      );

      const result = await runTransaction(db, async (tx) => {
        const issuedDate = todayISO();
        const receiptYear = Number(issuedDate.slice(0, 4));
        const chgRef = doc(db, 'charges', charge.id);
        const leaseRef = doc(db, 'leases', charge.leaseId);
        const counterRef = doc(db, 'receiptCounters', buildReceiptCounterId(charge.propertyId, receiptYear));

        const [chgSnap, leaseSnap, counterSnap] = await Promise.all([
          tx.get(chgRef),
          tx.get(leaseRef),
          tx.get(counterRef),
        ]);

        if (!chgSnap.exists()) {
          throw new Error('This bill no longer exists.');
        }

        const liveCharge = chgSnap.data() as Charge;
        const livePaid = getChargeAmountPaid(liveCharge);
        const liveBalance = Math.max(0, roundMoney(liveCharge.amount - livePaid));

        const appliedAmount = roundMoney(Math.min(amt, liveBalance));
        const creditAmount = roundMoney(Math.max(0, amt - liveBalance));
        const nextAmountPaid = roundMoney(livePaid + appliedAmount);
        const nextBalance = Math.max(0, roundMoney(liveCharge.amount - nextAmountPaid));
        const nextStatus: Charge['status'] =
          nextBalance <= 0 ? 'paid' : nextAmountPaid > 0 ? 'partially_paid' : 'unpaid';

        const prevSeq = counterSnap.exists()
          ? Math.floor(Number(counterSnap.data()?.lastNumber ?? 0))
          : 0;
        const nextSeq = prevSeq + 1;
        const receiptNumber = buildReceiptNumber(liveCharge.propertyId, receiptYear, nextSeq);

        const paymentData: Payment = {
          id: paymentId,
          chargeId: liveCharge.id,
          chargeTitle: liveCharge.title,
          leaseId: liveCharge.leaseId,
          propertyId: liveCharge.propertyId,
          propertyName: liveCharge.propertyName,
          unitLabel: liveCharge.unitLabel,
          tenantUid: liveCharge.tenantUid || '',
          tenantName: liveCharge.tenantName,
          amount: amt,
          appliedAmount,
          creditAmount,
          currency: liveCharge.currency,
          method,
          referenceNumber: cleanRef,
          paidDate,
          tenantNote: cleanRemarks,
          proofUrl: '',
          proofFileName: '',
          proofMimeType: '',
          hasInlineProof: false,
          status: 'accepted',
          reviewedByUid: currentUser.uid,
          reviewedByName: currentUser.fullName,
          rejectionReason: '',
          receiptNumber,
        };

        const nextChargeNotes = remarks.trim()
          ? clampStr(
              liveCharge.notes ? `${liveCharge.notes} | Payment note: ${remarks.trim()}` : remarks.trim(),
              SCHEMA_LIMITS.notesMax,
            )
          : liveCharge.notes;

        const counterPayload = {
          propertyId: liveCharge.propertyId,
          year: receiptYear,
          lastNumber: nextSeq,
          lastPaymentId: paymentId,
          lastReceiptNumber: receiptNumber,
          updatedAt: serverTimestamp(),
        };
        if (counterSnap.exists()) {
          tx.update(counterRef, counterPayload);
        } else {
          tx.set(counterRef, counterPayload);
        }

        tx.set(doc(db, 'payments', paymentId), {
          ...paymentData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(db, 'receipts', paymentId), {
          id: paymentId,
          receiptNumber,
          paymentId,
          year: receiptYear,
          sequenceNumber: nextSeq,
          chargeId: liveCharge.id,
          leaseId: liveCharge.leaseId,
          propertyId: liveCharge.propertyId,
          propertyName: clampStr(liveCharge.propertyName, SCHEMA_LIMITS.propertyNameMax),
          unitLabel: clampStr(liveCharge.unitLabel, SCHEMA_LIMITS.unitLabelMax),
          tenantUid: liveCharge.tenantUid || '',
          tenantName: clampStr(liveCharge.tenantName, SCHEMA_LIMITS.fullNameMax),
          billTitle: clampStr(liveCharge.title, SCHEMA_LIMITS.titleMax),
          amount: amt,
          appliedAmount,
          creditAdded: creditAmount,
          remainingBalance: nextBalance,
          currency: liveCharge.currency,
          method,
          referenceNumber: cleanRef,
          paidDate,
          issuedDate,
          reviewedByUid: currentUser.uid,
          reviewedByName: clampStr(currentUser.fullName, SCHEMA_LIMITS.fullNameMax),
          isManual: true,
          notes: cleanRemarks,
          createdAt: serverTimestamp(),
        });

        tx.update(chgRef, {
          status: nextStatus,
          amountPaid: nextAmountPaid,
          balance: nextBalance,
          latestPaymentId: paymentId,
          notes: nextChargeNotes,
          updatedAt: serverTimestamp(),
        });

        if (creditAmount > 0 && leaseSnap.exists()) {
          const liveLease = leaseSnap.data() as Lease;
          const prevCredit = typeof liveLease.creditBalance === 'number' ? liveLease.creditBalance : 0;
          tx.update(leaseRef, {
            creditBalance: roundMoney(prevCredit + creditAmount),
            updatedAt: serverTimestamp(),
          });
        }

        if (liveCharge.tenantUid) {
          const notifId = generateSafeId('ntf');
          const detail =
            creditAmount > 0
              ? ` Applied ${formatCurrency(appliedAmount, liveCharge.currency)}; ${formatCurrency(creditAmount, liveCharge.currency)} saved as advance credit.`
              : nextBalance > 0
                ? ` Remaining balance: ${formatCurrency(nextBalance, liveCharge.currency)}.`
                : ' Bill is now paid in full.';
          tx.set(doc(db, 'notifications', notifId), {
            id: notifId,
            recipientUid: liveCharge.tenantUid,
            senderUid: currentUser.uid,
            senderName: currentUser.fullName,
            type: 'payment_accepted',
            title:
              nextStatus === 'paid'
                ? `Payment recorded: ${liveCharge.title}`
                : `Partial payment recorded: ${liveCharge.title}`,
            body: clampStr(
              `${currentUser.fullName} recorded ${formatCurrency(amt, liveCharge.currency)} for ${liveCharge.unitLabel} via ${formatMethodLabel(method)}. Receipt ${receiptNumber}.${detail}`,
              SCHEMA_LIMITS.notifBodyMax,
            ),
            relatedId: liveCharge.id,
            read: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        return {
          paymentData,
          updatedCharge: {
            ...liveCharge,
            status: nextStatus,
            amountPaid: nextAmountPaid,
            balance: nextBalance,
            latestPaymentId: paymentId,
            notes: nextChargeNotes,
          },
        };
      });

      let autoCreditApplied = 0;
      if ((result.paymentData.creditAmount || 0) > 0) {
        try {
          const appliedRes = await applyAvailableCreditToLeaseBills({
            propertyId: result.updatedCharge.propertyId,
            leaseId: result.updatedCharge.leaseId,
            currentUser,
            source: 'manual_apply',
          });
          autoCreditApplied = appliedRes.totalApplied;
        } catch (creditErr) {
          console.warn('Could not auto-apply advance credit to existing unpaid bills:', creditErr);
        }
      }

      onRecorded(result.paymentData, result.updatedCharge, autoCreditApplied);
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.CREATE, 'payments');
      }
      setError(err instanceof Error ? err.message : 'Could not record manual payment.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Record Manual Payment"
      subtitle={`${charge.title} · ${charge.unitLabel} (${charge.tenantName})`}
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="rounded-xl bg-[#F0FDF4] border border-emerald-200/80 p-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#14532D]">
              {currentPaid > 0 ? 'Remaining balance' : 'Balance due (no proof required)'}
            </p>
            <p className="mt-0.5 font-mono text-xl font-semibold text-[#14532D] tabular-nums">
              {formatCurrency(currentBalance, charge.currency)}
            </p>
            {currentPaid > 0 && (
              <p className="text-[11px] text-emerald-900/80 mt-0.5">
                Bill {formatCurrency(charge.amount, charge.currency)} · Paid {formatCurrency(currentPaid, charge.currency)}
              </p>
            )}
          </div>
          <CheckCircle2 className="w-6 h-6 text-[#14532D] shrink-0" />
        </div>

        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">
            Amount received ({charge.currency})
          </label>
          <input
            type="number"
            min="0.01"
            step="0.01"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
          {isPartial && (
            <p className="mt-1.5 text-xs text-[#0369A1]">
              Partial payment: remaining balance will be{' '}
              <strong className="font-mono">{formatCurrency(roundMoney(currentBalance - parsedAmt), charge.currency)}</strong>{' '}
              (status: Partially Paid).
            </p>
          )}
          {isOverpay && (
            <p className="mt-1.5 text-xs text-[#166534]">
              Overpayment: bill will be marked Paid and{' '}
              <strong className="font-mono">{formatCurrency(roundMoney(parsedAmt - currentBalance), charge.currency)}</strong>{' '}
              will be added to the lease advance credit balance.
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Payment method</label>
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value as PaymentMethod)}
              className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            >
              {PAYMENT_METHODS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Date received</label>
            <input
              type="date"
              required
              value={paidDate}
              onChange={(e) => setPaidDate(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">
            Reference / receipt no. (optional)
          </label>
          <input
            type="text"
            value={referenceNumber}
            onChange={(e) => setReferenceNumber(e.target.value)}
            maxLength={SCHEMA_LIMITS.referenceMax}
            placeholder="e.g. OR #1042 or Cash handed in lobby"
            className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">
            Management remarks (optional)
          </label>
          <textarea
            rows={3}
            value={remarks}
            onChange={(e) => setRemarks(e.target.value)}
            maxLength={SCHEMA_LIMITS.notesMax}
            placeholder="e.g. Paid cash directly to building admin, waived late fee, or verified via bank SMS."
            className="w-full p-3.5 rounded-xl bg-white border border-slate-200 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>

        <p className="text-xs text-slate-500 leading-relaxed">
          {isPartial
            ? 'This records a partial payment marked "no proof attached," updates the remaining balance, and notifies the tenant if linked.'
            : isOverpay
              ? 'This settles the bill, records the overpayment as advance credit on the lease, and notifies the tenant if linked.'
              : 'This marks the bill as paid immediately, creates a verified payment entry marked "no proof attached," and notifies the tenant if their account is linked.'}
        </p>

        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="min-h-[44px] px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
          >
            {saving
              ? 'Recording...'
              : isPartial
                ? 'Record Partial Payment'
                : 'Confirm & Mark Paid'}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
