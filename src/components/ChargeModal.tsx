import React, { useEffect, useMemo, useRef, useState } from 'react';
import { format } from 'date-fns';
import { doc, runTransaction, serverTimestamp } from 'firebase/firestore';
import { Calculator, Zap } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  SCHEMA_LIMITS,
  type Charge,
  type ChargeCategory,
  type Lease,
  type Property,
  type UserProfile,
} from '../types';
import {
  CHARGE_CATEGORIES,
  buildCreditDeductionIdForNewCharge,
  buildUtilityChargeId,
  clampStr,
  formatCurrency,
  generateSafeId,
  getDaysUntilDue,
  getNextDueDateForDay,
  roundMoney,
  todayISO,
} from '../utils/format';
import { computeCreditApplication } from '../utils/credit';
import {
  assertOnline,
  classifyMonthlyCharges,
  compareBatchPreview,
  computeEqualSplitShares,
  describeBatchPreviewDiff,
  type BatchPreviewRow,
} from '../utils/paginationCore';
import {
  fetchAllActiveLeasesFromServer,
  fetchAllScopedPropertiesFromServer,
  fetchChargesForMonthFromServer,
} from '../utils/firestoreServerFetch';
import { BottomSheet } from './BottomSheet';

export type ChargeModalScope = 'single' | 'batch_rent' | 'batch_utility';

interface ChargeModalProps {
  open: boolean;
  onClose: () => void;
  currentUser: UserProfile;
  properties: Property[];
  leases: Lease[];
  existingCharges: Charge[];
  defaultLeaseId?: string;
  defaultScope?: ChargeModalScope;
  defaultPropertyId?: string;
  onCreated: (charges: Charge[], skippedDuplicates?: number, totalCreditApplied?: number) => void;
}

interface MeterDraft {
  prev: string;
  curr: string;
  customAmount: string;
}

