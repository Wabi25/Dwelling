import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FetchAbortedError,
  OfflineDataError,
  assertOnline,
  computeEqualSplitShares,
  computeMonthBounds,
  computeWideMonthBounds,
  fetchAllPagesWithFetcher,
  findDuplicateMonthlyChargeLeaseIds,
  getEqualUtilitySplitTargets,
  getManagerAssignedIds,
  mergePaginatedDocs,
  type PageResult,
} from '../src/utils/paginationCore';
import type { Charge, Lease } from '../src/types';

function makeLease(index: number, overrides: Partial<Lease> = {}): Lease {
  const num = String(index).padStart(3, '0');
  const propIdx = (index % 3) + 1;
  return {
    id: `lease_${num}`,
    propertyId: `prop_${propIdx}`,
    propertyName: `Building ${propIdx}`,
    unitLabel: `Unit ${num}`,
    tenantUid: `uid_${num}`,
    tenantName: `Tenant ${num}`,
    tenantEmail: `tenant${num}@example.com`,
    tenantPhone: '09170000000',
    monthlyRent: 8500,
    currency: 'PHP',
    dueDayOfMonth: (index % 28) + 1,
    leaseStartDate: '2026-01-01',
    leaseEndDate: '',
    depositAmount: 0,
    status: 'active',
    creditBalance: 0,
    createdByUid: 'owner_001',
    ...overrides,
  };
}

function makeCursorFetcher<T extends { id: string }>(dataset: T[]) {
  const calls: Array<{ cursor: string | null; pageSize: number }> = [];
  const fetchPage = async (cursor: string | null, pageSize: number): Promise<PageResult<T, string>> => {
    calls.push({ cursor, pageSize });
    const startIdx = cursor === null ? 0 : dataset.findIndex((item) => item.id === cursor) + 1;
    const slice = dataset.slice(startIdx, startIdx + pageSize);
    return {
      items: slice,
      lastCursor: slice.length > 0 ? slice[slice.length - 1].id : null,
      rawCount: slice.length,
    };
  };
  return { fetchPage, calls };
}

test('fetchAllPagesWithFetcher loads all 155 leases across multiple pages without truncation', async () => {
  const dataset = Array.from({ length: 155 }, (_, i) => makeLease(i + 1));
  const { fetchPage, calls } = makeCursorFetcher(dataset);
  const progressCounts: number[] = [];

  const result = await fetchAllPagesWithFetcher(fetchPage, {
    pageSize: 40,
    isOnline: () => true,
    onProgress: (count) => progressCounts.push(count),
  });

  assert.equal(result.length, 155);
  assert.equal(calls.length, 4); // 40 + 40 + 40 + 35
  assert.deepEqual(progressCounts, [40, 80, 120, 155]);
  assert.equal(new Set(result.map((l) => l.id)).size, 155);
  assert.equal(result[0].id, 'lease_001');
  assert.equal(result[154].id, 'lease_155');
});

test('fetchAllPagesWithFetcher fetches an exact multiple of pageSize cleanly', async () => {
  const dataset = Array.from({ length: 100 }, (_, i) => makeLease(i + 1));
  const { fetchPage, calls } = makeCursorFetcher(dataset);

  const result = await fetchAllPagesWithFetcher(fetchPage, {
    pageSize: 50,
    isOnline: () => true,
  });

  assert.equal(result.length, 100);
  assert.equal(calls.length, 3); // 50 + 50 + 0
});

test('fetchAllPagesWithFetcher blocks immediately when offline', async () => {
  const dataset = Array.from({ length: 10 }, (_, i) => makeLease(i + 1));
  const { fetchPage, calls } = makeCursorFetcher(dataset);

  assert.throws(() => assertOnline(() => false), OfflineDataError);
  await assert.rejects(
    () => fetchAllPagesWithFetcher(fetchPage, { pageSize: 5, isOnline: () => false }),
    OfflineDataError,
  );
  assert.equal(calls.length, 0);
});

test('fetchAllPagesWithFetcher throws if connection drops mid-fetch (never returns partial list)', async () => {
  const dataset = Array.from({ length: 150 }, (_, i) => makeLease(i + 1));
  const { fetchPage } = makeCursorFetcher(dataset);
  let checks = 0;

  await assert.rejects(
    () =>
      fetchAllPagesWithFetcher(fetchPage, {
        pageSize: 50,
        isOnline: () => {
          checks += 1;
          return checks <= 2; // online for initial check + page 1, offline before page 2
        },
      }),
    OfflineDataError,
  );
});

