import type { Charge, ChargeCategory, Lease, UserProfile } from '../types';

export const OPEN_CHARGE_STATUSES = [
  'unpaid',
  'partially_paid',
  'overdue',
  'rejected',
] as const;

export class OfflineDataError extends Error {
  constructor(
    message = 'You appear to be offline. Reconnect to the internet so all records can be verified from the server before continuing.',
  ) {
    super(message);
    this.name = 'OfflineDataError';
  }
}

export class FetchAbortedError extends Error {
  constructor(message = 'Operation was cancelled before all records finished loading.') {
    super(message);
    this.name = 'FetchAbortedError';
  }
}

export interface FetchAllOptions {
  pageSize?: number;
  onProgress?: (loadedCount: number) => void;
  shouldAbort?: () => boolean;
  isOnline?: () => boolean;
}

export interface PageResult<T extends { id: string }, TCursor> {
  items: T[];
  lastCursor: TCursor | null;
  rawCount: number;
}

export function defaultIsOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

export function assertOnline(isOnline: () => boolean = defaultIsOnline): void {
  if (!isOnline()) {
    throw new OfflineDataError();
  }
}

/**
 * Fetches every page from a cursor-based source until a page returns fewer
 * than `pageSize` items. Never caps or truncates results silently — throws if
 * offline, aborted, if a page fetch fails, or if the cursor fails to advance.
 */
export async function fetchAllPagesWithFetcher<T extends { id: string }, TCursor>(
  fetchPage: (cursor: TCursor | null, pageSize: number) => Promise<PageResult<T, TCursor>>,
  options: FetchAllOptions = {},
): Promise<T[]> {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? 200));
  const checkOnline = options.isOnline ?? defaultIsOnline;

  assertOnline(checkOnline);

  const byId = new Map<string, T>();
  let cursor: TCursor | null = null;
  let lastCursorKey: string | null = null;

  while (true) {
    if (options.shouldAbort?.()) {
      throw new FetchAbortedError();
    }
    assertOnline(checkOnline);

    const page = await fetchPage(cursor, pageSize);

    if (options.shouldAbort?.()) {
      throw new FetchAbortedError();
    }

    for (const item of page.items) {
      byId.set(item.id, item);
    }
    options.onProgress?.(byId.size);

    if (page.rawCount < pageSize) {
      break;
    }

    if (page.lastCursor === null) {
      throw new Error('Pagination cursor was missing before reaching the end of the dataset.');
    }

    const nextCursorKey =
      typeof page.lastCursor === 'object' && page.lastCursor !== null && 'id' in page.lastCursor
        ? String((page.lastCursor as { id: unknown }).id)
        : String(page.lastCursor);

    if (cursor !== null && nextCursorKey === lastCursorKey) {
      throw new Error('Pagination did not advance; aborting instead of returning partial records.');
    }

    cursor = page.lastCursor;
    lastCursorKey = nextCursorKey;
  }

  return Array.from(byId.values());
}

/**
 * Merges a live page-1 snapshot with cursor-fetched extra pages without
 * duplicates or stale page-1 values (page1 always wins on id collisions).
 */
export function mergePaginatedDocs<T extends { id: string }>(
  page1: T[],
  extra: T[],
  compareFn?: (a: T, b: T) => number,
): T[] {
  const map = new Map<string, T>();
  for (const item of extra) {
    map.set(item.id, item);
  }
  for (const item of page1) {
    map.set(item.id, item);
  }
  const merged = Array.from(map.values());
  if (compareFn) {
    merged.sort((a, b) => compareFn(a, b) || a.id.localeCompare(b.id));
  }
  return merged;
}

export function getManagerAssignedIds(user: Pick<UserProfile, 'assignedPropertyIds'>): string[] {
  return Array.from(
    new Set((user.assignedPropertyIds || []).map((id) => String(id || '').trim()).filter(Boolean)),
  )
    .sort()
    .slice(0, 20);
}

export function computeMonthBounds(monthKey: string): { start: string; end: string } {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) {
    throw new Error(`Invalid billing month key: ${monthKey}`);
  }
  const [y, m] = monthKey.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    start: `${monthKey}-01`,
    end: `${monthKey}-${String(lastDay).padStart(2, '0')}`,
  };
}

