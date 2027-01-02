import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FetchAbortedError,
  OfflineDataError,
  assertOnline,
  buildBatchPreviewFingerprint,
  classifyMonthlyChargeDuplicate,
  classifyMonthlyCharges,
  compareBatchPreview,
  computeEqualSplitShares,
  computeMonthBounds,
  computeReminderSyncSignature,
  computeWideMonthBounds,
  describeBatchPreviewDiff,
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

test('classifyMonthlyCharges skips definite target-month bills, ignores late/arrears bills for other months, and surfaces ambiguous bills', () => {
  const charges: Array<Pick<Charge, 'id' | 'leaseId' | 'category' | 'dueDate' | 'title'>> = [
    // Definite target-month bills (July 2026)
    { id: 'c1', leaseId: 'lease_001', category: 'rent', dueDate: '2026-07-05', title: 'July 2026 Rent' },
    { id: 'c2', leaseId: 'lease_002', category: 'rent', dueDate: '2026-06-29', title: '  july 2026 rent  ' },
    { id: 'c3', leaseId: 'lease_003', category: 'rent', dueDate: '2026-07-05', title: 'July Rent' },
    { id: 'c4', leaseId: 'lease_004', category: 'rent', dueDate: '2026-07-05', title: '2026-07 Rent' },
    { id: 'c5', leaseId: 'lease_005', category: 'rent', dueDate: '2026-07-05', title: 'Jul 2026 Rent - Unit 5' },

    // Late/arrears/other-month bills due IN July — MUST NOT block July rent
    { id: 'c6', leaseId: 'lease_006', category: 'rent', dueDate: '2026-07-05', title: 'Late June Rent' },
    { id: 'c7', leaseId: 'lease_007', category: 'rent', dueDate: '2026-07-10', title: 'June 2026 Rent (Late)' },
    { id: 'c8', leaseId: 'lease_008', category: 'rent', dueDate: '2026-07-12', title: 'June 2026 Arrears' },
    { id: 'c9', leaseId: 'lease_009', category: 'rent', dueDate: '2026-07-05', title: 'May Rent Balance' },
    { id: 'c10', leaseId: 'lease_010', category: 'rent', dueDate: '2026-07-05', title: 'Arrears' },
    { id: 'c11', leaseId: 'lease_011', category: 'rent', dueDate: '2026-07-05', title: 'Back Rent' },
    { id: 'c12', leaseId: 'lease_012', category: 'rent', dueDate: '2026-07-05', title: 'Previous Month Rent' },
    { id: 'c13', leaseId: 'lease_013', category: 'rent', dueDate: '2026-07-05', title: 'July 2025 Rent' },

    // Ambiguous bills — MUST be surfaced for user decision, never silently skipped
    { id: 'c14', leaseId: 'lease_014', category: 'rent', dueDate: '2026-07-05', title: 'Rent' },
    { id: 'c15', leaseId: 'lease_015', category: 'rent', dueDate: '2026-07-05', title: 'Monthly Rent' },
    { id: 'c16', leaseId: 'lease_016', category: 'rent', dueDate: '2026-07-05', title: 'Late Rent' },
    { id: 'c17', leaseId: 'lease_017', category: 'rent', dueDate: '2026-07-05', title: 'July 2026 Rent (Late)' },
    { id: 'c18', leaseId: 'lease_018', category: 'rent', dueDate: '2026-07-05', title: 'July 2026 Rent Adjustment' },
    { id: 'c19', leaseId: 'lease_019', category: 'rent', dueDate: '2026-07-05', title: 'June & July 2026 Rent' },
    { id: 'c20', leaseId: 'lease_020', category: 'rent', dueDate: '2026-07-05', title: 'Rent due 2026-07-05' },

    // Unrelated category — ignored completely
    { id: 'c21', leaseId: 'lease_021', category: 'electricity', dueDate: '2026-07-05', title: 'July 2026 Rent' },

    // Definite + ambiguous on same lease -> definite takes precedence
    { id: 'c22a', leaseId: 'lease_022', category: 'rent', dueDate: '2026-07-05', title: 'July 2026 Rent' },
    { id: 'c22b', leaseId: 'lease_022', category: 'rent', dueDate: '2026-07-10', title: 'Rent' },
  ];

  const res = classifyMonthlyCharges(charges, 'rent', '2026-07', 'July 2026 Rent');

  assert.deepEqual(
    Array.from(res.definiteLeaseIds).sort(),
    ['lease_001', 'lease_002', 'lease_003', 'lease_004', 'lease_005', 'lease_022'],
  );
  assert.deepEqual(
    Array.from(res.ambiguousByLeaseId.keys()).sort(),
    ['lease_014', 'lease_015', 'lease_016', 'lease_017', 'lease_018', 'lease_019', 'lease_020'],
  );
  assert.deepEqual(
    res.otherMonthCharges.map((c) => c.leaseId).sort(),
    [
      'lease_006',
      'lease_007',
      'lease_008',
      'lease_009',
      'lease_010',
      'lease_011',
      'lease_012',
      'lease_013',
    ],
  );

  // findDuplicateMonthlyChargeLeaseIds only returns definite target-month matches
  assert.deepEqual(
    Array.from(findDuplicateMonthlyChargeLeaseIds(charges, 'rent', '2026-07', 'July 2026 Rent')).sort(),
    ['lease_001', 'lease_002', 'lease_003', 'lease_004', 'lease_005', 'lease_022'],
  );
});

