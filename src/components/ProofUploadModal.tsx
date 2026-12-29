import React, { useEffect, useState } from 'react';
import { doc, getDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { Check, Copy, ImagePlus, Trash2, Upload } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  SCHEMA_LIMITS,
  type Charge,
  type Payment,
  type PaymentMethod,
  type Property,
  type UserProfile,
} from '../types';
import {
  PAYMENT_METHODS,
  clampStr,
  compressImageToDataUrl,
  formatCurrency,
  formatShortDate,
  generateSafeId,
  getChargeAmountPaid,
  getChargeBalance,
  roundMoney,
  todayISO,
} from '../utils/format';
import { BottomSheet } from './BottomSheet';

interface ProofUploadModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  charge: Charge | null;
  property?: Property | null;
  onSubmitted: (payment: Payment) => void;
}

export const ProofUploadModal: React.FC<ProofUploadModalProps> = ({
  open,
  onClose,
  currentUser,
  charge,
  property,
  onSubmitted,
}) => {
  const [method, setMethod] = useState<PaymentMethod>('bank_transfer');
  const [amount, setAmount] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [paidDate, setPaidDate] = useState(todayISO());
  const [tenantNote, setTenantNote] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (charge && open) {
      const dueBal = getChargeBalance(charge);
      setMethod('bank_transfer');
      setAmount(String(dueBal > 0 ? dueBal : charge.amount));
      setReferenceNumber('');
      setPaidDate(todayISO());
      setTenantNote('');
      setSelectedFile(null);
      setPreviewUrl('');
      setCopied(false);
      setError(null);
    }
  }, [charge, open]);

  if (!charge) return null;

  const alreadyPaid = getChargeAmountPaid(charge);
  const currentBalance = getChargeBalance(charge);
  const parsedAmount = Number(amount);
  const isPartialPreview = Number.isFinite(parsedAmount) && parsedAmount > 0 && parsedAmount < currentBalance;
  const isOverpayPreview = Number.isFinite(parsedAmount) && parsedAmount > currentBalance && currentBalance > 0;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please select a screenshot or photo of your receipt (JPG, PNG, or WebP).');
      return;
    }
    setError(null);
    setSelectedFile(file);
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
  };

  const handleCopyInstructions = async () => {
    if (!property?.paymentInstructions) return;
    try {
      await navigator.clipboard.writeText(property.paymentInstructions);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const amt = roundMoney(Number(amount));
    if (Number.isNaN(amt) || amt <= 0) {
      setError('Please enter a valid payment amount.');
      return;
    }
    if (amt > 100000000) {
      setError('Payment amount exceeds the maximum allowed limit.');
      return;
    }
    if (!selectedFile && !referenceNumber.trim()) {
      setError('Attach a receipt screenshot/photo or enter your payment reference number.');
      return;
    }

    setSubmitting(true);
    const paymentId = generateSafeId('pay');

    try {
      const liveChargeSnap = await getDoc(doc(db, 'charges', charge.id));
      if (!liveChargeSnap.exists()) {
        setError('This bill no longer exists.');
        setSubmitting(false);
        return;
      }
      const liveCharge = liveChargeSnap.data() as Charge;
      if (liveCharge.splitPlanJson) {
        setError('This bill is currently being split. Payments are blocked until the split finishes.');
        setSubmitting(false);
        return;
      }
      if (liveCharge.splitFromChargeId) {
        const origSnap = await getDoc(doc(db, 'charges', liveCharge.splitFromChargeId));
        if (origSnap.exists()) {
          setError('The original bill is still open while the equal split finishes. Payments are blocked until the split completes.');
          setSubmitting(false);
          return;
        }
      }
      let proofUrl = '';
      let proofFileName = '';
      let proofMimeType = '';
      let hasInlineProof = false;
      let inlineDataUrl = '';

      if (selectedFile) {
        proofFileName = clampStr(selectedFile.name, 160);
        const compressed = await compressImageToDataUrl(selectedFile, 960, SCHEMA_LIMITS.inlineProofMaxChars - 10000);
        proofMimeType = 'image/jpeg';
        inlineDataUrl = compressed.dataUrl;
        hasInlineProof = true;
      }

      const paymentDoc: Payment = {
        id: paymentId,
        chargeId: charge.id,
        chargeTitle: charge.title,
        leaseId: charge.leaseId,
        propertyId: charge.propertyId,
        propertyName: charge.propertyName,
        unitLabel: charge.unitLabel,
        tenantUid: currentUser.uid,
        tenantName: currentUser.fullName,
        amount: amt,
        appliedAmount: 0,
        creditAmount: 0,
        currency: charge.currency,
        method,
        referenceNumber: clampStr(referenceNumber, SCHEMA_LIMITS.referenceMax),
        paidDate,
        tenantNote: clampStr(tenantNote, SCHEMA_LIMITS.notesMax),
        proofUrl,
        proofFileName,
        proofMimeType,
        hasInlineProof,
        status: 'pending',
        reviewedByUid: '',
        reviewedByName: '',
        rejectionReason: '',
      };

      const batch = writeBatch(db);
      batch.set(doc(db, 'payments', paymentId), {
        ...paymentDoc,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (hasInlineProof && inlineDataUrl) {
        batch.set(doc(db, 'proofAssets', paymentId), {
          paymentId,
          tenantUid: currentUser.uid,
          propertyId: charge.propertyId,
          mimeType: 'image/jpeg',
          dataUrl: inlineDataUrl,
          createdAt: serverTimestamp(),
        });
      }

      batch.update(doc(db, 'charges', charge.id), {
        status: 'pending_verification',
        latestPaymentId: paymentId,
        updatedAt: serverTimestamp(),
      });

      // Notify property owner and assigned managers
      const recipientSet = new Set<string>();
      if (property?.ownerId) recipientSet.add(property.ownerId);
      if (property?.managerIds) {
        for (const mUid of property.managerIds) {
          if (mUid) recipientSet.add(mUid);
        }
      }
      recipientSet.delete(currentUser.uid);

      for (const rUid of recipientSet) {
        const notifId = generateSafeId('ntf');
        batch.set(doc(db, 'notifications', notifId), {
          id: notifId,
          recipientUid: rUid,
          senderUid: currentUser.uid,
          senderName: currentUser.fullName,
          type: 'payment_submitted',
          title: `Proof submitted: ${charge.unitLabel}`,
          body: `${currentUser.fullName} submitted ${formatCurrency(amt, charge.currency)} for ${charge.title}. Tap to verify.`,
          relatedId: paymentId,
          read: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();
      onSubmitted(paymentDoc);
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.CREATE, 'payments');
      }
      setError(err instanceof Error ? err.message : 'Could not submit payment proof.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Upload Proof of Payment"
      subtitle={`${charge.title} · ${charge.unitLabel} · Due ${formatShortDate(charge.dueDate)}`}
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        <div className="py-3 px-4 rounded-xl bg-slate-50 border border-slate-200/70 space-y-1">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-slate-600">
              {alreadyPaid > 0 ? 'Remaining balance' : 'Amount due'}
            </span>
            <span className="font-mono text-lg font-semibold text-slate-900 tabular-nums">
              {formatCurrency(currentBalance, charge.currency)}
            </span>
          </div>
          {alreadyPaid > 0 && (
            <p className="text-xs text-slate-500">
              Total bill: {formatCurrency(charge.amount, charge.currency)} · Already paid:{' '}
              <span className="font-medium text-[#0369A1]">{formatCurrency(alreadyPaid, charge.currency)}</span>
            </p>
          )}
        </div>

        {property?.paymentInstructions && (
          <div className="rounded-xl bg-[#F0FDF4] border border-emerald-200/80 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#14532D]">Where to pay</span>
              <button
                type="button"
                onClick={() => void handleCopyInstructions()}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#14532D] hover:underline cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="mt-1.5 text-sm text-slate-800 whitespace-pre-line leading-relaxed">
              {property.paymentInstructions}
            </p>
          </div>
        )}

        {/* Receipt file picker */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">
            Receipt screenshot or photo
          </label>
          {previewUrl ? (
            <div className="relative rounded-xl border border-slate-200 overflow-hidden bg-slate-50">
              <img
                src={previewUrl}
                alt="Selected payment receipt preview"
                className="w-full max-h-56 object-contain bg-slate-100"
              />
              <button
                type="button"
                onClick={() => { setSelectedFile(null); setPreviewUrl(''); }}
                className="absolute top-2.5 right-2.5 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-slate-900/75 text-white hover:bg-slate-900 cursor-pointer"
                aria-label="Remove photo"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <label className="flex flex-col items-center justify-center gap-2 min-h-[120px] rounded-xl border-2 border-dashed border-slate-200 bg-slate-50/70 hover:bg-slate-50 hover:border-[#14532D]/40 transition-colors cursor-pointer px-4 text-center">
              <ImagePlus className="w-6 h-6 text-[#14532D]" />
              <span className="text-sm font-medium text-slate-800">Tap to take photo or choose screenshot</span>
              <span className="text-xs text-slate-500">JPG, PNG, or WebP · automatically compressed</span>
              <input type="file" accept="image/*" onChange={handleFileChange} className="sr-only" />
            </label>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Amount paid</label>
            <input
              type="number"
              min="0.01"
              step="0.01"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Payment date</label>
            <input
              type="date"
              required
              value={paidDate}
              onChange={(e) => setPaidDate(e.target.value)}
              className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
        </div>

        {isPartialPreview && (
          <div className="rounded-xl bg-sky-50 border border-sky-200 px-3.5 py-2.5 text-xs text-sky-900">
            Partial payment: after staff acceptance, remaining balance will be{' '}
            <strong className="font-mono">{formatCurrency(roundMoney(currentBalance - parsedAmount), charge.currency)}</strong>.
          </div>
        )}
        {isOverpayPreview && (
          <div className="rounded-xl bg-[#F0FDF4] border border-emerald-200 px-3.5 py-2.5 text-xs text-[#14532D]">
            Overpayment of{' '}
            <strong className="font-mono">{formatCurrency(roundMoney(parsedAmount - currentBalance), charge.currency)}</strong>{' '}
            will be recorded as advance credit only once accepted by staff.
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Method</label>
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
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Reference number</label>
            <input
              type="text"
              value={referenceNumber}
              onChange={(e) => setReferenceNumber(e.target.value)}
              maxLength={SCHEMA_LIMITS.referenceMax}
              placeholder="e.g. TXN-94827103"
              className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">Note for manager (optional)</label>
          <textarea
            rows={2}
            value={tenantNote}
            onChange={(e) => setTenantNote(e.target.value)}
            maxLength={SCHEMA_LIMITS.notesMax}
            placeholder="Any extra details about your transfer..."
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
            disabled={submitting}
            className="min-h-[44px] inline-flex items-center gap-2 px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            {submitting ? 'Submitting...' : 'Submit Proof'}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
