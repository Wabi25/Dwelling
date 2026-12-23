import type { Charge, Payment } from '../types';
import { formatCategoryLabel, formatMethodLabel, getEffectiveChargeStatus } from './format';

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadCsv(filename: string, rows: Array<Array<string | number | null | undefined>>): void {
  const csv = rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportChargesToCsv(charges: Charge[], filename = 'dwelling-bills.csv'): void {
  const header = [
    'Property',
    'Unit',
    'Tenant',
    'Email',
    'Bill Title',
    'Category',
    'Amount',
    'Currency',
    'Due Date',
    'Status',
    'Remarks',
  ];
  const rows = charges.map((c) => [
    c.propertyName,
    c.unitLabel,
    c.tenantName,
    c.tenantEmail,
    c.title,
    formatCategoryLabel(c.category),
    c.amount.toFixed(2),
    c.currency,
    c.dueDate,
    getEffectiveChargeStatus(c),
    c.notes,
  ]);
  downloadCsv(filename, [header, ...rows]);
}

export function exportPaymentsToCsv(payments: Payment[], filename = 'dwelling-payments.csv'): void {
  const header = [
    'Property',
    'Unit',
    'Tenant',
    'Bill Title',
    'Amount',
    'Currency',
    'Method',
    'Reference No.',
    'Paid Date',
    'Status',
    'Has Proof',
    'Reviewed By',
    'Remarks / Note',
  ];
  const rows = payments.map((p) => [
    p.propertyName,
    p.unitLabel,
    p.tenantName,
    p.chargeTitle,
    p.amount.toFixed(2),
    p.currency,
    formatMethodLabel(p.method),
    p.referenceNumber,
    p.paidDate,
    p.status,
    p.proofUrl || p.hasInlineProof ? 'Yes' : 'No (Manual)',
    p.reviewedByName,
    p.tenantNote || p.rejectionReason,
  ]);
  downloadCsv(filename, [header, ...rows]);
}
