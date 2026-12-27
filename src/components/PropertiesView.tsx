import React from 'react';
import { Building2, Edit3, Plus, Trash2, UserPlus, Zap } from 'lucide-react';
import type { Lease, Property } from '../types';
import { formatCurrency, ordinalDay, resolvePropertyImagePath } from '../utils/format';

interface PropertiesViewProps {
  properties: Property[];
  leases: Lease[];
  canAddProperty?: boolean;
  canDeleteProperty?: boolean;
  onAddProperty: () => void;
  onEditProperty: (property: Property) => void;
  onDeleteProperty?: (property: Property) => void;
  onAddLease: (propertyId: string) => void;
  onEditLease: (lease: Lease) => void;
  onAddChargeForLease: (leaseId: string) => void;
  onApplyElectricForProperty?: (propertyId: string) => void;
  onApplyLeaseCredit?: (lease: Lease) => void;
}

export const PropertiesView: React.FC<PropertiesViewProps> = ({
  properties,
  leases,
  canAddProperty = true,
  canDeleteProperty = false,
  onAddProperty,
  onEditProperty,
  onDeleteProperty,
  onAddLease,
  onEditLease,
  onAddChargeForLease,
  onApplyElectricForProperty,
  onApplyLeaseCredit,
}) => {
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
            Properties & Tenants
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Assign multiple tenants per building with individual rent amounts and due dates.
          </p>
        </div>
        {canAddProperty && (
          <button
            type="button"
            onClick={onAddProperty}
            className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Add Property
          </button>
        )}
      </div>

      {properties.length === 0 ? (
        <div className="bg-white border border-slate-200/80 rounded-2xl p-10 text-center">
          <Building2 className="w-7 h-7 text-slate-300 mx-auto" />
          <p className="mt-3 font-medium text-slate-900">
            {canAddProperty ? 'No properties yet' : 'No assigned properties yet'}
          </p>
          <p className="mt-1 text-sm text-slate-500 max-w-sm mx-auto">
            {canAddProperty
              ? 'Start by adding your first apartment building, then add each tenant unit and its monthly due date.'
              : 'Ask an owner or admin to assign a property to your manager account.'}
          </p>
          {canAddProperty && (
            <button
              type="button"
              onClick={onAddProperty}
              className="mt-5 min-h-[44px] inline-flex items-center gap-2 px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Add First Property
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {properties.map((prop) => {
            const propLeases = leases
              .filter((l) => l.propertyId === prop.id)
              .sort((a, b) => a.unitLabel.localeCompare(b.unitLabel));
            const occupiedCount = propLeases.filter((l) => l.status !== 'ended').length;

            return (
              <section key={prop.id} className="bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
                <div className="lg:grid lg:grid-cols-12 items-stretch border-b border-slate-100">
                  <div className="lg:col-span-4 aspect-[16/9] lg:aspect-auto relative bg-slate-100">
                    <img
                      src={resolvePropertyImagePath(prop.imagePath)}
                      alt={prop.name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="lg:col-span-8 p-5 sm:p-6 flex flex-col justify-between gap-4">
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <h2 className="font-display text-xl font-semibold text-slate-900">{prop.name}</h2>
                        <p className="mt-1 text-sm text-slate-600">{prop.address}</p>
                        <p className="mt-1.5 text-xs text-slate-500">
                          <span className="tabular-nums">
                            {occupiedCount} of {prop.totalUnits} units assigned
                          </span>
                          <span aria-hidden="true"> · </span>
                          <span>{prop.currency}</span>
                          {prop.description && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span>{prop.description}</span>
                            </>
                          )}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onEditProperty(prop)}
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer shrink-0"
                          aria-label={`Edit ${prop.name}`}
                          title="Edit property"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        {canDeleteProperty && onDeleteProperty && (
                          <button
                            type="button"
                            onClick={() => onDeleteProperty(prop)}
                            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:text-[#B91C1C] hover:border-red-200 hover:bg-red-50 transition-colors cursor-pointer shrink-0"
                            aria-label={`Delete ${prop.name}`}
                            title="Delete property"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    {prop.paymentInstructions && (
                      <p className="text-xs text-slate-600 bg-slate-50 rounded-xl px-3.5 py-2.5 whitespace-pre-line">
                        <strong className="text-slate-800">Payment details: </strong>
                        {prop.paymentInstructions}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onAddLease(prop.id)}
                        className="min-h-[42px] inline-flex items-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] cursor-pointer"
                      >
                        <UserPlus className="w-4 h-4" />
                        Add Tenant
                      </button>
                      {occupiedCount > 0 && onApplyElectricForProperty && (
                        <button
                          type="button"
                          onClick={() => onApplyElectricForProperty(prop.id)}
                          className="min-h-[42px] inline-flex items-center gap-1.5 px-4 rounded-xl border border-emerald-200 bg-[#F0FDF4] text-[#14532D] text-sm font-medium hover:bg-emerald-100/70 cursor-pointer"
                        >
                          <Zap className="w-4 h-4" />
                          Apply Electric Bill
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Tenant roster */}
                {propLeases.length === 0 ? (
                  <div className="p-6 text-sm text-slate-500">
                    No tenants assigned to this property yet. Tap &ldquo;Add Tenant&rdquo; to set up a unit and due date.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {propLeases.map((lease) => (
                      <div
                        key={lease.id}
                        className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-baseline gap-2 flex-wrap">
                            <p className="font-medium text-slate-900">
                              {lease.unitLabel} · {lease.tenantName}
                            </p>
                            <span
                              className={`text-xs font-medium ${
                                lease.status === 'active'
                                  ? 'text-[#166534]'
                                  : lease.status === 'pending_link'
                                    ? 'text-[#B45309]'
                                    : 'text-slate-400'
                              }`}
                            >
                              {lease.status === 'active'
                                ? 'Linked'
                                : lease.status === 'pending_link'
                                  ? 'Pending signup'
                                  : 'Ended'}
                            </span>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span>{lease.tenantEmail}</span>
                            <span aria-hidden="true">·</span>
                            <span>Due every {ordinalDay(lease.dueDayOfMonth)}</span>
                            {lease.tenantPhone && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{lease.tenantPhone}</span>
                              </>
                            )}
                            {typeof lease.creditBalance === 'number' && lease.creditBalance > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#166534] font-medium">
                                  Credit: {formatCurrency(lease.creditBalance, lease.currency)}
                                </span>
                              </>
                            )}
                          </p>
                        </div>

                        <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                          <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums mr-1">
                            {formatCurrency(lease.monthlyRent, lease.currency)}/mo
                          </span>
                          {typeof lease.creditBalance === 'number' && lease.creditBalance > 0 && onApplyLeaseCredit && (
                            <button
                              type="button"
                              onClick={() => onApplyLeaseCredit(lease)}
                              className="min-h-[38px] px-3 rounded-xl border border-emerald-200 bg-[#F0FDF4] text-xs font-medium text-[#14532D] hover:bg-emerald-100/70 cursor-pointer whitespace-nowrap"
                              title="Apply advance credit to this lease's oldest unpaid bills"
                            >
                              Apply Credit
                            </button>
                          )}
                          {lease.status !== 'ended' && (
                            <button
                              type="button"
                              onClick={() => onAddChargeForLease(lease.id)}
                              className="min-h-[38px] px-3 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                            >
                              Bill
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onEditLease(lease)}
                            className="min-h-[38px] px-3 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                          >
                            Edit
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
