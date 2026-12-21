import React, { useMemo, useState } from 'react';
import { BellRing, Check, Plus, Search, Upload } from 'lucide-react';
import type { Charge, ChargeStatus, UserProfile } from '../types';
import {
  formatCategoryLabel,
  formatCurrency,
  formatDueSummary,
  formatShortDate,
  formatStatusLabel,
  getEffectiveChargeStatus,
  isStaffRole,
  statusTextClass,
} from '../utils/format';

interface ChargesViewProps {
  currentUser: UserProfile;
  charges: Charge[];
  onAddCharge: () => void;
  onUploadProof: (charge: Charge) => void;
  onSendReminder: (charge: Charge) => void;
  onMarkPaidManually: (charge: Charge) => void;
}

type FilterKey = 'all' | 'open' | 'overdue' | 'pending_verification' | 'paid';

export const ChargesView: React.FC<ChargesViewProps> = ({
  currentUser,
  charges,
  onAddCharge,
  onUploadProof,
  onSendReminder,
  onMarkPaidManually,
}) => {
  const isStaff = isStaffRole(currentUser.role);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [search, setSearch] = useState('');

  const enriched = useMemo(
    () =>
      charges
        .map((c) => ({ ...c, effStatus: getEffectiveChargeStatus(c) as ChargeStatus }))
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
    [charges],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enriched.filter((c) => {
      if (filter === 'open' && !['unpaid', 'overdue', 'rejected'].includes(c.effStatus)) return false;
      if (filter === 'overdue' && c.effStatus !== 'overdue') return false;
      if (filter === 'pending_verification' && c.effStatus !== 'pending_verification') return false;
      if (filter === 'paid' && c.effStatus !== 'paid') return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.tenantName.toLowerCase().includes(q) ||
        c.unitLabel.toLowerCase().includes(q) ||
        c.propertyName.toLowerCase().includes(q)
      );
    });
  }, [enriched, filter, search]);

  const filterTabs: { key: FilterKey; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'open', label: 'Unpaid' },
    { key: 'overdue', label: 'Overdue' },
    { key: 'pending_verification', label: 'In Review' },
    { key: 'paid', label: 'Paid' },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
            {isStaff ? 'Rent & Charges' : 'My Bills'}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {isStaff
              ? 'Manage monthly rent and additional utility, parking, or maintenance fees.'
              : 'Review upcoming due dates and upload proof of payment for open bills.'}
          </p>
        </div>
        {isStaff && (
          <button
            type="button"
            onClick={onAddCharge}
            className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Add Charge
          </button>
        )}
      </div>

      {/* Controls row */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl overflow-x-auto">
          {filterTabs.map((tab) => (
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

        <div className="relative w-full md:w-64">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search unit, bill, tenant..."
            className="w-full h-10 pl-9 pr-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>
      </div>

      {/* Charge list */}
      <div className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="font-medium text-slate-900">No charges found</p>
            <p className="mt-1 text-sm text-slate-500">
              {charges.length === 0
                ? isStaff
                  ? 'Add a rent bill or utility charge to start tracking payments.'
                  : 'Your landlord has not issued any charges yet.'
                : 'Try adjusting your filter or search query.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filtered.map((charge) => {
              const canPay =
                !isStaff &&
                (charge.effStatus === 'unpaid' || charge.effStatus === 'overdue' || charge.effStatus === 'rejected');
              const isOpenStaff =
                isStaff &&
                (charge.effStatus === 'unpaid' || charge.effStatus === 'overdue' || charge.effStatus === 'rejected');
              return (
                <div
                  key={charge.id}
                  className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-2 flex-wrap">
                      <p className="font-medium text-slate-900">{charge.title}</p>
                      <span className="text-xs text-slate-500">{formatCategoryLabel(charge.category)}</span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span>{charge.propertyName}</span>
                      <span aria-hidden="true">·</span>
                      <span>{charge.unitLabel}</span>
                      {isStaff && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{charge.tenantName}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{formatShortDate(charge.dueDate)}</span>
                      <span aria-hidden="true">·</span>
                      <span className={`font-medium ${statusTextClass(charge.effStatus)}`}>
                        {charge.effStatus === 'paid' ? 'Paid' : `${formatStatusLabel(charge.effStatus)} (${formatDueSummary(charge.dueDate)})`}
                      </span>
                    </p>
                    {charge.notes && <p className="mt-1 text-xs text-slate-500">{charge.notes}</p>}
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                    <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      {formatCurrency(charge.amount, charge.currency)}
                    </span>

                    {canPay && (
                      <button
                        type="button"
                        onClick={() => onUploadProof(charge)}
                        className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-[#14532D] text-white text-xs font-medium hover:bg-[#166534] cursor-pointer whitespace-nowrap"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        {charge.effStatus === 'rejected' ? 'Re-upload' : 'Pay / Proof'}
                      </button>
                    )}

                    {isOpenStaff && (
                      <div className="flex items-center gap-1.5">
                        {charge.tenantUid && (
                          <button
                            type="button"
                            onClick={() => onSendReminder(charge)}
                            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:text-[#14532D] hover:bg-[#F0FDF4] cursor-pointer"
                            title="Send payment reminder"
                            aria-label="Send reminder"
                          >
                            <BellRing className="w-4 h-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onMarkPaidManually(charge)}
                          className="min-h-[40px] inline-flex items-center gap-1 px-3 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                          title="Mark paid manually (cash/in-person)"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Mark Paid
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
