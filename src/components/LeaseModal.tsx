import React, { useEffect, useState } from 'react';
import {
  arrayRemove,
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SCHEMA_LIMITS, type Lease, type Property, type UserProfile } from '../types';
import { clampStr, generateSafeId, normalizeEmail, ordinalDay, todayISO } from '../utils/format';
import { BottomSheet } from './BottomSheet';

interface LeaseModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  properties: Property[];
  defaultPropertyId?: string;
  existing?: Lease | null;
  knownUsers?: UserProfile[];
  onSaved: (lease: Lease) => void;
}

export const LeaseModal: React.FC<LeaseModalProps> = ({
  open,
  onClose,
  currentUser,
  properties,
  defaultPropertyId,
  existing,
  knownUsers = [],
  onSaved,
}) => {
  const [propertyId, setPropertyId] = useState('');
  const [unitLabel, setUnitLabel] = useState('');
  const [tenantName, setTenantName] = useState('');
  const [tenantEmail, setTenantEmail] = useState('');
  const [tenantPhone, setTenantPhone] = useState('');
  const [monthlyRent, setMonthlyRent] = useState('');
  const [dueDayOfMonth, setDueDayOfMonth] = useState('1');
  const [leaseStartDate, setLeaseStartDate] = useState(todayISO());
  const [leaseEndDate, setLeaseEndDate] = useState('');
  const [depositAmount, setDepositAmount] = useState('0');
  const [status, setStatus] = useState<'active' | 'ended' | 'pending_link'>('active');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (existing) {
      setPropertyId(existing.propertyId);
      setUnitLabel(existing.unitLabel);
      setTenantName(existing.tenantName);
      setTenantEmail(existing.tenantEmail);
      setTenantPhone(existing.tenantPhone);
      setMonthlyRent(String(existing.monthlyRent));
      setDueDayOfMonth(String(existing.dueDayOfMonth));
      setLeaseStartDate(existing.leaseStartDate);
      setLeaseEndDate(existing.leaseEndDate);
      setDepositAmount(String(existing.depositAmount));
      setStatus(existing.status);
    } else {
      setPropertyId(defaultPropertyId || properties[0]?.id || '');
      setUnitLabel('');
      setTenantName('');
      setTenantEmail('');
      setTenantPhone('');
      setMonthlyRent('');
      setDueDayOfMonth('5');
      setLeaseStartDate(todayISO());
      setLeaseEndDate('');
      setDepositAmount('0');
      setStatus('active');
    }
    setError(null);
  }, [existing, defaultPropertyId, properties, open]);

  const handleSelectKnownTenant = (uid: string) => {
    const match = knownUsers.find((u) => u.uid === uid);
    if (!match) return;
    setTenantName(match.fullName);
    setTenantEmail(match.email);
    setTenantPhone(match.phone || '');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const prop = properties.find((p) => p.id === propertyId);
    if (!prop) {
      setError('Please select a property.');
      return;
    }

    const cleanUnit = clampStr(unitLabel, SCHEMA_LIMITS.unitLabelMax);
    const cleanName = clampStr(tenantName, SCHEMA_LIMITS.fullNameMax);
    const cleanEmail = normalizeEmail(tenantEmail);
    const rent = Number(monthlyRent);
    const dueDay = Math.min(31, Math.max(1, Math.round(Number(dueDayOfMonth) || 1)));
    const deposit = Math.max(0, Number(depositAmount) || 0);

    if (!cleanUnit || !cleanName || !cleanEmail) {
      setError('Unit label, tenant name, and tenant email are required.');
      return;
    }
    if (Number.isNaN(rent) || rent < 0) {
      setError('Please enter a valid monthly rent amount.');
      return;
    }

    const matchedUser = knownUsers.find((u) => normalizeEmail(u.email) === cleanEmail);
    const resolvedUid = matchedUser?.uid || existing?.tenantUid || '';
    const resolvedStatus: 'active' | 'ended' | 'pending_link' =
      existing?.status === 'ended' || status === 'ended'
        ? 'ended'
        : resolvedUid
          ? 'active'
          : 'pending_link';

    setSaving(true);
    try {
      const batch = writeBatch(db);
      if (existing) {
        const ref = doc(db, 'leases', existing.id);
        const payload = {
          propertyName: prop.name,
          unitLabel: cleanUnit,
          tenantUid: resolvedUid,
          tenantEmail: cleanEmail,
          tenantName: cleanName,
          tenantPhone: clampStr(tenantPhone, SCHEMA_LIMITS.phoneMax),
          monthlyRent: rent,
          dueDayOfMonth: dueDay,
          leaseStartDate,
          leaseEndDate: leaseEndDate || '',
          depositAmount: deposit,
          status: resolvedStatus,
          currency: prop.currency,
          updatedAt: serverTimestamp(),
        };
        batch.update(ref, payload);

        if (resolvedUid && resolvedStatus !== 'ended') {
          const accessRef = doc(db, 'properties', prop.id, 'tenantAccess', resolvedUid);
          const accessSnap = await getDoc(accessRef);
          if (accessSnap.exists()) {
            batch.update(accessRef, {
              leaseId: existing.id,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(accessRef, {
              propertyId: prop.id,
              tenantUid: resolvedUid,
              leaseId: existing.id,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          if (matchedUser?.role === 'tenant') {
            batch.update(doc(db, 'users', resolvedUid), {
              tenantPropertyIds: arrayUnion(prop.id),
              updatedAt: serverTimestamp(),
            });
          }
        } else if (resolvedStatus === 'ended' && existing.tenantUid) {
          const otherLeasesSnap = await getDocs(
            query(
              collection(db, 'leases'),
              where('propertyId', '==', prop.id),
              where('tenantUid', '==', existing.tenantUid),
            ),
          );
          const hasOtherActive = otherLeasesSnap.docs.some((d) => {
            if (d.id === existing.id) return false;
            return (d.data() as Lease).status !== 'ended';
          });
          if (!hasOtherActive) {
            batch.delete(doc(db, 'properties', prop.id, 'tenantAccess', existing.tenantUid));
            const prevUser = knownUsers.find((u) => u.uid === existing.tenantUid);
            if (prevUser?.role === 'tenant') {
              batch.update(doc(db, 'users', existing.tenantUid), {
                tenantPropertyIds: arrayRemove(prop.id),
                updatedAt: serverTimestamp(),
              });
            }
          }
        }

        await batch.commit();
        onSaved({ ...existing, ...payload, updatedAt: existing.updatedAt });
      } else {
        const id = generateSafeId('lease');
        const ref = doc(db, 'leases', id);
        const docData: Lease = {
          id,
          propertyId: prop.id,
          propertyName: prop.name,
          unitLabel: cleanUnit,
          tenantUid: resolvedUid,
          tenantEmail: cleanEmail,
          tenantName: cleanName,
          tenantPhone: clampStr(tenantPhone, SCHEMA_LIMITS.phoneMax),
          monthlyRent: rent,
          dueDayOfMonth: dueDay,
          leaseStartDate,
          leaseEndDate: leaseEndDate || '',
          depositAmount: deposit,
          status: resolvedStatus,
          currency: prop.currency,
          createdByUid: currentUser.uid,
        };
        batch.set(ref, {
          ...docData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (resolvedUid && resolvedStatus !== 'ended') {
          const accessRef = doc(db, 'properties', prop.id, 'tenantAccess', resolvedUid);
          const accessSnap = await getDoc(accessRef);
          if (accessSnap.exists()) {
            batch.update(accessRef, {
              leaseId: id,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(accessRef, {
              propertyId: prop.id,
              tenantUid: resolvedUid,
              leaseId: id,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          if (matchedUser?.role === 'tenant') {
            batch.update(doc(db, 'users', resolvedUid), {
              tenantPropertyIds: arrayUnion(prop.id),
              updatedAt: serverTimestamp(),
            });
          }
        }

        await batch.commit();
        onSaved(docData);
      }
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, existing ? OperationType.UPDATE : OperationType.CREATE, 'leases');
      }
      setError(err instanceof Error ? err.message : 'Could not save tenant lease.');
    } finally {
      setSaving(false);
    }
  };

  const tenantUsers = knownUsers.filter((u) => u.role === 'tenant');

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={existing ? 'Edit Tenant & Lease' : 'Add Tenant to Property'}
      subtitle="Each tenant has their own unit, monthly rent, and recurring due date."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        {!existing && tenantUsers.length > 0 && (
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">
              Quick-fill from registered tenant (optional)
            </label>
            <select
              defaultValue=""
              onChange={(e) => handleSelectKnownTenant(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            >
              <option value="">Choose an existing account...</option>
              {tenantUsers.map((t) => (
                <option key={t.uid} value={t.uid}>
                  {t.fullName} · {t.email}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Property</label>
            <select
              required
              disabled={!!existing}
              value={propertyId}
              onChange={(e) => setPropertyId(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            >
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Unit / Room label</label>
            <input
              type="text"
              required
              value={unitLabel}
              onChange={(e) => setUnitLabel(e.target.value)}
              maxLength={SCHEMA_LIMITS.unitLabelMax}
              placeholder="e.g. Unit 204"
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Tenant full name</label>
            <input
              type="text"
              required
              value={tenantName}
              onChange={(e) => setTenantName(e.target.value)}
              maxLength={SCHEMA_LIMITS.fullNameMax}
              placeholder="e.g. Miguel Reyes"
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Tenant email</label>
            <input
              type="email"
              required
              value={tenantEmail}
              onChange={(e) => setTenantEmail(e.target.value)}
              maxLength={SCHEMA_LIMITS.emailMax}
              placeholder="tenant@email.com"
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
        </div>

        <p className="text-xs text-slate-500 -mt-2">
          If the tenant hasn&apos;t registered yet, their unit automatically links when they sign up with this exact email.
        </p>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Monthly rent</label>
            <input
              type="number"
              min={0}
              step="0.01"
              required
              value={monthlyRent}
              onChange={(e) => setMonthlyRent(e.target.value)}
              placeholder="12000"
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Due day of month</label>
            <select
              value={dueDayOfMonth}
              onChange={(e) => setDueDayOfMonth(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            >
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                <option key={d} value={d}>
                  Every {ordinalDay(d)} of the month
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Tenant phone</label>
            <input
              type="tel"
              value={tenantPhone}
              onChange={(e) => setTenantPhone(e.target.value)}
              maxLength={SCHEMA_LIMITS.phoneMax}
              placeholder="+63 917 000 0000"
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Security deposit</label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={depositAmount}
              onChange={(e) => setDepositAmount(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Move-in date</label>
            <input
              type="date"
              required
              value={leaseStartDate}
              onChange={(e) => setLeaseStartDate(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Lease end (optional)</label>
            <input
              type="date"
              value={leaseEndDate}
              onChange={(e) => setLeaseEndDate(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
        </div>

        {existing && (
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Lease status</label>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as 'active' | 'ended' | 'pending_link')}
              className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            >
              <option value="active">Active</option>
              <option value="pending_link">Pending Tenant Signup</option>
              <option value="ended">Ended / Moved Out</option>
            </select>
          </div>
        )}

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
            {saving ? 'Saving...' : existing ? 'Save Lease' : 'Add Tenant'}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
