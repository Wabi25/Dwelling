import React, { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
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
  clampStr,
  formatCurrency,
  generateSafeId,
  getDaysUntilDue,
  getNextDueDateForDay,
} from '../utils/format';
import { BottomSheet } from './BottomSheet';

interface ChargeModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  leases: Lease[];
  defaultLeaseId?: string;
  onCreated: (charges: Charge[]) => void;
}

export const ChargeModal: React.FC<ChargeModalProps> = ({
  open,
  onClose,
  currentUser,
  leases,
  defaultLeaseId,
  onCreated,
}) => {
  const activeLeases = leases.filter((l) => l.status !== 'ended');
  const [scope, setScope] = useState<'single' | 'batch_rent'>('single');
  const [leaseId, setLeaseId] = useState('');
  const [category, setCategory] = useState<ChargeCategory>('rent');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [monthOffset, setMonthOffset] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const initialLease =
      activeLeases.find((l) => l.id === defaultLeaseId) || activeLeases[0];
    setScope('single');
    setLeaseId(initialLease?.id || '');
    setCategory('rent');
    setMonthOffset(0);
    if (initialLease) {
      const monthLabel = format(new Date(), 'MMMM yyyy');
      setTitle(`${monthLabel} Rent`);
      setAmount(String(initialLease.monthlyRent));
      setDueDate(getNextDueDateForDay(initialLease.dueDayOfMonth, 0));
    } else {
      setTitle('');
      setAmount('');
      setDueDate(getNextDueDateForDay(1, 0));
    }
    setNotes('');
    setError(null);
  }, [open, defaultLeaseId, leases.length]);

  const handleLeaseChange = (nextLeaseId: string) => {
    setLeaseId(nextLeaseId);
    const l = activeLeases.find((item) => item.id === nextLeaseId);
    if (l && category === 'rent') {
      setAmount(String(l.monthlyRent));
      setDueDate(getNextDueDateForDay(l.dueDayOfMonth, monthOffset));
    }
  };

  const handleCategoryChange = (nextCat: ChargeCategory) => {
    setCategory(nextCat);
    const l = activeLeases.find((item) => item.id === leaseId);
    const monthLabel = format(new Date(), 'MMMM yyyy');
    if (nextCat === 'rent') {
      setTitle(`${monthLabel} Rent`);
      if (l) setAmount(String(l.monthlyRent));
    } else {
      const catLabel = CHARGE_CATEGORIES.find((c) => c.value === nextCat)?.label || 'Charge';
      setTitle(`${monthLabel} ${catLabel}`);
      if (amount === String(l?.monthlyRent || '')) setAmount('');
    }
  };

  const targetMonthLabel = format(
    new Date(new Date().getFullYear(), new Date().getMonth() + monthOffset, 1),
    'MMMM yyyy',
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (activeLeases.length === 0) {
      setError('Add at least one tenant lease before creating charges.');
      return;
    }

    setSaving(true);
    try {
      const batch = writeBatch(db);
      const created: Charge[] = [];

      if (scope === 'batch_rent') {
        for (const lease of activeLeases) {
          if (lease.monthlyRent <= 0) continue;
          const id = generateSafeId('chg');
          const leaseDueDate = getNextDueDateForDay(lease.dueDayOfMonth, monthOffset);
          const days = getDaysUntilDue(leaseDueDate);
          const status: 'unpaid' | 'overdue' = days !== null && days < 0 ? 'overdue' : 'unpaid';
          const chargeData: Charge = {
            id,
            propertyId: lease.propertyId,
            propertyName: lease.propertyName,
            leaseId: lease.id,
            unitLabel: lease.unitLabel,
            tenantUid: lease.tenantUid,
            tenantName: lease.tenantName,
            tenantEmail: lease.tenantEmail,
            title: clampStr(`${targetMonthLabel} Rent`, SCHEMA_LIMITS.titleMax),
            category: 'rent',
            amount: lease.monthlyRent,
            currency: lease.currency,
            dueDate: leaseDueDate,
            notes: clampStr(notes, SCHEMA_LIMITS.notesMax),
            status,
            latestPaymentId: '',
            createdByUid: currentUser.uid,
          };
          batch.set(doc(db, 'charges', id), {
            ...chargeData,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          created.push(chargeData);

          if (lease.tenantUid) {
            const notifId = generateSafeId('ntf');
            batch.set(doc(db, 'notifications', notifId), {
              id: notifId,
              recipientUid: lease.tenantUid,
              senderUid: currentUser.uid,
              senderName: currentUser.fullName,
              type: 'charge_added',
              title: `New bill: ${chargeData.title}`,
              body: `${formatCurrency(chargeData.amount, chargeData.currency)} for ${lease.unitLabel} is due on ${leaseDueDate}.`,
              relatedId: id,
              read: false,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }
      } else {
        const lease = activeLeases.find((l) => l.id === leaseId);
        if (!lease) {
          setError('Please select a tenant unit.');
          setSaving(false);
          return;
        }
        const amt = Number(amount);
        if (Number.isNaN(amt) || amt <= 0) {
          setError('Amount must be greater than zero.');
          setSaving(false);
          return;
        }
        const cleanTitle = clampStr(title, SCHEMA_LIMITS.titleMax);
        if (!cleanTitle || !dueDate) {
          setError('Charge title and due date are required.');
          setSaving(false);
          return;
        }

        const id = generateSafeId('chg');
        const days = getDaysUntilDue(dueDate);
        const status: 'unpaid' | 'overdue' = days !== null && days < 0 ? 'overdue' : 'unpaid';
        const chargeData: Charge = {
          id,
          propertyId: lease.propertyId,
          propertyName: lease.propertyName,
          leaseId: lease.id,
          unitLabel: lease.unitLabel,
          tenantUid: lease.tenantUid,
          tenantName: lease.tenantName,
          tenantEmail: lease.tenantEmail,
          title: cleanTitle,
          category,
          amount: amt,
          currency: lease.currency,
          dueDate,
          notes: clampStr(notes, SCHEMA_LIMITS.notesMax),
          status,
          latestPaymentId: '',
          createdByUid: currentUser.uid,
        };
        batch.set(doc(db, 'charges', id), {
          ...chargeData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        created.push(chargeData);

        if (lease.tenantUid) {
          const notifId = generateSafeId('ntf');
          batch.set(doc(db, 'notifications', notifId), {
            id: notifId,
            recipientUid: lease.tenantUid,
            senderUid: currentUser.uid,
            senderName: currentUser.fullName,
            type: 'charge_added',
            title: `New charge: ${chargeData.title}`,
            body: `${formatCurrency(chargeData.amount, chargeData.currency)} for ${lease.unitLabel} is due on ${dueDate}.`,
            relatedId: id,
            read: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      if (created.length === 0) {
        setError('No active leases had a rent amount greater than zero.');
        setSaving(false);
        return;
      }

      await batch.commit();
      onCreated(created);
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.CREATE, 'charges');
      }
      setError(err instanceof Error ? err.message : 'Could not create charge.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Add Rent or Other Charge"
      subtitle="Bill an individual tenant or generate rent for all active units using each tenant's due date."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
          <button
            type="button"
            onClick={() => setScope('single')}
            className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors cursor-pointer ${
              scope === 'single' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Single Tenant
          </button>
          <button
            type="button"
            onClick={() => setScope('batch_rent')}
            className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors cursor-pointer ${
              scope === 'batch_rent' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All Units Rent
          </button>
        </div>

        {scope === 'batch_rent' ? (
          <div className="space-y-3">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Billing month</label>
              <div className="grid grid-cols-2 gap-2">
                {[0, 1].map((offset) => {
                  const lbl = format(
                    new Date(new Date().getFullYear(), new Date().getMonth() + offset, 1),
                    'MMMM yyyy',
                  );
                  return (
                    <button
                      key={offset}
                      type="button"
                      onClick={() => setMonthOffset(offset)}
                      className={`min-h-[44px] rounded-xl border text-sm font-medium cursor-pointer transition-colors ${
                        monthOffset === offset
                          ? 'border-[#14532D] bg-[#F0FDF4] text-[#14532D]'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 text-sm text-slate-600 leading-relaxed">
              This creates <strong className="text-slate-900">{activeLeases.filter((l) => l.monthlyRent > 0).length}</strong>{' '}
              rent bills for <strong className="text-slate-900">{targetMonthLabel}</strong>, automatically applying each tenant&apos;s individual monthly rate and due day.
            </div>
          </div>
        ) : (
          <>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Tenant & unit</label>
              <select
                required
                value={leaseId}
                onChange={(e) => handleLeaseChange(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
              >
                {activeLeases.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.unitLabel} — {l.tenantName} ({l.propertyName})
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Category</label>
                <select
                  value={category}
                  onChange={(e) => handleCategoryChange(e.target.value as ChargeCategory)}
                  className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                >
                  {CHARGE_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Due date</label>
                <input
                  type="date"
                  required
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Charge title</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={SCHEMA_LIMITS.titleMax}
                  placeholder="e.g. Water Utility"
                  className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Amount</label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                />
              </div>
            </div>
          </>
        )}

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">Notes / meter reading (optional)</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={SCHEMA_LIMITS.notesMax}
            placeholder="e.g. Previous reading 120 kWh, current 185 kWh"
            className="w-full p-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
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
              ? 'Creating...'
              : scope === 'batch_rent'
                ? `Generate ${targetMonthLabel} Rent`
                : 'Add Charge'}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
