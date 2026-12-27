import React, { useEffect, useState } from 'react';
import { doc, getDoc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { CheckCircle2, FileText, XCircle } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SCHEMA_LIMITS, type Charge, type Lease, type Payment, type UserProfile } from '../types';
import {
  clampStr,
  formatCurrency,
  formatMethodLabel,
  formatShortDate,
  generateSafeId,
  getChargeAmountPaid,
  isStaffRole,
  roundMoney,
} from '../utils/format';
import { applyAvailableCreditToLeaseBills } from '../utils/credit';
import { BottomSheet } from './BottomSheet';

interface ProofReviewModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  payment: Payment | null;
  onUpdated: (payment: Payment, autoCreditApplied?: number) => void;
}

export const ProofReviewModal: React.FC<ProofReviewModalProps> = ({
  open,
  onClose,
  currentUser,
  payment,
  onUpdated,
}) => {
  const [imageSrc, setImageSrc] = useState<string>('');
  const [loadingImage, setLoadingImage] = useState(false);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRejecting(false);
    setReason('');
    setError(null);
    setImageSrc('');
    setImageLoadFailed(false);

    if (!open || !payment) return;

    if (payment.proofUrl) {
      setImageSrc(payment.proofUrl);
      return;
    }

    if (payment.hasInlineProof) {
      setLoadingImage(true);
      getDoc(doc(db, 'proofAssets', payment.id))
        .then((snap) => {
          if (snap.exists()) {
            setImageSrc(String(snap.data().dataUrl || ''));
          }
        })
        .catch((err) => {
          console.error('Could not load proof asset:', err);
        })
        .finally(() => setLoadingImage(false));
    }
  }, [open, payment]);

  if (!payment) return null;

  const canReview = isStaffRole(currentUser.role) && payment.status === 'pending';

  const handleDecision = async (decision: 'accepted' | 'rejected') => {
    setError(null);
    const cleanReason = clampStr(reason, SCHEMA_LIMITS.notesMax);
    if (decision === 'rejected' && !cleanReason) {
      setError('Please enter a brief reason so the tenant knows what to resubmit.');
      return;
    }

    setSaving(true);
    try {
      const outcome = await runTransaction(db, async (tx) => {
        const payRef = doc(db, 'payments', payment.id);
        const chgRef = doc(db, 'charges', payment.chargeId);
        const leaseRef = doc(db, 'leases', payment.leaseId);

        const paySnap = await tx.get(payRef);
        const chgSnap = await tx.get(chgRef);
        const leaseSnap = await tx.get(leaseRef);

        if (!paySnap.exists()) {
          throw new Error('This payment record no longer exists.');
        }
        const livePayment = paySnap.data() as Payment;
        if (livePayment.status !== 'pending') {
          throw new Error('This payment has already been reviewed by another staff member.');
        }
        if (!chgSnap.exists()) {
          throw new Error('The linked bill no longer exists.');
        }

        const liveCharge = chgSnap.data() as Charge;
        const currentPaid = getChargeAmountPaid(liveCharge);
        const currentBalance = Math.max(0, roundMoney(liveCharge.amount - currentPaid));

        let appliedAmount = 0;
        let creditAmount = 0;
        let nextChargeStatus: Charge['status'];
        let nextAmountPaid = currentPaid;
        let nextBalance = currentBalance;

        if (decision === 'accepted') {
          appliedAmount = roundMoney(Math.min(livePayment.amount, currentBalance));
          creditAmount = roundMoney(Math.max(0, livePayment.amount - currentBalance));
          nextAmountPaid = roundMoney(currentPaid + appliedAmount);
          nextBalance = Math.max(0, roundMoney(liveCharge.amount - nextAmountPaid));
          nextChargeStatus = nextBalance <= 0 ? 'paid' : nextAmountPaid > 0 ? 'partially_paid' : 'unpaid';

          if (creditAmount > 0 && leaseSnap.exists()) {
            const liveLease = leaseSnap.data() as Lease;
            const prevCredit = typeof liveLease.creditBalance === 'number' ? liveLease.creditBalance : 0;
            tx.update(leaseRef, {
              creditBalance: roundMoney(prevCredit + creditAmount),
              updatedAt: serverTimestamp(),
            });
          }
        } else {
          nextChargeStatus = currentPaid > 0 && currentBalance > 0 ? 'partially_paid' : 'rejected';
        }

        tx.update(payRef, {
          status: decision,
          reviewedByUid: currentUser.uid,
          reviewedByName: currentUser.fullName,
          rejectionReason: decision === 'rejected' ? cleanReason : '',
          appliedAmount,
          creditAmount,
          updatedAt: serverTimestamp(),
        });

        tx.update(chgRef, {
          status: nextChargeStatus,
          amountPaid: nextAmountPaid,
          balance: nextBalance,
          updatedAt: serverTimestamp(),
        });

        const notifId = generateSafeId('ntf');
        const acceptedDetail =
          creditAmount > 0
            ? ` Applied ${formatCurrency(appliedAmount, livePayment.currency)} and added ${formatCurrency(creditAmount, livePayment.currency)} as advance credit.`
            : nextBalance > 0
              ? ` Remaining balance: ${formatCurrency(nextBalance, livePayment.currency)}.`
              : ' This bill is now paid in full.';

        tx.set(doc(db, 'notifications', notifId), {
          id: notifId,
          recipientUid: livePayment.tenantUid,
          senderUid: currentUser.uid,
          senderName: currentUser.fullName,
          type: decision === 'accepted' ? 'payment_accepted' : 'payment_rejected',
          title:
            decision === 'accepted'
              ? `Payment accepted: ${livePayment.chargeTitle}`
              : `Payment rejected: ${livePayment.chargeTitle}`,
          body: clampStr(
            decision === 'accepted'
              ? `Your ${formatCurrency(livePayment.amount, livePayment.currency)} payment for ${livePayment.unitLabel} was verified by ${currentUser.fullName}.${acceptedDetail}`
              : `Your proof for ${livePayment.chargeTitle} was rejected by ${currentUser.fullName}. Reason: ${cleanReason}`,
            SCHEMA_LIMITS.notifBodyMax,
          ),
          relatedId: livePayment.chargeId,
          read: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        return { appliedAmount, creditAmount };
      });

      let autoCreditApplied = 0;
      if (decision === 'accepted' && outcome.creditAmount > 0) {
        try {
          const appliedRes = await applyAvailableCreditToLeaseBills({
            propertyId: payment.propertyId,
            leaseId: payment.leaseId,
            currentUser,
            source: 'manual_apply',
          });
          autoCreditApplied = appliedRes.totalApplied;
        } catch (creditErr) {
          console.warn('Could not auto-apply advance credit to existing unpaid bills:', creditErr);
        }
      }

      onUpdated(
        {
          ...payment,
          status: decision,
          reviewedByUid: currentUser.uid,
          reviewedByName: currentUser.fullName,
          rejectionReason: decision === 'rejected' ? cleanReason : '',
          appliedAmount: outcome.appliedAmount,
          creditAmount: outcome.creditAmount,
        },
        autoCreditApplied,
      );
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.UPDATE, `payments/${payment.id}`);
        setError('This payment was already reviewed or you lack permission for this property.');
      } else {
        setError(err instanceof Error ? err.message : 'Could not update payment verification.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Payment Proof Details"
      subtitle={`${payment.unitLabel} · ${payment.tenantName}`}
      maxWidthClass="sm:max-w-xl"
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        {/* Receipt preview */}
        {loadingImage ? (
          <div className="h-52 rounded-xl bg-slate-100 flex items-center justify-center text-sm text-slate-500">
            Loading receipt image...
          </div>
        ) : imageSrc && !imageLoadFailed ? (
          <div className="rounded-xl border border-slate-200 bg-slate-950/5 overflow-hidden">
            <img
              src={imageSrc}
              alt={`Proof of payment for ${payment.chargeTitle}`}
              referrerPolicy="no-referrer"
              onError={() => {
                if (payment.hasInlineProof && !imageSrc.startsWith('data:')) {
                  setLoadingImage(true);
                  getDoc(doc(db, 'proofAssets', payment.id))
                    .then((snap) => {
                      if (snap.exists() && snap.data().dataUrl) {
                        setImageSrc(String(snap.data().dataUrl));
                      } else {
                        setImageLoadFailed(true);
                      }
                    })
                    .catch(() => setImageLoadFailed(true))
                    .finally(() => setLoadingImage(false));
                } else {
                  setImageLoadFailed(true);
                }
              }}
              className="w-full max-h-[420px] object-contain"
            />
          </div>
        ) : imageLoadFailed ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 flex items-center gap-3 text-sm text-amber-900">
            <FileText className="w-5 h-5 text-amber-600 shrink-0" />
            <span>
              This older receipt image could not be loaded right now. Verify using the reference number below.
            </span>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 flex items-center gap-3 text-sm text-slate-600">
            <FileText className="w-5 h-5 text-slate-400 shrink-0" />
            <span>
              {payment.reviewedByName && payment.status === 'accepted'
                ? `Declared paid manually by ${payment.reviewedByName} (no proof uploaded).`
                : 'No image attached. Verify using the reference number below.'}
            </span>
          </div>
        )}

        {/* Structured metadata rows */}
        <dl className="divide-y divide-slate-100 border border-slate-200/80 rounded-xl px-4 text-sm">
          <div className="flex items-center justify-between py-2.5 gap-4">
            <dt className="text-slate-500">Charge</dt>
            <dd className="font-medium text-slate-900 text-right">{payment.chargeTitle}</dd>
          </div>
          <div className="flex items-center justify-between py-2.5 gap-4">
            <dt className="text-slate-500">Amount submitted</dt>
            <dd className="font-mono font-semibold text-slate-900 tabular-nums">
              {formatCurrency(payment.amount, payment.currency)}
            </dd>
          </div>
          {payment.status === 'accepted' && typeof payment.appliedAmount === 'number' && payment.appliedAmount !== payment.amount && (
            <div className="flex items-center justify-between py-2.5 gap-4">
              <dt className="text-slate-500">Applied to bill</dt>
              <dd className="font-mono font-medium text-slate-900 tabular-nums">
                {formatCurrency(payment.appliedAmount, payment.currency)}
              </dd>
            </div>
          )}
          {payment.status === 'accepted' && typeof payment.creditAmount === 'number' && payment.creditAmount > 0 && (
            <div className="flex items-center justify-between py-2.5 gap-4">
              <dt className="text-slate-500">Advance credit added</dt>
              <dd className="font-mono font-semibold text-[#166534] tabular-nums">
                +{formatCurrency(payment.creditAmount, payment.currency)}
              </dd>
            </div>
          )}
          <div className="flex items-center justify-between py-2.5 gap-4">
            <dt className="text-slate-500">Method</dt>
            <dd className="text-slate-900">{formatMethodLabel(payment.method)}</dd>
          </div>
          <div className="flex items-center justify-between py-2.5 gap-4">
            <dt className="text-slate-500">Reference no.</dt>
            <dd className="font-mono text-slate-900">{payment.referenceNumber || '—'}</dd>
          </div>
          <div className="flex items-center justify-between py-2.5 gap-4">
            <dt className="text-slate-500">Date paid</dt>
            <dd className="text-slate-900">{formatShortDate(payment.paidDate)}</dd>
          </div>
          <div className="flex items-center justify-between py-2.5 gap-4">
            <dt className="text-slate-500">Status</dt>
            <dd
              className={`font-medium capitalize ${
                payment.status === 'accepted'
                  ? 'text-[#166534]'
                  : payment.status === 'rejected'
                    ? 'text-[#B91C1C]'
                    : 'text-[#B45309]'
              }`}
            >
              {payment.status === 'pending' ? 'Awaiting Review' : payment.status}
            </dd>
          </div>
          {payment.reviewedByName && (
            <div className="flex items-center justify-between py-2.5 gap-4">
              <dt className="text-slate-500">Reviewed by</dt>
              <dd className="text-slate-900">{payment.reviewedByName}</dd>
            </div>
          )}
        </dl>

        {payment.tenantNote && (
          <div className="rounded-xl bg-slate-50 p-3.5 text-sm text-slate-700">
            <span className="font-medium text-slate-900">
              {!payment.proofUrl && !payment.hasInlineProof && payment.reviewedByName
                ? 'Management remarks: '
                : 'Note / remarks: '}
            </span>
            {payment.tenantNote}
          </div>
        )}

        {payment.rejectionReason && (
          <div className="rounded-xl bg-red-50 border border-red-200 p-3.5 text-sm text-red-800">
            <span className="font-medium">Rejection reason: </span>
            {payment.rejectionReason}
          </div>
        )}

        {canReview && (
          <div className="pt-2 space-y-3">
            {rejecting ? (
              <div className="space-y-3 rounded-xl bg-red-50/70 border border-red-200 p-4">
                <label className="block text-sm font-medium text-red-900">
                  Reason for rejecting proof
                </label>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={SCHEMA_LIMITS.notesMax}
                  placeholder="e.g. Receipt is blurry, reference number not found, or amount does not match."
                  className="w-full p-3 rounded-xl bg-white border border-red-200 text-sm focus:outline-none focus:ring-2 focus:ring-red-300"
                />
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setRejecting(false)}
                    className="min-h-[42px] px-4 rounded-xl bg-white border border-slate-200 text-sm font-medium text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDecision('rejected')}
                    className="min-h-[42px] px-4 rounded-xl bg-[#B91C1C] text-white text-sm font-medium hover:bg-red-800 disabled:opacity-60 cursor-pointer"
                  >
                    {saving ? 'Rejecting...' : 'Confirm Reject'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setRejecting(true)}
                  className="min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl border border-red-200 bg-white text-[#B91C1C] text-sm font-medium hover:bg-red-50 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <XCircle className="w-4 h-4" />
                  Reject Proof
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleDecision('accepted')}
                  className="min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {saving ? 'Accepting...' : 'Accept Payment'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </BottomSheet>
  );
};
