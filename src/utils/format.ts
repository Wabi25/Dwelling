import { differenceInCalendarDays, format, isValid, parseISO } from 'date-fns';
import type {
  Charge,
  ChargeCategory,
  ChargeStatus,
  CreditDeductionSource,
  PaymentMethod,
  UserRole,
} from '../types';

export const CURRENCIES = [
  { code: 'PHP', label: 'PHP (₱)' },
  { code: 'USD', label: 'USD ($)' },
  { code: 'EUR', label: 'EUR (€)' },
  { code: 'GBP', label: 'GBP (£)' },
  { code: 'SGD', label: 'SGD (S$)' },
  { code: 'AUD', label: 'AUD (A$)' },
];

export const CHARGE_CATEGORIES: { value: ChargeCategory; label: string }[] = [
  { value: 'rent', label: 'Monthly Rent' },
  { value: 'water', label: 'Water Bill' },
  { value: 'electricity', label: 'Electricity Bill' },
  { value: 'parking', label: 'Parking Fee' },
  { value: 'maintenance', label: 'Maintenance / Repair' },
  { value: 'penalty', label: 'Late Fee / Penalty' },
  { value: 'other', label: 'Other Charge' },
];

export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'ewallet', label: 'E-Wallet (GCash / Maya / PayPal)' },
  { value: 'cash', label: 'Cash' },
  { value: 'check', label: 'Check' },
  { value: 'card', label: 'Debit / Credit Card' },
  { value: 'other', label: 'Other' },
];

export const PROPERTY_IMAGES = [
  '/src/assets/images/apartment_hero_1797812832928.webp',
  '/src/assets/images/property_courtyard_1797812834389.webp',
  '/src/assets/images/apartment_interior_1797812833961.webp',
];

export const LEGACY_PROPERTY_IMAGE_MAP: Record<string, string> = {
  '/src/assets/images/apartment_hero_1797812832928.jpg':
    '/src/assets/images/apartment_hero_1797812832928.webp',
  '/src/assets/images/property_courtyard_1797812834389.jpg':
    '/src/assets/images/property_courtyard_1797812834389.webp',
  '/src/assets/images/apartment_interior_1797812833961.jpg':
    '/src/assets/images/apartment_interior_1797812833961.webp',
};

export function resolvePropertyImagePath(
  imagePath?: string,
  fallback: string = PROPERTY_IMAGES[0],
): string {
  if (!imagePath) return fallback;
  return LEGACY_PROPERTY_IMAGE_MAP[imagePath] || imagePath;
}

export function formatCurrency(amount: number, currency = 'PHP'): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  }
}

export function formatRoleLabel(role: UserRole): string {
  const map: Record<UserRole, string> = {
    tenant: 'Tenant',
    manager: 'Manager',
    admin: 'Admin',
    owner: 'Owner',
  };
  return map[role] || 'Tenant';
}

export function formatCategoryLabel(category: ChargeCategory): string {
  return CHARGE_CATEGORIES.find((c) => c.value === category)?.label ?? 'Other';
}

export function formatMethodLabel(method: PaymentMethod): string {
  return PAYMENT_METHODS.find((m) => m.value === method)?.label ?? 'Other';
}

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function getChargeAmountPaid(charge: Charge): number {
  if (typeof charge.amountPaid === 'number' && Number.isFinite(charge.amountPaid)) {
    return Math.min(roundMoney(charge.amount), Math.max(0, roundMoney(charge.amountPaid)));
  }
  return charge.status === 'paid' ? roundMoney(charge.amount) : 0;
}

export function getChargeBalance(charge: Charge): number {
  if (typeof charge.balance === 'number' && Number.isFinite(charge.balance)) {
    return Math.max(0, roundMoney(charge.balance));
  }
  if (charge.status === 'paid') return 0;
  return Math.max(0, roundMoney(charge.amount - getChargeAmountPaid(charge)));
}

export function isOpenChargeStatus(status: ChargeStatus): boolean {
  return status === 'unpaid' || status === 'partially_paid' || status === 'overdue' || status === 'rejected';
}

