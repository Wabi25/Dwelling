import React, { useMemo, useState } from 'react';
import {
  BellRing,
  CalendarClock,
  Check,
  CheckSquare,
  Download,
  FileText,
  MessageSquareText,
  Plus,
  Search,
  Split,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import type {
  Charge,
  ChargeCategory,
  ChargeFilterKey,
  ChargeStatus,
  Lease,
  PortfolioTotals,
  Property,
  UserProfile,
} from '../types';
import {
  CHARGE_CATEGORIES,
  formatCategoryLabel,
  formatCurrency,
  formatDueSummary,
  formatShortDate,
  formatStatusLabel,
  getChargeAmountPaid,
  getChargeBalance,
  getChargeCreditApplied,
  getEffectiveChargeStatus,
  isOpenChargeStatus,
  isOwnerOrAdminRole,
  isStaffRole,
  statusTextClass,
} from '../utils/format';
import { exportChargesToCsv } from '../utils/exportCsv';

interface ChargesViewProps {
  currentUser: UserProfile;
  charges: Charge[];
  properties: Property[];
  leases?: Lease[];
  filter?: ChargeFilterKey;
  categoryFilter?: 'all' | ChargeCategory;
  propertyFilter?: string;
  onFilterChange?: (next: ChargeFilterKey) => void;
  onCategoryFilterChange?: (next: 'all' | ChargeCategory) => void;
  onPropertyFilterChange?: (next: string) => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  totalMatchingCount?: number;
  totals?: PortfolioTotals;
  onAddCharge: () => void;
  onApplyElectricAll: () => void;
  onOpenAutoElectric?: () => void;
  onOpenStatement: (charges: Charge[], label: string) => void;
  onUploadProof: (charge: Charge) => void;
  onSendReminder: (charge: Charge) => void;
  onMarkPaidManually: (charge: Charge) => void;
  onApplyCredit?: (charge: Charge) => void;
  onEditRemarks: (charge: Charge) => void;
  onSplitCharge: (charge: Charge) => void;
  onDeleteCharges: (charges: Charge[]) => void;
}

export const ChargesView: React.FC<ChargesViewProps> = ({
  currentUser,
  charges,
  properties,
  leases = [],
  filter: controlledFilter,
  categoryFilter: controlledCategoryFilter,
  propertyFilter: controlledPropertyFilter,
  onFilterChange,
  onCategoryFilterChange,
  onPropertyFilterChange,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  totalMatchingCount,
  totals,
  onAddCharge,
  onApplyElectricAll,
  onOpenAutoElectric,
  onOpenStatement,
  onUploadProof,
  onSendReminder,
  onMarkPaidManually,
  onApplyCredit,
  onEditRemarks,
  onSplitCharge,
  onDeleteCharges,
}) => {
  const isStaff = isStaffRole(currentUser.role);
  const canDeleteProtected = isOwnerOrAdminRole(currentUser.role);
  const [localFilter, setLocalFilter] = useState<ChargeFilterKey>('all');
  const [localCategoryFilter, setLocalCategoryFilter] = useState<'all' | ChargeCategory>('all');
  const [localPropertyFilter, setLocalPropertyFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const creditByLeaseId = useMemo(() => {
    const map = new Map<string, number>();
    for (const l of leases) {
      map.set(l.id, typeof l.creditBalance === 'number' && l.creditBalance > 0 ? l.creditBalance : 0);
    }
    return map;
  }, [leases]);

  const filter = controlledFilter ?? localFilter;
  const categoryFilter = controlledCategoryFilter ?? localCategoryFilter;
  const propertyFilter = controlledPropertyFilter ?? localPropertyFilter;
  const setFilter = (next: ChargeFilterKey) => {
    setSelectedIds(new Set());
    if (onFilterChange) onFilterChange(next);
    else setLocalFilter(next);
  };
  const setCategoryFilter = (next: 'all' | ChargeCategory) => {
    setSelectedIds(new Set());
    if (onCategoryFilterChange) onCategoryFilterChange(next);
    else setLocalCategoryFilter(next);
  };
  const setPropertyFilter = (next: string) => {
    setSelectedIds(new Set());
    if (onPropertyFilterChange) onPropertyFilterChange(next);
    else setLocalPropertyFilter(next);
  };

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
      if (filter === 'open' && !isOpenChargeStatus(c.effStatus)) return false;
      if (filter === 'partially_paid' && c.effStatus !== 'partially_paid') return false;
      if (filter === 'overdue' && c.effStatus !== 'overdue') return false;
      if (filter === 'pending_verification' && c.effStatus !== 'pending_verification') return false;
      if (filter === 'paid' && c.effStatus !== 'paid') return false;
      if (categoryFilter !== 'all' && c.category !== categoryFilter) return false;
      if (propertyFilter !== 'all' && c.propertyId !== propertyFilter) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.tenantName.toLowerCase().includes(q) ||
        c.unitLabel.toLowerCase().includes(q) ||
        c.propertyName.toLowerCase().includes(q) ||
        c.notes.toLowerCase().includes(q)
      );
    });
  }, [enriched, filter, categoryFilter, propertyFilter, search]);

  const useAllPortfolioSummary =
    !!totals?.loaded &&
    filter === 'all' &&
    categoryFilter === 'all' &&
    propertyFilter === 'all' &&
    search.trim().length === 0;

  const summary = useMemo(() => {
    const currency = filtered[0]?.currency || charges[0]?.currency || properties[0]?.currency || 'PHP';
    if (useAllPortfolioSummary && totals) {
      return {
        currency,
        total: totals.totalBilled,
        paid: totals.totalCollected,
        open: totals.totalOutstanding,
        isAllRecords: true,
      };
    }
    const total = filtered.reduce((s, c) => s + c.amount, 0);
    const paid = filtered.reduce((s, c) => s + getChargeAmountPaid(c), 0);
    const open = filtered.reduce((s, c) => s + getChargeBalance(c), 0);
    return { currency, total, paid, open, isAllRecords: !hasMore };
  }, [filtered, charges, properties, useAllPortfolioSummary, totals, hasMore]);

  const filterTabs: { key: ChargeFilterKey; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'open', label: 'Open' },
    {
      key: 'partially_paid',
      label: totals?.loaded && totals.partiallyPaidCount > 0 ? `Partial (${totals.partiallyPaidCount})` : 'Partial',
    },
    { key: 'overdue', label: 'Overdue' },
    { key: 'pending_verification', label: 'In Review' },
    { key: 'paid', label: 'Paid' },
  ];

  const canDeleteCharge = (c: Charge & { effStatus: ChargeStatus }) => {
    if (!isStaff) return false;
    if (canDeleteProtected) return true;
    return (
      getChargeAmountPaid(c) === 0 &&
      (c.effStatus === 'unpaid' || c.effStatus === 'overdue' || c.effStatus === 'rejected')
    );
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectableFiltered = filtered.filter((c) => canDeleteCharge(c));

  const toggleSelectAll = () => {
    if (selectableFiltered.every((c) => selectedIds.has(c.id)) && selectableFiltered.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(selectableFiltered.map((c) => c.id)));
    }
  };

  const handleBulkDelete = () => {
    const targets = charges.filter((c) => selectedIds.has(c.id));
    if (targets.length === 0) return;
    onDeleteCharges(targets);
    setSelectedIds(new Set());
    setSelectMode(false);
  };

  const statementLabel =
    propertyFilter !== 'all'
      ? properties.find((p) => p.id === propertyFilter)?.name || 'Filtered Bills'
      : isStaff
        ? categoryFilter === 'all'
          ? 'All Portfolio Bills'
          : `${formatCategoryLabel(categoryFilter)} Bills`
        : `${currentUser.fullName} — My Bills`;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
            {isStaff ? 'Rent & Charges' : 'My Bills'}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {isStaff
              ? 'Manage monthly rent, split bills, apply electricity charges to all units, or erase mistakes.'
              : 'Review upcoming due dates, billing statements, and upload proof of payment.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {charges.length > 0 && (
            <button
              type="button"
              onClick={() => onOpenStatement(filtered, statementLabel)}
              className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs sm:text-sm font-medium hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              <FileText className="w-4 h-4" />
              Statement
            </button>
          )}
          {isStaff && (
            <>
              {charges.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    void exportChargesToCsv(filtered).catch((err) => {
                      console.error('CSV export failed:', err);
                    });
                  }}
                  className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs sm:text-sm font-medium hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                  title="Export filtered bills to CSV"
                >
                  <Download className="w-4 h-4" />
                  CSV
                </button>
              )}
              <button
                type="button"
                onClick={onApplyElectricAll}
                className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl border border-emerald-200 bg-[#F0FDF4] text-[#14532D] text-xs sm:text-sm font-medium hover:bg-emerald-100/70 whitespace-nowrap cursor-pointer"
              >
                <Zap className="w-4 h-4" />
                All Electric
              </button>
              {onOpenAutoElectric && (
                <button
                  type="button"
                  onClick={onOpenAutoElectric}
                  className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs sm:text-sm font-medium hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                  title="Schedule automatic equal-split monthly electricity or water bills"
                >
                  <CalendarClock className="w-4 h-4" />
                  Auto Split
                </button>
              )}
              <button
                type="button"
                onClick={onAddCharge}
                className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-xs sm:text-sm font-medium hover:bg-[#166534] whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add Charge
              </button>
            </>
          )}
        </div>
      </div>

      {/* Filtered / portfolio summary strip */}
      {(filtered.length > 0 || summary.isAllRecords) && (
        <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
          <div className="bg-white border border-slate-200/80 rounded-2xl px-3.5 py-3">
            <p className="text-[11px] sm:text-xs text-slate-500">
              {useAllPortfolioSummary ? 'All Billed' : summary.isAllRecords ? 'Filtered Total' : 'Loaded Total'}
            </p>
            <p className="mt-1 font-mono text-xs sm:text-base font-semibold text-slate-900 tabular-nums truncate">
              {formatCurrency(summary.total, summary.currency)}
            </p>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-2xl px-3.5 py-3">
            <p className="text-[11px] sm:text-xs text-slate-500">Balance Due</p>
            <p className="mt-1 font-mono text-xs sm:text-base font-semibold text-[#B45309] tabular-nums truncate">
              {formatCurrency(summary.open, summary.currency)}
            </p>
          </div>
          <div className="bg-white border border-slate-200/80 rounded-2xl px-3.5 py-3">
            <p className="text-[11px] sm:text-xs text-slate-500">Amount Paid</p>
            <p className="mt-1 font-mono text-xs sm:text-base font-semibold text-[#166534] tabular-nums truncate">
              {formatCurrency(summary.paid, summary.currency)}
            </p>
          </div>
        </div>
      )}

      {/* Controls row */}
      <div className="flex flex-col gap-3">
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

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <select
              aria-label="Filter by category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'all' | ChargeCategory)}
              className="h-10 px-3 rounded-xl bg-white border border-slate-200 text-xs sm:text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            >
              <option value="all">All categories</option>
              {CHARGE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>

            {isStaff && properties.length > 1 && (
              <select
                aria-label="Filter by property"
                value={propertyFilter}
                onChange={(e) => setPropertyFilter(e.target.value)}
                className="h-10 px-3 rounded-xl bg-white border border-slate-200 text-xs sm:text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D] max-w-[160px]"
              >
                <option value="all">All buildings</option>
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}

            <div className="relative flex-1 sm:w-52">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search..."
                className="w-full h-10 pl-9 pr-3 rounded-xl bg-white border border-slate-200 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
              />
            </div>

            {isStaff && selectableFiltered.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectMode((prev) => !prev);
                  setSelectedIds(new Set());
                }}
                className={`h-10 px-3 rounded-xl border text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                  selectMode
                    ? 'border-[#14532D] bg-[#F0FDF4] text-[#14532D]'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <CheckSquare className="w-4 h-4" />
                {selectMode ? 'Done' : 'Select'}
              </button>
            )}
          </div>
        </div>

        {/* Bulk delete bar */}
        {selectMode && isStaff && (
          <div className="rounded-xl bg-white border border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={toggleSelectAll}
                className="font-medium text-[#14532D] hover:underline cursor-pointer"
              >
                {selectableFiltered.every((c) => selectedIds.has(c.id)) && selectableFiltered.length > 0
                  ? 'Clear all'
                  : `Select all (${selectableFiltered.length})`}
              </button>
              <span className="text-slate-500 tabular-nums">{selectedIds.size} selected</span>
            </div>
            <button
              type="button"
              disabled={selectedIds.size === 0}
              onClick={handleBulkDelete}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3.5 rounded-lg bg-[#B91C1C] text-white text-xs font-medium hover:bg-red-800 disabled:opacity-40 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Erase Selected ({selectedIds.size})
            </button>
          </div>
        )}
      </div>

      {/* Charge list */}
      <div className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <p className="font-medium text-slate-900">No charges found</p>
            <p className="mt-1 text-sm text-slate-500">
              {charges.length === 0
                ? isStaff
                  ? 'Add a rent bill or apply an electricity charge to start tracking payments.'
                  : 'Your landlord has not issued any charges yet.'
                : 'Try adjusting your filter or search query.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filtered.map((charge) => {
              const paid = getChargeAmountPaid(charge);
              const balance = getChargeBalance(charge);
              const creditApplied = getChargeCreditApplied(charge);
              const availLeaseCredit = creditByLeaseId.get(charge.leaseId) || 0;
              const canPay = !isStaff && isOpenChargeStatus(charge.effStatus);
              const isOpenStaff = isStaff && isOpenChargeStatus(charge.effStatus);
              const canApplyCredit = isOpenStaff && !!onApplyCredit && availLeaseCredit > 0 && balance > 0;
              const canSplit = isOpenStaff && paid === 0 && charge.effStatus !== 'partially_paid';
              const allowDelete = canDeleteCharge(charge);
              const isSelected = selectedIds.has(charge.id);

              return (
                <div
                  key={charge.id}
                  className={`px-4 sm:px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                    isSelected ? 'bg-[#F0FDF4]/60' : ''
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    {selectMode && isStaff && (
                      <input
                        type="checkbox"
                        disabled={!allowDelete}
                        checked={isSelected}
                        onChange={() => toggleSelect(charge.id)}
                        className="mt-1 h-4 w-4 rounded accent-[#14532D] shrink-0 disabled:opacity-40"
                        aria-label={`Select ${charge.title}`}
                      />
                    )}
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
                          {charge.effStatus === 'paid'
                            ? 'Paid'
                            : `${formatStatusLabel(charge.effStatus)} (${formatDueSummary(charge.dueDate)})`}
                        </span>
                      </p>
                      {paid > 0 && balance > 0 && (
                        <p className="mt-1 text-[11px] font-mono text-[#0369A1] tabular-nums">
                          Paid {formatCurrency(paid, charge.currency)} · Balance {formatCurrency(balance, charge.currency)} of{' '}
                          {formatCurrency(charge.amount, charge.currency)}
                        </p>
                      )}
                      {creditApplied > 0 && (
                        <p className="mt-1 text-[11px] font-mono text-[#166534] tabular-nums">
                          Credit applied: -{formatCurrency(creditApplied, charge.currency)}
                        </p>
                      )}
                      {charge.notes && (
                        <p className="mt-1.5 text-xs text-slate-600 bg-slate-50 border border-slate-200/70 rounded-lg px-2.5 py-1.5 leading-relaxed">
                          <span className="font-medium text-slate-800">Remarks: </span>
                          {charge.notes}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 shrink-0">
                    <div className="text-right mr-1">
                      <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums block">
                        {formatCurrency(paid > 0 && balance > 0 ? balance : charge.amount, charge.currency)}
                      </span>
                      {paid > 0 && balance > 0 && (
                        <span className="text-[10px] text-slate-500 font-mono tabular-nums block">
                          due of {formatCurrency(charge.amount, charge.currency)}
                        </span>
                      )}
                    </div>

                    {canPay && (
                      <button
                        type="button"
                        onClick={() => onUploadProof(charge)}
                        className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 rounded-xl bg-[#14532D] text-white text-xs font-medium hover:bg-[#166534] cursor-pointer whitespace-nowrap"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        {charge.effStatus === 'rejected'
                          ? 'Re-upload'
                          : charge.effStatus === 'partially_paid'
                            ? 'Pay Balance'
                            : 'Pay / Proof'}
                      </button>
                    )}

                    {isStaff && !selectMode && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onEditRemarks(charge)}
                          className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:text-[#14532D] hover:bg-[#F0FDF4] cursor-pointer"
                          title="Add remarks or send billing notice"
                          aria-label="Remarks and billing notice"
                        >
                          <MessageSquareText className="w-4 h-4" />
                        </button>
                        {canSplit && (
                          <button
                            type="button"
                            onClick={() => onSplitCharge(charge)}
                            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:text-[#14532D] hover:bg-[#F0FDF4] cursor-pointer"
                            title="Split bill into rent/utilities or across units"
                            aria-label="Split bill"
                          >
                            <Split className="w-4 h-4" />
                          </button>
                        )}
                        {isOpenStaff && charge.tenantUid && (
                          <button
                            type="button"
                            onClick={() => onSendReminder(charge)}
                            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:text-[#14532D] hover:bg-[#F0FDF4] cursor-pointer"
                            title="Send payment reminder"
                            aria-label="Send reminder"
                          >
                            <BellRing className="w-4 h-4" />
                          </button>
                        )}
                        {allowDelete && (
                          <button
                            type="button"
                            onClick={() => onDeleteCharges([charge])}
                            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:text-[#B91C1C] hover:border-red-200 hover:bg-red-50 cursor-pointer"
                            title="Erase / delete bill"
                            aria-label="Delete bill"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                        {canApplyCredit && onApplyCredit && (
                          <button
                            type="button"
                            onClick={() => onApplyCredit(charge)}
                            className="min-h-[38px] inline-flex items-center gap-1 px-3 rounded-xl border border-emerald-200 bg-[#F0FDF4] text-xs font-medium text-[#14532D] hover:bg-emerald-100/70 cursor-pointer whitespace-nowrap"
                            title={`Apply up to ${formatCurrency(Math.min(availLeaseCredit, balance), charge.currency)} advance credit`}
                          >
                            Apply Credit
                          </button>
                        )}
                        {(isOpenStaff || charge.effStatus === 'pending_verification') && (
                          <button
                            type="button"
                            onClick={() => onMarkPaidManually(charge)}
                            className="min-h-[38px] inline-flex items-center gap-1 px-3 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 hover:bg-[#F0FDF4] hover:text-[#14532D] hover:border-emerald-200 cursor-pointer whitespace-nowrap"
                            title="Record full or partial payment manually (no proof required)"
                          >
                            <Check className="w-3.5 h-3.5" />
                            {charge.effStatus === 'partially_paid' ? 'Record Pay' : 'Mark Paid'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {(hasMore || (typeof totalMatchingCount === 'number' && totalMatchingCount > 0)) && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            {typeof totalMatchingCount === 'number'
              ? `Showing ${charges.length} of ${totalMatchingCount} ${totalMatchingCount === 1 ? 'bill' : 'bills'}`
              : `Showing ${charges.length} ${charges.length === 1 ? 'bill' : 'bills'}`}
          </span>
          {hasMore && onLoadMore && (
            <button
              type="button"
              disabled={loadingMore}
              onClick={onLoadMore}
              className="min-h-[40px] px-4 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            >
              {loadingMore ? 'Loading more...' : 'Load more bills'}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
