import React from 'react';
import { format } from 'date-fns';
import { BellRing, Building2, CalendarClock, ChevronRight, Plus, Receipt, Upload, Zap } from 'lucide-react';
import type {
  AppTab,
  Charge,
  Lease,
  Payment,
  PortfolioTotals,
  Property,
  UserProfile,
  UtilitySchedule,
} from '../types';
import {
  formatCurrency,
  formatDueSummary,
  formatRoleLabel,
  formatStatusLabel,
  getChargeAmountPaid,
  getChargeBalance,
  getDaysUntilDue,
  getEffectiveChargeStatus,
  isOpenChargeStatus,
  isStaffRole,
  ordinalDay,
  resolvePropertyImagePath,
  statusTextClass,
} from '../utils/format';

interface DashboardViewProps {
  currentUser: UserProfile;
  properties: Property[];
  leases: Lease[];
  charges: Charge[];
  payments: Payment[];
  upcomingChargesPreview?: Charge[];
  pendingPaymentsPreview?: Payment[];
  totals?: PortfolioTotals;
  utilitySchedules?: UtilitySchedule[];
  canAddProperty?: boolean;
  onNavigate: (tab: AppTab) => void;
  onAddProperty: () => void;
  onAddLease: () => void;
  onAddCharge: () => void;
  onGenerateMonthRent?: () => void;
  onApplyElectricAll: () => void;
  onOpenAutoElectric?: () => void;
  onRunDueSchedule?: (schedule: UtilitySchedule) => void;
  onSendReminder: (charge?: Charge) => void;
  onUploadProof: (charge: Charge) => void;
  onReviewPayment: (payment: Payment) => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  currentUser,
  properties,
  leases,
  charges,
  payments,
  upcomingChargesPreview,
  pendingPaymentsPreview,
  totals,
  utilitySchedules = [],
  canAddProperty = true,
  onNavigate,
  onAddProperty,
  onAddLease,
  onAddCharge,
  onGenerateMonthRent,
  onApplyElectricAll,
  onOpenAutoElectric,
  onRunDueSchedule,
  onSendReminder,
  onUploadProof,
  onReviewPayment,
}) => {
  const isStaff = isStaffRole(currentUser.role);
  const defaultCurrency = properties[0]?.currency || leases[0]?.currency || 'PHP';

  const sourceCharges = upcomingChargesPreview ?? charges;
  const normalizedCharges = charges.map((c) => ({ ...c, effStatus: getEffectiveChargeStatus(c) }));
  const outstandingFallback = normalizedCharges.filter((c) => isOpenChargeStatus(c.effStatus));
  const overdueFallbackCount = normalizedCharges.filter((c) => c.effStatus === 'overdue').length;
  const pendingPayments = pendingPaymentsPreview ?? payments.filter((p) => p.status === 'pending');

  const collectedFallback = normalizedCharges.reduce((sum, c) => sum + getChargeAmountPaid(c), 0);
  const outstandingFallbackTotal = outstandingFallback.reduce((sum, c) => sum + getChargeBalance(c), 0);
  const totalBilledFallback = normalizedCharges.reduce((sum, c) => sum + c.amount, 0);
  const advanceCreditFallback = leases.reduce((sum, l) => sum + (l.creditBalance || 0), 0);

  const hasServerTotals = !!totals?.loaded;
  const collectedTotal = hasServerTotals ? totals.totalCollected : collectedFallback;
  const outstandingTotal = hasServerTotals ? totals.totalOutstanding : outstandingFallbackTotal;
  const totalBilled = hasServerTotals ? totals.totalBilled : totalBilledFallback;
  const totalAdvanceCredit = hasServerTotals ? totals.totalAdvanceCredit : advanceCreditFallback;
  const openCount = hasServerTotals ? totals.openChargesCount : outstandingFallback.length;
  const overdueCount = hasServerTotals ? totals.overdueChargesCount : overdueFallbackCount;
  const pendingCount = hasServerTotals ? totals.pendingPaymentsCount : pendingPayments.length;
  const partialCount = hasServerTotals
    ? totals.partiallyPaidCount
    : normalizedCharges.filter((c) => c.effStatus === 'partially_paid').length;

  const activeLeaseCount = leases.filter((l) => l.status !== 'ended').length;
  const totalUnits = properties.reduce((sum, p) => sum + (p.totalUnits || 0), 0);
  const occupancyPct = totalUnits > 0 ? Math.min(100, Math.round((activeLeaseCount / totalUnits) * 100)) : 0;
  const collectionPct = totalBilled > 0 ? Math.min(100, Math.round((collectedTotal / totalBilled) * 100)) : 0;

  const currentMonthKey = format(new Date(), 'yyyy-MM');
  const currentMonthLabel = format(new Date(), 'MMMM yyyy');
  const rentTitleLower = `${currentMonthLabel} rent`.toLowerCase();
  const missingRentCount = leases.filter(
    (l) =>
      l.status !== 'ended' &&
      l.monthlyRent > 0 &&
      !charges.some((c) => c.leaseId === l.id && c.category === 'rent' && c.title.toLowerCase() === rentTitleLower),
  ).length;
  const dueSchedules = utilitySchedules.filter(
    (s) => s.enabled && s.defaultTotalAmount > 0 && s.lastAppliedMonth !== currentMonthKey,
  );

  const upcomingCharges = sourceCharges
    .map((c) => ({ ...c, effStatus: getEffectiveChargeStatus(c) }))
    .filter((c) => isOpenChargeStatus(c.effStatus))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .slice(0, 6);

  const greetingFirst = currentUser.fullName.split(' ')[0] || 'Welcome';

  // ---------------- Tenant Home ----------------
  if (!isStaff) {
    const primaryLease = leases.find((l) => l.status === 'active') || leases[0];
    const nextCharge = upcomingCharges[0];
    const nextDays = nextCharge ? getDaysUntilDue(nextCharge.dueDate) : null;

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-sm text-slate-500">
              {formatRoleLabel(currentUser.role)}
              {primaryLease && (
                <>
                  {' '}
                  <span aria-hidden="true">·</span> {primaryLease.unitLabel} · {primaryLease.propertyName}
                </>
              )}
            </p>
            <h1 className="mt-1 font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
              Hello, {greetingFirst}
            </h1>
          </div>
          {nextCharge && (
            <button
              type="button"
              onClick={() => onUploadProof(nextCharge)}
              className="min-h-[46px] inline-flex items-center justify-center gap-2 px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] transition-colors cursor-pointer shrink-0"
            >
              <Upload className="w-4 h-4" />
              Upload Proof for Next Due
            </button>
          )}
        </div>

        {/* Balance summary band */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className="md:col-span-7 bg-white border border-slate-200/80 rounded-2xl p-6 flex flex-col justify-between">
            <div>
              <p className="text-sm text-slate-500">Current balance due</p>
              <p className="mt-2 font-mono text-3xl sm:text-4xl font-semibold text-slate-900 tabular-nums tracking-tight">
                {formatCurrency(outstandingTotal, nextCharge?.currency || defaultCurrency)}
              </p>
              <p className="mt-2 text-sm text-slate-600">
                {openCount === 0
                  ? 'You are all caught up. No unpaid rent or charges right now.'
                  : `${openCount} open ${openCount === 1 ? 'bill' : 'bills'}${
                      partialCount > 0 ? ` (${partialCount} partially paid)` : ''
                    }${nextCharge ? ` · Next due ${formatDueSummary(nextCharge.dueDate)}` : ''}`}
              </p>
              {totalAdvanceCredit > 0 && (
                <p className="mt-2 text-xs font-medium text-[#166534]">
                  Advance credit balance:{' '}
                  <span className="font-mono tabular-nums">
                    {formatCurrency(totalAdvanceCredit, primaryLease?.currency || defaultCurrency)}
                  </span>
                </p>
              )}
            </div>
            {primaryLease && (
              <div className="mt-6 pt-4 border-t border-slate-100 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-slate-600">
                <span>
                  Monthly rent:{' '}
                  <strong className="font-mono text-slate-900 tabular-nums">
                    {formatCurrency(primaryLease.monthlyRent, primaryLease.currency)}
                  </strong>
                </span>
                <span>
                  Due schedule:{' '}
                  <strong className="text-slate-900">Every {ordinalDay(primaryLease.dueDayOfMonth)}</strong>
                </span>
                {nextDays !== null && nextDays <= 5 && nextDays >= 0 && (
                  <span className="font-medium text-[#B45309]">Due soon</span>
                )}
                {nextDays !== null && nextDays < 0 && (
                  <span className="font-medium text-[#B91C1C]">Action required</span>
                )}
              </div>
            )}
          </div>

          <div className="md:col-span-5 relative rounded-2xl overflow-hidden bg-slate-900 min-h-[180px]">
            <img
              src={resolvePropertyImagePath(
                properties[0]?.imagePath,
                '/src/assets/images/apartment_interior_1797812833961.webp',
              )}
              alt={primaryLease ? primaryLease.propertyName : 'Modern apartment interior'}
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-slate-950/25 to-transparent" />
            <div className="relative z-10 h-full p-5 flex flex-col justify-end text-white">
              <p className="text-xs text-slate-200">{primaryLease ? primaryLease.propertyName : 'My Residence'}</p>
              <p className="mt-0.5 font-display text-lg font-semibold">
                {primaryLease ? primaryLease.unitLabel : 'Waiting for unit link'}
              </p>
              {properties[0]?.address && (
                <p className="mt-1 text-xs text-slate-200/90 line-clamp-1">{properties[0].address}</p>
              )}
            </div>
          </div>
        </div>

        {/* Upcoming & pending bills */}
        <section className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
            <h2 className="font-display text-base font-semibold text-slate-900">Bills & Upcoming Dues</h2>
            <button
              type="button"
              onClick={() => onNavigate('charges')}
              className="inline-flex items-center gap-1 text-sm font-medium text-[#14532D] hover:underline cursor-pointer"
            >
              View all <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          {leases.length === 0 ? (
            <div className="p-8 text-center">
              <p className="font-medium text-slate-900">No unit linked yet</p>
              <p className="mt-1.5 text-sm text-slate-500 max-w-md mx-auto">
                Ask your apartment manager or owner to add your unit using your registered email address ({currentUser.email}). It will appear here automatically.
              </p>
            </div>
          ) : upcomingCharges.length === 0 ? (
            <div className="p-8 text-center">
              <p className="font-medium text-slate-900">All bills paid</p>
              <p className="mt-1 text-sm text-slate-500">
                {pendingPayments.length > 0
                  ? `${pendingPayments.length} payment proof awaiting manager review.`
                  : 'New rent and utility charges will show up here.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {upcomingCharges.map((charge) => {
                const paid = getChargeAmountPaid(charge);
                const balance = getChargeBalance(charge);
                return (
                  <div
                    key={charge.id}
                    className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 truncate">{charge.title}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        <span>{charge.unitLabel}</span>
                        <span aria-hidden="true"> · </span>
                        <span className={statusTextClass(charge.effStatus)}>{formatStatusLabel(charge.effStatus)}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{formatDueSummary(charge.dueDate)}</span>
                      </p>
                      {paid > 0 && balance > 0 && (
                        <p className="mt-0.5 text-[11px] font-mono text-[#0369A1] tabular-nums">
                          Paid {formatCurrency(paid, charge.currency)} of {formatCurrency(charge.amount, charge.currency)}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                      <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {formatCurrency(balance, charge.currency)}
                      </span>
                      <button
                        type="button"
                        onClick={() => onUploadProof(charge)}
                        className="min-h-[40px] px-3.5 rounded-xl bg-[#14532D] text-white text-xs font-medium hover:bg-[#166534] transition-colors cursor-pointer"
                      >
                        Upload Proof
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Recent submitted proofs */}
        {payments.length > 0 && (
          <section className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
              <h2 className="font-display text-base font-semibold text-slate-900">Recent Payment Proofs</h2>
              <button
                type="button"
                onClick={() => onNavigate('payments')}
                className="inline-flex items-center gap-1 text-sm font-medium text-[#14532D] hover:underline cursor-pointer"
              >
                History <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {payments.slice(0, 4).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onReviewPayment(p)}
                  className="w-full px-5 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{p.chargeTitle}</p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      <span>{p.referenceNumber || 'Receipt attached'}</span>
                      <span aria-hidden="true"> · </span>
                      <span
                        className={
                          p.status === 'accepted'
                            ? 'text-[#166534] font-medium'
                            : p.status === 'rejected'
                              ? 'text-[#B91C1C] font-medium'
                              : 'text-[#B45309] font-medium'
                        }
                      >
                        {p.status === 'pending' ? 'Awaiting Review' : p.status === 'accepted' ? 'Accepted' : 'Rejected'}
                      </span>
                    </p>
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
          </section>
        )}
      </div>
    );
  }

  // ---------------- Staff (Manager / Admin / Owner) Home ----------------
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-sm text-slate-500">
            {formatRoleLabel(currentUser.role)} workspace <span aria-hidden="true">·</span> {properties.length}{' '}
            {properties.length === 1 ? 'property' : 'properties'} <span aria-hidden="true">·</span> {activeLeaseCount}{' '}
            active {activeLeaseCount === 1 ? 'tenant' : 'tenants'}
          </p>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
            Overview
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onAddCharge}
            disabled={activeLeaseCount === 0}
            className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Add Charge
          </button>
          <button
            type="button"
            onClick={onApplyElectricAll}
            disabled={activeLeaseCount === 0}
            className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl border border-emerald-200 bg-[#F0FDF4] text-[#14532D] text-sm font-medium hover:bg-emerald-100/70 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Zap className="w-4 h-4" />
            All Electric
          </button>
          {onOpenAutoElectric && (
            <button
              type="button"
              onClick={onOpenAutoElectric}
              disabled={properties.length === 0}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-medium hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <CalendarClock className="w-4 h-4" />
              Auto Split
            </button>
          )}
          <button
            type="button"
            onClick={() => onSendReminder()}
            disabled={activeLeaseCount === 0}
            className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm font-medium hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <BellRing className="w-4 h-4" />
            Send Notice / Reminder
          </button>
        </div>
      </div>

      {/* First-time setup guide if no properties yet */}
      {properties.length === 0 ? (
        <div className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden lg:grid lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-5 relative min-h-[200px]">
            <img
              src="/src/assets/images/property_courtyard_1797812834389.webp"
              alt="Modern apartment courtyard entrance"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-center">
            <h2 className="font-display text-xl font-semibold text-slate-900">
              {canAddProperty ? 'Set up your first property' : 'Waiting for property assignment'}
            </h2>
            <p className="mt-2 text-sm text-slate-600 leading-relaxed max-w-lg">
              {canAddProperty
                ? 'Create an apartment building with payment instructions, add multiple tenants with their own monthly rent and due dates, then start issuing bills and verifying uploaded payment proofs.'
                : 'Ask an owner or admin to assign a property to your account so you can manage its tenants, charges, and payment proofs.'}
            </p>
            {canAddProperty && (
              <div className="mt-5 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={onAddProperty}
                  className="min-h-[44px] inline-flex items-center gap-2 px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] cursor-pointer"
                >
                  <Building2 className="w-4 h-4" />
                  Add First Property
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Adaptive KPI strip */}
          <div className="grid grid-cols-1 min-[340px]:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <button
              type="button"
              onClick={() => onNavigate('payments')}
              className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 text-left hover:border-slate-300 transition-colors cursor-pointer"
            >
              <p className="text-xs sm:text-sm text-slate-500">Proofs to verify</p>
              <p className="mt-2 font-mono text-2xl sm:text-3xl font-semibold text-slate-900 tabular-nums">
                {pendingCount}
              </p>
              <p className={`mt-1 text-xs ${pendingCount > 0 ? 'text-[#B45309] font-medium' : 'text-slate-500'}`}>
                {pendingCount > 0 ? 'Awaiting review' : 'All reviewed'}
              </p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('charges')}
              className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 text-left hover:border-slate-300 transition-colors cursor-pointer"
            >
              <p className="text-xs sm:text-sm text-slate-500">Unpaid balance</p>
              <p className="mt-2 font-mono text-xl sm:text-2xl font-semibold text-slate-900 tabular-nums truncate">
                {formatCurrency(outstandingTotal, defaultCurrency)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {openCount} open bills{partialCount > 0 ? ` · ${partialCount} partial` : ''}
              </p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('charges')}
              className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 text-left hover:border-slate-300 transition-colors cursor-pointer"
            >
              <p className="text-xs sm:text-sm text-slate-500">Overdue bills</p>
              <p className="mt-2 font-mono text-2xl sm:text-3xl font-semibold text-slate-900 tabular-nums">
                {overdueCount}
              </p>
              <p className={`mt-1 text-xs ${overdueCount > 0 ? 'text-[#B91C1C] font-medium' : 'text-slate-500'}`}>
                {overdueCount > 0 ? 'Send reminders' : 'None overdue'}
              </p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('charges')}
              className="bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 text-left hover:border-slate-300 transition-colors cursor-pointer"
            >
              <p className="text-xs sm:text-sm text-slate-500">Verified paid</p>
              <p className="mt-2 font-mono text-xl sm:text-2xl font-semibold text-[#166534] tabular-nums truncate">
                {formatCurrency(collectedTotal, defaultCurrency)}
              </p>
              <p className="mt-1 text-xs text-slate-500 truncate">
                {totalAdvanceCredit > 0
                  ? `+${formatCurrency(totalAdvanceCredit, defaultCurrency)} advance credit`
                  : `of ${formatCurrency(totalBilled, defaultCurrency)} billed`}
              </p>
            </button>
          </div>

          {/* Operational health bars + smart one-click actions */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-6 bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 space-y-3.5">
              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="font-medium text-slate-700">Collection Rate</span>
                  <span className="font-mono font-semibold text-[#166534] tabular-nums">{collectionPct}%</span>
                </div>
                <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#14532D] transition-all duration-300"
                    style={{ width: `${collectionPct}%` }}
                  />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="font-medium text-slate-700">Unit Occupancy</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {activeLeaseCount}/{totalUnits} ({occupancyPct}%)
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#15803D] transition-all duration-300"
                    style={{ width: `${occupancyPct}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="lg:col-span-6 bg-white border border-slate-200/80 rounded-2xl p-4 sm:p-5 flex flex-col justify-center gap-2.5">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Smart Billing Actions
              </p>
              {dueSchedules.length > 0 && onRunDueSchedule && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F0FDF4] border border-emerald-200 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#14532D] truncate">
                      {dueSchedules[0].propertyName} · Monthly {dueSchedules[0].category} split ready
                    </p>
                    <p className="text-[11px] text-slate-600">
                      {formatCurrency(dueSchedules[0].defaultTotalAmount, defaultCurrency)} divided equally by {dueSchedules[0].splitBasis}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRunDueSchedule(dueSchedules[0])}
                    className="min-h-[36px] px-3 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-[#166534] whitespace-nowrap cursor-pointer"
                  >
                    Apply Now
                  </button>
                </div>
              )}
              {missingRentCount > 0 && onGenerateMonthRent && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50/70 border border-amber-200 px-3.5 py-2.5">
                  <p className="text-xs font-medium text-amber-900">
                    {missingRentCount} {missingRentCount === 1 ? 'tenant is' : 'tenants are'} missing {currentMonthLabel} rent.
                  </p>
                  <button
                    type="button"
                    onClick={onGenerateMonthRent}
                    className="min-h-[36px] px-3 rounded-lg bg-[#14532D] text-white text-xs font-medium hover:bg-[#166534] whitespace-nowrap cursor-pointer"
                  >
                    Generate Rent
                  </button>
                </div>
              )}
              {dueSchedules.length === 0 && missingRentCount === 0 && (
                <p className="text-xs text-slate-600">
                  All scheduled monthly rent and utility splits are up to date for {currentMonthLabel}.
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Verification queue */}
            <section className="lg:col-span-6 bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
              <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                <h2 className="font-display text-base font-semibold text-slate-900">Pending Payment Proofs</h2>
                <button
                  type="button"
                  onClick={() => onNavigate('payments')}
                  className="inline-flex items-center gap-1 text-sm font-medium text-[#14532D] hover:underline cursor-pointer"
                >
                  All <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              {pendingPayments.length === 0 ? (
                <div className="p-8 text-center">
                  <Receipt className="w-6 h-6 text-slate-300 mx-auto" />
                  <p className="mt-2 text-sm font-medium text-slate-800">No proofs waiting</p>
                  <p className="mt-1 text-xs text-slate-500">Tenant payment uploads will appear here for verification.</p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {pendingPayments.slice(0, 5).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onReviewPayment(p)}
                      className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 truncate">{p.chargeTitle}</p>
                        <p className="mt-0.5 text-xs text-slate-500 truncate">
                          {p.tenantName} <span aria-hidden="true">·</span> {p.unitLabel} <span aria-hidden="true">·</span>{' '}
                          {p.referenceNumber || 'Photo attached'}
                        </p>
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
            </section>

            {/* Upcoming & overdue charges */}
            <section className="lg:col-span-6 bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
              <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100">
                <h2 className="font-display text-base font-semibold text-slate-900">Upcoming & Overdue Dues</h2>
                <button
                  type="button"
                  onClick={() => onNavigate('charges')}
                  className="inline-flex items-center gap-1 text-sm font-medium text-[#14532D] hover:underline cursor-pointer"
                >
                  All <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              {activeLeaseCount === 0 ? (
                <div className="p-8 text-center">
                  <p className="text-sm font-medium text-slate-800">No tenants added yet</p>
                  <button
                    type="button"
                    onClick={onAddLease}
                    className="mt-3 min-h-[42px] px-4 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] cursor-pointer"
                  >
                    Add First Tenant
                  </button>
                </div>
              ) : upcomingCharges.length === 0 ? (
                <div className="p-8 text-center">
                  <p className="text-sm font-medium text-slate-800">All issued charges are paid</p>
                  <button
                    type="button"
                    onClick={onAddCharge}
                    className="mt-3 min-h-[42px] px-4 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Generate Monthly Rent
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {upcomingCharges.slice(0, 5).map((charge) => {
                    const paid = getChargeAmountPaid(charge);
                    const balance = getChargeBalance(charge);
                    return (
                      <div key={charge.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 truncate">
                            {charge.unitLabel} · {charge.title}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-500 truncate">
                            <span>{charge.tenantName}</span>
                            <span aria-hidden="true"> · </span>
                            <span className={statusTextClass(charge.effStatus)}>
                              {charge.effStatus === 'partially_paid'
                                ? `Partially paid · ${formatDueSummary(charge.dueDate)}`
                                : formatDueSummary(charge.dueDate)}
                            </span>
                          </p>
                          {paid > 0 && balance > 0 && (
                            <p className="mt-0.5 text-[11px] font-mono text-[#0369A1] tabular-nums truncate">
                              Paid {formatCurrency(paid, charge.currency)} of {formatCurrency(charge.amount, charge.currency)}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                            {formatCurrency(balance, charge.currency)}
                          </span>
                          {charge.tenantUid && (
                            <button
                              type="button"
                              onClick={() => onSendReminder(charge)}
                              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-500 hover:text-[#14532D] hover:bg-[#F0FDF4] cursor-pointer"
                              title="Send payment reminder"
                              aria-label={`Remind ${charge.tenantName}`}
                            >
                              <BellRing className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
};