test('fetchAllPagesWithFetcher throws if a later page fails (never returns partial list)', async () => {
  const dataset = Array.from({ length: 150 }, (_, i) => makeLease(i + 1));
  let pageCount = 0;

  await assert.rejects(
    () =>
      fetchAllPagesWithFetcher(
        async (cursor, pageSize) => {
          pageCount += 1;
          if (pageCount === 3) {
            throw new Error('simulated network timeout');
          }
          const startIdx = cursor === null ? 0 : dataset.findIndex((item) => item.id === cursor) + 1;
          const slice = dataset.slice(startIdx, startIdx + pageSize);
          return {
            items: slice,
            lastCursor: slice[slice.length - 1]?.id ?? null,
            rawCount: slice.length,
          };
        },
        { pageSize: 50, isOnline: () => true },
      ),
    /simulated network timeout/,
  );
});

test('fetchAllPagesWithFetcher throws FetchAbortedError when aborted', async () => {
  const dataset = Array.from({ length: 120 }, (_, i) => makeLease(i + 1));
  const { fetchPage } = makeCursorFetcher(dataset);
  let aborted = false;

  await assert.rejects(
    () =>
      fetchAllPagesWithFetcher(fetchPage, {
        pageSize: 40,
        isOnline: () => true,
        shouldAbort: () => aborted,
        onProgress: (count) => {
          if (count >= 40) aborted = true;
        },
      }),
    FetchAbortedError,
  );
});

test('fetchAllPagesWithFetcher rejects missing cursor and non-advancing cursor', async () => {
  await assert.rejects(
    () =>
      fetchAllPagesWithFetcher(
        async () => ({
          items: [makeLease(1), makeLease(2)],
          lastCursor: null,
          rawCount: 2,
        }),
        { pageSize: 2, isOnline: () => true },
      ),
    /cursor was missing/i,
  );

  await assert.rejects(
    () =>
      fetchAllPagesWithFetcher(
        async () => ({
          items: [makeLease(1), makeLease(2)],
          lastCursor: { id: 'lease_002' },
          rawCount: 2,
        }),
        { pageSize: 2, isOnline: () => true },
      ),
    /did not advance/i,
  );
});

test('fetchAllPagesWithFetcher deduplicates overlapping ids across pages', async () => {
  const l1 = makeLease(1, { tenantName: 'Old Name' });
  const l2 = makeLease(2);
  const l1Updated = makeLease(1, { tenantName: 'New Name' });
  const l3 = makeLease(3);

  const pages: Array<PageResult<Lease, string>> = [
    { items: [l1, l2], lastCursor: 'lease_002', rawCount: 2 },
    { items: [l1Updated, l3], lastCursor: 'lease_003', rawCount: 2 },
    { items: [], lastCursor: null, rawCount: 0 },
  ];
  let idx = 0;

  const result = await fetchAllPagesWithFetcher(async () => pages[idx++], {
    pageSize: 2,
    isOnline: () => true,
  });

  assert.equal(result.length, 3);
  assert.equal(result.find((l) => l.id === 'lease_001')?.tenantName, 'New Name');
});

test('mergePaginatedDocs keeps live page1 authoritative, deduplicates, and sorts deterministically', () => {
  const page1 = [
    makeLease(2, { unitLabel: 'Unit B', tenantName: 'Live Tenant B' }),
    makeLease(1, { unitLabel: 'Unit A', tenantName: 'Live Tenant A' }),
  ];
  const extra = [
    makeLease(2, { unitLabel: 'Unit B', tenantName: 'Stale Tenant B' }),
    makeLease(4, { unitLabel: 'Unit C', tenantName: 'Extra Tenant C1' }),
    makeLease(3, { unitLabel: 'Unit C', tenantName: 'Extra Tenant C0' }),
  ];

  const merged = mergePaginatedDocs(page1, extra, (a, b) => a.unitLabel.localeCompare(b.unitLabel));

  assert.deepEqual(
    merged.map((l) => l.id),
    ['lease_001', 'lease_002', 'lease_003', 'lease_004'],
  );
  assert.equal(merged.find((l) => l.id === 'lease_002')?.tenantName, 'Live Tenant B');
});