export const ChargeModal: React.FC<ChargeModalProps> = ({
  open,
  onClose,
  currentUser,
  properties,
  leases,
  existingCharges,
  defaultLeaseId,
  defaultScope = 'single',
  defaultPropertyId = 'all',
  onCreated,
}) => {
  const [serverProperties, setServerProperties] = useState<Property[] | null>(null);
  const [serverLeases, setServerLeases] = useState<Lease[] | null>(null);
  const [serverMonthCharges, setServerMonthCharges] = useState<Charge[] | null>(null);
  const [loadingServerData, setLoadingServerData] = useState(false);
  const [loadingDuplicates, setLoadingDuplicates] = useState(false);
  const [serverLoadError, setServerLoadError] = useState<string | null>(null);
  const [duplicatesLoadError, setDuplicatesLoadError] = useState<string | null>(null);

  const effectiveProperties = serverProperties ?? properties;
  const activeLeases = useMemo(
    () => (serverLeases ?? []).filter((l) => l.status !== 'ended'),
    [serverLeases],
  );

  const [scope, setScope] = useState<ChargeModalScope>('single');
  const [propertyFilter, setPropertyFilter] = useState<string>('all');

  // Single bill state
  const [leaseId, setLeaseId] = useState('');
  const [category, setCategory] = useState<ChargeCategory>('rent');
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [singlePrevMeter, setSinglePrevMeter] = useState('');
  const [singleCurrMeter, setSingleCurrMeter] = useState('');
  const [singleRate, setSingleRate] = useState('');

  // Batch rent state
  const [monthOffset, setMonthOffset] = useState(0);
  const [skipDuplicates, setSkipDuplicates] = useState(true);

  // Batch electric / utility state
  const [utilityCategory, setUtilityCategory] = useState<'electricity' | 'water' | 'other'>('electricity');
  const [targetBasis, setTargetBasis] = useState<'unit' | 'tenant'>('unit');
  const [calcMode, setCalcMode] = useState<'split_total' | 'fixed_each' | 'meter'>('split_total');
  const [utilityTotal, setUtilityTotal] = useState('');
  const [utilityFixed, setUtilityFixed] = useState('');
  const [utilityRate, setUtilityRate] = useState('');
  const [utilityTitle, setUtilityTitle] = useState('');
  const [utilityDueDate, setUtilityDueDate] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [meterDrafts, setMeterDrafts] = useState<Record<string, MeterDraft>>({});
  const [notifyTenants, setNotifyTenants] = useState(true);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ambiguousDecisions, setAmbiguousDecisions] = useState<Record<string, 'skip' | 'bill'>>({});
  const [previewChangedNotice, setPreviewChangedNotice] = useState<string | null>(null);
  const lastSelectionScopeKeyRef = useRef<string>('');
  const seededSelectionScopeKeyRef = useRef<string>('');

  const targetMonthDate = useMemo(
    () => new Date(new Date().getFullYear(), new Date().getMonth() + monthOffset, 1),
    [monthOffset],
  );
  const targetMonthLabel = format(targetMonthDate, 'MMMM yyyy');
  const targetMonthKey = format(targetMonthDate, 'yyyy-MM');
  const utilityMonthKey = utilityDueDate && /^\d{4}-\d{2}/.test(utilityDueDate) ? utilityDueDate.slice(0, 7) : format(new Date(), 'yyyy-MM');

  // Load complete scoped properties and active leases from the server when opening ChargeModal
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingServerData(true);
    setServerLoadError(null);
    Promise.all([
      fetchAllScopedPropertiesFromServer(currentUser),
      fetchAllActiveLeasesFromServer({ user: currentUser }),
    ])
      .then(([props, allLeases]) => {
        if (cancelled) return;
        setServerProperties(props);
        setServerLeases(allLeases);
        setLeaseId((prev) => {
          if (prev && allLeases.some((l) => l.id === prev)) return prev;
          const initial = allLeases.find((l) => l.id === defaultLeaseId) || allLeases[0];
          return initial?.id || '';
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setServerProperties(null);
        setServerLeases(null);
        setServerLoadError(
          err instanceof Error
            ? err.message
            : 'Could not verify the complete property and lease list from the server.',
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingServerData(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, currentUser, defaultLeaseId]);

  // Fetch complete charges for the chosen billing month & category from the server for duplicate detection
  useEffect(() => {
    if (!open || scope === 'single') {
      setServerMonthCharges(null);
      setDuplicatesLoadError(null);
      return;
    }
    const activeCat: ChargeCategory = scope === 'batch_rent' ? 'rent' : utilityCategory;
    const activeMonthKey = scope === 'batch_rent' ? targetMonthKey : utilityMonthKey;
    let cancelled = false;
    setLoadingDuplicates(true);
    setDuplicatesLoadError(null);
    fetchChargesForMonthFromServer({
      user: currentUser,
      propertyId: propertyFilter,
      category: activeCat,
      monthKey: activeMonthKey,
    })
      .then((list) => {
        if (!cancelled) setServerMonthCharges(list);
      })
      .catch((err) => {
        if (!cancelled) {
          setServerMonthCharges(null);
          setDuplicatesLoadError(
            err instanceof Error
              ? err.message
              : 'Could not verify existing bills for duplicate protection from the server.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDuplicates(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, scope, currentUser, propertyFilter, utilityCategory, targetMonthKey, utilityMonthKey]);

  // Filtered leases by selected building
  const scopedLeases = useMemo(
    () =>
      propertyFilter === 'all'
        ? activeLeases
        : activeLeases.filter((l) => l.propertyId === propertyFilter),
    [activeLeases, propertyFilter],
  );

  // Unique target rows for utility billing: either 1 row per unique unit or 1 row per tenant lease
  const utilityTargets = useMemo(() => {
    if (targetBasis === 'tenant') return scopedLeases;
    const seenUnits = new Set<string>();
    const unique: Lease[] = [];
    for (const l of scopedLeases) {
      const unitKey = `${l.propertyId}::${l.unitLabel.trim().toLowerCase()}`;
      if (!seenUnits.has(unitKey)) {
        seenUnits.add(unitKey);
        unique.push(l);
      }
    }
    return unique;
  }, [scopedLeases, targetBasis]);

  // Classify existing rent charges for the chosen billing month (definite vs ambiguous vs other-month)
  const rentClassification = useMemo(() => {
    return classifyMonthlyCharges(
      serverMonthCharges ?? [],
      'rent',
      targetMonthKey,
      `${targetMonthLabel} Rent`,
    );
  }, [serverMonthCharges, targetMonthKey, targetMonthLabel]);

  // Classify existing utility charges for the chosen billing month (definite vs ambiguous vs other-month)
  const utilityClassification = useMemo(() => {
    if (scope !== 'batch_utility' || (utilityCategory !== 'electricity' && utilityCategory !== 'water')) {
      return {
        definiteLeaseIds: new Set<string>(),
        ambiguousByLeaseId: new Map<string, Charge[]>(),
        otherMonthCharges: [] as Charge[],
      };
    }
    return classifyMonthlyCharges(
      serverMonthCharges ?? [],
      utilityCategory,
      utilityMonthKey,
      utilityTitle.trim(),
    );
  }, [scope, serverMonthCharges, utilityCategory, utilityMonthKey, utilityTitle]);

  const activeAmbiguousEntries = useMemo(() => {
    if (scope === 'batch_rent') {
      if (!skipDuplicates) return [] as Array<{ lease: Lease; charges: Charge[] }>;
      return scopedLeases
        .filter((l) => l.monthlyRent > 0 && rentClassification.ambiguousByLeaseId.has(l.id))
        .map((lease) => ({
          lease,
          charges: rentClassification.ambiguousByLeaseId.get(lease.id) ?? [],
        }));
    }
    if (scope === 'batch_utility' && (utilityCategory === 'electricity' || utilityCategory === 'water')) {
      return utilityTargets
        .filter((l) => selectedIds.has(l.id) && utilityClassification.ambiguousByLeaseId.has(l.id))
        .map((lease) => ({
          lease,
          charges: utilityClassification.ambiguousByLeaseId.get(lease.id) ?? [],
        }));
    }
    return [] as Array<{ lease: Lease; charges: Charge[] }>;
  }, [
    scope,
    skipDuplicates,
    scopedLeases,
    rentClassification,
    utilityCategory,
    utilityTargets,
    selectedIds,
    utilityClassification,
  ]);

  const undecidedAmbiguousCount = useMemo(
    () => activeAmbiguousEntries.filter((entry) => !ambiguousDecisions[entry.lease.id]).length,
    [activeAmbiguousEntries, ambiguousDecisions],
  );

  const duplicateRentLeaseIds = rentClassification.definiteLeaseIds;

  // Reset ambiguous decisions and preview-change prompt when batch scope/target changes
  useEffect(() => {
    setAmbiguousDecisions({});
    setPreviewChangedNotice(null);
  }, [open, scope, propertyFilter, monthOffset, utilityCategory, utilityMonthKey]);

  useEffect(() => {
    if (!open) return;
    const monthLabel = format(new Date(), 'MMMM yyyy');
    const initialLease =
      activeLeases.find((l) => l.id === defaultLeaseId) || activeLeases[0];

    setScope(defaultScope);
    setPropertyFilter(defaultPropertyId || 'all');
    setLeaseId(initialLease?.id || '');
    setCategory(defaultScope === 'batch_utility' ? 'electricity' : 'rent');
    setMonthOffset(0);
    setSkipDuplicates(true);
    setUtilityCategory('electricity');
    setTargetBasis('unit');
    setCalcMode('split_total');
    setUtilityTotal('');
    setUtilityFixed('');
    setUtilityRate('');
    setUtilityTitle(`${monthLabel} Electricity Bill`);
    setUtilityDueDate(getNextDueDateForDay(initialLease?.dueDayOfMonth || 15, 0));
    setMeterDrafts({});
    setNotifyTenants(true);
    setSinglePrevMeter('');
    setSingleCurrMeter('');
    setSingleRate('');

    if (initialLease) {
      setTitle(`${monthLabel} Rent`);
      setAmount(String(initialLease.monthlyRent));
      setDueDate(getNextDueDateForDay(initialLease.dueDayOfMonth, 0));
    } else {
      setTitle('');
      setAmount('');
      setDueDate(getNextDueDateForDay(1, 0));
    }
    setNotes('');
    setError(null);
    setAmbiguousDecisions({});
    setPreviewChangedNotice(null);
    lastSelectionScopeKeyRef.current = '';
    seededSelectionScopeKeyRef.current = '';
  }, [open, defaultLeaseId, defaultScope, defaultPropertyId]);

  // Populate initial single-bill defaults once server leases load if fields are still empty
  useEffect(() => {
    if (!open || activeLeases.length === 0) return;
    const initialLease =
      activeLeases.find((l) => l.id === defaultLeaseId) || activeLeases[0];
    if (!initialLease) return;
    const monthLabel = format(new Date(), 'MMMM yyyy');
    setLeaseId((prev) => prev || initialLease.id);
    setTitle((prev) => prev || `${monthLabel} Rent`);
    setAmount((prev) => prev || String(initialLease.monthlyRent));
    setDueDate((prev) => prev || getNextDueDateForDay(initialLease.dueDayOfMonth, 0));
    setUtilityDueDate((prev) => prev || getNextDueDateForDay(initialLease.dueDayOfMonth || 15, 0));
  }, [open, activeLeases, defaultLeaseId]);

  // Select all targets by default only when opening or switching property/basis;
  // on server refreshes keep manual selections and drop only ended/removed leases.
  useEffect(() => {
    if (!open) return;
    const scopeKey = `${propertyFilter}|${targetBasis}`;
    const validIds = new Set(utilityTargets.map((l) => l.id));
    if (lastSelectionScopeKeyRef.current !== scopeKey) {
      lastSelectionScopeKeyRef.current = scopeKey;
      seededSelectionScopeKeyRef.current = '';
    }
    if (utilityTargets.length === 0) {
      setSelectedIds(new Set());
      return;
    }
    if (seededSelectionScopeKeyRef.current !== scopeKey) {
      seededSelectionScopeKeyRef.current = scopeKey;
      setSelectedIds(validIds);
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
      }
      return next;
    });
  }, [open, propertyFilter, targetBasis, utilityTargets]);

  // Auto-calculate single bill meter amount when user enters prev/curr/rate
  useEffect(() => {
    if (category !== 'electricity' && category !== 'water') return;
    const prev = Number(singlePrevMeter);
    const curr = Number(singleCurrMeter);
    const rate = Number(singleRate);
    if (
      singlePrevMeter !== '' &&
      singleCurrMeter !== '' &&
      singleRate !== '' &&
      Number.isFinite(prev) &&
      Number.isFinite(curr) &&
      Number.isFinite(rate) &&
      curr >= prev &&
      rate > 0
    ) {
      const usage = roundMoney(curr - prev);
      const total = roundMoney(usage * rate);
      setAmount(total > 0 ? String(total) : '');
      const unitStr = category === 'electricity' ? 'kWh' : 'cu.m.';
      setNotes(`Meter: ${prev} → ${curr} ${unitStr} (${usage} ${unitStr} × ${rate}/${unitStr})`);
    }
  }, [category, singlePrevMeter, singleCurrMeter, singleRate]);

  const handleLeaseChange = (nextLeaseId: string) => {
    setLeaseId(nextLeaseId);
    const l = activeLeases.find((item) => item.id === nextLeaseId);
    if (l && category === 'rent') {
      setAmount(String(l.monthlyRent));
      setDueDate(getNextDueDateForDay(l.dueDayOfMonth, monthOffset));
    }
  };

  const handleCategoryChange = (nextCat: ChargeCategory) => {
    setCategory(nextCat);
    const l = activeLeases.find((item) => item.id === leaseId);
    const monthLabel = format(new Date(), 'MMMM yyyy');
    if (nextCat === 'rent') {
      setTitle(`${monthLabel} Rent`);
      if (l) setAmount(String(l.monthlyRent));
    } else {
      const catLabel = CHARGE_CATEGORIES.find((c) => c.value === nextCat)?.label || 'Charge';
      setTitle(`${monthLabel} ${catLabel}`);
      if (amount === String(l?.monthlyRent || '')) setAmount('');
    }
  };

  const handleUtilityCategoryChange = (nextCat: 'electricity' | 'water' | 'other') => {
    setUtilityCategory(nextCat);
    const monthLabel = format(new Date(), 'MMMM yyyy');
    const label =
      nextCat === 'electricity'
        ? 'Electricity Bill'
        : nextCat === 'water'
          ? 'Water Bill'
          : 'Shared Utility Charge';
    setUtilityTitle(`${monthLabel} ${label}`);
  };

  const toggleTarget = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllTargets = () => {
    if (selectedIds.size === utilityTargets.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(utilityTargets.map((l) => l.id)));
    }
  };

  // Compute planned batch utility rows
  const plannedUtilityRows = useMemo(() => {
    const chosen = utilityTargets.filter((l) => selectedIds.has(l.id));
    if (chosen.length === 0) return [];

    if (calcMode === 'split_total') {
      const total = Number(utilityTotal);
      if (!Number.isFinite(total) || total <= 0) return [];
      const shares = computeEqualSplitShares(total, chosen.length);
      return chosen.map((lease, idx) => ({
        lease,
        amount: roundMoney(shares[idx]),
        autoNote: `Equal split (${chosen.length} ${targetBasis === 'unit' ? 'units' : 'tenants'}) of ${formatCurrency(total, lease.currency)}`,
      }));
    }

    if (calcMode === 'fixed_each') {
      const fixed = Number(utilityFixed);
      if (!Number.isFinite(fixed) || fixed <= 0) return [];
      return chosen.map((lease) => ({
        lease,
        amount: roundMoney(fixed),
        autoNote: `Standard ${utilityCategory} rate per ${targetBasis}`,
      }));
    }

    // Meter / custom per unit mode
    const rate = Number(utilityRate);
    const unitStr = utilityCategory === 'electricity' ? 'kWh' : utilityCategory === 'water' ? 'cu.m.' : 'units';
    return chosen
      .map((lease) => {
        const draft = meterDrafts[lease.id] || { prev: '', curr: '', customAmount: '' };
        const hasMeter = draft.prev !== '' && draft.curr !== '' && Number.isFinite(rate) && rate > 0;
        if (hasMeter) {
          const prev = Number(draft.prev);
          const curr = Number(draft.curr);
          if (Number.isFinite(prev) && Number.isFinite(curr) && curr >= prev) {
            const usage = roundMoney(curr - prev);
            const amt = roundMoney(usage * rate);
            return {
              lease,
              amount: amt,
              autoNote: `Meter: ${prev} → ${curr} ${unitStr} (${usage} ${unitStr} × ${rate}/${unitStr})`,
            };
          }
        }
        const custom = Number(draft.customAmount);
        if (Number.isFinite(custom) && custom > 0) {
          return {
            lease,
            amount: roundMoney(custom),
            autoNote: `${utilityCategory} charge`,
          };
        }
        return null;
      })
      .filter((row): row is { lease: Lease; amount: number; autoNote: string } => row !== null && row.amount > 0);
  }, [utilityTargets, selectedIds, calcMode, utilityTotal, utilityFixed, utilityRate, meterDrafts, targetBasis, utilityCategory]);

  const plannedUtilityTotal = useMemo(
    () => roundMoney(plannedUtilityRows.reduce((s, r) => s + r.amount, 0)),
    [plannedUtilityRows],
  );

  const rentCandidates = useMemo(() => {
    return scopedLeases.filter((l) => {
      if (l.monthlyRent <= 0) return false;
      if (skipDuplicates && duplicateRentLeaseIds.has(l.id)) return false;
      if (
        skipDuplicates &&
        rentClassification.ambiguousByLeaseId.has(l.id) &&
        ambiguousDecisions[l.id] !== 'bill'
      ) {
        return false;
      }
      return true;
    });
  }, [scopedLeases, skipDuplicates, duplicateRentLeaseIds, rentClassification, ambiguousDecisions]);

  const mergeFreshScopedLeases = (prev: Lease[] | null, fresh: Lease[], propFilter: string): Lease[] => {
    if (!propFilter || propFilter === 'all') return fresh;
    const kept = (prev ?? []).filter((l) => l.propertyId !== propFilter);
    return [...kept, ...fresh].sort((a, b) => a.unitLabel.localeCompare(b.unitLabel) || a.id.localeCompare(b.id));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (activeLeases.length === 0) {
      setError('Add at least one tenant lease before creating charges.');
      return;
    }

    setSaving(true);
    try {
      assertOnline();
      const created: Charge[] = [];
      let skippedDuplicates = 0;
      let totalCreditApplied = 0;

      if (scope === 'batch_rent') {
        if (skipDuplicates && undecidedAmbiguousCount > 0) {
          setError(
            `Please choose Skip or Bill for the ${undecidedAmbiguousCount} ambiguous existing rent bill(s) before generating.`,
          );
          setSaving(false);
          return;
        }

        const previewRows: BatchPreviewRow[] = rentCandidates.map((l) => ({
          leaseId: l.id,
          amount: roundMoney(l.monthlyRent),
          dueDate: getNextDueDateForDay(l.dueDayOfMonth, monthOffset),
          currency: l.currency,
        }));

        // Re-verify complete active leases and existing rent bills from the server before writing
        const [freshLeases, freshMonthRent] = await Promise.all([
          fetchAllActiveLeasesFromServer({ user: currentUser, propertyId: propertyFilter }),
          fetchChargesForMonthFromServer({
            user: currentUser,
            propertyId: propertyFilter,
            category: 'rent',
            monthKey: targetMonthKey,
          }),
        ]);
        const freshClassification = classifyMonthlyCharges(
          freshMonthRent,
          'rent',
          targetMonthKey,
          `${targetMonthLabel} Rent`,
        );

        const freshAmbiguousUnresolved = skipDuplicates
          ? freshLeases.filter(
              (l) =>
                l.monthlyRent > 0 &&
                freshClassification.ambiguousByLeaseId.has(l.id) &&
                !ambiguousDecisions[l.id],
            )
          : [];

        const freshCandidates = freshLeases.filter((l) => {
          if (l.monthlyRent <= 0) return false;
          if (skipDuplicates && freshClassification.definiteLeaseIds.has(l.id)) return false;
          if (
            skipDuplicates &&
            freshClassification.ambiguousByLeaseId.has(l.id) &&
            ambiguousDecisions[l.id] !== 'bill'
          ) {
            return false;
          }
          return true;
        });

        const freshRows: BatchPreviewRow[] = freshCandidates.map((l) => ({
          leaseId: l.id,
          amount: roundMoney(l.monthlyRent),
          dueDate: getNextDueDateForDay(l.dueDayOfMonth, monthOffset),
          currency: l.currency,
        }));

        const previewDiff = compareBatchPreview(previewRows, freshRows);

        if (freshAmbiguousUnresolved.length > 0 || !previewDiff.matches) {
          setServerLeases((prev) => mergeFreshScopedLeases(prev, freshLeases, propertyFilter));
          setServerMonthCharges(freshMonthRent);
          if (freshAmbiguousUnresolved.length > 0) {
            setPreviewChangedNotice(
              `Found ${freshAmbiguousUnresolved.length} new ambiguous existing rent bill(s) on the server. Review them below, choose Skip or Bill, and confirm again.`,
            );
          } else {
            setPreviewChangedNotice(
              `The tenant list or rent amounts changed on the server (${describeBatchPreviewDiff(previewDiff)}). Preview refreshed — please review and click confirm again.`,
            );
          }
          setSaving(false);
          return;
        }

        setPreviewChangedNotice(null);
        setServerMonthCharges(freshMonthRent);

        if (freshCandidates.length === 0) {
          setError('No bills to create with the current filters and settings.');
          setSaving(false);
          return;
        }
        const appliedDate = todayISO();
        const CHUNK_SIZE = 100;
        for (let start = 0; start < freshCandidates.length; start += CHUNK_SIZE) {
          const chunk = freshCandidates.slice(start, start + CHUNK_SIZE);
          const chunkResult = await runTransaction(db, async (tx) => {
            const uniqueLeaseIds = Array.from(new Set(chunk.map((l) => l.id)));
            const leaseRefs = uniqueLeaseIds.map((lid) => doc(db, 'leases', lid));
            const leaseSnaps = await Promise.all(leaseRefs.map((ref) => tx.get(ref)));

            const remainingCredit = new Map<string, number>();
            const initialCredit = new Map<string, number>();
            for (let i = 0; i < uniqueLeaseIds.length; i += 1) {
              const liveCredit = leaseSnaps[i].exists()
                ? Math.max(0, roundMoney(Number((leaseSnaps[i].data() as Lease).creditBalance || 0)))
                : 0;
              remainingCredit.set(uniqueLeaseIds[i], liveCredit);
              initialCredit.set(uniqueLeaseIds[i], liveCredit);
            }

            const chunkCreated: Charge[] = [];
            let chunkCreditApplied = 0;

            for (const lease of chunk) {
              const id = generateSafeId('chg');
              const leaseDueDate = getNextDueDateForDay(lease.dueDayOfMonth, monthOffset);
              const days = getDaysUntilDue(leaseDueDate);
              const baseStatus: 'unpaid' | 'overdue' = days !== null && days < 0 ? 'overdue' : 'unpaid';
              const amt = roundMoney(lease.monthlyRent);
              const avail = remainingCredit.get(lease.id) || 0;
              const calc = computeCreditApplication(avail, amt, 0, baseStatus);
              if (calc.applied > 0) {
                remainingCredit.set(lease.id, calc.nextCredit);
                chunkCreditApplied = roundMoney(chunkCreditApplied + calc.applied);
              }

              const chargeData: Charge = {
                id,
                propertyId: lease.propertyId,
                propertyName: lease.propertyName,
                leaseId: lease.id,
                unitLabel: lease.unitLabel,
                tenantUid: lease.tenantUid,
                tenantName: lease.tenantName,
                tenantEmail: lease.tenantEmail,
                title: clampStr(`${targetMonthLabel} Rent`, SCHEMA_LIMITS.titleMax),
                category: 'rent',
                amount: amt,
                amountPaid: calc.nextAmountPaid,
                balance: calc.nextBalance,
                creditApplied: calc.applied,
                currency: lease.currency,
                dueDate: leaseDueDate,
                notes: clampStr(notes, SCHEMA_LIMITS.notesMax),
                status: calc.nextStatus,
                latestPaymentId: '',
                createdByUid: currentUser.uid,
              };
              tx.set(doc(db, 'charges', id), {
                ...chargeData,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });

              if (calc.applied > 0) {
                const dedId = buildCreditDeductionIdForNewCharge(id);
                tx.set(doc(db, 'creditDeductions', dedId), {
                  id: dedId,
                  propertyId: lease.propertyId,
                  leaseId: lease.id,
                  chargeId: id,
                  chargeTitle: chargeData.title,
                  unitLabel: lease.unitLabel,
                  tenantUid: lease.tenantUid || '',
                  tenantName: lease.tenantName,
                  tenantEmail: lease.tenantEmail,
                  amount: calc.applied,
                  currency: lease.currency,
                  source: 'auto_new_bill',
                  appliedDate,
                  appliedByUid: currentUser.uid,
                  appliedByName: currentUser.fullName,
                  createdAt: serverTimestamp(),
                });
              }

              chunkCreated.push(chargeData);

              if (notifyTenants && lease.tenantUid) {
                const notifId = generateSafeId('ntf');
                const creditNote =
                  calc.applied > 0
                    ? ` Advance credit applied: -${formatCurrency(calc.applied, chargeData.currency)}. Balance due: ${formatCurrency(calc.nextBalance, chargeData.currency)}.`
                    : '';
                tx.set(doc(db, 'notifications', notifId), {
                  id: notifId,
                  recipientUid: lease.tenantUid,
                  senderUid: currentUser.uid,
                  senderName: currentUser.fullName,
                  type: 'charge_added',
                  title: `New bill: ${chargeData.title}`,
                  body: clampStr(
                    `${formatCurrency(chargeData.amount, chargeData.currency)} for ${lease.unitLabel} is due on ${leaseDueDate}.${creditNote}`,
                    SCHEMA_LIMITS.notifBodyMax,
                  ),
                  relatedId: id,
                  read: false,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                });
              }
            }

            for (let i = 0; i < uniqueLeaseIds.length; i += 1) {
              const lid = uniqueLeaseIds[i];
              const nextCred = remainingCredit.get(lid) || 0;
              const prevCred = initialCredit.get(lid) || 0;
              if (leaseSnaps[i].exists() && nextCred < prevCred) {
                tx.update(leaseRefs[i], {
                  creditBalance: nextCred,
                  updatedAt: serverTimestamp(),
                });
              }
            }

            return { chunkCreated, chunkCreditApplied };
          });

          created.push(...chunkResult.chunkCreated);
          totalCreditApplied = roundMoney(totalCreditApplied + chunkResult.chunkCreditApplied);
        }
      } else if (scope === 'batch_utility') {
        const cleanTitle = clampStr(utilityTitle, SCHEMA_LIMITS.titleMax);
        if (!cleanTitle || !utilityDueDate) {
          setError('Utility bill title and due date are required.');
          setSaving(false);
          return;
        }
        if (plannedUtilityRows.length === 0) {
          setError('Select at least one unit/tenant and enter valid amounts or meter readings.');
          setSaving(false);
          return;
        }

        const days = getDaysUntilDue(utilityDueDate);
        const baseStatus: 'unpaid' | 'overdue' = days !== null && days < 0 ? 'overdue' : 'unpaid';
        const monthKey = utilityDueDate.slice(0, 7);
        const appliedDate = todayISO();
        const useFixedUtilityId = utilityCategory === 'electricity' || utilityCategory === 'water';

        if (useFixedUtilityId && undecidedAmbiguousCount > 0) {
          setError(
            `Please choose Skip or Bill for the ${undecidedAmbiguousCount} ambiguous existing ${utilityCategory} bill(s) before applying.`,
          );
          setSaving(false);
          return;
        }

        const previewUtilityRows = useFixedUtilityId
          ? plannedUtilityRows.filter((r) => {
              if (utilityClassification.definiteLeaseIds.has(r.lease.id)) return false;
              if (
                utilityClassification.ambiguousByLeaseId.has(r.lease.id) &&
                ambiguousDecisions[r.lease.id] !== 'bill'
              ) {
                return false;
              }
              return true;
            })
          : plannedUtilityRows;

        const previewRows: BatchPreviewRow[] = previewUtilityRows.map((r) => ({
          leaseId: r.lease.id,
          amount: roundMoney(r.amount),
          dueDate: utilityDueDate,
          currency: r.lease.currency,
        }));
        const previewActiveIds = scopedLeases.map((l) => l.id).sort().join('|');

        // Re-verify complete active leases and existing monthly utility charges from the server
        const [freshLeases, freshMonthCharges] = await Promise.all([
          fetchAllActiveLeasesFromServer({ user: currentUser, propertyId: propertyFilter }),
          fetchChargesForMonthFromServer({
            user: currentUser,
            propertyId: propertyFilter,
            category: utilityCategory,
            monthKey,
          }),
        ]);
        const freshLeaseIds = new Set(freshLeases.map((l) => l.id));
        const freshActiveIds = freshLeases.map((l) => l.id).sort().join('|');
        const missingSelected = plannedUtilityRows.some((r) => !freshLeaseIds.has(r.lease.id));
        const freshClassification = useFixedUtilityId
          ? classifyMonthlyCharges(freshMonthCharges, utilityCategory, monthKey, cleanTitle)
          : {
              definiteLeaseIds: new Set<string>(),
              ambiguousByLeaseId: new Map<string, Charge[]>(),
              otherMonthCharges: [] as Charge[],
            };

        const freshAmbiguousUnresolved = useFixedUtilityId
          ? plannedUtilityRows.filter(
              (r) =>
                freshLeaseIds.has(r.lease.id) &&
                freshClassification.ambiguousByLeaseId.has(r.lease.id) &&
                !ambiguousDecisions[r.lease.id],
            )
          : [];

        const filteredUtilityRows = useFixedUtilityId
          ? plannedUtilityRows.filter((r) => {
              if (!freshLeaseIds.has(r.lease.id)) return false;
              if (freshClassification.definiteLeaseIds.has(r.lease.id)) {
                skippedDuplicates += 1;
                return false;
              }
              if (
                freshClassification.ambiguousByLeaseId.has(r.lease.id) &&
                ambiguousDecisions[r.lease.id] !== 'bill'
              ) {
                skippedDuplicates += 1;
                return false;
              }
              return true;
            })
          : plannedUtilityRows.filter((r) => freshLeaseIds.has(r.lease.id));

        const freshRows: BatchPreviewRow[] = filteredUtilityRows.map((r) => ({
          leaseId: r.lease.id,
          amount: roundMoney(r.amount),
          dueDate: utilityDueDate,
          currency: r.lease.currency,
        }));
        const previewDiff = compareBatchPreview(previewRows, freshRows);
        const activeListChangedInSplit = calcMode === 'split_total' && freshActiveIds !== previewActiveIds;

        if (missingSelected || freshAmbiguousUnresolved.length > 0 || !previewDiff.matches || activeListChangedInSplit) {
          setServerLeases((prev) => mergeFreshScopedLeases(prev, freshLeases, propertyFilter));
          setServerMonthCharges(freshMonthCharges);
          if (missingSelected) {
            setPreviewChangedNotice(
              'One or more selected leases ended or changed on the server. Preview refreshed — please review and click confirm again.',
            );
          } else if (freshAmbiguousUnresolved.length > 0) {
            setPreviewChangedNotice(
              `Found ${freshAmbiguousUnresolved.length} new ambiguous ${utilityCategory} bill(s) on the server. Review them below, choose Skip or Bill, and confirm again.`,
            );
          } else if (activeListChangedInSplit && previewDiff.matches) {
            setPreviewChangedNotice(
              'The building active tenant list changed on the server since your preview. Review the refreshed unit list and split amounts, then click confirm again.',
            );
          } else {
            setPreviewChangedNotice(
              `The tenant list or amounts changed on the server (${describeBatchPreviewDiff(previewDiff)}). Preview refreshed — please review and click confirm again.`,
            );
          }
          setSaving(false);
          return;
        }

        setPreviewChangedNotice(null);
        setServerMonthCharges(freshMonthCharges);

        if (filteredUtilityRows.length === 0) {
          setError(
            skippedDuplicates > 0
              ? `All ${skippedDuplicates} selected unit(s) already have a ${utilityCategory} bill for ${monthKey}.`
              : 'No bills to create with the current filters and settings.',
          );
          setSaving(false);
          return;
        }

        const CHUNK_SIZE = 100;
        for (let start = 0; start < filteredUtilityRows.length; start += CHUNK_SIZE) {
          const chunk = filteredUtilityRows.slice(start, start + CHUNK_SIZE);
          const chunkResult = await runTransaction(db, async (tx) => {
            const entries = chunk.map((row) => {
              const id = useFixedUtilityId
                ? buildUtilityChargeId(row.lease.id, utilityCategory, monthKey)
                : generateSafeId('chg');
              return { row, id, ref: doc(db, 'charges', id) };
            });

            const uniqueLeaseIds = Array.from(new Set(chunk.map((r) => r.lease.id)));
            const leaseRefs = uniqueLeaseIds.map((lid) => doc(db, 'leases', lid));

            // Read all candidate charge docs and target lease docs before writing
            const [snaps, leaseSnaps] = await Promise.all([
              useFixedUtilityId
                ? Promise.all(entries.map((entry) => tx.get(entry.ref)))
                : Promise.resolve([]),
              Promise.all(leaseRefs.map((ref) => tx.get(ref))),
            ]);

            const remainingCredit = new Map<string, number>();
            const initialCredit = new Map<string, number>();
            for (let i = 0; i < uniqueLeaseIds.length; i += 1) {
              const liveCredit = leaseSnaps[i].exists()
                ? Math.max(0, roundMoney(Number((leaseSnaps[i].data() as Lease).creditBalance || 0)))
                : 0;
              remainingCredit.set(uniqueLeaseIds[i], liveCredit);
              initialCredit.set(uniqueLeaseIds[i], liveCredit);
            }

            const chunkCreated: Charge[] = [];
            let chunkSkipped = 0;
            let chunkCreditApplied = 0;

            for (let i = 0; i < entries.length; i += 1) {
              if (useFixedUtilityId && snaps[i].exists()) {
                chunkSkipped += 1;
                continue;
              }
              const { row, id, ref } = entries[i];
              const { lease, amount: rowAmt, autoNote } = row;
              const amt = roundMoney(rowAmt);
              const avail = remainingCredit.get(lease.id) || 0;
              const calc = computeCreditApplication(avail, amt, 0, baseStatus);
              if (calc.applied > 0) {
                remainingCredit.set(lease.id, calc.nextCredit);
                chunkCreditApplied = roundMoney(chunkCreditApplied + calc.applied);
              }

              const combinedNote = clampStr(
                notes.trim() ? `${autoNote} · ${notes.trim()}` : autoNote,
                SCHEMA_LIMITS.notesMax,
              );
              const chargeData: Charge = {
                id,
                propertyId: lease.propertyId,
                propertyName: lease.propertyName,
                leaseId: lease.id,
                unitLabel: lease.unitLabel,
                tenantUid: lease.tenantUid,
                tenantName: lease.tenantName,
                tenantEmail: lease.tenantEmail,
                title: cleanTitle,
                category: utilityCategory,
                amount: amt,
                amountPaid: calc.nextAmountPaid,
                balance: calc.nextBalance,
                creditApplied: calc.applied,
                currency: lease.currency,
                dueDate: utilityDueDate,
                notes: combinedNote,
                status: calc.nextStatus,
                latestPaymentId: '',
                createdByUid: currentUser.uid,
              };
              tx.set(ref, {
                ...chargeData,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });

              if (calc.applied > 0) {
                const dedId = buildCreditDeductionIdForNewCharge(id);
                tx.set(doc(db, 'creditDeductions', dedId), {
                  id: dedId,
                  propertyId: lease.propertyId,
                  leaseId: lease.id,
                  chargeId: id,
                  chargeTitle: cleanTitle,
                  unitLabel: lease.unitLabel,
                  tenantUid: lease.tenantUid || '',
                  tenantName: lease.tenantName,
                  tenantEmail: lease.tenantEmail,
                  amount: calc.applied,
                  currency: lease.currency,
                  source: 'auto_utility_bill',
                  appliedDate,
                  appliedByUid: currentUser.uid,
                  appliedByName: currentUser.fullName,
                  createdAt: serverTimestamp(),
                });
              }

              chunkCreated.push(chargeData);

              if (notifyTenants && lease.tenantUid) {
                const notifId = generateSafeId('ntf');
                const creditNote =
                  calc.applied > 0
                    ? ` Advance credit applied: -${formatCurrency(calc.applied, lease.currency)}. Balance due: ${formatCurrency(calc.nextBalance, lease.currency)}.`
                    : '';
                tx.set(doc(db, 'notifications', notifId), {
                  id: notifId,
                  recipientUid: lease.tenantUid,
                  senderUid: currentUser.uid,
                  senderName: currentUser.fullName,
                  type: 'billing_notice',
                  title: `New bill: ${cleanTitle}`,
                  body: clampStr(
                    `${formatCurrency(amt, lease.currency)} for ${lease.unitLabel} is due on ${utilityDueDate}.${creditNote} ${combinedNote}`,
                    SCHEMA_LIMITS.notifBodyMax,
                  ),
                  relatedId: id,
                  read: false,
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                });
              }
            }

            for (let i = 0; i < uniqueLeaseIds.length; i += 1) {
              const lid = uniqueLeaseIds[i];
              const nextCred = remainingCredit.get(lid) || 0;
              const prevCred = initialCredit.get(lid) || 0;
              if (leaseSnaps[i].exists() && nextCred < prevCred) {
                tx.update(leaseRefs[i], {
                  creditBalance: nextCred,
                  updatedAt: serverTimestamp(),
                });
              }
            }

            return { chunkCreated, chunkSkipped, chunkCreditApplied };
          });

          created.push(...chunkResult.chunkCreated);
          skippedDuplicates += chunkResult.chunkSkipped;
          totalCreditApplied = roundMoney(totalCreditApplied + chunkResult.chunkCreditApplied);
        }

        if (created.length === 0) {
          setError(
            skippedDuplicates > 0
              ? `All ${skippedDuplicates} selected unit(s) already have a ${utilityCategory} bill for ${monthKey}.`
              : 'No bills to create with the current filters and settings.',
          );
          setSaving(false);
          return;
        }
      } else {
        const lease = activeLeases.find((l) => l.id === leaseId);
        if (!lease) {
          setError('Please select a tenant unit.');
          setSaving(false);
          return;
        }
        const amt = roundMoney(Number(amount));
        if (Number.isNaN(amt) || amt <= 0) {
          setError('Amount must be greater than zero.');
          setSaving(false);
          return;
        }
        const cleanTitle = clampStr(title, SCHEMA_LIMITS.titleMax);
        if (!cleanTitle || !dueDate) {
          setError('Charge title and due date are required.');
          setSaving(false);
          return;
        }

        const isMonthlyUtility = category === 'electricity' || category === 'water';
        const monthKey = dueDate.slice(0, 7);
        const appliedDate = todayISO();
        const id = isMonthlyUtility
          ? buildUtilityChargeId(lease.id, category, monthKey)
          : generateSafeId('chg');
        const days = getDaysUntilDue(dueDate);
        const baseStatus: 'unpaid' | 'overdue' = days !== null && days < 0 ? 'overdue' : 'unpaid';

        const singleResult = await runTransaction(db, async (tx) => {
          const chargeRef = doc(db, 'charges', id);
          const leaseRef = doc(db, 'leases', lease.id);
          const [chargeSnap, leaseSnap] = await Promise.all([
            isMonthlyUtility ? tx.get(chargeRef) : Promise.resolve(null),
            tx.get(leaseRef),
          ]);

          if (isMonthlyUtility && chargeSnap?.exists()) {
            throw new Error(
              `A ${category} bill already exists for ${lease.unitLabel} in ${monthKey}. Edit or delete it before adding another.`,
            );
          }

          const liveCredit = leaseSnap.exists()
            ? Math.max(0, roundMoney(Number((leaseSnap.data() as Lease).creditBalance || 0)))
            : 0;
          const calc = computeCreditApplication(liveCredit, amt, 0, baseStatus);

          const chargeData: Charge = {
            id,
            propertyId: lease.propertyId,
            propertyName: lease.propertyName,
            leaseId: lease.id,
            unitLabel: lease.unitLabel,
            tenantUid: lease.tenantUid,
            tenantName: lease.tenantName,
            tenantEmail: lease.tenantEmail,
            title: cleanTitle,
            category,
            amount: amt,
            amountPaid: calc.nextAmountPaid,
            balance: calc.nextBalance,
            creditApplied: calc.applied,
            currency: lease.currency,
            dueDate,
            notes: clampStr(notes, SCHEMA_LIMITS.notesMax),
            status: calc.nextStatus,
            latestPaymentId: '',
            createdByUid: currentUser.uid,
          };

          tx.set(chargeRef, {
            ...chargeData,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          if (calc.applied > 0 && leaseSnap.exists()) {
            tx.update(leaseRef, {
              creditBalance: calc.nextCredit,
              updatedAt: serverTimestamp(),
            });
            const dedId = buildCreditDeductionIdForNewCharge(id);
            tx.set(doc(db, 'creditDeductions', dedId), {
              id: dedId,
              propertyId: lease.propertyId,
              leaseId: lease.id,
              chargeId: id,
              chargeTitle: cleanTitle,
              unitLabel: lease.unitLabel,
              tenantUid: lease.tenantUid || '',
              tenantName: lease.tenantName,
              tenantEmail: lease.tenantEmail,
              amount: calc.applied,
              currency: lease.currency,
              source: isMonthlyUtility ? 'auto_utility_bill' : 'auto_new_bill',
              appliedDate,
              appliedByUid: currentUser.uid,
              appliedByName: currentUser.fullName,
              createdAt: serverTimestamp(),
            });
          }

          if (notifyTenants && lease.tenantUid) {
            const notifId = generateSafeId('ntf');
            const creditNote =
              calc.applied > 0
                ? ` Advance credit applied: -${formatCurrency(calc.applied, lease.currency)}. Balance due: ${formatCurrency(calc.nextBalance, lease.currency)}.`
                : '';
            tx.set(doc(db, 'notifications', notifId), {
              id: notifId,
              recipientUid: lease.tenantUid,
              senderUid: currentUser.uid,
              senderName: currentUser.fullName,
              type: 'charge_added',
              title: `New charge: ${chargeData.title}`,
              body: clampStr(
                `${formatCurrency(chargeData.amount, chargeData.currency)} for ${lease.unitLabel} is due on ${dueDate}.${creditNote}`,
                SCHEMA_LIMITS.notifBodyMax,
              ),
              relatedId: id,
              read: false,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }

          return { chargeData, applied: calc.applied };
        });

        created.push(singleResult.chargeData);
        totalCreditApplied = roundMoney(totalCreditApplied + singleResult.applied);
      }

      onCreated(created, skippedDuplicates, totalCreditApplied);
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.CREATE, 'charges');
      }
      setError(err instanceof Error ? err.message : 'Could not create charge.');
    } finally {
      setSaving(false);
    }
  };

  const defaultCurrency =
    scopedLeases[0]?.currency || effectiveProperties[0]?.currency || 'PHP';

  const unitLabel =
    utilityCategory === 'electricity'
      ? 'kWh'
      : utilityCategory === 'water'
        ? 'cu.m.'
        : 'units';

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={
        scope === 'batch_utility'
          ? 'Apply Electric / Utility Bill'
          : scope === 'batch_rent'
            ? 'Generate Monthly Rent'
            : 'Add Rent or Utility Charge'
      }
      subtitle="Bill one tenant, generate rent for all units, or apply electricity charges across units and tenants."
      maxWidthClass="sm:max-w-xl"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-800">{error}</div>
        )}

        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-xl">
          <button
            type="button"
            onClick={() => setScope('single')}
            className={`min-h-[40px] rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer px-1 ${
              scope === 'single' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Single Bill
          </button>
          <button
            type="button"
            onClick={() => setScope('batch_rent')}
            className={`min-h-[40px] rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer px-1 ${
              scope === 'batch_rent' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All Rent
          </button>
          <button
            type="button"
            onClick={() => setScope('batch_utility')}
            className={`min-h-[40px] inline-flex items-center justify-center gap-1 rounded-lg text-xs sm:text-sm font-medium transition-colors cursor-pointer px-1 ${
              scope === 'batch_utility' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Zap className="w-3.5 h-3.5 shrink-0 text-[#14532D]" />
            <span>All Electric</span>
          </button>
        </div>

        {/* Server verification banner */}
        {(serverLoadError || (scope !== 'single' && duplicatesLoadError)) && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900">
            {serverLoadError || duplicatesLoadError} Creating bills is blocked until the complete list loads from the server.
          </div>
        )}
        {(loadingServerData || (scope !== 'single' && loadingDuplicates)) &&
          !serverLoadError &&
          !(scope !== 'single' && duplicatesLoadError) && (
            <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2 text-xs text-slate-600">
              Verifying complete property, lease, and duplicate-bill data from the server...
            </div>
          )}

        {/* Property scope selector for batch modes */}
        {scope !== 'single' && effectiveProperties.length > 1 && (
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Property filter</label>
            <select
              value={propertyFilter}
              onChange={(e) => setPropertyFilter(e.target.value)}
              disabled={loadingServerData}
              className="w-full h-10 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
            >
              <option value="all">All properties ({activeLeases.length} active leases)</option>
              {effectiveProperties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {scope === 'batch_rent' ? (
          <div className="space-y-3">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Billing month</label>
              <div className="grid grid-cols-2 gap-2">
                {[0, 1].map((offset) => {
                  const lbl = format(
                    new Date(new Date().getFullYear(), new Date().getMonth() + offset, 1),
                    'MMMM yyyy',
                  );
                  return (
                    <button
                      key={offset}
                      type="button"
                      onClick={() => setMonthOffset(offset)}
                      className={`min-h-[44px] rounded-xl border text-sm font-medium cursor-pointer transition-colors ${
                        monthOffset === offset
                          ? 'border-[#14532D] bg-[#F0FDF4] text-[#14532D]'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={skipDuplicates}
                onChange={(e) => setSkipDuplicates(e.target.checked)}
                className="h-4 w-4 rounded accent-[#14532D]"
              />
              <span>Skip units that already have a {targetMonthLabel} Rent bill</span>
            </label>

            {previewChangedNotice && (
              <div className="rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2.5 text-xs text-amber-900">
                {previewChangedNotice}
              </div>
            )}

            <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 text-sm text-slate-600 leading-relaxed">
              This creates <strong className="text-slate-900">{rentCandidates.length}</strong>{' '}
              rent {rentCandidates.length === 1 ? 'bill' : 'bills'} for{' '}
              <strong className="text-slate-900">{targetMonthLabel}</strong> using each tenant&apos;s monthly rent and due day.
              {skipDuplicates && duplicateRentLeaseIds.size > 0 && (
                <span className="block mt-1 text-xs text-slate-500">
                  Skipping {duplicateRentLeaseIds.size} unit(s) clearly already billed for {targetMonthLabel}.
                </span>
              )}
              {skipDuplicates && rentClassification.otherMonthCharges.length > 0 && (
                <span className="block mt-1 text-xs text-slate-500">
                  Ignoring {rentClassification.otherMonthCharges.length} rent bill(s) clearly for another month (e.g. late/arrears).
                </span>
              )}
            </div>

            {skipDuplicates && activeAmbiguousEntries.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50/80 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-amber-950">
                    Review {activeAmbiguousEntries.length} ambiguous rent bill(s) — decide whether to skip or bill
                  </p>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() =>
                        setAmbiguousDecisions((prev) => {
                          const next = { ...prev };
                          for (const entry of activeAmbiguousEntries) next[entry.lease.id] = 'skip';
                          return next;
                        })
                      }
                      className="font-medium text-amber-900 underline cursor-pointer"
                    >
                      Skip all
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAmbiguousDecisions((prev) => {
                          const next = { ...prev };
                          for (const entry of activeAmbiguousEntries) next[entry.lease.id] = 'bill';
                          return next;
                        })
                      }
                      className="font-medium text-[#14532D] underline cursor-pointer"
                    >
                      Bill all
                    </button>
                  </div>
                </div>
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {activeAmbiguousEntries.map(({ lease, charges: matched }) => {
                    const choice = ambiguousDecisions[lease.id];
                    return (
                      <div key={lease.id} className="rounded-lg bg-white border border-amber-200 p-2.5 text-xs space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 truncate">
                              {lease.unitLabel} · {lease.tenantName}
                            </p>
                            {matched.map((c) => (
                              <p key={c.id} className="text-[11px] text-slate-600 truncate">
                                Existing: &ldquo;{c.title}&rdquo; · {formatCurrency(c.amount, c.currency)} · due {c.dueDate}
                              </p>
                            ))}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setAmbiguousDecisions((prev) => ({ ...prev, [lease.id]: 'skip' }))
                              }
                              className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
                                choice === 'skip'
                                  ? 'border-amber-700 bg-amber-700 text-white'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              Skip
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setAmbiguousDecisions((prev) => ({ ...prev, [lease.id]: 'bill' }))
                              }
                              className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
                                choice === 'bill'
                                  ? 'border-[#14532D] bg-[#14532D] text-white'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              Bill
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : scope === 'batch_utility' ? (
          <div className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Utility type</label>
                <select
                  value={utilityCategory}
                  onChange={(e) => handleUtilityCategoryChange(e.target.value as 'electricity' | 'water' | 'other')}
                  className="w-full h-10 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                >
                  <option value="electricity">Electricity Bill</option>
                  <option value="water">Water Bill</option>
                  <option value="other">Other Shared Utility</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Due date</label>
                <input
                  type="date"
                  required
                  value={utilityDueDate}
                  onChange={(e) => setUtilityDueDate(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Bill title</label>
              <input
                type="text"
                required
                value={utilityTitle}
                onChange={(e) => setUtilityTitle(e.target.value)}
                maxLength={SCHEMA_LIMITS.titleMax}
                placeholder="e.g. December Electricity Bill"
                className="w-full h-10 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Apply to</label>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setTargetBasis('unit')}
                    className={`min-h-[34px] rounded-lg text-xs font-medium cursor-pointer ${
                      targetBasis === 'unit' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Per Unit
                  </button>
                  <button
                    type="button"
                    onClick={() => setTargetBasis('tenant')}
                    className={`min-h-[34px] rounded-lg text-xs font-medium cursor-pointer ${
                      targetBasis === 'tenant' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Per Tenant
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Calculation</label>
                <select
                  value={calcMode}
                  onChange={(e) => setCalcMode(e.target.value as 'split_total' | 'fixed_each' | 'meter')}
                  className="w-full h-10 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                >
                  <option value="split_total">Equal split of master bill</option>
                  <option value="fixed_each">Same fixed amount each</option>
                  <option value="meter">Per-unit meter / custom</option>
                </select>
              </div>
            </div>

            {calcMode === 'split_total' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Total master {utilityCategory} bill ({defaultCurrency})
                </label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={utilityTotal}
                  onChange={(e) => setUtilityTotal(e.target.value)}
                  placeholder="e.g. 12000"
                  className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                />
              </div>
            )}

            {calcMode === 'fixed_each' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Amount per {targetBasis} ({defaultCurrency})
                </label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={utilityFixed}
                  onChange={(e) => setUtilityFixed(e.target.value)}
                  placeholder="e.g. 1500"
                  className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                />
              </div>
            )}

            {calcMode === 'meter' && (
              <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs text-slate-600">
                  <Calculator className="w-4 h-4 text-[#14532D] shrink-0" />
                  <span>Rate per {unitLabel} (for auto-calc)</span>
                </div>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={utilityRate}
                  onChange={(e) => setUtilityRate(e.target.value)}
                  placeholder="e.g. 12.50"
                  className="sm:w-36 h-9 px-3 rounded-lg bg-white border border-slate-200 text-xs font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                />
              </div>
            )}

            {/* Target selection & per-unit preview */}
            <div className="rounded-xl border border-slate-200/80 bg-white overflow-hidden">
              <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200/70 flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={toggleAllTargets}
                  className="font-medium text-[#14532D] hover:underline cursor-pointer"
                >
                  {selectedIds.size === utilityTargets.length ? 'Deselect all' : 'Select all'}
                </button>
                <span className="text-slate-600 tabular-nums">
                  {selectedIds.size} of {utilityTargets.length} selected
                </span>
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                {utilityTargets.map((lease) => {
                  const checked = selectedIds.has(lease.id);
                  const planned = plannedUtilityRows.find((r) => r.lease.id === lease.id);
                  const draft = meterDrafts[lease.id] || { prev: '', curr: '', customAmount: '' };
                  return (
                    <div key={lease.id} className={`px-3.5 py-2.5 text-xs ${checked ? 'bg-[#F0FDF4]/40' : ''}`}>
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex items-center gap-2 min-w-0 cursor-pointer flex-1">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleTarget(lease.id)}
                            className="h-4 w-4 rounded accent-[#14532D] shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 truncate">
                              {lease.unitLabel} · {lease.tenantName}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">{lease.propertyName}</p>
                          </div>
                        </label>
                        {checked && planned && (
                          <span className="font-mono font-semibold text-[#14532D] tabular-nums shrink-0">
                            {formatCurrency(planned.amount, lease.currency)}
                          </span>
                        )}
                      </div>
                      {checked && calcMode === 'meter' && (
                        <div className="mt-2 pl-6 grid grid-cols-3 gap-1.5">
                          <input
                            type="number"
                            step="0.01"
                            placeholder={`Prev ${unitLabel}`}
                            value={draft.prev}
                            onChange={(e) =>
                              setMeterDrafts((prev) => ({
                                ...prev,
                                [lease.id]: { ...draft, prev: e.target.value },
                              }))
                            }
                            className="h-8 px-2 rounded-lg border border-slate-200 bg-white text-[11px] font-mono tabular-nums"
                          />
                          <input
                            type="number"
                            step="0.01"
                            placeholder={`Curr ${unitLabel}`}
                            value={draft.curr}
                            onChange={(e) =>
                              setMeterDrafts((prev) => ({
                                ...prev,
                                [lease.id]: { ...draft, curr: e.target.value },
                              }))
                            }
                            className="h-8 px-2 rounded-lg border border-slate-200 bg-white text-[11px] font-mono tabular-nums"
                          />
                          <input
                            type="number"
                            min="0.01"
                            step="0.01"
                            placeholder="Or exact amt"
                            value={draft.customAmount}
                            onChange={(e) =>
                              setMeterDrafts((prev) => ({
                                ...prev,
                                [lease.id]: { ...draft, customAmount: e.target.value },
                              }))
                            }
                            className="h-8 px-2 rounded-lg border border-slate-200 bg-white text-[11px] font-mono tabular-nums"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              {plannedUtilityRows.length > 0 && (
                <div className="px-3.5 py-2.5 bg-slate-50 border-t border-slate-200/70 flex items-center justify-between text-xs">
                  <span className="text-slate-600">
                    Creating <strong className="text-slate-900">{plannedUtilityRows.length}</strong> bills
                  </span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    Total {formatCurrency(plannedUtilityTotal, defaultCurrency)}
                  </span>
                </div>
              )}
            </div>

            {previewChangedNotice && (
              <div className="rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2.5 text-xs text-amber-900">
                {previewChangedNotice}
              </div>
            )}

            {(utilityCategory === 'electricity' || utilityCategory === 'water') &&
              (utilityClassification.definiteLeaseIds.size > 0 || utilityClassification.otherMonthCharges.length > 0) && (
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2 text-xs text-slate-600 space-y-1">
                  {utilityClassification.definiteLeaseIds.size > 0 && (
                    <p>Skipping {utilityClassification.definiteLeaseIds.size} unit(s) clearly already billed for {utilityMonthKey}.</p>
                  )}
                  {utilityClassification.otherMonthCharges.length > 0 && (
                    <p>Ignoring {utilityClassification.otherMonthCharges.length} {utilityCategory} bill(s) clearly for another month.</p>
                  )}
                </div>
              )}

            {(utilityCategory === 'electricity' || utilityCategory === 'water') && activeAmbiguousEntries.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50/80 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-amber-950">
                    Review {activeAmbiguousEntries.length} ambiguous {utilityCategory} bill(s) — decide whether to skip or bill
                  </p>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() =>
                        setAmbiguousDecisions((prev) => {
                          const next = { ...prev };
                          for (const entry of activeAmbiguousEntries) next[entry.lease.id] = 'skip';
                          return next;
                        })
                      }
                      className="font-medium text-amber-900 underline cursor-pointer"
                    >
                      Skip all
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAmbiguousDecisions((prev) => {
                          const next = { ...prev };
                          for (const entry of activeAmbiguousEntries) next[entry.lease.id] = 'bill';
                          return next;
                        })
                      }
                      className="font-medium text-[#14532D] underline cursor-pointer"
                    >
                      Bill all
                    </button>
                  </div>
                </div>
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {activeAmbiguousEntries.map(({ lease, charges: matched }) => {
                    const choice = ambiguousDecisions[lease.id];
                    return (
                      <div key={lease.id} className="rounded-lg bg-white border border-amber-200 p-2.5 text-xs space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 truncate">
                              {lease.unitLabel} · {lease.tenantName}
                            </p>
                            {matched.map((c) => (
                              <p key={c.id} className="text-[11px] text-slate-600 truncate">
                                Existing: &ldquo;{c.title}&rdquo; · {formatCurrency(c.amount, c.currency)} · due {c.dueDate}
                              </p>
                            ))}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setAmbiguousDecisions((prev) => ({ ...prev, [lease.id]: 'skip' }))
                              }
                              className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
                                choice === 'skip'
                                  ? 'border-amber-700 bg-amber-700 text-white'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              Skip
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setAmbiguousDecisions((prev) => ({ ...prev, [lease.id]: 'bill' }))
                              }
                              className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
                                choice === 'bill'
                                  ? 'border-[#14532D] bg-[#14532D] text-white'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              Bill
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Tenant & unit</label>
              <select
                required
                value={leaseId}
                onChange={(e) => handleLeaseChange(e.target.value)}
                className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
              >
                {activeLeases.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.unitLabel} — {l.tenantName} ({l.propertyName})
                  </option>
                ))}
              </select>
              {(() => {
                const selected = activeLeases.find((l) => l.id === leaseId);
                const availCredit = selected?.creditBalance || 0;
                if (availCredit <= 0 || !selected) return null;
                return (
                  <p className="mt-1.5 text-xs text-[#166534]">
                    Available advance credit:{' '}
                    <strong className="font-mono">{formatCurrency(availCredit, selected.currency)}</strong>{' '}
                    — will be applied automatically when saved.
                  </p>
                );
              })()}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Category</label>
                <select
                  value={category}
                  onChange={(e) => handleCategoryChange(e.target.value as ChargeCategory)}
                  className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                >
                  {CHARGE_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Due date</label>
                <input
                  type="date"
                  required
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                />
              </div>
            </div>

            {(category === 'electricity' || category === 'water') && (
              <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                  <Calculator className="w-3.5 h-3.5 text-[#14532D]" />
                  <span>Meter calculator (optional)</span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    type="number"
                    step="0.01"
                    value={singlePrevMeter}
                    onChange={(e) => setSinglePrevMeter(e.target.value)}
                    placeholder={`Prev ${category === 'electricity' ? 'kWh' : 'cu.m.'}`}
                    className="h-9 px-2.5 rounded-lg bg-white border border-slate-200 text-xs font-mono tabular-nums"
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={singleCurrMeter}
                    onChange={(e) => setSingleCurrMeter(e.target.value)}
                    placeholder={`Curr ${category === 'electricity' ? 'kWh' : 'cu.m.'}`}
                    className="h-9 px-2.5 rounded-lg bg-white border border-slate-200 text-xs font-mono tabular-nums"
                  />
                  <input
                    type="number"
                    step="0.01"
                    value={singleRate}
                    onChange={(e) => setSingleRate(e.target.value)}
                    placeholder={`Rate/${category === 'electricity' ? 'kWh' : 'cu.m.'}`}
                    className="h-9 px-2.5 rounded-lg bg-white border border-slate-200 text-xs font-mono tabular-nums"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Charge title</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={SCHEMA_LIMITS.titleMax}
                  placeholder="e.g. Water Utility"
                  className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">Amount</label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-sm font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
                />
              </div>
            </div>
          </>
        )}

        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1.5">Notes / meter reading (optional)</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={SCHEMA_LIMITS.notesMax}
            placeholder="e.g. Previous reading 120 kWh, current 185 kWh"
            className="w-full p-3.5 rounded-xl bg-white border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
          <input
            type="checkbox"
            checked={notifyTenants}
            onChange={(e) => setNotifyTenants(e.target.checked)}
            className="h-4 w-4 rounded accent-[#14532D]"
          />
          <span>Notify linked tenant(s) with a push alert</span>
        </label>

        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={
              saving ||
              loadingServerData ||
              Boolean(serverLoadError) ||
              serverLeases === null ||
              (scope !== 'single' &&
                (loadingDuplicates || Boolean(duplicatesLoadError) || serverMonthCharges === null)) ||
              (scope === 'batch_rent' && skipDuplicates && undecidedAmbiguousCount > 0) ||
              (scope === 'batch_utility' &&
                (utilityCategory === 'electricity' || utilityCategory === 'water') &&
                undecidedAmbiguousCount > 0)
            }
            className="min-h-[44px] px-5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-60 cursor-pointer"
          >
            {saving
              ? 'Creating...'
              : scope === 'batch_rent'
                ? `${previewChangedNotice ? 'Confirm & Generate' : 'Generate'} ${rentCandidates.length} Rent Bills`
                : scope === 'batch_utility'
                  ? `${previewChangedNotice ? 'Confirm & Apply' : 'Apply'} to ${
                      plannedUtilityRows.filter((r) => {
                        if (utilityCategory !== 'electricity' && utilityCategory !== 'water') return true;
                        if (utilityClassification.definiteLeaseIds.has(r.lease.id)) return false;
                        if (
                          utilityClassification.ambiguousByLeaseId.has(r.lease.id) &&
                          ambiguousDecisions[r.lease.id] !== 'bill'
                        ) {
                          return false;
                        }
                        return true;
                      }).length
                    } ${targetBasis === 'unit' ? 'Units' : 'Tenants'}`
                  : 'Add Charge'}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
};
