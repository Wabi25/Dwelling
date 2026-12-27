import { jsPDF } from 'jspdf';
import type { Charge, CreditDeduction } from '../types';
import {
  formatCategoryLabel,
  formatCreditSourceLabel,
  formatShortDate,
  formatStatusLabel,
  getChargeAmountPaid,
  getChargeBalance,
  getChargeCreditApplied,
  getEffectiveChargeStatus,
  roundMoney,
  todayISO,
} from './format';
import { sanitizeFilename, shareOrDownloadFile, type ShareOrDownloadResult } from './nativeShare';

interface StatementPdfInput {
  title: string;
  charges: Charge[];
  creditDeductions: CreditDeduction[];
  advanceCredit: number;
  paymentInstructions: string;
  currency: string;
}

/**
 * Use ISO currency codes instead of Unicode symbols like "₱" because jsPDF's
 * built-in Helvetica font uses WinAnsi encoding and cannot render the peso sign.
 */
export function formatPdfMoney(amount: number, currency: string): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const formatted = safe.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${currency || 'PHP'} ${formatted}`;
}

export async function generateAndShareStatementPdf(
  input: StatementPdfInput,
): Promise<ShareOrDownloadResult> {
  const { title, charges, creditDeductions, advanceCredit, paymentInstructions, currency } = input;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 40;
  const contentWidth = pageWidth - margin * 2;
  const bottomLimit = pageHeight - 52;

  const totalBilled = roundMoney(charges.reduce((s, c) => s + c.amount, 0));
  const totalPaid = roundMoney(charges.reduce((s, c) => s + getChargeAmountPaid(c), 0));
  const totalBalance = roundMoney(charges.reduce((s, c) => s + getChargeBalance(c), 0));
  const totalCreditDeducted = roundMoney(creditDeductions.reduce((s, d) => s + d.amount, 0));

  let y = margin;

  const ensureSpace = (needed: number) => {
    if (y + needed > bottomLimit) {
      doc.addPage();
      y = margin;
    }
  };

  // Top brand accent bar
  doc.setFillColor(20, 83, 45);
  doc.rect(0, 0, pageWidth, 8, 'F');
  y = 34;

  // Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(20, 83, 45);
  doc.text('DWELLING', margin, y);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(100, 116, 139);
  doc.text(`Generated ${formatShortDate(todayISO())}`, pageWidth - margin, y, { align: 'right' });

  y += 20;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text('Billing Statement', margin, y);

  y += 16;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(71, 85, 105);
  const subtitleLines = doc.splitTextToSize(
    `${title} · ${charges.length} ${charges.length === 1 ? 'bill' : 'bills'}`,
    contentWidth,
  );
  doc.text(subtitleLines, margin, y);
  y += subtitleLines.length * 13 + 12;

  // Summary cards (3 columns)
  const cardGap = 10;
  const cardWidth = (contentWidth - cardGap * 2) / 3;
  const cardHeight = 46;

  const cards = [
    { label: 'Total Billed', value: formatPdfMoney(totalBilled, currency), bg: [248, 250, 252] as const, border: [226, 232, 240] as const, text: [15, 23, 42] as const },
    { label: 'Paid', value: formatPdfMoney(totalPaid, currency), bg: [240, 253, 244] as const, border: [187, 247, 208] as const, text: [20, 83, 45] as const },
    { label: 'Balance Due', value: formatPdfMoney(totalBalance, currency), bg: [255, 251, 235] as const, border: [253, 230, 138] as const, text: [120, 53, 15] as const },
  ];

  cards.forEach((card, i) => {
    const x = margin + i * (cardWidth + cardGap);
    doc.setFillColor(card.bg[0], card.bg[1], card.bg[2]);
    doc.setDrawColor(card.border[0], card.border[1], card.border[2]);
    doc.roundedRect(x, y, cardWidth, cardHeight, 6, 6, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(card.label, x + 10, y + 16);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(card.text[0], card.text[1], card.text[2]);
    doc.text(card.value, x + 10, y + 34);
  });

  y += cardHeight + 12;

  // Advance credit summary box
  if (totalCreditDeducted > 0 || advanceCredit > 0) {
    const rowCount = (totalCreditDeducted > 0 ? 1 : 0) + (advanceCredit > 0 ? 1 : 0);
    const boxHeight = rowCount * 16 + 16;
    ensureSpace(boxHeight + 8);
    doc.setFillColor(240, 253, 244);
    doc.setDrawColor(187, 247, 208);
    doc.roundedRect(margin, y, contentWidth, boxHeight, 6, 6, 'FD');
    let cy = y + 18;
    doc.setFontSize(9.5);
    if (totalCreditDeducted > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(20, 83, 45);
      doc.text('Total credit deducted', margin + 12, cy);
      doc.setFont('helvetica', 'bold');
      doc.text(`-${formatPdfMoney(totalCreditDeducted, currency)}`, pageWidth - margin - 12, cy, { align: 'right' });
      cy += 16;
    }
    if (advanceCredit > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(20, 83, 45);
      doc.text('Remaining advance credit', margin + 12, cy);
      doc.setFont('helvetica', 'bold');
      doc.text(formatPdfMoney(advanceCredit, currency), pageWidth - margin - 12, cy, { align: 'right' });
    }
    y += boxHeight + 14;
  }

  // Bills table header
  ensureSpace(40);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(71, 85, 105);
  doc.text('ITEMIZED BILLS', margin, y);
  y += 8;

  doc.setFillColor(241, 245, 249);
  doc.rect(margin, y, contentWidth, 22, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.text('Bill / Unit', margin + 8, y + 14);
  doc.text('Due', margin + 275, y + 14);
  doc.text('Status', margin + 350, y + 14);
  doc.text('Amount', pageWidth - margin - 8, y + 14, { align: 'right' });
  y += 22;

  if (charges.length === 0) {
    ensureSpace(32);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No bills in this statement.', margin + 8, y + 20);
    y += 32;
  } else {
    for (const c of charges) {
      const paid = getChargeAmountPaid(c);
      const balance = getChargeBalance(c);
      const creditApplied = getChargeCreditApplied(c);
      const statusLabel = formatStatusLabel(getEffectiveChargeStatus(c));

      const detailParts: string[] = [formatCategoryLabel(c.category)];
      if (paid > 0 && balance > 0) {
        detailParts.push(`Paid ${formatPdfMoney(paid, c.currency)}`);
        detailParts.push(`Bal ${formatPdfMoney(balance, c.currency)}`);
      }
      if (creditApplied > 0) {
        detailParts.push(`Credit -${formatPdfMoney(creditApplied, c.currency)}`);
      }

      const titleLines = doc.splitTextToSize(`${c.unitLabel} — ${c.title}`, 255);
      const detailLines = doc.splitTextToSize(detailParts.join(' · '), 255);
      const noteLines = c.notes ? doc.splitTextToSize(`Remarks: ${c.notes}`, 255) : [];
      const rowHeight = Math.max(
        28,
        12 + titleLines.length * 11.5 + detailLines.length * 10.5 + noteLines.length * 10.5,
      );

      ensureSpace(rowHeight + 4);

      doc.setDrawColor(226, 232, 240);
      doc.line(margin, y + rowHeight, pageWidth - margin, y + rowHeight);

      let ry = y + 14;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.2);
      doc.setTextColor(15, 23, 42);
      doc.text(titleLines, margin + 8, ry);

      ry += titleLines.length * 11.5;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.2);
      doc.setTextColor(100, 116, 139);
      doc.text(detailLines, margin + 8, ry);

      if (noteLines.length > 0) {
        ry += detailLines.length * 10.5;
        doc.setFont('helvetica', 'italic');
        doc.text(noteLines, margin + 8, ry);
      }

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(71, 85, 105);
      doc.text(formatShortDate(c.dueDate), margin + 275, y + 14);
      doc.text(statusLabel, margin + 350, y + 14);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.2);
      doc.setTextColor(15, 23, 42);
      doc.text(formatPdfMoney(c.amount, c.currency), pageWidth - margin - 8, y + 14, { align: 'right' });

      y += rowHeight;
    }
  }

  // Credit Deductions ledger
  if (creditDeductions.length > 0) {
    y += 18;
    ensureSpace(44);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(20, 83, 45);
    doc.text(`CREDIT DEDUCTIONS (${creditDeductions.length})`, margin, y);
    y += 8;

    doc.setFillColor(240, 253, 244);
    doc.rect(margin, y, contentWidth, 20, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(20, 83, 45);
    doc.text('Date', margin + 8, y + 13);
    doc.text('Bill / Unit', margin + 95, y + 13);
    doc.text('Source', margin + 320, y + 13);
    doc.text('Credit', pageWidth - margin - 8, y + 13, { align: 'right' });
    y += 20;

    for (const d of creditDeductions) {
      const descLines = doc.splitTextToSize(`${d.unitLabel} — ${d.chargeTitle}`, 215);
      const rowHeight = Math.max(22, 10 + descLines.length * 10.5);
      ensureSpace(rowHeight + 2);

      doc.setDrawColor(220, 252, 231);
      doc.line(margin, y + rowHeight, pageWidth - margin, y + rowHeight);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.4);
      doc.setTextColor(71, 85, 105);
      doc.text(formatShortDate(d.appliedDate), margin + 8, y + 13);

      doc.setTextColor(15, 23, 42);
      doc.text(descLines, margin + 95, y + 13);

      doc.setTextColor(100, 116, 139);
      doc.text(formatCreditSourceLabel(d.source), margin + 320, y + 13);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(22, 101, 52);
      doc.text(`-${formatPdfMoney(d.amount, d.currency)}`, pageWidth - margin - 8, y + 13, { align: 'right' });

      y += rowHeight;
    }
  }

  // Payment instructions
  if (paymentInstructions.trim()) {
    y += 18;
    const instrLines = doc.splitTextToSize(paymentInstructions.trim(), contentWidth - 24);
    const boxHeight = instrLines.length * 12 + 30;
    ensureSpace(boxHeight);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(margin, y, contentWidth, boxHeight, 6, 6, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text('Payment Instructions', margin + 12, y + 16);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(71, 85, 105);
    doc.text(instrLines, margin + 12, y + 30);
  }

  // Page footers
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Dwelling Billing Statement · Page ${p} of ${totalPages}`,
      pageWidth / 2,
      pageHeight - 24,
      { align: 'center' },
    );
  }

  const dataUri = doc.output('datauristring');
  const base64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
  const filename = sanitizeFilename(`dwelling-statement-${title}-${todayISO()}`, '.pdf');

  return shareOrDownloadFile({
    filename,
    data: base64,
    mimeType: 'application/pdf',
    title: `Billing Statement — ${title}`,
    text: `Billing statement (${title}) generated from Dwelling.`,
    dialogTitle: 'Share billing statement PDF',
  });
}
