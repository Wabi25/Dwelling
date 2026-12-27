import {
  collection,
  doc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  where,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  SCHEMA_LIMITS,
  type Charge,
  type CreditDeductionSource,
  type Lease,
  type UserProfile,
} from '../types';
import {
  clampStr,
  formatCurrency,
  generateSafeId,
  getChargeAmountPaid,
  getChargeCreditApplied,
  isOpenChargeStatus,
  roundMoney,
  todayISO,
} from './format';

export interface CreditApplicationResult {
  applied: number;
  nextCredit: number;
  nextAmountPaid: number;
  nextBalance: number;
  nextStatus: Charge['status'];
}

export function computeCreditApplication(
  availableCredit: number,
  chargeAmount: number,
  currentPaid: number,
  fallbackStatus: Charge['status'] = 'unpaid',
): CreditApplicationResult {
  const safeCredit = Math.max(0, roundMoney(Number.isFinite(availableCredit) ? availableCredit : 0));
  const safeAmount = Math.max(0, roundMoney(Number.isFinite(chargeAmount) ? chargeAmount : 0));
  const safePaid = Math.min(safeAmount, Math.max(0, roundMoney(Number.isFinite(currentPaid) ? currentPaid : 0)));
  const currentBalance = Math.max(0, roundMoney(safeAmount - safePaid));

  const applied = roundMoney(Math.min(safeCredit, currentBalance));
  const nextCredit = Math.max(0, roundMoney(safeCredit - applied));
  const nextAmountPaid = Math.min(safeAmount, roundMoney(safePaid + applied));
  const nextBalance = Math.max(0, roundMoney(safeAmount - nextAmountPaid));

  let nextStatus: Charge['status'] = fallbackStatus;
  if (nextBalance <= 0) {
    nextStatus = 'paid';
  } else if (nextAmountPaid > 0) {
    nextStatus = 'partially_paid';
  }

  return {
    applied,
    nextCredit,
    nextAmountPaid,
    nextBalance,
    nextStatus,
  };
}