test('classifyMonthlyChargeDuplicate handles deterministic utility IDs, cross-year arrears, and verb "may"', () => {
  assert.equal(
    classifyMonthlyChargeDuplicate(
      { id: 'util_lease_010_electricity_2026-07', leaseId: 'lease_010', category: 'electricity', dueDate: '2026-07-15', title: 'Custom Title' },
      'electricity',
      '2026-07',
      'July 2026 Electricity Bill',
    ),
    'definite',
  );
  assert.equal(
    classifyMonthlyChargeDuplicate(
      { id: 'u_late', leaseId: 'lease_011', category: 'rent', dueDate: '2026-01-05', title: 'December 2025 Rent' },
      'rent',
      '2026-01',
      'January 2026 Rent',
    ),
    'different_month',
  );
  assert.equal(
    classifyMonthlyChargeDuplicate(
      { id: 'u_dec_arr', leaseId: 'lease_012', category: 'rent', dueDate: '2026-01-05', title: 'Dec 2025 Arrears' },
      'rent',
      '2026-01',
      'January 2026 Rent',
    ),
    'different_month',
  );
  // Lowercase verb "may" should not be mistaken for May
  assert.equal(
    classifyMonthlyChargeDuplicate(
      { id: 'u_verb', leaseId: 'lease_013', category: 'rent', dueDate: '2026-07-05', title: 'Tenant may pay next week' },
      'rent',
      '2026-05',
      'May 2026 Rent',
    ),
    'different_month',
  );
  // Lowercase month "may" adjacent to billing words IS recognized
  assert.equal(
    classifyMonthlyChargeDuplicate(
      { id: 'u_may', leaseId: 'lease_014', category: 'rent', dueDate: '2026-06-05', title: 'late may rent' },
      'rent',
      '2026-06',
      'June 2026 Rent',
    ),
    'different_month',
  );
});

test('compareBatchPreview and buildBatchPreviewFingerprint detect tenant list, amount, and due-date changes', () => {
  const preview = [
    { leaseId: 'lease_002', amount: 1500, dueDate: '2026-07-15', currency: 'PHP' },
    { leaseId: 'lease_001', amount: 1500, dueDate: '2026-07-15', currency: 'PHP' },
  ];
  const sameReordered = [
    { leaseId: 'lease_001', amount: 1500, dueDate: '2026-07-15', currency: 'PHP' },
    { leaseId: 'lease_002', amount: 1500, dueDate: '2026-07-15', currency: 'PHP' },
  ];
  assert.equal(buildBatchPreviewFingerprint(preview), buildBatchPreviewFingerprint(sameReordered));
  assert.equal(compareBatchPreview(preview, sameReordered).matches, true);

  const changed = [
    { leaseId: 'lease_001', amount: 1000, dueDate: '2026-07-15', currency: 'PHP' },
    { leaseId: 'lease_003', amount: 1000, dueDate: '2026-07-15', currency: 'PHP' },
  ];
  const diff = compareBatchPreview(preview, changed);
  assert.equal(diff.matches, false);
  assert.deepEqual(diff.addedLeaseIds, ['lease_003']);
  assert.deepEqual(diff.removedLeaseIds, ['lease_002']);
  assert.deepEqual(diff.changedAmounts, [{ leaseId: 'lease_001', previewAmount: 1500, freshAmount: 1000 }]);
  assert.match(describeBatchPreviewDiff(diff), /added/);
  assert.match(describeBatchPreviewDiff(diff), /removed/);
  assert.match(describeBatchPreviewDiff(diff), /amount/);

  const changedDate = [
    { leaseId: 'lease_001', amount: 1500, dueDate: '2026-07-20', currency: 'PHP' },
    { leaseId: 'lease_002', amount: 1500, dueDate: '2026-07-15', currency: 'PHP' },
  ];
  const dateDiff = compareBatchPreview(preview, changedDate);
  assert.equal(dateDiff.matches, false);
  assert.deepEqual(dateDiff.changedMetaLeaseIds, ['lease_001']);
});

test('computeReminderSyncSignature detects added, deleted, paid, credited, and edited bills', () => {
  const base = [
    {
      id: 'chg_1',
      status: 'unpaid' as const,
      dueDate: '2026-07-05',
      amount: 8500,
      amountPaid: 0,
      balance: 8500,
      creditApplied: 0,
      title: 'July 2026 Rent',
      unitLabel: 'Unit 1A',
      currency: 'PHP',
    },
  ];
  const baseSig = computeReminderSyncSignature(base);

  // Added bill
  assert.notEqual(
    baseSig,
    computeReminderSyncSignature([...base, { ...base[0], id: 'chg_2', title: 'July Water' }]),
  );
  // Deleted bill
  assert.notEqual(baseSig, computeReminderSyncSignature([]));
  // Paid bill
  assert.notEqual(
    baseSig,
    computeReminderSyncSignature([{ ...base[0], status: 'paid', amountPaid: 8500, balance: 0 }]),
  );
  // Credited bill
  assert.notEqual(
    baseSig,
    computeReminderSyncSignature([
      { ...base[0], status: 'partially_paid', amountPaid: 2000, balance: 6500, creditApplied: 2000 },
    ]),
  );
  // Order-insensitive
  const two = [...base, { ...base[0], id: 'chg_2', title: 'July Water' }];
  assert.equal(computeReminderSyncSignature(two), computeReminderSyncSignature([...two].reverse()));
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