export function getChargeCreditApplied(charge: Charge): number {
  if (typeof charge.creditApplied === 'number' && Number.isFinite(charge.creditApplied)) {
    return Math.min(getChargeAmountPaid(charge), Math.max(0, roundMoney(charge.creditApplied)));
  }
  return 0;
}

export function buildCreditDeductionIdForNewCharge(chargeId: string): string {
  return `cr_${chargeId}`.slice(0, 128);
}

export function buildCreditReversalId(deductionId: string): string {
  return `rev_${deductionId}`.slice(0, 128);
}

export function generateSplitAttemptId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10)
      : Math.random().toString(36).slice(2, 12);
  return `a_${rand}`;
}

export function formatCreditSourceLabel(source: CreditDeductionSource): string {
  switch (source) {
    case 'auto_new_bill':
      return 'Applied on new bill';
    case 'auto_split_bill':
      return 'Applied on split bill';
    case 'auto_utility_bill':
      return 'Applied on utility bill';
    case 'manual_apply':
      return 'Applied to unpaid bill';
    default:
      return 'Advance credit';
  }
}

export function buildUtilityChargeId(
  leaseId: string,
  category: ChargeCategory,
  monthKey: string,
): string {
  const safeLease = leaseId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 90);
  const safeCat = category.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 20);
  const safeMonth = monthKey.slice(0, 7).replace(/[^0-9\-]/g, '');
  return `util_${safeLease}_${safeCat}_${safeMonth}`;
}

export function buildRentChargeId(leaseId: string, monthKey: string): string {
  const safeLease = leaseId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 110);
  const safeMonth = monthKey.slice(0, 7).replace(/[^0-9\-]/g, '');
  return `rent_${safeLease}_${safeMonth}`.slice(0, 128);
}

export function buildSplitShareChargeId(
  originalChargeId: string,
  leaseId: string,
  attemptId?: string,
): string {
  const cleanAttempt = (attemptId || '').replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 14);
  if (cleanAttempt) {
    // Keep shareId <= 121 chars so cr_${shareId} (<=124) and rev_cr_${shareId} (<=128) always fit
    const safeOrig = originalChargeId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 48);
    const safeLease = leaseId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 48);
    return `split_${safeOrig}_${cleanAttempt}_${safeLease}`.slice(0, 121);
  }
  const safeOrig = originalChargeId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 58);
  const safeLease = leaseId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 58);
  return `split_${safeOrig}_${safeLease}`.slice(0, 128);
}

export interface EqualSplitPlan {
  attemptId?: string;
  leaseIds: string[];
  amounts: number[];
  notifyTenants: boolean;
}

export function parseSplitPlan(raw?: string | null): EqualSplitPlan | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as Partial<EqualSplitPlan>;
    if (!Array.isArray(parsed.leaseIds) || !Array.isArray(parsed.amounts)) return null;
    if (parsed.leaseIds.length === 0 || parsed.leaseIds.length !== parsed.amounts.length) return null;
    const leaseIds = parsed.leaseIds.map((id) => String(id || '').trim()).filter(Boolean);
    const amounts = parsed.amounts.map((n) => Number(n));
    if (leaseIds.length !== parsed.leaseIds.length) return null;
    if (amounts.some((n) => !Number.isFinite(n) || n <= 0)) return null;
    const attemptId =
      typeof parsed.attemptId === 'string' && parsed.attemptId.trim()
        ? parsed.attemptId.trim()
        : undefined;
    return {
      ...(attemptId ? { attemptId } : {}),
      leaseIds,
      amounts,
      notifyTenants: parsed.notifyTenants !== false,
    };
  } catch {
    return null;
  }
}

export function formatStatusLabel(status: ChargeStatus): string {
  const map: Record<ChargeStatus, string> = {
    unpaid: 'Unpaid',
    partially_paid: 'Partially Paid',
    pending_verification: 'Awaiting Review',
    paid: 'Paid',
    rejected: 'Rejected',
    overdue: 'Overdue',
  };
  return map[status] || status;
}

export function statusTextClass(status: ChargeStatus): string {
  switch (status) {
    case 'paid':
      return 'text-[#166534]';
    case 'partially_paid':
      return 'text-[#0369A1]';
    case 'pending_verification':
      return 'text-[#B45309]';
    case 'overdue':
    case 'rejected':
      return 'text-[#B91C1C]';
    default:
      return 'text-[#475569]';
  }
}

