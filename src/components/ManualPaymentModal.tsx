import React, { useEffect, useState } from 'react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { CheckCircle2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  SCHEMA_LIMITS,
  type Charge,
  type Payment,
  type PaymentMethod,
  type UserProfile,
} from '../types';
import {
  clampStr,
  formatCurrency,
  formatMethodLabel,
  generateSafeId,
  PAYMENT_METHODS,
  todayISO,
} from '../utils/format';
import { BottomSheet } from './BottomSheet';

interface ManualPaymentModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  charge: Charge | null;
  onRecorded: (payment: Payment, charge: Charge) => void;
}

export const ManualPaymentModal: React.FC<ManualPaymentModalProps> = ({
  open,
  onClose,
  currentUser,
  charge,
  onRecorded,
}) => {
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [paidDate, setPaidDate] = useState(todayISO());
  const [referenceNumber, setReferenceNumber] = useState('');
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !charge) return;
    setMethod('cash');
    setPaidDate(todayISO());
    setReferenceNumber('');
    setRemarks('');
    setError(null);
  }, [open, charge]);

  if (!charge) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!paidDate) {
      setError('Please select the payment date.');
      return;
    }

    setSaving(true);
    try {
      const paymentId = generateSafeId('pay');
      const cleanRef = clampStr(referenceNumber, SCHEMA_LIMITS.referenceMax);
      const cleanRemarks = clampStr(
        remarks || `Marked paid manually by ${currentUser.fullName} (no proof uploaded).`,
        SCHEMA_LIMITS.notesMax,
      );

      const paymentData: Payment = {
        id: paymentId,
        chargeId: charge.id,
        chargeTitle: charge.title,
        leaseId: charge.leaseId,
        propertyId: charge.propertyId,
        propertyName: charge.propertyName,
        unitLabel: charge.unitLabel,
        tenantUid: charge.tenantUid || '',
        tenantName: charge.tenantName,
        amount: charge.amount,
        currency: charge.currency,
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
      };

      const nextChargeNotes = remarks.trim()
        ? clampStr(
            charge.notes ? `${charge.notes} | Paid note: ${remarks.trim()}` : remarks.trim(),
            SCHEMA_LIMITS.notesMax,
          )
        : charge.notes;

      const batch = writeBatch(db);
      batch.set(doc(db, 'payments', paymentId), {
        ...paymentData,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.update(doc(db, 'charges', charge.id), {
        status: 'paid',
        latestPaymentId: paymentId,
        notes: nextChargeNotes,
        updatedAt: serverTimestamp(),
      });

      if (charge.tenantUid) {
        const notifId = generateSafeId('ntf');
        batch.set(doc(db, 'notifications', notifId), {
          id: notifId,
          recipientUid: charge.tenantUid,
          senderUid: currentUser.uid,
          senderName: currentUser.fullName,
          type: 'payment_accepted',
          title: `Payment recorded: ${charge.title}`,
          body: `${currentUser.fullName} manually marked your ${formatCurrency(charge.amount, charge.currency)} bill for ${charge.unitLabel} as paid via ${formatMethodLabel(method)}${remarks.trim() ? `. Remarks: ${remarks.trim()}` : '.'}`,
          relatedId: charge.id,
          read: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();

      onRecorded(paymentData, {
        ...charge,
        status: 'paid',
        latestPaymentId: paymentId,
        notes: nextChargeNotes,
      });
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
      title="Declare Paid Manually"
      subtitle={`${charge.title} · ${charge.unitLabel} (${charge.tenantName})`}
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="rounded-xl bg-[#F0FDF4] border border-emerald-200/80 p-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#14532D]">Amount to settle (no proof required)</p>
            <p className="mt-0.5 font-mono text-xl font-semibold text-[#14532D] tabular-nums">
              {formatCurrency(charge.amount, charge.currency)}
            </p>
          </div>
          <CheckCircle2 className="w-6 h-6 text-[#14532D] shrink-0" />
        </div>

        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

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
          This marks the bill as paid immediately, creates a verified payment entry marked &ldquo;no proof attached,&rdquo; and notifies the tenant if their account is linked.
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
            {saving ? 'Recording...' : 'Confirm & Mark Paid'}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
