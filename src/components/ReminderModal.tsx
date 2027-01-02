import React, { useEffect, useState } from 'react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SCHEMA_LIMITS, type Charge, type Lease, type UserProfile } from '../types';
import {
  clampStr,
  formatCurrency,
  formatShortDate,
  generateSafeId,
  getChargeBalance,
  isOpenChargeStatus,
} from '../utils/format';
import {
  fetchAllActiveLeasesFromServer,
  fetchAllOpenChargesFromServer,
} from '../utils/firestoreServerFetch';
import { assertOnline } from '../utils/paginationCore';
import { BottomSheet } from './BottomSheet';

interface ReminderModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  leases: Lease[];
  charges: Charge[];
  targetCharge?: Charge | null;
  onSent: (count: number) => void;
}

export const ReminderModal: React.FC<ReminderModalProps> = ({
  open,
  onClose,
  currentUser,
  leases,
  charges,
  targetCharge,
  onSent,
}) => {
  const [serverLeases, setServerLeases] = useState<Lease[] | null>(null);
  const [serverOpenCharges, setServerOpenCharges] = useState<Charge[] | null>(null);
  const [loadingServerData, setLoadingServerData] = useState(false);
  const [serverLoadError, setServerLoadError] = useState<string | null>(null);

  const linkedTenants = (serverLeases ?? []).filter((l) => l.status === 'active' && l.tenantUid);
  const [noticeType, setNoticeType] = useState<'due_reminder' | 'billing_notice'>('due_reminder');
  const [recipientUid, setRecipientUid] = useState('all_unpaid');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingServerData(true);
    setServerLoadError(null);
    Promise.all([
      fetchAllActiveLeasesFromServer({ user: currentUser }),
      fetchAllOpenChargesFromServer({ user: currentUser }),
    ])
      .then(([allLeases, allOpen]) => {
        if (cancelled) return;
        setServerLeases(allLeases);
        setServerOpenCharges(allOpen);
      })
      .catch((err) => {
        if (cancelled) return;
        setServerLeases(null);
        setServerOpenCharges(null);
        setServerLoadError(
          err instanceof Error
            ? err.message
            : 'Could not load the complete recipient list from the server.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingServerData(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, currentUser]);

  useEffect(() => {
    if (targetCharge) {
      const bal = getChargeBalance(targetCharge);
      setNoticeType('due_reminder');
      setRecipientUid(targetCharge.tenantUid || 'all_unpaid');
      setTitle(`Payment reminder: ${targetCharge.title}`);
      setBody(
        `Friendly reminder that the remaining balance of ${formatCurrency(bal, targetCharge.currency)} for ${targetCharge.unitLabel} is due on ${formatShortDate(targetCharge.dueDate)}. Please upload your proof of payment in the app once settled.`,
      );
    } else {
      setNoticeType('due_reminder');
      setRecipientUid('all_unpaid');
      setTitle('Upcoming rent & charges reminder');
      setBody(
        'Please check your Dwelling app for upcoming or overdue rent and utility charges, and upload your proof of payment once transferred.',
      );
    }
    setError(null);
  }, [targetCharge, open]);

  const handleTypeChange = (nextType: 'due_reminder' | 'billing_notice') => {
    setNoticeType(nextType);
    if (nextType === 'billing_notice') {
      if (targetCharge) {
        const bal = getChargeBalance(targetCharge);
        setTitle(`Billing notice: ${targetCharge.title}`);
        setBody(
          `Billing notice for ${targetCharge.unitLabel}: ${formatCurrency(bal, targetCharge.currency)} balance due on ${formatShortDate(targetCharge.dueDate)}.${targetCharge.notes ? ` Remarks: ${targetCharge.notes}` : ' Please settle on or before the due date.'}`,
        );
      } else {
        setTitle('Official billing notice');
        setBody(
          'Your latest rent and utility billing statement is now ready in Dwelling. Please review your balance and due date.',
        );
      }
    } else if (targetCharge) {
      const bal = getChargeBalance(targetCharge);
      setTitle(`Payment reminder: ${targetCharge.title}`);
      setBody(
        `Friendly reminder that the remaining balance of ${formatCurrency(bal, targetCharge.currency)} for ${targetCharge.unitLabel} is due on ${formatShortDate(targetCharge.dueDate)}. Please upload your proof of payment in the app once settled.`,
      );
    } else {
      setTitle('Upcoming rent & charges reminder');
      setBody(
        'Please check your Dwelling app for upcoming or overdue rent and utility charges, and upload your proof of payment once transferred.',
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanTitle = clampStr(title, SCHEMA_LIMITS.notifTitleMax);
    const cleanBody = clampStr(body, SCHEMA_LIMITS.notifBodyMax);
    if (!cleanTitle || !cleanBody) {
      setError('Title and message are required.');
      return;
    }

    setSending(true);
    try {
      assertOnline();
      let recipients: string[] = [];
      if (recipientUid === 'all_unpaid') {
        const freshOpenCharges = await fetchAllOpenChargesFromServer({ user: currentUser });
        setServerOpenCharges(freshOpenCharges);
        const unpaidSet = new Set(
          freshOpenCharges
            .filter((c) => c.tenantUid && isOpenChargeStatus(c.status))
            .map((c) => c.tenantUid),
        );
        recipients = Array.from(unpaidSet);
      } else if (recipientUid === 'all_active') {
        const freshLeases = await fetchAllActiveLeasesFromServer({ user: currentUser });
        setServerLeases(freshLeases);
        recipients = Array.from(
          new Set(freshLeases.filter((l) => l.status === 'active' && l.tenantUid).map((l) => l.tenantUid)),
        );
      } else if (recipientUid) {
        recipients = [recipientUid];
      }

      if (recipients.length === 0) {
        setError('No linked tenants match this recipient selection.');
        setSending(false);
        return;
      }

      const CHUNK_SIZE = 400;
      for (let start = 0; start < recipients.length; start += CHUNK_SIZE) {
        const slice = recipients.slice(start, start + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const uid of slice) {
          const id = generateSafeId('ntf');
          batch.set(doc(db, 'notifications', id), {
            id,
            recipientUid: uid,
            senderUid: currentUser.uid,
            senderName: currentUser.fullName,
            type: noticeType,
            title: cleanTitle,
            body: cleanBody,
            relatedId: targetCharge?.id || '',
            read: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
      }
      onSent(recipients.length);
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.CREATE, 'notifications');
      }
      setError(err instanceof Error ? err.message : 'Could not send reminder.');
    } finally {
      setSending(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={noticeType === 'billing_notice' ? 'Send Billing Notice' : 'Send Payment Reminder'}
      subtitle="Deliver a push and in-app alert directly to tenant accounts."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
          <button
            type="button"
            onClick={() => handleTypeChange('due_reminder')}
            className={`min-h-[38px] rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer ${
              noticeType === 'due_reminder' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Reminder
          </button>
          <button
            type="button"
            onClick={() => handleTypeChange('billing_notice')}
            className={`min-h-[38px] rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer ${
              noticeType === 'billing_notice' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Billing Notice
          </button>
        </div>

        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}
        {serverLoadError && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900">
            {serverLoadError} Sending is blocked until the complete tenant list loads from the server.
          </div>
        )}
        {loadingServerData && !serverLoadError && (
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2 text-xs text-slate-600">
            Verifying full recipient list from the server...
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">Send to</label>
          <select
            value={recipientUid}
            onChange={(e) => setRecipientUid(e.target.value)}
            disabled={loadingServerData}
            className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          >
            <option value="all_unpaid">
              All tenants with unpaid or overdue charges
              {serverOpenCharges
                ? ` (${new Set(serverOpenCharges.filter((c) => c.tenantUid && isOpenChargeStatus(c.status)).map((c) => c.tenantUid)).size})`
                : ''}
            </option>
            <option value="all_active">
              All linked active tenants
              {serverLeases ? ` (${new Set(linkedTenants.map((l) => l.tenantUid)).size})` : ''}
            </option>
            {linkedTenants.map((l) => (
              <option key={l.id} value={l.tenantUid}>
                {l.tenantName} — {l.unitLabel} ({l.propertyName})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">Reminder title</label>
          <input
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={SCHEMA_LIMITS.notifTitleMax}
            className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">Message</label>
          <textarea
            rows={4}
            required
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={SCHEMA_LIMITS.notifBodyMax}
            className="w-full p-3.5 rounded-xl bg-white border border-slate-200 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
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
            disabled={
              sending ||
              loadingServerData ||
              Boolean(serverLoadError) ||
              (recipientUid === 'all_unpaid' && serverOpenCharges === null) ||
              (recipientUid === 'all_active' && serverLeases === null)
            }
            className="min-h-[44px] px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
          >
            {sending
              ? 'Sending...'
              : noticeType === 'billing_notice'
                ? 'Send Billing Notice'
                : 'Send Reminder'}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