/**
 * Widened date range (+/- 10 days) used when querying monthly charges from the
 * server so legacy bills whose due date drifted slightly outside the calendar
 * month are still checked for title-based duplicates.
 */
export function computeWideMonthBounds(monthKey: string): { start: string; end: string } {
  if (!/^\d{4}-\d{2}$/.test(monthKey)) {
    throw new Error(`Invalid billing month key: ${monthKey}`);
  }
  const [y, m] = monthKey.split('-').map(Number);
  const startDt = new Date(y, m - 1, 1 - 10);
  const endDt = new Date(y, m, 0 + 10);
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { start: fmt(startDt), end: fmt(endDt) };
}

export type MonthlyChargeMatchKind = 'definite' | 'ambiguous' | 'different_month';

export type DuplicateChargeCandidate = {
  id?: string;
  leaseId: string;
  category: ChargeCategory;
  dueDate: string;
  title: string;
};

export interface MonthlyChargeClassification<T extends DuplicateChargeCandidate = DuplicateChargeCandidate> {
  definiteLeaseIds: Set<string>;
  ambiguousByLeaseId: Map<string, T[]>;
  otherMonthCharges: T[];
}

interface MonthMention {
  year: number | null;
  month: number; // 1..12
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const BILLING_WORD_RE =
  /^(rent|bill|bills|electricity|electric|water|utility|utilities|arrears|late|due|balance|month|monthly|for|of|in|partial|split|adj|adjustment|charge|fee|penalty|back|prior|previous|last|carryover|unit|apt|suite)$/i;

const PRIOR_PERIOD_MODIFIER_RE =
  /\b(arrears?|back\s+rent|past\s+due|prior\s+month|previous\s+month|prev\s+month|last\s+month|carry[\s-]?over)\b/i;

const NON_REGULAR_MODIFIER_RE =
  /\b(arrears?|late|back\s+rent|past\s+due|prior\s+month|previous\s+month|prev\s+month|last\s+month|carry[\s-]?over|penalty|adjust(?:ment|ed)?|adj|shortfall|balance|remaining|partial|catch[\s-]?up|deposit|advance|move[\s-]?in|pro[\s-]?rated?)\b/i;

function buildExpectedUtilityChargeId(
  leaseId: string,
  category: ChargeCategory,
  monthKey: string,
): string {
  const safeLease = leaseId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 90);
  const safeCat = category.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 20);
  const safeMonth = monthKey.slice(0, 7).replace(/[^0-9\-]/g, '');
  return `util_${safeLease}_${safeCat}_${safeMonth}`;
}

function isYearNumber(raw: string | undefined): number | null {
  if (!raw || !/^(19|20)\d{2}$/.test(raw)) return null;
  return Number(raw);
}

