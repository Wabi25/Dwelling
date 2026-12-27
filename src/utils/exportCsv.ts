import { Encoding } from '@capacitor/filesystem';
import type { Charge, Payment } from '../types';
import {
  formatCategoryLabel,
  formatMethodLabel,
  formatStatusLabel,
  getChargeAmountPaid,
  getChargeBalance,
  getEffectiveChargeStatus,
} from './format';
import { sanitizeFilename, shareOrDownloadFile, type ShareOrDownloadResult } from './nativeShare';

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

async function downloadCsv(
  filename: string,
  rows: Array<Array<string | number | null | undefined>>,
  title: string,
): Promise<ShareOrDownloadResult> {
  const csv = `\uFEFF${rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')}`;
  const safeName = sanitizeFilename(filename, '.csv');
  return shareOrDownloadFile({
    filename: safeName,
    data: csv,
    mimeType: 'text/csv;charset=utf-8;',
    encoding: Encoding.UTF8,
    title,
    dialogTitle: `Share ${title}`,
  });
}

export async function exportChargesToCsv(
  charges: Charge[],
  filename = 'dwelling-bills.csv',
): Promise<ShareOrDownloadResult> {
  const header = [
    'Property',
    'Unit',
    'Tenant',
    'Email',
    'Bill Title',
    'Category',
    'Amount Billed',
    'Amount Paid',
    'Balance',
    'Currency',
    'Due Date',
    'Status',
    'Remarks',
  ];
  const rows = charges.map((c) => {
    const paid = getChargeAmountPaid(c);
    const balance = getChargeBalance(c);
    return [
      c.propertyName,
      c.unitLabel,
      c.tenantName,
      c.tenantEmail,
      c.title,
      formatCategoryLabel(c.category),
      c.amount.toFixed(2),
      paid.toFixed(2),
      balance.toFixed(2),
      c.currency,
      c.dueDate,
      formatStatusLabel(getEffectiveChargeStatus(c)),
      c.notes,
    ];
  });
  return downloadCsv(filename, [header, ...rows], 'Dwelling Bills CSV');
}

export async function exportPaymentsToCsv(
  payments: Payment[],
  filename = 'dwelling-payments.csv',
): Promise<ShareOrDownloadResult> {
  const header = [
    'Property',
    'Unit',
    'Tenant',
    'Bill Title',
    'Amount Submitted',
    'Applied Amount',
    'Advance Credit',
    'Currency',
    'Method',
    'Reference No.',
    'Paid Date',
    'Status',
    'Has Proof',
    'Reviewed By',
    'Remarks / Note',
  ];
  const rows = payments.map((p) => {
    const credit = typeof p.creditAmount === 'number' ? p.creditAmount : 0;
    const applied =
      typeof p.appliedAmount === 'number'
        ? p.appliedAmount
        : p.status === 'accepted'
          ? Math.max(0, p.amount - credit)
          : 0;
    return [
      p.propertyName,
      p.unitLabel,
      p.tenantName,
      p.chargeTitle,
      p.amount.toFixed(2),
      applied.toFixed(2),
      credit.toFixed(2),
      p.currency,
      formatMethodLabel(p.method),
      p.referenceNumber,
      p.paidDate,
      p.status,
      p.proofUrl || p.hasInlineProof ? 'Yes' : 'No (Manual)',
      p.reviewedByName,
      p.tenantNote || p.rejectionReason,
    ];
  });
  return downloadCsv(filename, [header, ...rows], 'Dwelling Payments CSV');
}