test('findDuplicateMonthlyChargeLeaseIds detects normal due dates and legacy random-ID shifted bills', () => {
  const charges: Pick<Charge, 'leaseId' | 'category' | 'dueDate' | 'title'>[] = [
    { leaseId: 'lease_001', category: 'rent', dueDate: '2026-05-05', title: 'Custom May Rent Label' },
    { leaseId: 'lease_002', category: 'rent', dueDate: '2026-04-29', title: '  may 2026 rent  ' },
    { leaseId: 'lease_003', category: 'rent', dueDate: '2026-06-03', title: 'May 2026 Rent' },
    { leaseId: 'lease_004', category: 'electricity', dueDate: '2026-05-05', title: 'May 2026 Rent' },
    { leaseId: 'lease_005', category: 'rent', dueDate: '2026-04-05', title: 'April 2026 Rent' },
  ];

  const dupes = findDuplicateMonthlyChargeLeaseIds(charges, 'rent', '2026-05', 'May 2026 Rent');

  assert.deepEqual(Array.from(dupes).sort(), ['lease_001', 'lease_002', 'lease_003']);
});

test('getEqualUtilitySplitTargets handles 150+ leases, tenant vs unit basis, and ignores ended leases', () => {
  const leases: Lease[] = [];
  for (let i = 1; i <= 150; i += 1) {
    // Give property prop_1 duplicate unit labels on every even index to test unit dedupe
    const unitNum = i % 2 === 0 ? i - 1 : i;
    leases.push(
      makeLease(i, {
        propertyId: i <= 120 ? 'prop_1' : 'prop_2',
        unitLabel: `Unit ${String(unitNum).padStart(3, '0')}`,
        status: i === 10 ? 'ended' : 'active',
      }),
    );
  }

  const tenantTargets = getEqualUtilitySplitTargets(leases, 'prop_1', 'tenant');
  const unitTargets = getEqualUtilitySplitTargets(leases, 'prop_1', 'unit');

  assert.equal(tenantTargets.length, 119); // 120 in prop_1 minus ended lease_010
  assert.equal(unitTargets.length, 60); // 60 unique odd-numbered unit labels (unit 009 still occupied by lease_009)
  assert.ok(tenantTargets.every((l) => l.propertyId === 'prop_1' && l.status !== 'ended'));
  assert.ok(unitTargets.every((l) => l.propertyId === 'prop_1' && l.status !== 'ended'));
});

test('computeEqualSplitShares divides odd totals to exact integer cents summing to total', () => {
  const shares3 = computeEqualSplitShares(100, 3);
  assert.deepEqual(shares3, [33.34, 33.33, 33.33]);

  const shares150 = computeEqualSplitShares(12345.67, 150);
  assert.equal(shares150.length, 150);
  const sumCents = shares150.reduce((sum, s) => sum + Math.round(s * 100), 0);
  assert.equal(sumCents, 1234567);

  assert.deepEqual(computeEqualSplitShares(0, 5), []);
  assert.deepEqual(computeEqualSplitShares(500, 0), []);
});

test('getManagerAssignedIds dedupes, trims, sorts, and caps at 20', () => {
  const ids = getManagerAssignedIds({
    assignedPropertyIds: [
      ' p_03 ',
      '',
      'p_01',
      'p_03',
      ...Array.from({ length: 25 }, (_, i) => `p_${String(i + 1).padStart(2, '0')}`),
    ],
  });

  assert.equal(ids.length, 20);
  assert.equal(ids[0], 'p_01');
  assert.equal(ids[19], 'p_20');
  assert.equal(new Set(ids).size, 20);
});

test('computeMonthBounds and computeWideMonthBounds produce expected ranges across month boundaries', () => {
  assert.deepEqual(computeMonthBounds('2026-02'), { start: '2026-02-01', end: '2026-02-28' });
  assert.deepEqual(computeWideMonthBounds('2026-01'), { start: '2025-12-22', end: '2026-02-10' });
  assert.throws(() => computeMonthBounds('2026-1'));
  assert.throws(() => computeWideMonthBounds('invalid'));
});