function extractMonthMentions(title: string): MonthMention[] {
  if (!title) return [];
  const mentions: MonthMention[] = [];

  // 1. Numeric YYYY-MM (not followed by -DD / /DD so full due dates aren't misread as billing months)
  const ymRe = /\b((?:19|20)\d{2})[-/](0?[1-9]|1[0-2])\b(?![-/]\d)/g;
  for (const m of title.matchAll(ymRe)) {
    mentions.push({ year: Number(m[1]), month: Number(m[2]) });
  }

  // 2. Numeric MM/YYYY (not preceded by D/ so full dates aren't misread)
  const myRe = /(?<![\d/])(0?[1-9]|1[0-2])\/((?:19|20)\d{2})\b/g;
  for (const m of title.matchAll(myRe)) {
    mentions.push({ year: Number(m[2]), month: Number(m[1]) });
  }

  // 3. Named months (full or 3-letter / sept)
  const nameRe =
    /\b(january|february|march|april|may|june|july|august|september|october|november|december|sept|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\b/gi;
  for (const m of title.matchAll(nameRe)) {
    const rawWord = m[1];
    const lower = rawWord.toLowerCase();
    const month = MONTH_NAME_MAP[lower];
    if (!month) continue;

    const startIdx = m.index ?? 0;
    const endIdx = startIdx + rawWord.length;
    const before = title.slice(0, startIdx);
    const after = title.slice(endIdx);

    const afterYearMatch = after.match(/^[\s,/-]*((?:19|20)\d{2})\b/);
    const beforeYearMatch = before.match(/\b((?:19|20)\d{2})[\s,/-]*$/);
    const year = isYearNumber(afterYearMatch?.[1]) ?? isYearNumber(beforeYearMatch?.[1]) ?? null;

    // Guard against lowercase English verb "may" (e.g. "Tenant may pay later")
    if (lower === 'may' && rawWord === 'may' && year === null) {
      const prevToken = before.trim().split(/[\s\-/:,()]+/).filter(Boolean).pop() ?? '';
      const nextToken = after.trim().split(/[\s\-/:,()]+/).filter(Boolean)[0] ?? '';
      const adjacentBillingWord = BILLING_WORD_RE.test(prevToken) || BILLING_WORD_RE.test(nextToken);
      const adjacentPunct = /[-/:]$/.test(before.trim()) || /^[-/:]/.test(after.trim());
      if (!adjacentBillingWord && !adjacentPunct) continue;
    }

    mentions.push({ year, month });
  }

  return mentions;
}

function isDueDateInsideWideBounds(dueDate: string, monthKey: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return false;
  const { start, end } = computeWideMonthBounds(monthKey);
  return dueDate >= start && dueDate <= end;
}

/**
 * Classifies an existing charge against a target billing category and month.
 * - `'definite'`: clearly belongs to the target month (safe to skip as a duplicate).
 * - `'different_month'`: clearly belongs to another month or prior period (never blocks target month).
 * - `'ambiguous'`: cannot be safely attributed (must be shown to the user to decide).
 * - `null`: unrelated lease or category.
 */
export function classifyMonthlyChargeDuplicate(
  charge: DuplicateChargeCandidate,
  category: ChargeCategory,
  monthKey: string,
  exactTitleMatch?: string,
): MonthlyChargeMatchKind | null {
  if (!charge.leaseId || charge.category !== category) return null;
  if (!/^\d{4}-\d{2}$/.test(monthKey)) {
    throw new Error(`Invalid billing month key: ${monthKey}`);
  }

  // Deterministic monthly utility ID guarantees target month & category
  if (charge.id && charge.id === buildExpectedUtilityChargeId(charge.leaseId, category, monthKey)) {
    return 'definite';
  }

  const [targetYear, targetMonth] = monthKey.split('-').map(Number);
  const title = typeof charge.title === 'string' ? charge.title.trim() : '';
  const exactLower = exactTitleMatch ? exactTitleMatch.trim().toLowerCase() : '';
  const hasModifier = NON_REGULAR_MODIFIER_RE.test(title);
  const hasPriorPeriodModifier = PRIOR_PERIOD_MODIFIER_RE.test(title);

  if (exactLower && title.toLowerCase() === exactLower && !hasModifier) {
    return 'definite';
  }

  const mentions = extractMonthMentions(title);

  if (mentions.length > 0) {
    const matchesTarget = mentions.some(
      (m) => m.month === targetMonth && (m.year === null || m.year === targetYear),
    );
    const matchesOther = mentions.some(
      (m) => m.month !== targetMonth || (m.year !== null && m.year !== targetYear),
    );

    if (matchesOther && !matchesTarget) {
      return 'different_month';
    }
    if (matchesOther && matchesTarget) {
      return 'ambiguous';
    }
    // Only mentions target month
    if (hasModifier) {
      return 'ambiguous';
    }
    const hasExplicitTargetYear = mentions.some((m) => m.month === targetMonth && m.year === targetYear);
    if (hasExplicitTargetYear || isDueDateInsideWideBounds(charge.dueDate, monthKey)) {
      return 'definite';
    }
    return 'ambiguous';
  }

  // No month mention in title
  if (hasPriorPeriodModifier) {
    return 'different_month';
  }

  if (isDueDateInsideWideBounds(charge.dueDate, monthKey)) {
    return 'ambiguous';
  }

  return 'different_month';
}

/**
 * Splits candidate charges for a billing month into definite duplicates,
 * ambiguous matches requiring user review, and charges clearly for another month.
 */
export function classifyMonthlyCharges<T extends DuplicateChargeCandidate>(
  charges: T[],
  category: ChargeCategory,
  monthKey: string,
  exactTitleMatch?: string,
): MonthlyChargeClassification<T> {
  const definiteLeaseIds = new Set<string>();
  const ambiguousByLeaseId = new Map<string, T[]>();
  const otherMonthCharges: T[] = [];

  for (const charge of charges) {
    const kind = classifyMonthlyChargeDuplicate(charge, category, monthKey, exactTitleMatch);
    if (kind === 'definite') {
      definiteLeaseIds.add(charge.leaseId);
    } else if (kind === 'ambiguous') {
      const list = ambiguousByLeaseId.get(charge.leaseId) ?? [];
      list.push(charge);
      ambiguousByLeaseId.set(charge.leaseId, list);
    } else if (kind === 'different_month') {
      otherMonthCharges.push(charge);
    }
  }

  // If a lease already has a definite bill for the target month, don't also nag about an ambiguous one
  for (const leaseId of definiteLeaseIds) {
    ambiguousByLeaseId.delete(leaseId);
  }

  return { definiteLeaseIds, ambiguousByLeaseId, otherMonthCharges };
}

/**
 * Returns only lease IDs that definitely already have a bill for the given
 * category and month. Ambiguous and other-month bills are NOT included.
 */
export function findDuplicateMonthlyChargeLeaseIds(
  charges: DuplicateChargeCandidate[],
  category: ChargeCategory,
  monthKey: string,
  exactTitleMatch?: string,
): Set<string> {
  return classifyMonthlyCharges(charges, category, monthKey, exactTitleMatch).definiteLeaseIds;
}

export interface BatchPreviewRow {
  leaseId: string;
  amount: number;
  dueDate?: string;
  currency?: string;
}

export interface BatchPreviewDiff {
  matches: boolean;
  addedLeaseIds: string[];
  removedLeaseIds: string[];
  changedAmounts: Array<{ leaseId: string; previewAmount: number; freshAmount: number }>;
  changedMetaLeaseIds: string[];
}

function normalizeBatchMoney(amount: number): number {
  return Math.round((Number(amount) + Number.EPSILON) * 100) / 100;
}

export function buildBatchPreviewFingerprint(rows: BatchPreviewRow[]): string {
  return [...rows]
    .map((r) => ({
      leaseId: r.leaseId,
      amount: normalizeBatchMoney(r.amount).toFixed(2),
      dueDate: r.dueDate || '',
      currency: r.currency || '',
    }))
    .sort(
      (a, b) =>
        a.leaseId.localeCompare(b.leaseId) ||
        a.amount.localeCompare(b.amount) ||
        a.dueDate.localeCompare(b.dueDate) ||
        a.currency.localeCompare(b.currency),
    )
    .map((r) => `${r.leaseId}|${r.amount}|${r.dueDate}|${r.currency}`)
    .join(';');
}

export function compareBatchPreview(
  previewRows: BatchPreviewRow[],
  freshRows: BatchPreviewRow[],
): BatchPreviewDiff {
  const previewByKey = new Map<string, { leaseId: string; amount: number; dueDate: string; currency: string }>();
  const freshByKey = new Map<string, { leaseId: string; amount: number; dueDate: string; currency: string }>();

  for (const r of previewRows) {
    previewByKey.set(r.leaseId, {
      leaseId: r.leaseId,
      amount: normalizeBatchMoney(r.amount),
      dueDate: r.dueDate || '',
      currency: r.currency || '',
    });
  }
  for (const r of freshRows) {
    freshByKey.set(r.leaseId, {
      leaseId: r.leaseId,
      amount: normalizeBatchMoney(r.amount),
      dueDate: r.dueDate || '',
      currency: r.currency || '',
    });
  }

  const addedLeaseIds: string[] = [];
  const removedLeaseIds: string[] = [];
  const changedAmounts: Array<{ leaseId: string; previewAmount: number; freshAmount: number }> = [];
  const changedMetaLeaseIds: string[] = [];

  for (const [leaseId, fresh] of freshByKey) {
    const prev = previewByKey.get(leaseId);
    if (!prev) {
      addedLeaseIds.push(leaseId);
      continue;
    }
    if (Math.abs(prev.amount - fresh.amount) > 0.005) {
      changedAmounts.push({ leaseId, previewAmount: prev.amount, freshAmount: fresh.amount });
    } else if (prev.dueDate !== fresh.dueDate || prev.currency !== fresh.currency) {
      changedMetaLeaseIds.push(leaseId);
    }
  }
  for (const leaseId of previewByKey.keys()) {
    if (!freshByKey.has(leaseId)) {
      removedLeaseIds.push(leaseId);
    }
  }

  addedLeaseIds.sort();
  removedLeaseIds.sort();
  changedAmounts.sort((a, b) => a.leaseId.localeCompare(b.leaseId));
  changedMetaLeaseIds.sort();

  const matches =
    addedLeaseIds.length === 0 &&
    removedLeaseIds.length === 0 &&
    changedAmounts.length === 0 &&
    changedMetaLeaseIds.length === 0 &&
    previewRows.length === freshRows.length;

  return {
    matches,
    addedLeaseIds,
    removedLeaseIds,
    changedAmounts,
    changedMetaLeaseIds,
  };
}

export function describeBatchPreviewDiff(diff: BatchPreviewDiff): string {
  const parts: string[] = [];
  if (diff.addedLeaseIds.length > 0) parts.push(`${diff.addedLeaseIds.length} tenant(s) added`);
  if (diff.removedLeaseIds.length > 0) parts.push(`${diff.removedLeaseIds.length} tenant(s) removed`);
  if (diff.changedAmounts.length > 0) parts.push(`${diff.changedAmounts.length} amount(s) changed`);
  if (diff.changedMetaLeaseIds.length > 0) parts.push(`${diff.changedMetaLeaseIds.length} due date/currency changed`);
  return parts.length > 0 ? parts.join(', ') : 'tenant list or amounts changed';
}

/**
 * Deterministic fingerprint of tenant bills used to trigger a full server
 * reminder resync whenever any bill is added, deleted, paid, credited, or edited.
 */
export function computeReminderSyncSignature(
  charges: Array<
    Pick<Charge, 'id' | 'status' | 'dueDate' | 'amount' | 'amountPaid' | 'balance' | 'creditApplied' | 'title' | 'unitLabel' | 'currency'>
  >,
): string {
  return charges
    .map((c) => {
      const amt = normalizeBatchMoney(Number(c.amount || 0)).toFixed(2);
      const paid = normalizeBatchMoney(Number(c.amountPaid || 0)).toFixed(2);
      const bal = normalizeBatchMoney(Number(c.balance ?? Math.max(0, Number(c.amount || 0) - Number(c.amountPaid || 0)))).toFixed(2);
      const cred = normalizeBatchMoney(Number(c.creditApplied || 0)).toFixed(2);
      return `${c.id}|${c.status}|${c.dueDate}|${amt}|${paid}|${bal}|${cred}|${c.title}|${c.unitLabel}|${c.currency}`;
    })
    .sort()
    .join('\n');
}

/**
 * Returns active leases targeted for an equal utility split in a property.
 */
export function getEqualUtilitySplitTargets(
  leases: Lease[],
  propertyId: string,
  basis: 'tenant' | 'unit',
): Lease[] {
  const active = leases
    .filter((l) => l.status !== 'ended' && l.propertyId === propertyId)
    .sort((a, b) => a.unitLabel.localeCompare(b.unitLabel) || a.id.localeCompare(b.id));
  if (basis === 'tenant') return active;
  const seen = new Set<string>();
  const unique: Lease[] = [];
  for (const l of active) {
    const key = l.unitLabel.trim().toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(l);
    }
  }
  return unique;
}

/**
 * Splits `totalAmount` equally across `targetCount` shares using exact integer
 * cents so the sum of all shares equals `totalAmount`.
 */
export function computeEqualSplitShares(totalAmount: number, targetCount: number): number[] {
  if (targetCount <= 0 || !Number.isFinite(totalAmount) || totalAmount <= 0) return [];
  const totalCents = Math.round(totalAmount * 100);
  const baseCents = Math.floor(totalCents / targetCount);
  const remainderCents = totalCents - baseCents * targetCount;
  const shares: number[] = [];
  for (let i = 0; i < targetCount; i += 1) {
    shares.push((baseCents + (i < remainderCents ? 1 : 0)) / 100);
  }
  return shares;
}