export function isStaffRole(role?: UserRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'manager';
}

export function isOwnerRole(role?: UserRole): boolean {
  return role === 'owner';
}

export function isManagerRole(role?: UserRole): boolean {
  return role === 'manager';
}

export function isOwnerOrAdminRole(role?: UserRole): boolean {
  return role === 'owner' || role === 'admin';
}

export function getEffectiveChargeStatus(charge: Charge): ChargeStatus {
  const paid = getChargeAmountPaid(charge);
  const balance = getChargeBalance(charge);
  if (charge.status === 'paid' || balance <= 0) return 'paid';
  if (charge.status === 'pending_verification' || charge.status === 'rejected') {
    return charge.status;
  }
  if (paid > 0 && balance > 0) return 'partially_paid';
  const days = getDaysUntilDue(charge.dueDate);
  if (days !== null && days < 0) return 'overdue';
  return charge.status;
}

export function getDaysUntilDue(dueDateStr: string): number | null {
  try {
    const parsed = parseISO(dueDateStr);
    if (!isValid(parsed)) return null;
    const today = new Date();
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    return differenceInCalendarDays(parsed, todayStart);
  } catch {
    return null;
  }
}

export function formatDueSummary(dueDateStr: string, status?: ChargeStatus): string {
  if (status === 'paid') return `Paid · Due ${formatShortDate(dueDateStr)}`;
  const days = getDaysUntilDue(dueDateStr);
  if (days === null) return formatShortDate(dueDateStr);
  if (days < 0) return `${Math.abs(days)}d overdue`;
  if (days === 0) return 'Due today';
  if (days === 1) return 'Due tomorrow';
  if (days <= 7) return `Due in ${days} days`;
  return `Due ${formatShortDate(dueDateStr)}`;
}

export function formatShortDate(dateStr: string): string {
  try {
    const parsed = parseISO(dateStr);
    if (!isValid(parsed)) return dateStr;
    return format(parsed, 'MMM d, yyyy');
  } catch {
    return dateStr;
  }
}

export function ordinalDay(day: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = day % 100;
  return `${day}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

export function getNextDueDateForDay(dueDay: number, monthOffset = 0): string {
  const now = new Date();
  const target = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  const clamped = Math.min(Math.max(1, dueDay), lastDay);
  const date = new Date(target.getFullYear(), target.getMonth(), clamped);
  return format(date, 'yyyy-MM-dd');
}

export function todayISO(): string {
  return format(new Date(), 'yyyy-MM-dd');
}

export function generateSafeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : Math.random().toString(36).slice(2, 16);
  return `${prefix}_${rand}`;
}

export function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = 'DW-';
  for (let i = 0; i < 8; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export async function compressImageToDataUrl(
  file: File,
  maxWidth = 960,
  maxChars = 200000,
): Promise<{ dataUrl: string; blob: Blob }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Selected file is not a valid image.'));
      img.onload = () => {
        const ratio = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.max(1, Math.round(img.width * ratio));
        const h = Math.max(1, Math.round(img.height * ratio));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable.'));
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);

        let quality = 0.78;
        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        while (dataUrl.length > maxChars && quality > 0.25) {
          quality -= 0.1;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }

        // If still over budget, downscale further
        if (dataUrl.length > maxChars) {
          const smallCanvas = document.createElement('canvas');
          const sw = Math.max(1, Math.round(w * 0.65));
          const sh = Math.max(1, Math.round(h * 0.65));
          smallCanvas.width = sw;
          smallCanvas.height = sh;
          const sctx = smallCanvas.getContext('2d');
          if (sctx) {
            sctx.fillStyle = '#FFFFFF';
            sctx.fillRect(0, 0, sw, sh);
            sctx.drawImage(canvas, 0, 0, sw, sh);
            dataUrl = smallCanvas.toDataURL('image/jpeg', 0.55);
          }
        }

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('Failed to encode compressed receipt image.'));
              return;
            }
            resolve({ dataUrl, blob });
          },
          'image/jpeg',
          0.75,
        );
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function clampStr(val: string, maxLen: number): string {
  return val.trim().slice(0, maxLen);
}
