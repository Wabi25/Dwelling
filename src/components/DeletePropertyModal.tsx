import React, { useState } from 'react';
import { collection, doc, getDocs, query, where, writeBatch } from 'firebase/firestore';
import { deleteObject, ref as storageRef } from 'firebase/storage';
import { Trash2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType, storage } from '../firebase';
import type { Charge, Lease, Payment, Property } from '../types';
import { BottomSheet } from './BottomSheet';

interface DeletePropertyModalProps {
  open: boolean;
  onClose: () => void;
  property: Property | null;
  leases: Lease[];
  charges: Charge[];
  payments: Payment[];
  onDeleted: (property: Property) => void;
}

export const DeletePropertyModal: React.FC<DeletePropertyModalProps> = ({
  open,
  onClose,
  property,
  leases,
  charges,
  payments,
  onDeleted,
}) => {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!property) return null;

  const leaseCount = leases.filter((l) => l.propertyId === property.id).length;
  const chargeCount = charges.filter((c) => c.propertyId === property.id).length;
  const paymentCount = payments.filter((p) => p.propertyId === property.id).length;

  const handleConfirmDelete = async () => {
    setError(null);
    setDeleting(true);

    try {
      const [leasesSnap, chargesSnap, paymentsSnap, tenantAccessSnap] = await Promise.all([
        getDocs(query(collection(db, 'leases'), where('propertyId', '==', property.id))),
        getDocs(query(collection(db, 'charges'), where('propertyId', '==', property.id))),
        getDocs(query(collection(db, 'payments'), where('propertyId', '==', property.id))),
        getDocs(collection(db, 'properties', property.id, 'tenantAccess')),
      ]);

      const refsToDelete = [
        ...leasesSnap.docs.map((d) => d.ref),
        ...chargesSnap.docs.map((d) => d.ref),
        ...paymentsSnap.docs.map((d) => d.ref),
        ...tenantAccessSnap.docs.map((d) => d.ref),
      ];

      // Also delete any inline proofAssets and best-effort clean Storage receipts
      const storageCleanups: Promise<void>[] = [];
      for (const pDoc of paymentsSnap.docs) {
        const data = pDoc.data() as Payment;
        if (data.hasInlineProof) {
          refsToDelete.push(doc(db, 'proofAssets', pDoc.id));
        }
        if (data.proofUrl) {
          if (data.tenantUid && data.propertyId) {
            storageCleanups.push(
              deleteObject(storageRef(storage, `proofs/${data.tenantUid}/${data.propertyId}/${pDoc.id}/receipt.jpg`)).catch(() => undefined),
            );
          }
          storageCleanups.push(
            deleteObject(storageRef(storage, `proofs/${pDoc.id}/receipt.jpg`)).catch(() => undefined),
          );
        }
      }

      // Include the property document itself last
      refsToDelete.push(doc(db, 'properties', property.id));

      // Commit in safe Firestore batch chunks (max 500 ops per batch)
      const CHUNK_SIZE = 400;
      for (let i = 0; i < refsToDelete.length; i += CHUNK_SIZE) {
        const batch = writeBatch(db);
        const chunk = refsToDelete.slice(i, i + CHUNK_SIZE);
        for (const ref of chunk) {
          batch.delete(ref);
        }
        await batch.commit();
      }

      if (storageCleanups.length > 0) {
        void Promise.allSettled(storageCleanups);
      }

      onDeleted(property);
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.DELETE, `properties/${property.id}`);
      }
      setError(err instanceof Error ? err.message : 'Could not delete property.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={() => !deleting && onClose()}
      title="Delete Property?"
      subtitle={property.name}
    >
      <div className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">
            {error}
          </div>
        )}

        <p className="text-sm text-slate-600 leading-relaxed">
          This will permanently delete <strong className="text-slate-900">{property.name}</strong> and all records attached to it. This action cannot be undone.
        </p>

        <div className="rounded-xl bg-red-50/70 border border-red-200/80 p-4 text-sm text-red-900 space-y-1">
          <p className="font-medium">Records to be removed:</p>
          <p className="text-xs text-red-800 tabular-nums">
            {leaseCount} {leaseCount === 1 ? 'tenant lease' : 'tenant leases'} · {chargeCount}{' '}
            {chargeCount === 1 ? 'charge' : 'charges'} · {paymentCount}{' '}
            {paymentCount === 1 ? 'payment proof' : 'payment proofs'}
          </p>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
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
            disabled={deleting}
            onClick={() => void handleConfirmDelete()}
            className="min-h-[44px] inline-flex items-center gap-2 px-5 rounded-xl bg-[#B91C1C] text-white text-sm font-medium hover:bg-red-800 disabled:opacity-60 transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            {deleting ? 'Deleting...' : 'Delete Property'}
          </button>
        </div>
      </div>
    </BottomSheet>
  );
};