export async function applyCreditToUnpaidCharge(params: {
  chargeId: string;
  leaseId: string;
  currentUser: UserProfile;
  source?: CreditDeductionSource;
}): Promise<{ applied: number; remainingCredit: number; updatedStatus: Charge['status'] }> {
  const { chargeId, leaseId, currentUser, source = 'manual_apply' } = params;

  return runTransaction(db, async (tx) => {
    const chgRef = doc(db, 'charges', chargeId);
    const leaseRef = doc(db, 'leases', leaseId);

    const [chgSnap, leaseSnap] = await Promise.all([tx.get(chgRef), tx.get(leaseRef)]);
    if (!chgSnap.exists() || !leaseSnap.exists()) {
      return { applied: 0, remainingCredit: 0, updatedStatus: 'unpaid' as Charge['status'] };
    }

    const liveCharge = chgSnap.data() as Charge;
    const liveLease = leaseSnap.data() as Lease;

    if (!isOpenChargeStatus(liveCharge.status)) {
      return {
        applied: 0,
        remainingCredit: Math.max(0, roundMoney(liveLease.creditBalance || 0)),
        updatedStatus: liveCharge.status,
      };
    }

    const liveCredit = Math.max(0, roundMoney(liveLease.creditBalance || 0));
    const currentPaid = getChargeAmountPaid(liveCharge);
    const currentCreditApplied = getChargeCreditApplied(liveCharge);
    const calc = computeCreditApplication(liveCredit, liveCharge.amount, currentPaid, liveCharge.status);

    if (calc.applied <= 0) {
      return { applied: 0, remainingCredit: liveCredit, updatedStatus: liveCharge.status };
    }

    const deductionId = generateSafeId('cred');
    tx.update(leaseRef, {
      creditBalance: calc.nextCredit,
      updatedAt: serverTimestamp(),
    });
    tx.update(chgRef, {
      amountPaid: calc.nextAmountPaid,
      balance: calc.nextBalance,
      creditApplied: roundMoney(currentCreditApplied + calc.applied),
      status: calc.nextStatus,
      updatedAt: serverTimestamp(),
    });
    tx.set(doc(db, 'creditDeductions', deductionId), {
      id: deductionId,
      propertyId: liveCharge.propertyId,
      leaseId: liveCharge.leaseId,
      chargeId: liveCharge.id,
      chargeTitle: liveCharge.title,
      unitLabel: liveCharge.unitLabel,
      tenantUid: liveCharge.tenantUid || '',
      tenantName: liveCharge.tenantName,
      tenantEmail: liveCharge.tenantEmail,
      amount: calc.applied,
      currency: liveCharge.currency,
      source,
      appliedDate: todayISO(),
      appliedByUid: currentUser.uid,
      appliedByName: currentUser.fullName,
      createdAt: serverTimestamp(),
    });

    if (liveCharge.tenantUid) {
      const notifId = generateSafeId('ntf');
      const statusDetail =
        calc.nextBalance <= 0
          ? 'This bill is now paid in full.'
          : `Remaining balance: ${formatCurrency(calc.nextBalance, liveCharge.currency)}.`;
      tx.set(doc(db, 'notifications', notifId), {
        id: notifId,
        recipientUid: liveCharge.tenantUid,
        senderUid: currentUser.uid,
        senderName: currentUser.fullName,
        type: 'payment_accepted',
        title: clampStr(`Advance credit applied: ${liveCharge.title}`, SCHEMA_LIMITS.notifTitleMax),
        body: clampStr(
          `${formatCurrency(calc.applied, liveCharge.currency)} of your advance credit was applied to ${liveCharge.title} (${liveCharge.unitLabel}). ${statusDetail}`,
          SCHEMA_LIMITS.notifBodyMax,
        ),
        relatedId: liveCharge.id,
        read: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return {
      applied: calc.applied,
      remainingCredit: calc.nextCredit,
      updatedStatus: calc.nextStatus,
    };
  });
}

export async function applyAvailableCreditToLeaseBills(params: {
  propertyId: string;
  leaseId: string;
  currentUser: UserProfile;
  source?: CreditDeductionSource;
}): Promise<{ totalApplied: number; billsUpdated: number; remainingCredit: number }> {
  const { propertyId, leaseId, currentUser, source = 'manual_apply' } = params;

  // Query scoped by propertyId + leaseId (manager security rules safe; no composite index needed)
  const snap = await getDocs(
    query(
      collection(db, 'charges'),
      where('propertyId', '==', propertyId),
      where('leaseId', '==', leaseId),
    ),
  );

  const candidateIds = snap.docs
    .map((d) => d.data() as Charge)
    .filter((c) => isOpenChargeStatus(c.status))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id))
    .map((c) => c.id)
    .slice(0, 60);

  if (candidateIds.length === 0) {
    return { totalApplied: 0, billsUpdated: 0, remainingCredit: 0 };
  }

  return runTransaction(db, async (tx) => {
    const leaseRef = doc(db, 'leases', leaseId);
    const chargeRefs = candidateIds.map((id) => doc(db, 'charges', id));

    // All reads MUST happen before any writes
    const [leaseSnap, ...chargeSnaps] = await Promise.all([
      tx.get(leaseRef),
      ...chargeRefs.map((ref) => tx.get(ref)),
    ]);

    if (!leaseSnap.exists()) {
      return { totalApplied: 0, billsUpdated: 0, remainingCredit: 0 };
    }

    const liveLease = leaseSnap.data() as Lease;
    let remainingCredit = Math.max(0, roundMoney(liveLease.creditBalance || 0));
    if (remainingCredit <= 0) {
      return { totalApplied: 0, billsUpdated: 0, remainingCredit: 0 };
    }

    let totalApplied = 0;
    let billsUpdated = 0;
    const summaryParts: string[] = [];

    for (let i = 0; i < chargeSnaps.length && remainingCredit > 0; i += 1) {
      const chgSnap = chargeSnaps[i];
      if (!chgSnap.exists()) continue;
      const liveCharge = chgSnap.data() as Charge;
      if (!isOpenChargeStatus(liveCharge.status)) continue;

      const currentPaid = getChargeAmountPaid(liveCharge);
      const currentCreditApplied = getChargeCreditApplied(liveCharge);
      const calc = computeCreditApplication(remainingCredit, liveCharge.amount, currentPaid, liveCharge.status);
      if (calc.applied <= 0) continue;

      remainingCredit = calc.nextCredit;
      totalApplied = roundMoney(totalApplied + calc.applied);
      billsUpdated += 1;

      const deductionId = generateSafeId('cred');
      tx.update(chargeRefs[i], {
        amountPaid: calc.nextAmountPaid,
        balance: calc.nextBalance,
        creditApplied: roundMoney(currentCreditApplied + calc.applied),
        status: calc.nextStatus,
        updatedAt: serverTimestamp(),
      });
      tx.set(doc(db, 'creditDeductions', deductionId), {
        id: deductionId,
        propertyId: liveCharge.propertyId,
        leaseId: liveCharge.leaseId,
        chargeId: liveCharge.id,
        chargeTitle: liveCharge.title,
        unitLabel: liveCharge.unitLabel,
        tenantUid: liveCharge.tenantUid || '',
        tenantName: liveCharge.tenantName,
        tenantEmail: liveCharge.tenantEmail,
        amount: calc.applied,
        currency: liveCharge.currency,
        source,
        appliedDate: todayISO(),
        appliedByUid: currentUser.uid,
        appliedByName: currentUser.fullName,
        createdAt: serverTimestamp(),
      });

      summaryParts.push(`${liveCharge.title}: -${formatCurrency(calc.applied, liveCharge.currency)}`);
    }

    if (totalApplied <= 0) {
      return { totalApplied: 0, billsUpdated: 0, remainingCredit };
    }

    tx.update(leaseRef, {
      creditBalance: remainingCredit,
      updatedAt: serverTimestamp(),
    });

    if (liveLease.tenantUid) {
      const notifId = generateSafeId('ntf');
      tx.set(doc(db, 'notifications', notifId), {
        id: notifId,
        recipientUid: liveLease.tenantUid,
        senderUid: currentUser.uid,
        senderName: currentUser.fullName,
        type: 'payment_accepted',
        title: clampStr(
          `Advance credit applied (${billsUpdated} ${billsUpdated === 1 ? 'bill' : 'bills'})`,
          SCHEMA_LIMITS.notifTitleMax,
        ),
        body: clampStr(
          `${formatCurrency(totalApplied, liveLease.currency)} applied from your advance credit for ${liveLease.unitLabel} — ${summaryParts.join(', ')}. Remaining credit: ${formatCurrency(remainingCredit, liveLease.currency)}.`,
          SCHEMA_LIMITS.notifBodyMax,
        ),
        relatedId: liveLease.id,
        read: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return { totalApplied, billsUpdated, remainingCredit };
  });
}
