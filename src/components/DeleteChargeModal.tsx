import React, { useState } from 'react';
import { doc, writeBatch } from 'firebase/firestore';
import { deleteObject, ref as storageRef } from 'firebase/storage';
import { Trash2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType, storage } from '../firebase';
import type { Charge, Payment } from '../types';
import { formatCurrency, formatShortDate } from '../utils/format';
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
  const protectedCharges = chargesToDelete.filter(
    (c) => c.status === 'paid' || c.status === 'pending_verification',
  );
  const blockedByRole = !canDeleteProtected && protectedCharges.length > 0;
  const totalAmount = chargesToDelete.reduce((sum, c) => sum + c.amount, 0);
  const primaryCurrency = chargesToDelete[0].currency || 'PHP';
  const isSingle = chargesToDelete.length === 1;
  const single = chargesToDelete[0];

  const handleConfirm = async () => {
    if (blockedByRole) return;
    setError(null);
    setDeleting(true);

    try {
      const refsToDelete = chargesToDelete.map((c) => doc(db, 'charges', c.id));
      const storageCleanups: Promise<void>[] = [];

      if (canDeleteProtected) {
        for (const p of linkedPayments) {
          refsToDelete.push(doc(db, 'payments', p.id));
          if (p.hasInlineProof) {
            refsToDelete.push(doc(db, 'proofAssets', p.id));
          }
          if (p.proofUrl) {
            if (p.tenantUid && p.propertyId) {
              storageCleanups.push(
                deleteObject(storageRef(storage, `proofs/${p.tenantUid}/${p.propertyId}/${p.id}/receipt.jpg`)).catch(() => undefined),
              );
            }
            storageCleanups.push(
              deleteObject(storageRef(storage, `proofs/${p.id}/receipt.jpg`)).catch(() => undefined),
            );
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

      // If any linked payment was somehow on a deleted charge without deleting notifications, keep things safe
      if (storageCleanups.length > 0) {
        void Promise.allSettled(storageCleanups);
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

        {blockedByRole && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-sm text-amber-900">
            {protectedCharges.length === 1
              ? 'This bill is paid or awaiting proof review. Only Owners and Admins can delete it.'
              : `${protectedCharges.length} selected bills are paid or awaiting proof review. Deselect them or ask an Owner/Admin to delete them.`}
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
            {linkedPayments.length === 1 ? 'payment record / proof' : 'payment records / proofs'} will also be permanently deleted.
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
            disabled={deleting || blockedByRole}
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
