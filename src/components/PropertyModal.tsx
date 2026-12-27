import React, { useEffect, useState } from 'react';
import { arrayUnion, doc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { Trash2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SCHEMA_LIMITS, type Property, type UserProfile } from '../types';
import {
  CURRENCIES,
  PROPERTY_IMAGES,
  clampStr,
  generateSafeId,
  isOwnerOrAdminRole,
  resolvePropertyImagePath,
} from '../utils/format';
import { BottomSheet } from './BottomSheet';

interface PropertyModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  existing?: Property | null;
  onSaved: (property: Property) => void;
  onRequestDelete?: (property: Property) => void;
}

export const PropertyModal: React.FC<PropertyModalProps> = ({
  open,
  onClose,
  currentUser,
  existing,
  onSaved,
  onRequestDelete,
}) => {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [description, setDescription] = useState('');
  const [totalUnits, setTotalUnits] = useState('6');
  const [currency, setCurrency] = useState('PHP');
  const [paymentInstructions, setPaymentInstructions] = useState('');
  const [imagePath, setImagePath] = useState(PROPERTY_IMAGES[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (existing) {
      setName(existing.name);
      setAddress(existing.address);
      setDescription(existing.description);
      setTotalUnits(String(existing.totalUnits));
      setCurrency(existing.currency);
      setPaymentInstructions(existing.paymentInstructions);
      setImagePath(resolvePropertyImagePath(existing.imagePath));
    } else {
      setName('');
      setAddress('');
      setDescription('');
      setTotalUnits('6');
      setCurrency('PHP');
      setPaymentInstructions('');
      setImagePath(PROPERTY_IMAGES[0]);
    }
    setError(null);
  }, [existing, open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanName = clampStr(name, SCHEMA_LIMITS.propertyNameMax);
    const cleanAddress = clampStr(address, SCHEMA_LIMITS.addressMax);
    const unitsNum = Math.max(1, Math.min(500, Math.round(Number(totalUnits) || 1)));
    if (!cleanName || !cleanAddress) {
      setError('Property name and address are required.');
      return;
    }

    if (!existing && !isOwnerOrAdminRole(currentUser.role)) {
      setError('Only owners and admins can create new properties.');
      return;
    }

    setSaving(true);
    try {
      if (existing) {
        const ref = doc(db, 'properties', existing.id);
        const basePayload = {
          name: cleanName,
          address: cleanAddress,
          description: clampStr(description, SCHEMA_LIMITS.descriptionMax),
          totalUnits: unitsNum,
          currency,
          paymentInstructions: clampStr(paymentInstructions, SCHEMA_LIMITS.paymentInstructionsMax),
          imagePath,
          updatedAt: serverTimestamp(),
        };
        const updatePayload = isOwnerOrAdminRole(currentUser.role)
          ? { ...basePayload, managerIds: existing.managerIds }
          : basePayload;
        await updateDoc(ref, updatePayload);
        onSaved({
          ...existing,
          ...basePayload,
          managerIds: existing.managerIds,
          updatedAt: existing.updatedAt,
        });
      } else {
        const id = generateSafeId('prop');
        const ref = doc(db, 'properties', id);
        const docData: Property = {
          id,
          name: cleanName,
          address: cleanAddress,
          description: clampStr(description, SCHEMA_LIMITS.descriptionMax),
          totalUnits: unitsNum,
          currency,
          paymentInstructions: clampStr(paymentInstructions, SCHEMA_LIMITS.paymentInstructionsMax),
          imagePath,
          ownerId: currentUser.uid,
          managerIds: [],
        };
        const batch = writeBatch(db);
        batch.set(ref, {
          ...docData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.update(doc(db, 'users', currentUser.uid), {
          assignedPropertyIds: arrayUnion(id),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
        onSaved(docData);
      }
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, existing ? OperationType.UPDATE : OperationType.CREATE, 'properties');
      }
      setError(err instanceof Error ? err.message : 'Could not save property.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={existing ? 'Edit Property' : 'Add Apartment Property'}
      subtitle="Add building details and where tenants should send rent payments."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">Property name</label>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={SCHEMA_LIMITS.propertyNameMax}
            placeholder="e.g. Maplewood Residences"
            className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">Full address</label>
          <input
            type="text"
            required
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            maxLength={SCHEMA_LIMITS.addressMax}
            placeholder="128 Oak Street, Makati City"
            className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Total units</label>
            <input
              type="number"
              min={1}
              max={500}
              required
              value={totalUnits}
              onChange={(e) => setTotalUnits(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Currency</label>
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            >
              {CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">
            Payment instructions shown to tenants
          </label>
          <textarea
            rows={3}
            value={paymentInstructions}
            onChange={(e) => setPaymentInstructions(e.target.value)}
            maxLength={SCHEMA_LIMITS.paymentInstructionsMax}
            placeholder="e.g. GCash: 0917-123-4567 (Juan Cruz) or BPI Savings 1234-5678-90. Include unit number in notes."
            className="w-full p-3.5 rounded-xl bg-white border border-slate-200 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">Short description (optional)</label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={SCHEMA_LIMITS.descriptionMax}
            placeholder="4-storey apartment building with parking slots"
            className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">Cover photo</label>
          <div className="grid grid-cols-3 gap-2.5">
            {PROPERTY_IMAGES.map((img, i) => (
              <button
                key={img}
                type="button"
                onClick={() => setImagePath(img)}
                className={`relative aspect-[4/3] rounded-xl overflow-hidden border-2 transition-all cursor-pointer ${
                  imagePath === img ? 'border-[#14532D] ring-2 ring-[#14532D]/20' : 'border-transparent opacity-80 hover:opacity-100'
                }`}
              >
                <img
                  src={img}
                  alt={`Property cover option ${i + 1}`}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2">
          <div>
            {existing && isOwnerOrAdminRole(currentUser.role) && onRequestDelete && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRequestDelete(existing);
                }}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-3 rounded-xl text-sm font-medium text-[#B91C1C] hover:bg-red-50 transition-colors cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                Delete Property
              </button>
            )}
          </div>
          <div className="flex items-center gap-2.5 ml-auto">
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
              {saving ? 'Saving...' : existing ? 'Save Changes' : 'Create Property'}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
};
