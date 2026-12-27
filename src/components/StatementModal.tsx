import React, { useMemo, useState } from 'react';
import { Check, Copy, FileDown, Share2 } from 'lucide-react';
import type { Charge, CreditDeduction, Property } from '../types';
import {
  formatCategoryLabel,
  formatCreditSourceLabel,
  formatCurrency,
  formatShortDate,
  formatStatusLabel,
  getChargeAmountPaid,
  getChargeBalance,
  getChargeCreditApplied,
  getEffectiveChargeStatus,
  roundMoney,
  statusTextClass,
  todayISO,
} from '../utils/format';
import { isNativeFileShareAvailable } from '../utils/nativeShare';
import { generateAndShareStatementPdf } from '../utils/statementPdf';
import { BottomSheet } from './BottomSheet';

interface StatementModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  charges: Charge[];
  properties: Property[];
  advanceCredit?: number;
  creditDeductions?: CreditDeduction[];
}

export const StatementModal: React.FC<StatementModalProps> = ({
  open,
  onClose,
  title,
  charges,
  properties,
  advanceCredit = 0,
  creditDeductions = [],
}) => {
  const [copied, setCopied] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const nativeShare = isNativeFileShareAvailable();

  const summary = useMemo(() => {
    const currency = charges[0]?.currency || creditDeductions[0]?.currency || properties[0]?.currency || 'PHP';
    const total = roundMoney(charges.reduce((s, c) => s + c.amount, 0));
    const paid = roundMoney(charges.reduce((s, c) => s + getChargeAmountPaid(c), 0));
    const balance = roundMoney(charges.reduce((s, c) => s + getChargeBalance(c), 0));
    const totalCreditDeducted = roundMoney(creditDeductions.reduce((s, d) => s + d.amount, 0));
    return { currency, total, paid, balance, totalCreditDeducted };
  }, [charges, creditDeductions, properties]);

  const paymentInstructions = useMemo(() => {
    const propIds = new Set(charges.map((c) => c.propertyId));
    const match = properties.find((p) => propIds.has(p.id) && p.paymentInstructions);
    return match?.paymentInstructions || '';
  }, [charges, properties]);

  const statementText = useMemo(() => {
    const lines: string[] = [];
    lines.push(`DWELLING — BILLING STATEMENT`);
    lines.push(`Statement: ${title}`);
    lines.push(`Date: ${formatShortDate(todayISO())}`);
    lines.push(`--------------------------------`);
    for (const c of charges) {
      const status = formatStatusLabel(getEffectiveChargeStatus(c));
      const paid = getChargeAmountPaid(c);
      const balance = getChargeBalance(c);
      const cred = getChargeCreditApplied(c);
      const detail =
        paid > 0 && balance > 0
          ? ` | Paid ${formatCurrency(paid, c.currency)} | Balance ${formatCurrency(balance, c.currency)}`
          : '';
      const creditNote = cred > 0 ? ` | Credit Applied -${formatCurrency(cred, c.currency)}` : '';
      lines.push(
        `• ${c.unitLabel} — ${c.title} (${formatCategoryLabel(c.category)}) | ${formatCurrency(c.amount, c.currency)}${detail}${creditNote} | Due ${formatShortDate(c.dueDate)} | ${status}`,
      );
      if (c.notes) {
        lines.push(`  Remarks: ${c.notes}`);
      }
    }
    if (creditDeductions.length > 0) {
      lines.push(`--------------------------------`);
      lines.push(`CREDIT DEDUCTIONS`);
      for (const d of creditDeductions) {
        lines.push(
          `• ${formatShortDate(d.appliedDate)} | ${d.unitLabel} — ${d.chargeTitle} (${formatCreditSourceLabel(d.source)}) | -${formatCurrency(d.amount, d.currency)}`,
        );
      }
    }
    lines.push(`--------------------------------`);
    lines.push(`Total Billed:         ${formatCurrency(summary.total, summary.currency)}`);
    lines.push(`Total Paid:           ${formatCurrency(summary.paid, summary.currency)}`);
    if (summary.totalCreditDeducted > 0) {
      lines.push(`Total Credit Deducted: -${formatCurrency(summary.totalCreditDeducted, summary.currency)}`);
    }
    lines.push(`Balance Due:          ${formatCurrency(summary.balance, summary.currency)}`);
    if (advanceCredit > 0) {
      lines.push(`Remaining Credit:     ${formatCurrency(advanceCredit, summary.currency)}`);
    }
    if (paymentInstructions) {
      lines.push('');
      lines.push(`Payment Details:`);
      lines.push(paymentInstructions);
    }
    return lines.join('\n');
  }, [title, charges, creditDeductions, summary, paymentInstructions, advanceCredit]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(statementText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const handleExportPdf = async () => {
    setPdfError(null);
    setExportingPdf(true);
    try {
      await generateAndShareStatementPdf({
        title,
        charges,
        creditDeductions,
        advanceCredit,
        paymentInstructions,
        currency: summary.currency,
      });
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'Could not generate PDF statement.');
    } finally {
      setExportingPdf(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="Billing Statement"
      subtitle={`${title} · ${charges.length} ${charges.length === 1 ? 'bill' : 'bills'}`}
      maxWidthClass="sm:max-w-xl"
    >
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-2.5 text-center">
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3">
            <p className="text-[11px] text-slate-500">Total Billed</p>
            <p className="mt-1 font-mono text-xs sm:text-sm font-semibold text-slate-900 tabular-nums truncate">
              {formatCurrency(summary.total, summary.currency)}
            </p>
          </div>
          <div className="rounded-xl bg-[#F0FDF4] border border-emerald-200/80 p-3">
            <p className="text-[11px] text-[#14532D]">Paid</p>
            <p className="mt-1 font-mono text-xs sm:text-sm font-semibold text-[#14532D] tabular-nums truncate">
              {formatCurrency(summary.paid, summary.currency)}
            </p>
          </div>
          <div className="rounded-xl bg-amber-50/70 border border-amber-200/80 p-3">
            <p className="text-[11px] text-amber-900">Balance Due</p>
            <p className="mt-1 font-mono text-xs sm:text-sm font-semibold text-amber-900 tabular-nums truncate">
              {formatCurrency(summary.balance, summary.currency)}
            </p>
          </div>
        </div>

        {(advanceCredit > 0 || summary.totalCreditDeducted > 0) && (
          <div className="rounded-xl bg-[#F0FDF4] border border-emerald-200/80 px-3.5 py-2.5 space-y-1 text-xs">
            {summary.totalCreditDeducted > 0 && (
              <div className="flex items-center justify-between">
                <span className="font-medium text-[#14532D]">Total credit deducted</span>
                <span className="font-mono font-semibold text-[#14532D] tabular-nums">
                  -{formatCurrency(summary.totalCreditDeducted, summary.currency)}
                </span>
              </div>
            )}
            {advanceCredit > 0 && (
              <div className="flex items-center justify-between">
                <span className="font-medium text-[#14532D]">Remaining advance credit</span>
                <span className="font-mono font-semibold text-[#14532D] tabular-nums">
                  {formatCurrency(advanceCredit, summary.currency)}
                </span>
              </div>
            )}
          </div>
        )}

        <div className="rounded-xl border border-slate-200/80 divide-y divide-slate-100 max-h-64 overflow-y-auto">
          {charges.length === 0 ? (
            <p className="p-6 text-center text-sm text-slate-500">No bills in this statement.</p>
          ) : (
            charges.map((c) => {
              const status = getEffectiveChargeStatus(c);
              const paid = getChargeAmountPaid(c);
              const balance = getChargeBalance(c);
              const cred = getChargeCreditApplied(c);
              return (
                <div key={c.id} className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900 truncate">
                      {c.unitLabel} · {c.title}
                    </p>
                    <p className="text-slate-500 mt-0.5">
                      {formatCategoryLabel(c.category)} · Due {formatShortDate(c.dueDate)} ·{' '}
                      <span className={`font-medium ${statusTextClass(status)}`}>
                        {formatStatusLabel(status)}
                      </span>
                    </p>
                    {paid > 0 && balance > 0 && (
                      <p className="text-[#0369A1] mt-0.5 font-mono tabular-nums">
                        Paid {formatCurrency(paid, c.currency)} · Balance {formatCurrency(balance, c.currency)}
                      </p>
                    )}
                    {cred > 0 && (
                      <p className="text-[#166534] mt-0.5 font-mono tabular-nums">
                        Credit applied: -{formatCurrency(cred, c.currency)}
                      </p>
                    )}
                    {c.notes && <p className="text-slate-500 mt-0.5 italic">{c.notes}</p>}
                  </div>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">
                    {formatCurrency(c.amount, c.currency)}
                  </span>
                </div>
              );
            })
          )}
        </div>

        {creditDeductions.length > 0 && (
          <div className="space-y-1.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Credit Deductions ({creditDeductions.length})
            </h3>
            <div className="rounded-xl border border-emerald-200/80 bg-[#F0FDF4]/50 divide-y divide-emerald-100 max-h-44 overflow-y-auto">
              {creditDeductions.map((d) => (
                <div key={d.id} className="px-3.5 py-2 flex items-start justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900 truncate">
                      {d.unitLabel} · {d.chargeTitle}
                    </p>
                    <p className="text-slate-500 mt-0.5">
                      {formatShortDate(d.appliedDate)} · {formatCreditSourceLabel(d.source)}
                    </p>
                  </div>
                  <span className="font-mono font-semibold text-[#166534] tabular-nums shrink-0">
                    -{formatCurrency(d.amount, d.currency)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {paymentInstructions && (
          <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3 text-xs text-slate-600 whitespace-pre-line">
            <strong className="text-slate-800 block mb-1">Payment Instructions</strong>
            {paymentInstructions}
          </div>
        )}

        {pdfError && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800">
            {pdfError}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            {copied ? <Check className="w-4 h-4 text-[#166534]" /> : <Copy className="w-4 h-4" />}
            {copied ? 'Copied!' : 'Copy Summary'}
          </button>
          <button
            type="button"
            disabled={exportingPdf}
            onClick={() => void handleExportPdf()}
            className="min-h-[44px] inline-flex items-center gap-1.5 px-4 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
          >
            {nativeShare ? <Share2 className="w-4 h-4" /> : <FileDown className="w-4 h-4" />}
            {exportingPdf ? 'Creating PDF...' : nativeShare ? 'Share PDF' : 'Download PDF'}
          </button>
        </div>
      </div>
    </BottomSheet>
  );
};
