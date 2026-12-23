import React, { useMemo, useState } from 'react';
import { ChevronRight, Download, FileImage } from 'lucide-react';
import type { Payment, PaymentStatus, UserProfile } from '../types';
import { formatCurrency, formatMethodLabel, formatShortDate, isStaffRole } from '../utils/format';
import { exportPaymentsToCsv } from '../utils/exportCsv';

interface PaymentsViewProps {
  currentUser: UserProfile;
  payments: Payment[];
  onInspectPayment: (payment: Payment) => void;
}

type TabFilter = 'all' | PaymentStatus;

export const PaymentsView: React.FC<PaymentsViewProps> = ({
  currentUser,
  payments,
  onInspectPayment,
}) => {
  const isStaff = isStaffRole(currentUser.role);
  const [filter, setFilter] = useState<TabFilter>(isStaff ? 'pending' : 'all');

  const filtered = useMemo(
    () =>
      payments
        .filter((p) => (filter === 'all' ? true : p.status === filter))
        .sort((a, b) => b.paidDate.localeCompare(a.paidDate)),
    [payments, filter],
  );

  const counts = useMemo(
    () => ({
      pending: payments.filter((p) => p.status === 'pending').length,
      accepted: payments.filter((p) => p.status === 'accepted').length,
      rejected: payments.filter((p) => p.status === 'rejected').length,
    }),
    [payments],
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
            {isStaff ? 'Payment Verification' : 'Payment Proofs'}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {isStaff
              ? 'Review submitted receipts and accept or reject tenant payment proofs.'
              : 'Track verification status for every receipt you have submitted.'}
          </p>
        </div>
        {isStaff && filtered.length > 0 && (
          <button
            type="button"
            onClick={() => exportPaymentsToCsv(filtered)}
            className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs sm:text-sm font-medium hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            Export CSV
          </button>
        )}
      </div>

      <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl w-fit max-w-full overflow-x-auto">
        {(
          [
            { key: 'pending', label: `Pending (${counts.pending})` },
            { key: 'accepted', label: `Accepted (${counts.accepted})` },
            { key: 'rejected', label: `Rejected (${counts.rejected})` },
            { key: 'all', label: 'All' },
          ] as { key: TabFilter; label: string }[]
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setFilter(tab.key)}
            className={`min-h-[38px] px-3.5 rounded-lg text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              filter === tab.key
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <FileImage className="w-6 h-6 text-slate-300 mx-auto" />
            <p className="mt-2 font-medium text-slate-900">No submissions in this view</p>
            <p className="mt-1 text-sm text-slate-500">
              {filter === 'pending'
                ? 'Everything has been verified.'
                : 'Uploaded payment proofs will be recorded here.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filtered.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onInspectPayment(p)}
                className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="font-medium text-slate-900 truncate">{p.chargeTitle}</p>
                  <p className="mt-1 text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <span>{p.unitLabel}</span>
                    {isStaff && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{p.tenantName}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{formatMethodLabel(p.method)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatShortDate(p.paidDate)}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`font-medium ${
                        p.status === 'accepted'
                          ? 'text-[#166534]'
                          : p.status === 'rejected'
                            ? 'text-[#B91C1C]'
                            : 'text-[#B45309]'
                      }`}
                    >
                      {p.status === 'pending'
                        ? isStaff
                          ? 'Review now'
                          : 'Awaiting Review'
                        : p.status === 'accepted'
                          ? !p.proofUrl && !p.hasInlineProof
                            ? 'Paid manually'
                            : 'Accepted'
                          : 'Rejected'}
                    </span>
                  </p>
                  {p.referenceNumber && (
                    <p className="mt-0.5 text-xs font-mono text-slate-500">Ref: {p.referenceNumber}</p>
                  )}
                  {p.tenantNote && !p.proofUrl && !p.hasInlineProof && (
                    <p className="mt-0.5 text-xs text-slate-500 truncate">Remarks: {p.tenantNote}</p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {formatCurrency(p.amount, p.currency)}
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
