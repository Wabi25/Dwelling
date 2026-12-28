import type { Payment, PaymentReceipt } from '../types';
import { todayISO } from './format';

export const RECEIPT_FOOTER_TEXT =
  'Acknowledgment receipt only. Not an official BIR invoice.';

/**
 * Returns the full uppercase random portion of paymentId (stripping the leading
 * "pay_" prefix when present and preserving any remaining characters so every
 * payment ID maps uniquely to its receipt number without a shared counter).
 */
export function getPaymentReceiptSuffix(paymentId: string): string {
  const afterPrefix =
    paymentId.length > 4 && paymentId.startsWith('pay_')
      ? paymentId.slice(4)
      : paymentId;
  return afterPrefix.toUpperCase();
}

export function buildReceiptNumber(paymentId: string, year: number): string {
  return `RCP-${Math.floor(year)}-${getPaymentReceiptSuffix(paymentId)}`;
}

/**
 * Deterministic fallback identifier for legacy accepted payments created before
 * Phase 5 receipts existed. Never claims a sequential counter number.
 */
export function buildLegacyReceiptNumber(paymentId: string): string {
  const afterPrefix = paymentId.startsWith('pay_') ? paymentId.slice(4) : paymentId;
  const clean = afterPrefix.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const suffix = clean.length > 10 ? clean.slice(0, 10) : clean || 'RECORD';
  return `RCP-LEGACY-${suffix}`;
}

export interface ReceiptPdfModel {
  receiptNumber: string;
  isLegacy: boolean;
  propertyName: string;
  unitLabel: string;
  tenantName: string;
  billTitle: string;
  amount: number;
  appliedAmount: number;
  creditAdded: number;
  remainingBalance: number | null;
  currency: string;
  method: Payment['method'];
  referenceNumber: string;
  paidDate: string;
  issuedDate: string;
  reviewedByName: string;
  isManual: boolean;
  notes: string;
}

export function receiptToPdfModel(receipt: PaymentReceipt): ReceiptPdfModel {
  return {
    receiptNumber: receipt.receiptNumber,
    isLegacy: false,
    propertyName: receipt.propertyName,
    unitLabel: receipt.unitLabel,
    tenantName: receipt.tenantName,
    billTitle: receipt.billTitle,
    amount: receipt.amount,
    appliedAmount: receipt.appliedAmount,
    creditAdded: receipt.creditAdded,
    remainingBalance: receipt.remainingBalance,
    currency: receipt.currency,
    method: receipt.method,
    referenceNumber: receipt.referenceNumber,
    paidDate: receipt.paidDate,
    issuedDate: receipt.issuedDate,
    reviewedByName: receipt.reviewedByName,
    isManual: receipt.isManual,
    notes: receipt.notes,
  };
}

export function legacyPaymentToReceiptModel(
  payment: Payment,
  currentChargeBalance: number | null,
): ReceiptPdfModel {
  const appliedAmount =
    typeof payment.appliedAmount === 'number' ? payment.appliedAmount : payment.amount;
  const creditAdded = typeof payment.creditAmount === 'number' ? payment.creditAmount : 0;
  return {
    receiptNumber: buildLegacyReceiptNumber(payment.id),
    isLegacy: true,
    propertyName: payment.propertyName,
    unitLabel: payment.unitLabel,
    tenantName: payment.tenantName,
    billTitle: payment.chargeTitle,
    amount: payment.amount,
    appliedAmount,
    creditAdded,
    remainingBalance: currentChargeBalance,
    currency: payment.currency,
    method: payment.method,
    referenceNumber: payment.referenceNumber,
    paidDate: payment.paidDate,
    issuedDate: todayISO(),
    reviewedByName: payment.reviewedByName || 'Management',
    isManual: !payment.proofUrl && !payment.hasInlineProof,
    notes: payment.tenantNote || '',
  };
}
