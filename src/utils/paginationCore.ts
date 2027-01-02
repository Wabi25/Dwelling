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

/**
 * Detects leases that already have a bill for the given category and month.
 * Catches both modern dueDate/month-key charges and legacy random-ID charges
 * matched by exact title (case-insensitive).
 */
export function findDuplicateMonthlyChargeLeaseIds(
  charges: Pick<Charge, 'leaseId' | 'category' | 'dueDate' | 'title'>[],
  category: ChargeCategory,
  monthKey: string,
  exactTitleMatch?: string,
): Set<string> {
  const titleLower = exactTitleMatch ? exactTitleMatch.trim().toLowerCase() : '';
  const dupes = new Set<string>();
  for (const c of charges) {
    if (!c.leaseId || c.category !== category) continue;
    const dueMatchesMonth = typeof c.dueDate === 'string' && c.dueDate.startsWith(monthKey);
    const titleMatches =
      Boolean(titleLower) && typeof c.title === 'string' && c.title.trim().toLowerCase() === titleLower;
    if (dueMatchesMonth || titleMatches) {
      dupes.add(c.leaseId);
    }
  }
  return dupes;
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
