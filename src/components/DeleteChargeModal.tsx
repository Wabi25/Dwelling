import React, { useState } from 'react';
import { collection, doc, getDoc, getDocs, query, where, writeBatch } from 'firebase/firestore';
import { Trash2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { Charge, Payment } from '../types';
import {
  formatCurrency,
  formatShortDate,
  getChargeAmountPaid,
  getChargeCreditApplied,
} from '../utils/format';
import { BottomSheet } from './BottomSheet';

interface DeleteChargeModalProps {
  open: boolean;
  onClose: () => void;
  chargesToDelete: Charge[];
  payments: Payment[];
  canDeleteProtected: boolean;
  onDeleted: (deletedIds: string[]) => void;
}

export const DeleteChargeModal: React.FC<DeleteChargeModalProps> = ({
  open,
  onClose,
  chargesToDelete,
  payments,
  canDeleteProtected,
  onDeleted,
}) => {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (chargesToDelete.length === 0) return null;

  const targetIds = new Set(chargesToDelete.map((c) => c.id));
  const linkedPayments = payments.filter((p) => targetIds.has(p.chargeId));
  const pendingPaymentChargeIds = new Set(
    payments.filter((p) => p.status === 'pending').map((p) => p.chargeId),
  );
  const blockedCharges = chargesToDelete.filter(
    (c) =>
      c.status === 'paid' ||
      c.status === 'partially_paid' ||
      c.status === 'pending_verification' ||
      getChargeAmountPaid(c) > 0 ||
      getChargeCreditApplied(c) > 0 ||
      pendingPaymentChargeIds.has(c.id) ||
      Boolean(c.splitPlanJson && c.splitPlanJson.trim()),
  );
  const blockedSplitCharges = chargesToDelete.filter((c) => Boolean(c.splitPlanJson && c.splitPlanJson.trim()));
  const blockedByIntegrity = blockedCharges.length > 0;
  const totalAmount = chargesToDelete.reduce((sum, c) => sum + c.amount, 0);
  const primaryCurrency = chargesToDelete[0].currency || 'PHP';
  const isSingle = chargesToDelete.length === 1;
  const single = chargesToDelete[0];

  const handleConfirm = async () => {
    if (blockedByIntegrity) return;
    setError(null);
    setDeleting(true);

    try {
      // Re-check live charge docs (blocks unfinished splits or newly paid/credited bills)
      const propIds = Array.from(new Set(chargesToDelete.map((c) => c.propertyId)));
      const liveSnaps = await Promise.all(
        chargesToDelete.map((c) => getDoc(doc(db, 'charges', c.id))),
      );
      for (const liveSnap of liveSnaps) {
        if (!liveSnap.exists()) continue;
        const live = liveSnap.data() as Charge;
        if (live.splitPlanJson && live.splitPlanJson.trim()) {
          setError(
            'This bill has an unfinished equal split and cannot be deleted. Finish the split first.',
          );
          setDeleting(false);
          return;
        }
        if (
          live.status === 'paid' ||
          live.status === 'partially_paid' ||
          live.status === 'pending_verification' ||
          getChargeAmountPaid(live) > 0 ||
          getChargeCreditApplied(live) > 0
        ) {
          setError(
            'One or more selected bills now have a payment, applied advance credit, or pending verification and cannot be deleted.',
          );
          setDeleting(false);
          return;
        }
      }

      // Re-check Firestore for any payment or pending proof not in the loaded page
      const paymentMap = new Map<string, Payment>();
      for (const p of linkedPayments) paymentMap.set(p.id, p);

      for (const propId of propIds) {
        const cIds = chargesToDelete.filter((c) => c.propertyId === propId).map((c) => c.id);
        for (let i = 0; i < cIds.length; i += 30) {
          const slice = cIds.slice(i, i + 30);
          const snap = await getDocs(
            query(
              collection(db, 'payments'),
              where('propertyId', '==', propId),
              where('chargeId', 'in', slice),
            ),
          );
          for (const d of snap.docs) {
            paymentMap.set(d.id, d.data() as Payment);
          }
        }
      }

      const blockingPayment = Array.from(paymentMap.values()).find(
        (p) => p.status === 'pending' || p.status === 'accepted',
      );
      if (blockingPayment) {
        setError(
          blockingPayment.status === 'pending'
            ? 'This bill has a pending payment awaiting review. Review (reject) it before deleting this bill.'
            : 'This bill has an accepted payment and cannot be deleted until payment reversals are supported.',
        );
        setDeleting(false);
        return;
      }

      const refsToDelete = chargesToDelete.map((c) => doc(db, 'charges', c.id));
      if (canDeleteProtected) {
        for (const p of paymentMap.values()) {
          refsToDelete.push(doc(db, 'payments', p.id));
          if (p.hasInlineProof) {
            refsToDelete.push(doc(db, 'proofAssets', p.id));
          }
        }
      }

      const CHUNK_SIZE = 400;
      for (let i = 0; i < refsToDelete.length; i += CHUNK_SIZE) {
        const batch = writeBatch(db);
        const chunk = refsToDelete.slice(i, i + CHUNK_SIZE);
        for (const ref of chunk) {
          batch.delete(ref);
        }
        await batch.commit();
      }

      onDeleted(chargesToDelete.map((c) => c.id));
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.DELETE, isSingle ? `charges/${single.id}` : 'charges');
      }
      setError(err instanceof Error ? err.message : 'Could not delete bill.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={() => !deleting && onClose()}
      title={isSingle ? 'Delete Bill?' : `Delete ${chargesToDelete.length} Bills?`}
      subtitle={
        isSingle
          ? `${single.unitLabel} · ${single.tenantName}`
          : `${chargesToDelete.length} selected bills totaling ${formatCurrency(totalAmount, primaryCurrency)}`
      }
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        {blockedByIntegrity && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-sm text-amber-900">
            {blockedSplitCharges.length > 0
              ? blockedSplitCharges.length === 1
                ? 'This bill has an unfinished equal split and cannot be deleted. Finish the split first so shares are not left orphaned.'
                : `${blockedSplitCharges.length} selected bills have an unfinished equal split and cannot be deleted. Deselect them or finish the split first.`
              : blockedCharges.length === 1
                ? 'This bill cannot be deleted because it has a payment, applied advance credit, or a pending payment awaiting review. Reversals are not yet supported.'
                : `${blockedCharges.length} selected bills have a payment, applied advance credit, or a pending payment awaiting review. Deselect them before deleting.`}
          </div>
        )}

        {isSingle ? (
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4 flex items-center justify-between gap-3 text-sm">
            <div className="min-w-0">
              <p className="font-medium text-slate-900 truncate">{single.title}</p>
              <p className="text-xs text-slate-500 mt-0.5">
                {single.propertyName} · Due {formatShortDate(single.dueDate)}
              </p>
            </div>
            <span className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">
              {formatCurrency(single.amount, single.currency)}
            </span>
          </div>
        ) : (
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 max-h-44 overflow-y-auto divide-y divide-slate-200/60">
            {chargesToDelete.map((c) => (
              <div key={c.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <p className="font-medium text-slate-900 truncate">
                    {c.unitLabel} · {c.title}
                  </p>
                  <p className="text-slate-500 truncate">
                    {c.tenantName} · {c.status}
                  </p>
                </div>
                <span className="font-mono font-medium text-slate-900 tabular-nums shrink-0">
                  {formatCurrency(c.amount, c.currency)}
                </span>
              </div>
            ))}
          </div>
        )}

        <p className="text-sm text-slate-600 leading-relaxed">
          {isSingle
            ? 'This permanently erases the bill from both management and tenant accounts. This cannot be undone.'
            : `This permanently erases ${chargesToDelete.length} bills from management and tenant accounts. This cannot be undone.`}
        </p>

        {linkedPayments.length > 0 && canDeleteProtected && (
          <div className="rounded-xl bg-red-50/70 border border-red-200/80 p-3.5 text-xs text-red-900">
            <strong>{linkedPayments.length}</strong> attached{' '}
            {linkedPayments.length === 1 ? 'payment record / proof' : 'payment records / proofs'} will also be permanently deleted. Issued payment receipts are kept permanently for audit records.
          </div>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            disabled={deleting}
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={deleting || blockedByIntegrity}
            onClick={() => void handleConfirm()}
            className="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 rounded-xl bg-[#B91C1C] text-white text-sm font-medium hover:bg-red-800 disabled:opacity-60 transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            {deleting
              ? 'Deleting...'
              : isSingle
                ? 'Erase Bill'
                : `Erase ${chargesToDelete.length} Bills`}
          </button>
        </div>
      </div>
    </BottomSheet>
  );
};
