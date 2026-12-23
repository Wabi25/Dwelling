import React, { useEffect, useState } from 'react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { Send } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SCHEMA_LIMITS, type Charge, type UserProfile } from '../types';
import { clampStr, formatCurrency, formatShortDate, generateSafeId } from '../utils/format';
import { BottomSheet } from './BottomSheet';

interface ChargeRemarksModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  charge: Charge | null;
  onSaved: (charge: Charge, notified: boolean) => void;
}

export const ChargeRemarksModal: React.FC<ChargeRemarksModalProps> = ({
  open,
  onClose,
  currentUser,
  charge,
  onSaved,
}) => {
  const [notes, setNotes] = useState('');
  const [sendBillingNotice, setSendBillingNotice] = useState(true);
  const [noticeMessage, setNoticeMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !charge) return;
    setNotes(charge.notes || '');
    setSendBillingNotice(Boolean(charge.tenantUid && charge.status !== 'paid'));
    setNoticeMessage(
      `Billing notice for ${charge.unitLabel}: ${charge.title} — ${formatCurrency(charge.amount, charge.currency)}, due ${formatShortDate(charge.dueDate)}.${charge.notes ? ` Remarks: ${charge.notes}` : ''}`,
    );
    setError(null);
  }, [open, charge]);

  if (!charge) return null;

  const canNotify = Boolean(charge.tenantUid);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanNotes = clampStr(notes, SCHEMA_LIMITS.notesMax);
    const cleanNotice = clampStr(
      noticeMessage ||
        `Billing notice for ${charge.unitLabel}: ${charge.title} (${formatCurrency(charge.amount, charge.currency)}) due ${formatShortDate(charge.dueDate)}.${cleanNotes ? ` Remarks: ${cleanNotes}` : ''}`,
      SCHEMA_LIMITS.notifBodyMax,
    );

    setSaving(true);
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'charges', charge.id), {
        notes: cleanNotes,
        updatedAt: serverTimestamp(),
      });

      const willNotify = sendBillingNotice && canNotify;
      if (willNotify) {
        const notifId = generateSafeId('ntf');
        batch.set(doc(db, 'notifications', notifId), {
          id: notifId,
          recipientUid: charge.tenantUid,
          senderUid: currentUser.uid,
          senderName: currentUser.fullName,
          type: 'billing_notice',
          title: `Billing notice: ${charge.title}`,
          body: cleanNotice,
          relatedId: charge.id,
          read: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();
      onSaved({ ...charge, notes: cleanNotes }, willNotify);
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.UPDATE, `charges/${charge.id}`);
      }
      setError(err instanceof Error ? err.message : 'Could not save remarks or send billing notice.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Remarks & Billing Notice"
      subtitle={`${charge.title} · ${charge.unitLabel} (${charge.tenantName})`}
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-4 py-3 flex items-center justify-between gap-3 text-sm">
          <div className="min-w-0">
            <p className="font-medium text-slate-900 truncate">{charge.title}</p>
            <p className="text-xs text-slate-500">Due {formatShortDate(charge.dueDate)}</p>
          </div>
          <span className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">
            {formatCurrency(charge.amount, charge.currency)}
          </span>
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">
            Charge remarks / notes
          </label>
          <textarea
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={SCHEMA_LIMITS.notesMax}
            placeholder="e.g. Water meter 142→156 cu.m., balance adjustment, or payment arrangement notes."
            className="w-full p-3.5 rounded-xl bg-white border border-slate-200 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
          <p className="mt-1 text-xs text-slate-500">
            Visible on this bill for both management and the tenant.
          </p>
        </div>

        {canNotify ? (
          <div className="rounded-xl border border-slate-200/80 p-3.5 space-y-3">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={sendBillingNotice}
                onChange={(e) => setSendBillingNotice(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded accent-[#14532D]"
              />
              <span className="text-sm font-medium text-slate-900">
                Send push billing notice to {charge.tenantName}
              </span>
            </label>
            {sendBillingNotice && (
              <textarea
                rows={3}
                value={noticeMessage}
                onChange={(e) => setNoticeMessage(e.target.value)}
                maxLength={SCHEMA_LIMITS.notifBodyMax}
                className="w-full p-3 rounded-xl bg-slate-50 border border-slate-200 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
              />
            )}
          </div>
        ) : (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5">
            This tenant has not signed up yet ({charge.tenantEmail}). Remarks will still be saved and shown automatically once they register.
          </p>
        )}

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
            className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
          >
            {sendBillingNotice && canNotify && <Send className="w-4 h-4" />}
            {saving
              ? 'Saving...'
              : sendBillingNotice && canNotify
                ? 'Save & Send Billing Notice'
                : 'Save Remarks'}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
