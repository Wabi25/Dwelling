import { jsPDF } from 'jspdf';
import { formatMethodLabel, formatShortDate } from './format';
import { sanitizeFilename, shareOrDownloadFile, type ShareOrDownloadResult } from './nativeShare';
import { formatPdfMoney } from './statementPdf';
import { RECEIPT_FOOTER_TEXT, type ReceiptPdfModel } from './receipts';

export async function generateAndShareReceiptPdf(
  receipt: ReceiptPdfModel,
): Promise<ShareOrDownloadResult> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 40;
  const contentWidth = pageWidth - margin * 2;

  // Top brand accent bar
  doc.setFillColor(20, 83, 45);
  doc.rect(0, 0, pageWidth, 8, 'F');

  let y = 36;

  // Brand + issued date
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(20, 83, 45);
  doc.text('DWELLING', margin, y);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(100, 116, 139);
  doc.text(`Issued ${formatShortDate(receipt.issuedDate)}`, pageWidth - margin, y, {
    align: 'right',
  });

  y += 22;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(15, 23, 42);
  doc.text('Payment Receipt', margin, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(20, 83, 45);
  doc.text(receipt.receiptNumber, pageWidth - margin, y, { align: 'right' });

  y += 14;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `${receipt.propertyName} · ${receipt.unitLabel}`,
    margin,
    y,
  );
  y += 14;

  // Legacy banner if generated on demand from pre-Phase-5 payment records
  if (receipt.isLegacy) {
    const legacyText =
      'Legacy receipt: generated from older payment records. Remaining balance reflects the current bill status when available.';
    const legacyLines = doc.splitTextToSize(legacyText, contentWidth - 24);
    const boxH = legacyLines.length * 12 + 16;
    doc.setFillColor(255, 251, 235);
    doc.setDrawColor(253, 230, 138);
    doc.roundedRect(margin, y, contentWidth, boxH, 6, 6, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(120, 53, 15);
    doc.text(legacyLines, margin + 12, y + 17);
    y += boxH + 12;
  } else {
    y += 4;
  }

  // Highlighted amount card
  const amountBoxH = 68;
  doc.setFillColor(240, 253, 244);
  doc.setDrawColor(187, 247, 208);
  doc.roundedRect(margin, y, contentWidth, amountBoxH, 8, 8, 'FD');

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(22, 101, 52);
  doc.text(
    receipt.isManual ? 'Amount received (manual entry)' : 'Amount received & verified',
    margin + 16,
    y + 22,
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.setTextColor(20, 83, 45);
  doc.text(formatPdfMoney(receipt.amount, receipt.currency), margin + 16, y + 49);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(22, 101, 52);
  doc.text('ACCEPTED', pageWidth - margin - 16, y + 39, { align: 'right' });

  y += amountBoxH + 18;

  // Details table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  doc.text('RECEIPT DETAILS', margin, y);
  y += 10;

  const remainingBalanceDisplay =
    receipt.remainingBalance === null
      ? 'Not recorded (legacy bill)'
      : formatPdfMoney(receipt.remainingBalance, receipt.currency);

  const rows: { label: string; value: string; bold?: boolean; green?: boolean }[] = [
    { label: 'Receipt Number', value: receipt.receiptNumber, bold: true },
    { label: 'Property', value: receipt.propertyName },
    { label: 'Unit', value: receipt.unitLabel },
    { label: 'Tenant', value: receipt.tenantName },
    { label: 'Bill', value: receipt.billTitle },
    { label: 'Amount Paid', value: formatPdfMoney(receipt.amount, receipt.currency), bold: true },
    { label: 'Applied to Bill', value: formatPdfMoney(receipt.appliedAmount, receipt.currency) },
    {
      label: 'Credit Added',
      value:
        receipt.creditAdded > 0
          ? `+${formatPdfMoney(receipt.creditAdded, receipt.currency)}`
          : formatPdfMoney(0, receipt.currency),
      bold: receipt.creditAdded > 0,
      green: receipt.creditAdded > 0,
    },
    {
      label: receipt.isLegacy ? 'Current Bill Balance' : 'Remaining Balance',
      value: remainingBalanceDisplay,
      bold: true,
    },
    { label: 'Payment Method', value: formatMethodLabel(receipt.method) },
    { label: 'Reference No.', value: receipt.referenceNumber || '-' },
    { label: 'Date Paid', value: formatShortDate(receipt.paidDate) },
    { label: 'Reviewed By', value: receipt.reviewedByName || 'Management' },
  ];

  const labelColW = 165;
  const valueColX = margin + labelColW;
  const valueColW = contentWidth - labelColW - 14;

  const tableTop = y;
  doc.setDrawColor(226, 232, 240);

  let rowY = tableTop;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const valueLines = doc.splitTextToSize(r.value, valueColW);
    const rowH = Math.max(26, valueLines.length * 12 + 12);

    if (i % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(margin, rowY, contentWidth, rowH, 'F');
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(100, 116, 139);
    doc.text(r.label, margin + 12, rowY + 17);

    doc.setFont('helvetica', r.bold ? 'bold' : 'normal');
    doc.setFontSize(9.5);
    if (r.green) {
      doc.setTextColor(22, 101, 52);
    } else {
      doc.setTextColor(15, 23, 42);
    }
    doc.text(valueLines, valueColX, rowY + 17);

    rowY += rowH;
    if (i < rows.length - 1) {
      doc.setDrawColor(226, 232, 240);
      doc.line(margin, rowY, pageWidth - margin, rowY);
    }
  }

  // Outer border around details table
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, tableTop, contentWidth, rowY - tableTop, 6, 6, 'S');
  y = rowY + 18;

  // Remarks / notes
  if (receipt.notes.trim()) {
    const noteLines = doc.splitTextToSize(receipt.notes.trim(), contentWidth - 24);
    const noteBoxH = noteLines.length * 12 + 30;
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(margin, y, contentWidth, noteBoxH, 6, 6, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(15, 23, 42);
    doc.text(receipt.isManual ? 'Management Remarks' : 'Notes', margin + 12, y + 16);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(71, 85, 105);
    doc.text(noteLines, margin + 12, y + 30);
  }

  // Footer required disclaimer
  doc.setDrawColor(226, 232, 240);
  doc.line(margin, pageHeight - 54, pageWidth - margin, pageHeight - 54);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(RECEIPT_FOOTER_TEXT, pageWidth / 2, pageHeight - 36, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(148, 163, 184);
  doc.text(
    `Dwelling · ${receipt.receiptNumber}`,
    pageWidth / 2,
    pageHeight - 22,
    { align: 'center' },
  );

  const dataUri = doc.output('datauristring');
  const base64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
  const filename = sanitizeFilename(`dwelling-receipt-${receipt.receiptNumber}`, '.pdf');

  return shareOrDownloadFile({
    filename,
    data: base64,
    mimeType: 'application/pdf',
    title: `Payment Receipt ${receipt.receiptNumber}`,
    text: `Payment receipt ${receipt.receiptNumber} for ${receipt.billTitle} (${receipt.unitLabel}). ${RECEIPT_FOOTER_TEXT}`,
    dialogTitle: 'Share payment receipt PDF',
  });
}
