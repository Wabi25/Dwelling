/// <reference types="node" />
/**
 * Firestore & Storage Security Rules Emulator Test Suite (Phase 2)
 *
 * Run with:
 *   npm run test:rules
 * (requires Java 11+ installed for the Firebase Emulator Suite)
 */

import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Timestamp,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  deleteObject,
  getBytes,
  ref as storageRef,
  uploadBytes,
} from 'firebase/storage';

const PROJECT_ID = 'demo-dwelling-test';
const TINY_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const TINY_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

let testEnv: RulesTestEnvironment;

function makeUser(overrides: Record<string, unknown> = {}) {
  const now = Timestamp.now();
  return {
    uid: 'user_default',
    fullName: 'Test User',
    email: 'test@example.com',
    phone: '09170000000',
    role: 'tenant',
    status: 'active',
    inviteCode: '',
    assignedPropertyIds: [],
    tenantPropertyIds: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeProperty(overrides: Record<string, unknown> = {}) {
  const now = Timestamp.now();
  return {
    id: 'prop_a',
    name: 'Maplewood A',
    address: '100 Main St',
    description: 'Building A',
    totalUnits: 10,
    currency: 'PHP',
    paymentInstructions: 'GCash 0917-000-0000',
    imagePath: '/src/assets/images/apartment_interior_1797812833961.webp',
    ownerId: 'owner_uid',
    managerIds: ['mgr_a'],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeLease(overrides: Record<string, unknown> = {}) {
  const now = Timestamp.now();
  return {
    id: 'lease_a',
    propertyId: 'prop_a',
    propertyName: 'Maplewood A',
    unitLabel: 'Unit 101',
    tenantUid: 'tenant_a',
    tenantEmail: 'tenanta@example.com',
    tenantName: 'Tenant A',
    tenantPhone: '09171111111',
    monthlyRent: 10000,
    dueDayOfMonth: 5,
    leaseStartDate: '2026-01-01',
    leaseEndDate: '',
    depositAmount: 10000,
    status: 'active',
    currency: 'PHP',
    createdByUid: 'owner_uid',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeCharge(overrides: Record<string, unknown> = {}) {
  const now = Timestamp.now();
  return {
    id: 'chg_a',
    propertyId: 'prop_a',
    propertyName: 'Maplewood A',
    leaseId: 'lease_a',
    unitLabel: 'Unit 101',
    tenantUid: 'tenant_a',
    tenantName: 'Tenant A',
    tenantEmail: 'tenanta@example.com',
    title: 'December 2026 Rent',
    category: 'rent',
    amount: 10000,
    currency: 'PHP',
    dueDate: '2026-12-05',
    notes: '',
    status: 'unpaid',
    latestPaymentId: '',
    createdByUid: 'owner_uid',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function receiptNumberFor(paymentId: string, year = 2026) {
  const suffix = paymentId.startsWith('pay_') ? paymentId.slice(4) : paymentId;
  return `RCP-${year}-${suffix.toUpperCase()}`;
}

function makeReceiptDoc(overrides: Record<string, unknown> = {}) {
  const paymentId = String(overrides.paymentId ?? overrides.id ?? 'pay_a');
  const year = Number(overrides.year ?? 2026);
  return {
    id: paymentId,
    receiptNumber: receiptNumberFor(paymentId, year),
    paymentId,
    year,
    chargeId: 'chg_a',
    leaseId: 'lease_a',
    propertyId: 'prop_a',
    propertyName: 'Maplewood A',
    unitLabel: 'Unit 101',
    tenantUid: 'tenant_a',
    tenantName: 'Tenant A',
    billTitle: 'December 2026 Rent',
    amount: 10000,
    appliedAmount: 10000,
    creditAdded: 0,
    remainingBalance: 0,
    currency: 'PHP',
    method: 'bank_transfer',
    referenceNumber: 'REF-1001',
    paidDate: '2026-12-04',
    issuedDate: '2026-12-27',
    reviewedByUid: 'mgr_a',
    reviewedByName: 'Manager A',
    isManual: false,
    notes: '',
    createdAt: serverTimestamp(),
    ...overrides,
  };
}

function makePayment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pay_a',
    chargeId: 'chg_a',
    chargeTitle: 'December 2026 Rent',
    leaseId: 'lease_a',
    propertyId: 'prop_a',
    propertyName: 'Maplewood A',
    unitLabel: 'Unit 101',
    tenantUid: 'tenant_a',
    tenantName: 'Tenant A',
    amount: 10000,
    currency: 'PHP',
    method: 'bank_transfer',
    referenceNumber: 'REF-1001',
    paidDate: '2026-12-04',
    tenantNote: '',
    proofUrl: '',
    proofFileName: 'receipt.jpg',
    proofMimeType: 'image/jpeg',
    hasInlineProof: false,
    status: 'pending',
    reviewedByUid: '',
    reviewedByName: '',
    rejectionReason: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

async function seedBaseData() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = Timestamp.now();

    await setDoc(doc(db, 'users', 'owner_uid'), makeUser({
      uid: 'owner_uid',
      fullName: 'Owner',
      email: 'ronmangalindan25@gmail.com',
      role: 'owner',
      assignedPropertyIds: ['prop_a', 'prop_b'],
    }));
    await setDoc(doc(db, 'users', 'admin_uid'), makeUser({
      uid: 'admin_uid',
      fullName: 'Admin',
      email: 'admin@example.com',
      role: 'admin',
      assignedPropertyIds: ['prop_a', 'prop_b'],
    }));
    await setDoc(doc(db, 'users', 'mgr_a'), makeUser({
      uid: 'mgr_a',
      fullName: 'Manager A',
      email: 'mgra@example.com',
      role: 'manager',
      assignedPropertyIds: ['prop_a'],
    }));
    await setDoc(doc(db, 'users', 'mgr_b'), makeUser({
      uid: 'mgr_b',
      fullName: 'Manager B',
      email: 'mgrb@example.com',
      role: 'manager',
      assignedPropertyIds: ['prop_b'],
    }));
    await setDoc(doc(db, 'users', 'tenant_a'), makeUser({
      uid: 'tenant_a',
      fullName: 'Tenant A',
      email: 'tenanta@example.com',
      role: 'tenant',
      tenantPropertyIds: ['prop_a'],
    }));
    await setDoc(doc(db, 'users', 'tenant_b'), makeUser({
      uid: 'tenant_b',
      fullName: 'Tenant B',
      email: 'tenantb@example.com',
      role: 'tenant',
      tenantPropertyIds: ['prop_b'],
    }));

    await setDoc(doc(db, 'properties', 'prop_a'), makeProperty({
      id: 'prop_a',
      name: 'Maplewood A',
      ownerId: 'owner_uid',
      managerIds: ['mgr_a'],
    }));
    await setDoc(doc(db, 'properties', 'prop_b'), makeProperty({
      id: 'prop_b',
      name: 'Cedar B',
      ownerId: 'owner_uid',
      managerIds: ['mgr_b'],
    }));
    await setDoc(doc(db, 'properties', 'prop_c'), makeProperty({
      id: 'prop_c',
      name: 'Pine C',
      ownerId: 'owner_uid',
      managerIds: ['mgr_b'],
    }));

    await setDoc(doc(db, 'properties', 'prop_a', 'tenantAccess', 'tenant_a'), {
      propertyId: 'prop_a',
      tenantUid: 'tenant_a',
      leaseId: 'lease_a',
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, 'properties', 'prop_b', 'tenantAccess', 'tenant_b'), {
      propertyId: 'prop_b',
      tenantUid: 'tenant_b',
      leaseId: 'lease_b',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'leases', 'lease_a'), makeLease({
      id: 'lease_a',
      propertyId: 'prop_a',
      tenantUid: 'tenant_a',
      tenantEmail: 'tenanta@example.com',
    }));
    await setDoc(doc(db, 'leases', 'lease_ended_a'), makeLease({
      id: 'lease_ended_a',
      propertyId: 'prop_a',
      tenantUid: 'tenant_a',
      tenantEmail: 'tenanta@example.com',
      status: 'ended',
    }));
    await setDoc(doc(db, 'leases', 'lease_b'), makeLease({
      id: 'lease_b',
      propertyId: 'prop_b',
      propertyName: 'Cedar B',
      tenantUid: 'tenant_b',
      tenantEmail: 'tenantb@example.com',
      tenantName: 'Tenant B',
    }));
    await setDoc(doc(db, 'leases', 'lease_ended_c'), makeLease({
      id: 'lease_ended_c',
      propertyId: 'prop_c',
      propertyName: 'Pine C',
      tenantUid: 'tenant_a',
      tenantEmail: 'tenanta@example.com',
      status: 'ended',
    }));
    await setDoc(doc(db, 'leases', 'lease_active_c_unlinked'), makeLease({
      id: 'lease_active_c_unlinked',
      propertyId: 'prop_c',
      propertyName: 'Pine C',
      tenantUid: '',
      tenantEmail: 'tenanta@example.com',
      status: 'pending_link',
    }));

    await setDoc(doc(db, 'charges', 'chg_a'), makeCharge({
      id: 'chg_a',
      propertyId: 'prop_a',
      leaseId: 'lease_a',
      tenantUid: 'tenant_a',
      tenantEmail: 'tenanta@example.com',
    }));
    await setDoc(doc(db, 'charges', 'chg_a_paid'), makeCharge({
      id: 'chg_a_paid',
      propertyId: 'prop_a',
      leaseId: 'lease_a',
      tenantUid: 'tenant_a',
      tenantEmail: 'tenanta@example.com',
      status: 'paid',
    }));
    await setDoc(doc(db, 'charges', 'chg_b'), makeCharge({
      id: 'chg_b',
      propertyId: 'prop_b',
      propertyName: 'Cedar B',
      leaseId: 'lease_b',
      tenantUid: 'tenant_b',
      tenantEmail: 'tenantb@example.com',
      tenantName: 'Tenant B',
    }));

    await setDoc(doc(db, 'payments', 'pay_existing_a'), {
      ...makePayment({ id: 'pay_existing_a', hasInlineProof: true }),
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, 'payments', 'pay_accepted_a'), {
      ...makePayment({
        id: 'pay_accepted_a',
        chargeId: 'chg_a_paid',
        status: 'accepted',
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
      }),
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, 'payments', 'pay_existing_b'), {
      ...makePayment({
        id: 'pay_existing_b',
        chargeId: 'chg_b',
        leaseId: 'lease_b',
        propertyId: 'prop_b',
        propertyName: 'Cedar B',
        tenantUid: 'tenant_b',
        tenantName: 'Tenant B',
        hasInlineProof: true,
      }),
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, 'proofAssets', 'pay_existing_a'), {
      paymentId: 'pay_existing_a',
      tenantUid: 'tenant_a',
      propertyId: 'prop_a',
      mimeType: 'image/jpeg',
      dataUrl: TINY_DATA_URL,
      createdAt: now,
    });
    await setDoc(doc(db, 'proofAssets', 'pay_existing_b'), {
      paymentId: 'pay_existing_b',
      tenantUid: 'tenant_b',
      propertyId: 'prop_b',
      mimeType: 'image/jpeg',
      dataUrl: TINY_DATA_URL,
      createdAt: now,
    });

    await setDoc(doc(db, 'staffInvites', 'INV-ADMIN1'), {
      inviteCode: 'INV-ADMIN1',
      email: 'newadmin@example.com',
      fullName: 'New Admin',
      role: 'admin',
      propertyIds: ['prop_a'],
      used: false,
      usedByUid: '',
      createdByUid: 'owner_uid',
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, 'staffInvites', 'INV-MGR123'), {
      inviteCode: 'INV-MGR123',
      email: 'newmgr@example.com',
      fullName: 'New Manager',
      role: 'manager',
      propertyIds: ['prop_a'],
      used: false,
      usedByUid: '',
      createdByUid: 'admin_uid',
      createdAt: now,
      updatedAt: now,
    });

    await setDoc(doc(db, 'utilitySchedules', 'sched_a'), {
      id: 'sched_a',
      propertyId: 'prop_a',
      propertyName: 'Maplewood A',
      category: 'electricity',
      splitBasis: 'unit',
      defaultTotalAmount: 3000,
      dueDayOfMonth: 15,
      enabled: true,
      autoApplyOnOpen: false,
      lastAppliedMonth: '',
      notes: '',
      updatedByUid: 'owner_uid',
      createdAt: now,
      updatedAt: now,
    });
    await setDoc(doc(db, 'utilitySchedules', 'sched_b'), {
      id: 'sched_b',
      propertyId: 'prop_b',
      propertyName: 'Cedar B',
      category: 'electricity',
      splitBasis: 'unit',
      defaultTotalAmount: 4000,
      dueDayOfMonth: 15,
      enabled: true,
      autoApplyOnOpen: false,
      lastAppliedMonth: '',
      notes: '',
      updatedByUid: 'owner_uid',
      createdAt: now,
      updatedAt: now,
    });
  });
}

describe('Dwelling Phase 2 Security Rules', () => {
  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: fs.readFileSync('firestore.rules', 'utf8'),
      },
      storage: {
        rules: fs.readFileSync('storage.rules', 'utf8'),
      },
    });
  });

  after(async () => {
    await testEnv.cleanup();
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.clearStorage();
    await seedBaseData();
  });

  describe('1. Manager property-scoped access', () => {
    it('allows assigned manager to read/update assigned property and scoped records', async () => {
      const db = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      await assertSucceeds(getDoc(doc(db, 'properties', 'prop_a')));
      await assertSucceeds(getDocs(query(collection(db, 'properties'), where('managerIds', 'array-contains', 'mgr_a'))));
      await assertSucceeds(updateDoc(doc(db, 'properties', 'prop_a'), { name: 'Maplewood A1', updatedAt: serverTimestamp() }));

      await assertSucceeds(getDocs(query(collection(db, 'leases'), where('propertyId', 'in', ['prop_a']))));
      await assertSucceeds(getDocs(query(collection(db, 'charges'), where('propertyId', 'in', ['prop_a']))));
      await assertSucceeds(getDocs(query(collection(db, 'payments'), where('propertyId', 'in', ['prop_a']))));
      await assertSucceeds(getDocs(query(collection(db, 'utilitySchedules'), where('propertyId', 'in', ['prop_a']))));
      await assertSucceeds(getDoc(doc(db, 'proofAssets', 'pay_existing_a')));
      await assertSucceeds(getDoc(doc(db, 'users', 'tenant_a')));
      await assertSucceeds(getDoc(doc(db, 'users', 'owner_uid')));
    });

    it('denies manager access to unassigned properties, unscoped lists, and unrelated users', async () => {
      const db = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      await assertFails(getDoc(doc(db, 'properties', 'prop_b')));
      await assertFails(getDocs(collection(db, 'properties')));
      await assertFails(updateDoc(doc(db, 'properties', 'prop_b'), { name: 'Hacked', updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(doc(db, 'properties', 'prop_a'), { managerIds: ['mgr_a', 'mgr_b'], updatedAt: serverTimestamp() }));

      await assertFails(getDocs(collection(db, 'leases')));
      await assertFails(getDocs(collection(db, 'charges')));
      await assertFails(getDocs(collection(db, 'payments')));
      await assertFails(getDocs(collection(db, 'utilitySchedules')));
      await assertFails(getDocs(collection(db, 'users')));

      await assertFails(getDoc(doc(db, 'leases', 'lease_b')));
      await assertFails(getDoc(doc(db, 'charges', 'chg_b')));
      await assertFails(getDoc(doc(db, 'payments', 'pay_existing_b')));
      await assertFails(getDoc(doc(db, 'proofAssets', 'pay_existing_b')));
      await assertFails(getDoc(doc(db, 'utilitySchedules', 'sched_b')));
      await assertFails(getDoc(doc(db, 'users', 'tenant_b')));
      await assertFails(getDoc(doc(db, 'users', 'mgr_b')));

      // Cannot create a property directly
      await assertFails(setDoc(doc(db, 'properties', 'prop_new'), {
        ...makeProperty({ id: 'prop_new', ownerId: 'mgr_a', managerIds: ['mgr_a'] }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));
    });
  });

  describe('2. Owner-only admin/owner roles and staff invites', () => {
    it('allows owner to grant admin role and create admin invites', async () => {
      const db = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();

      await assertSucceeds(updateDoc(doc(db, 'users', 'mgr_a'), { role: 'admin', updatedAt: serverTimestamp() }));
      await assertSucceeds(setDoc(doc(db, 'staffInvites', 'INV-OWN123'), {
        inviteCode: 'INV-OWN123',
        email: 'coowner@example.com',
        fullName: 'Co Owner',
        role: 'owner',
        propertyIds: ['prop_a'],
        used: false,
        usedByUid: '',
        createdByUid: 'owner_uid',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));
      await assertSucceeds(getDocs(collection(db, 'staffInvites')));
    });

    it('denies admins from granting/modifying owner or admin roles or invites', async () => {
      const db = testEnv.authenticatedContext('admin_uid', { email: 'admin@example.com', email_verified: true }).firestore();

      // Allowed: manage manager role & manager invites
      await assertSucceeds(updateDoc(doc(db, 'users', 'tenant_a'), { role: 'manager', updatedAt: serverTimestamp() }));
      await assertSucceeds(getDocs(query(collection(db, 'staffInvites'), where('role', '==', 'manager'))));

      // Denied: escalate to admin or owner
      await assertFails(updateDoc(doc(db, 'users', 'mgr_a'), { role: 'admin', updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(doc(db, 'users', 'mgr_a'), { role: 'owner', updatedAt: serverTimestamp() }));
      await assertFails(updateDoc(doc(db, 'users', 'owner_uid'), { role: 'tenant', updatedAt: serverTimestamp() }));
      await assertFails(deleteDoc(doc(db, 'users', 'owner_uid')));

      // Denied: create, read, or list admin/owner invites
      await assertFails(getDocs(collection(db, 'staffInvites')));
      await assertFails(getDoc(doc(db, 'staffInvites', 'INV-ADMIN1')));
      await assertFails(setDoc(doc(db, 'staffInvites', 'INV-BADADM'), {
        inviteCode: 'INV-BADADM',
        email: 'x@example.com',
        fullName: 'Bad Admin',
        role: 'admin',
        propertyIds: ['prop_a'],
        used: false,
        usedByUid: '',
        createdByUid: 'admin_uid',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));
    });

    it('locks role and propertyIds when claiming a valid staff invite', async () => {
      const db = testEnv.authenticatedContext('new_mgr_uid', { email: 'newmgr@example.com', email_verified: true }).firestore();

      // Tampering with assignedPropertyIds must fail
      const badBatch = writeBatch(db);
      badBatch.update(doc(db, 'staffInvites', 'INV-MGR123'), {
        used: true,
        usedByUid: 'new_mgr_uid',
        updatedAt: serverTimestamp(),
      });
      badBatch.set(doc(db, 'users', 'new_mgr_uid'), {
        ...makeUser({
          uid: 'new_mgr_uid',
          email: 'newmgr@example.com',
          role: 'manager',
          inviteCode: 'INV-MGR123',
          assignedPropertyIds: ['prop_a', 'prop_b'],
        }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await assertFails(badBatch.commit());

      // Exact matching invite succeeds
      const goodBatch = writeBatch(db);
      goodBatch.update(doc(db, 'staffInvites', 'INV-MGR123'), {
        used: true,
        usedByUid: 'new_mgr_uid',
        updatedAt: serverTimestamp(),
      });
      goodBatch.set(doc(db, 'users', 'new_mgr_uid'), {
        ...makeUser({
          uid: 'new_mgr_uid',
          email: 'newmgr@example.com',
          role: 'manager',
          inviteCode: 'INV-MGR123',
          assignedPropertyIds: ['prop_a'],
        }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(goodBatch.commit());
    });
  });

  describe('3. Tenant payment matches charge & <= amount due', () => {
    it('allows tenant to submit valid payment, proofAsset, and pending_verification charge atomically', async () => {
      const db = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();
      const batch = writeBatch(db);
      batch.set(doc(db, 'payments', 'pay_good_a'), makePayment({
        id: 'pay_good_a',
        amount: 5000,
        hasInlineProof: true,
      }));
      batch.set(doc(db, 'proofAssets', 'pay_good_a'), {
        paymentId: 'pay_good_a',
        tenantUid: 'tenant_a',
        propertyId: 'prop_a',
        mimeType: 'image/jpeg',
        dataUrl: TINY_DATA_URL,
        createdAt: serverTimestamp(),
      });
      batch.update(doc(db, 'charges', 'chg_a'), {
        status: 'pending_verification',
        latestPaymentId: 'pay_good_a',
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(batch.commit());
    });

    it('denies mismatched lease/property/tenant/currency, self-credited payments, and paid charge', async () => {
      const db = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();

      await assertFails(setDoc(doc(db, 'payments', 'pay_bad_lease'), makePayment({ id: 'pay_bad_lease', leaseId: 'lease_b' })));
      await assertFails(setDoc(doc(db, 'payments', 'pay_bad_prop'), makePayment({ id: 'pay_bad_prop', propertyId: 'prop_b' })));
      await assertFails(setDoc(doc(db, 'payments', 'pay_bad_curr'), makePayment({ id: 'pay_bad_curr', currency: 'USD' })));
      await assertFails(setDoc(doc(db, 'payments', 'pay_bad_user'), makePayment({ id: 'pay_bad_user', tenantUid: 'tenant_b' })));
      await assertFails(setDoc(doc(db, 'payments', 'pay_self_credit'), makePayment({ id: 'pay_self_credit', amount: 12000, appliedAmount: 10000, creditAmount: 2000 })));
      await assertFails(setDoc(doc(db, 'payments', 'pay_on_paid'), makePayment({ id: 'pay_on_paid', chargeId: 'chg_a_paid' })));
      await assertFails(setDoc(doc(db, 'payments', 'pay_self_ok'), makePayment({ id: 'pay_self_ok', status: 'accepted' })));
    });
  });

  describe('4. Tenant property reads strictly scoped to leases', () => {
    it('allows tenant to read leased property and denies unrelated property or forged tenantAccess', async () => {
      const db = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();

      await assertSucceeds(getDoc(doc(db, 'properties', 'prop_a')));
      await assertFails(getDoc(doc(db, 'properties', 'prop_b')));
      await assertFails(getDocs(collection(db, 'properties')));

      // Cannot forge tenantAccess for prop_b using lease_a or lease_b
      await assertFails(setDoc(doc(db, 'properties', 'prop_b', 'tenantAccess', 'tenant_a'), {
        propertyId: 'prop_b',
        tenantUid: 'tenant_a',
        leaseId: 'lease_a',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));
      await assertFails(setDoc(doc(db, 'properties', 'prop_b', 'tenantAccess', 'tenant_a'), {
        propertyId: 'prop_b',
        tenantUid: 'tenant_a',
        leaseId: 'lease_b',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));

      // Cannot create or update tenantAccess from an ended lease
      await assertFails(setDoc(doc(db, 'properties', 'prop_c', 'tenantAccess', 'tenant_a'), {
        propertyId: 'prop_c',
        tenantUid: 'tenant_a',
        leaseId: 'lease_ended_c',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));
      await assertFails(updateDoc(doc(db, 'properties', 'prop_a', 'tenantAccess', 'tenant_a'), {
        leaseId: 'lease_ended_a',
        updatedAt: serverTimestamp(),
      }));
      await assertFails(getDoc(doc(db, 'properties', 'prop_c')));

      // Linking an active/pending_link lease with tenantAccess still succeeds
      const linkBatch = writeBatch(db);
      linkBatch.update(doc(db, 'leases', 'lease_active_c_unlinked'), {
        tenantUid: 'tenant_a',
        status: 'active',
        updatedAt: serverTimestamp(),
      });
      linkBatch.set(doc(db, 'properties', 'prop_c', 'tenantAccess', 'tenant_a'), {
        propertyId: 'prop_c',
        tenantUid: 'tenant_a',
        leaseId: 'lease_active_c_unlinked',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(linkBatch.commit());
      await assertSucceeds(getDoc(doc(db, 'properties', 'prop_c')));
    });
  });

  describe('5. Proof upload belongs to tenant own payment', () => {
    it('denies proofAssets targeting another tenant payment, missing payment, or overwrite', async () => {
      const db = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();

      await assertFails(setDoc(doc(db, 'proofAssets', 'pay_existing_b'), {
        paymentId: 'pay_existing_b',
        tenantUid: 'tenant_a',
        propertyId: 'prop_b',
        mimeType: 'image/jpeg',
        dataUrl: TINY_DATA_URL,
        createdAt: serverTimestamp(),
      }));
      await assertFails(setDoc(doc(db, 'proofAssets', 'pay_missing'), {
        paymentId: 'pay_missing',
        tenantUid: 'tenant_a',
        propertyId: 'prop_a',
        mimeType: 'image/jpeg',
        dataUrl: TINY_DATA_URL,
        createdAt: serverTimestamp(),
      }));
      await assertFails(updateDoc(doc(db, 'proofAssets', 'pay_existing_a'), {
        dataUrl: TINY_DATA_URL,
      }));
    });
  });

  describe('6. Cloud Storage rules (deny all)', () => {
    it('denies all Storage reads, uploads, updates, and deletes for every role', async () => {
      const tenantA = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true });
      const owner = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true });
      const mgrA = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true });
      const admin = testEnv.authenticatedContext('admin_uid', { email: 'admin@example.com', email_verified: true });

      const path = 'proofs/tenant_a/prop_a/pay_st_1/receipt.jpg';
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await uploadBytes(storageRef(ctx.storage(), path), TINY_JPEG, { contentType: 'image/jpeg' });
      });

      await assertFails(uploadBytes(storageRef(tenantA.storage(), 'proofs/tenant_a/prop_a/pay_new/receipt.jpg'), TINY_JPEG, { contentType: 'image/jpeg' }));
      await assertFails(uploadBytes(storageRef(owner.storage(), 'proofs/tenant_a/prop_a/pay_owner/receipt.jpg'), TINY_JPEG, { contentType: 'image/jpeg' }));
      await assertFails(getBytes(storageRef(tenantA.storage(), path)));
      await assertFails(getBytes(storageRef(mgrA.storage(), path)));
      await assertFails(getBytes(storageRef(admin.storage(), path)));
      await assertFails(getBytes(storageRef(owner.storage(), path)));
      await assertFails(deleteObject(storageRef(owner.storage(), path)));
    });
  });

  describe('7. Baseline hardening checks', () => {
    it('blocks unverified email spoofing, self-role escalation, ghost fields, bad IDs, spoofed timestamps, and terminal tampering', async () => {
      // Unverified owner email cannot create property
      const spoofDb = testEnv.authenticatedContext('spoof_uid', { email: 'ronmangalindan25@gmail.com', email_verified: false }).firestore();
      await assertFails(setDoc(doc(spoofDb, 'properties', 'prop_spoof'), {
        ...makeProperty({ id: 'prop_spoof', ownerId: 'spoof_uid' }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));

      // Tenant cannot self-assign owner on signup
      const attDb = testEnv.authenticatedContext('attacker', { email: 'att@example.com', email_verified: true }).firestore();
      await assertFails(setDoc(doc(attDb, 'users', 'attacker'), {
        ...makeUser({ uid: 'attacker', email: 'att@example.com', role: 'owner' }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));

      // Shadow ghost field & spoofed timestamp
      const tenantDb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();
      await assertFails(setDoc(doc(tenantDb, 'payments', 'pay_ghost'), { ...makePayment({ id: 'pay_ghost' }), isVerified: true }));
      await assertFails(setDoc(doc(tenantDb, 'payments', 'pay_old_ts'), {
        ...makePayment({ id: 'pay_old_ts' }),
        createdAt: Timestamp.fromMillis(1000),
      }));

      // Invalid ID poisoning & terminal payment tampering by manager
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const longId = 'a'.repeat(200);
      await assertFails(setDoc(doc(mgrDb, 'charges', longId), {
        ...makeCharge({ id: longId }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));
      await assertFails(updateDoc(doc(mgrDb, 'payments', 'pay_accepted_a'), {
        status: 'pending',
        updatedAt: serverTimestamp(),
      }));

      // Manager cannot delete paid charge
      await assertFails(deleteDoc(doc(mgrDb, 'charges', 'chg_a_paid')));
      assert.ok(true);
    });
  });

  describe('8. Phase 3 billing correctness', () => {
    it('supports partial payments and marks paid only when balance reaches zero', async () => {
      const tenantDb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      // Tenant submits partial payment (4,000 of 10,000) with zero applied/credit
      const submitBatch = writeBatch(tenantDb);
      submitBatch.set(doc(tenantDb, 'payments', 'pay_part_1'), makePayment({
        id: 'pay_part_1',
        amount: 4000,
        appliedAmount: 0,
        creditAmount: 0,
      }));
      submitBatch.update(doc(tenantDb, 'charges', 'chg_a'), {
        status: 'pending_verification',
        latestPaymentId: 'pay_part_1',
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(submitBatch.commit());

      // Staff cannot mark charge as paid while balance > 0
      await assertFails(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 4000,
        balance: 6000,
        updatedAt: serverTimestamp(),
      }));

      // Staff cannot break amountPaid + balance == amount invariant
      await assertFails(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'partially_paid',
        amountPaid: 4000,
        balance: 5000,
        updatedAt: serverTimestamp(),
      }));

      // Staff accepts partial payment -> partially_paid
      const rcp1 = receiptNumberFor('pay_part_1');
      const accept1 = writeBatch(mgrDb);
      accept1.update(doc(mgrDb, 'payments', 'pay_part_1'), {
        status: 'accepted',
        appliedAmount: 4000,
        creditAmount: 0,
        receiptNumber: rcp1,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      accept1.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'partially_paid',
        amountPaid: 4000,
        balance: 6000,
        latestPaymentId: 'pay_part_1',
        updatedAt: serverTimestamp(),
      });
      accept1.set(doc(mgrDb, 'receipts', 'pay_part_1'), makeReceiptDoc({
        paymentId: 'pay_part_1',
        amount: 4000,
        appliedAmount: 4000,
        creditAdded: 0,
        remainingBalance: 6000,
      }));
      await assertSucceeds(accept1.commit());

      // Manager cannot delete a partially_paid charge
      await assertFails(deleteDoc(doc(mgrDb, 'charges', 'chg_a')));

      // Tenant submits remaining 6,000 and staff accepts -> paid with balance 0
      const submit2 = writeBatch(tenantDb);
      submit2.set(doc(tenantDb, 'payments', 'pay_part_2'), makePayment({
        id: 'pay_part_2',
        amount: 6000,
        appliedAmount: 0,
        creditAmount: 0,
      }));
      submit2.update(doc(tenantDb, 'charges', 'chg_a'), {
        status: 'pending_verification',
        latestPaymentId: 'pay_part_2',
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(submit2.commit());

      const rcp2 = receiptNumberFor('pay_part_2');
      const accept2 = writeBatch(mgrDb);
      accept2.update(doc(mgrDb, 'payments', 'pay_part_2'), {
        status: 'accepted',
        appliedAmount: 6000,
        creditAmount: 0,
        receiptNumber: rcp2,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      accept2.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_part_2',
        updatedAt: serverTimestamp(),
      });
      accept2.set(doc(mgrDb, 'receipts', 'pay_part_2'), makeReceiptDoc({
        paymentId: 'pay_part_2',
        amount: 6000,
        appliedAmount: 6000,
        creditAdded: 0,
        remainingBalance: 0,
      }));
      await assertSucceeds(accept2.commit());
    });

    it('records overpayment as advance credit only when staff accepts', async () => {
      const tenantDb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      // Tenant submits 12,000 against a 10,000 charge with applied/credit still 0
      await assertSucceeds(setDoc(doc(tenantDb, 'payments', 'pay_over_ok'), makePayment({
        id: 'pay_over_ok',
        amount: 12000,
        appliedAmount: 0,
        creditAmount: 0,
      })));

      // Staff cannot attach advance credit when rejecting
      await assertFails(updateDoc(doc(mgrDb, 'payments', 'pay_over_ok'), {
        status: 'rejected',
        appliedAmount: 0,
        creditAmount: 2000,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: 'Bad ref',
        updatedAt: serverTimestamp(),
      }));

      // Staff accepts overpayment -> charge paid (balance 0), lease creditBalance updated to 2,000
      const rcpOver = receiptNumberFor('pay_over_ok');
      const acceptOver = writeBatch(mgrDb);
      acceptOver.update(doc(mgrDb, 'payments', 'pay_over_ok'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 2000,
        receiptNumber: rcpOver,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      acceptOver.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_over_ok',
        updatedAt: serverTimestamp(),
      });
      acceptOver.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 2000,
        lastCreditPaymentId: 'pay_over_ok',
        updatedAt: serverTimestamp(),
      });
      acceptOver.set(doc(mgrDb, 'receipts', 'pay_over_ok'), makeReceiptDoc({
        paymentId: 'pay_over_ok',
        amount: 12000,
        appliedAmount: 10000,
        creditAdded: 2000,
        remainingBalance: 0,
      }));
      await assertSucceeds(acceptOver.commit());
    });

    it('prevents two staff members (including owner) from reviewing the same pending payment twice', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();

      // Manager accepts the pending payment first (in lockstep with charge update + receipt)
      const rcpFirst = receiptNumberFor('pay_existing_a');
      const acceptFirst = writeBatch(mgrDb);
      acceptFirst.update(doc(mgrDb, 'payments', 'pay_existing_a'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 0,
        receiptNumber: rcpFirst,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      acceptFirst.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_existing_a',
        updatedAt: serverTimestamp(),
      });
      acceptFirst.set(doc(mgrDb, 'receipts', 'pay_existing_a'), makeReceiptDoc({
        paymentId: 'pay_existing_a',
        amount: 10000,
        appliedAmount: 10000,
        creditAdded: 0,
        remainingBalance: 0,
      }));
      await assertSucceeds(acceptFirst.commit());

      // Second staff review (owner) MUST be rejected because status is no longer pending
      await assertFails(updateDoc(doc(ownerDb, 'payments', 'pay_existing_a'), {
        status: 'rejected',
        appliedAmount: 0,
        creditAmount: 0,
        reviewedByUid: 'owner_uid',
        reviewedByName: 'Owner',
        rejectionReason: 'Duplicate review attempt',
        updatedAt: serverTimestamp(),
      }));

      // Same manager attempting to re-accept MUST also fail
      await assertFails(updateDoc(doc(mgrDb, 'payments', 'pay_existing_a'), {
        status: 'accepted',
        reviewedByUid: 'mgr_a',
        updatedAt: serverTimestamp(),
      }));
    });

    it('prevents duplicate utility bills via fixed IDs created inside a transaction and preserves legacy docs', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();
      const utilId = 'util_lease_a_electricity_2026-12';
      const utilRef = doc(mgrDb, 'charges', utilId);

      // First transactional creation succeeds
      const firstCreated = await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const snap = await tx.get(utilRef);
        if (snap.exists()) return false;
        tx.set(utilRef, {
          ...makeCharge({
            id: utilId,
            category: 'electricity',
            title: 'December 2026 Electricity',
            amount: 1500,
            amountPaid: 0,
            balance: 1500,
            dueDate: '2026-12-15',
            createdByUid: 'mgr_a',
          }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return true;
      }));
      assert.equal(firstCreated, true);

      // Second transactional creation skips cleanly instead of duplicating
      const ownerUtilRef = doc(ownerDb, 'charges', utilId);
      const secondCreated = await assertSucceeds(runTransaction(ownerDb, async (tx) => {
        const snap = await tx.get(ownerUtilRef);
        if (snap.exists()) return false;
        tx.set(ownerUtilRef, {
          ...makeCharge({
            id: utilId,
            category: 'electricity',
            title: 'December 2026 Electricity',
            amount: 1500,
            amountPaid: 0,
            balance: 1500,
            dueDate: '2026-12-15',
            createdByUid: 'owner_uid',
          }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return true;
      }));
      assert.equal(secondCreated, false);

      // Blind overwrite with new createdAt fails update rule
      await assertFails(setDoc(utilRef, {
        ...makeCharge({
          id: utilId,
          category: 'electricity',
          amount: 1500,
          createdByUid: 'mgr_a',
        }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));

      // Tenants must not probe non-existent charge documents (resource == null is staff-only)
      const tenantADb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();
      await assertFails(getDoc(doc(tenantADb, 'charges', 'util_lease_a_nonexistent_2026-12')));

      // Legacy charge missing amountPaid/balance remains readable & updatable
      await assertSucceeds(getDoc(doc(mgrDb, 'charges', 'chg_a')));
      await assertSucceeds(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        notes: 'Updated legacy note',
        updatedAt: serverTimestamp(),
      }));

      // Owner cannot directly edit amountPaid/balance/status on a charge
      await assertFails(updateDoc(doc(ownerDb, 'charges', 'chg_a'), {
        status: 'partially_paid',
        amountPaid: 2000,
        balance: 8000,
        updatedAt: serverTimestamp(),
      }));

      // Owner can still delete a partially_paid charge (keeps property deletion working)
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'charges', 'chg_a'), {
          status: 'partially_paid',
          amountPaid: 2000,
          balance: 8000,
        });
      });
      await assertSucceeds(deleteDoc(doc(ownerDb, 'charges', 'chg_a')));
    });
  });

  describe('9. Advance credit application & ledger', () => {
    function makeCreditDeduction(overrides: Record<string, unknown> = {}) {
      return {
        id: 'cr_chg_cred_1',
        propertyId: 'prop_a',
        leaseId: 'lease_a',
        chargeId: 'chg_cred_1',
        chargeTitle: 'January 2027 Rent',
        unitLabel: 'Unit 101',
        tenantUid: 'tenant_a',
        tenantName: 'Tenant A',
        tenantEmail: 'tenanta@example.com',
        amount: 2000,
        currency: 'PHP',
        source: 'auto_new_bill',
        appliedDate: '2026-12-27',
        appliedByUid: 'mgr_a',
        appliedByName: 'Manager A',
        createdAt: serverTimestamp(),
        ...overrides,
      };
    }

    it('applies advance credit to new manual bills (partial and full coverage) in a transaction', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'leases', 'lease_a'), { creditBalance: 2000 });
      });

      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      // Partial coverage: 3,000 bill - 2,000 credit = 1,000 balance (partially_paid), lease credit -> 0
      await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const leaseRef = doc(mgrDb, 'leases', 'lease_a');
        const leaseSnap = await tx.get(leaseRef);
        const currentCredit = Number(leaseSnap.data()?.creditBalance ?? 0);
        assert.equal(currentCredit, 2000);
        tx.set(doc(mgrDb, 'charges', 'chg_cred_partial'), {
          ...makeCharge({
            id: 'chg_cred_partial',
            title: 'January 2027 Rent',
            amount: 3000,
            creditApplied: 2000,
            amountPaid: 2000,
            balance: 1000,
            status: 'partially_paid',
            latestCreditDeductionId: 'cr_chg_cred_partial',
            createdByUid: 'mgr_a',
          }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(doc(mgrDb, 'creditDeductions', 'cr_chg_cred_partial'), makeCreditDeduction({
          id: 'cr_chg_cred_partial',
          chargeId: 'chg_cred_partial',
          amount: 2000,
          source: 'auto_new_bill',
        }));
        tx.update(leaseRef, {
          creditBalance: 0,
          lastCreditDeductionId: 'cr_chg_cred_partial',
          updatedAt: serverTimestamp(),
        });
      }));

      // Reset credit to 2,000 and test full coverage: 1,200 bill - 1,200 credit = 0 balance (paid), lease credit -> 800
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'leases', 'lease_a'), { creditBalance: 2000 });
      });

      await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const leaseRef = doc(mgrDb, 'leases', 'lease_a');
        const leaseSnap = await tx.get(leaseRef);
        const currentCredit = Number(leaseSnap.data()?.creditBalance ?? 0);
        assert.equal(currentCredit, 2000);
        tx.set(doc(mgrDb, 'charges', 'chg_cred_full'), {
          ...makeCharge({
            id: 'chg_cred_full',
            title: 'Water Fee',
            category: 'water',
            amount: 1200,
            creditApplied: 1200,
            amountPaid: 1200,
            balance: 0,
            status: 'paid',
            latestCreditDeductionId: 'cr_chg_cred_full',
            createdByUid: 'mgr_a',
          }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(doc(mgrDb, 'creditDeductions', 'cr_chg_cred_full'), makeCreditDeduction({
          id: 'cr_chg_cred_full',
          chargeId: 'chg_cred_full',
          chargeTitle: 'Water Fee',
          amount: 1200,
          source: 'auto_new_bill',
        }));
        tx.update(leaseRef, {
          creditBalance: 800,
          lastCreditDeductionId: 'cr_chg_cred_full',
          updatedAt: serverTimestamp(),
        });
      }));

      const leaseAfter = await assertSucceeds(getDoc(doc(mgrDb, 'leases', 'lease_a')));
      assert.equal(leaseAfter.data()?.creditBalance, 800);
    });

    it('applies advance credit once on fixed-ID utility bills and never deducts twice on retry', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'leases', 'lease_a'), { creditBalance: 2000 });
      });

      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();
      const utilId = 'util_lease_a_water_2026-12';

      const createdFirst = await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const utilRef = doc(mgrDb, 'charges', utilId);
        const leaseRef = doc(mgrDb, 'leases', 'lease_a');
        const [utilSnap, leaseSnap] = await Promise.all([tx.get(utilRef), tx.get(leaseRef)]);
        if (utilSnap.exists()) return false;
        const credit = Number(leaseSnap.data()?.creditBalance ?? 0);
        const applied = Math.min(credit, 1500);
        tx.set(utilRef, {
          ...makeCharge({
            id: utilId,
            category: 'water',
            title: 'December 2026 Water',
            amount: 1500,
            creditApplied: applied,
            amountPaid: applied,
            balance: 1500 - applied,
            status: applied >= 1500 ? 'paid' : 'partially_paid',
            dueDate: '2026-12-15',
            latestCreditDeductionId: applied > 0 ? `cr_${utilId}` : '',
            createdByUid: 'mgr_a',
          }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (applied > 0) {
          tx.set(doc(mgrDb, 'creditDeductions', `cr_${utilId}`), makeCreditDeduction({
            id: `cr_${utilId}`,
            chargeId: utilId,
            chargeTitle: 'December 2026 Water',
            amount: applied,
            source: 'auto_utility_bill',
          }));
          tx.update(leaseRef, {
            creditBalance: credit - applied,
            lastCreditDeductionId: `cr_${utilId}`,
            updatedAt: serverTimestamp(),
          });
        }
        return true;
      }));
      assert.equal(createdFirst, true);

      // Retrying with a different staff DB instance skips duplicate without deducting credit again
      const createdSecond = await assertSucceeds(runTransaction(ownerDb, async (tx) => {
        const ownerUtilRef = doc(ownerDb, 'charges', utilId);
        const ownerLeaseRef = doc(ownerDb, 'leases', 'lease_a');
        const [utilSnap] = await Promise.all([tx.get(ownerUtilRef), tx.get(ownerLeaseRef)]);
        if (utilSnap.exists()) return false;
        return true;
      }));
      assert.equal(createdSecond, false);

      const leaseSnap = await assertSucceeds(getDoc(doc(mgrDb, 'leases', 'lease_a')));
      assert.equal(leaseSnap.data()?.creditBalance, 500);
    });

    it('creates unpaid split bills then applies credit one bill per transaction without dropping below zero', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'leases', 'lease_a'), { creditBalance: 2500 });
      });

      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const items = [
        { id: 'chg_split_1', title: 'Split Rent', amount: 1500 },
        { id: 'chg_split_2', title: 'Split Power', amount: 2000 },
        { id: 'chg_split_3', title: 'Split Water', amount: 500 },
      ];

      // Step 1: atomically replace original bill with unpaid replacement bills
      await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const origRef = doc(mgrDb, 'charges', 'chg_a');
        const origSnap = await tx.get(origRef);
        assert.equal(origSnap.exists(), true);
        tx.delete(origRef);
        for (const item of items) {
          tx.set(doc(mgrDb, 'charges', item.id), {
            ...makeCharge({
              id: item.id,
              title: item.title,
              amount: item.amount,
              creditApplied: 0,
              amountPaid: 0,
              balance: item.amount,
              status: 'unpaid',
              latestCreditDeductionId: '',
              createdByUid: 'mgr_a',
            }),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }));

      // Step 2: apply credit one transaction per bill
      for (const item of items) {
        await assertSucceeds(runTransaction(mgrDb, async (tx) => {
          const leaseRef = doc(mgrDb, 'leases', 'lease_a');
          const chgRef = doc(mgrDb, 'charges', item.id);
          const [leaseSnap, chgSnap] = await Promise.all([tx.get(leaseRef), tx.get(chgRef)]);
          const avail = Number(leaseSnap.data()?.creditBalance ?? 0);
          const bal = Number(chgSnap.data()?.balance ?? chgSnap.data()?.amount ?? 0);
          const applied = Math.min(avail, bal);
          if (applied <= 0) return;
          const dedId = `cred_${item.id}`;
          tx.update(chgRef, {
            amountPaid: applied,
            balance: item.amount - applied,
            creditApplied: applied,
            latestCreditDeductionId: dedId,
            status: item.amount - applied === 0 ? 'paid' : 'partially_paid',
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(mgrDb, 'creditDeductions', dedId), makeCreditDeduction({
            id: dedId,
            chargeId: item.id,
            chargeTitle: item.title,
            amount: applied,
            source: 'auto_split_bill',
          }));
          tx.update(leaseRef, {
            creditBalance: avail - applied,
            lastCreditDeductionId: dedId,
            updatedAt: serverTimestamp(),
          });
        }));
      }

      const [leaseSnap, split1, split2, split3] = await Promise.all([
        assertSucceeds(getDoc(doc(mgrDb, 'leases', 'lease_a'))),
        assertSucceeds(getDoc(doc(mgrDb, 'charges', 'chg_split_1'))),
        assertSucceeds(getDoc(doc(mgrDb, 'charges', 'chg_split_2'))),
        assertSucceeds(getDoc(doc(mgrDb, 'charges', 'chg_split_3'))),
      ]);
      assert.equal(leaseSnap.data()?.creditBalance, 0);
      assert.equal(split1.data()?.status, 'paid');
      assert.equal(split2.data()?.status, 'partially_paid');
      assert.equal(split2.data()?.creditApplied, 1000);
      assert.equal(split2.data()?.balance, 1000);
      assert.equal(split3.data()?.status, 'unpaid');
      assert.equal(split3.data()?.creditApplied, 0);
    });

    it('applies credit to an existing unpaid bill once and skips when creditBalance is zero', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'leases', 'lease_a'), { creditBalance: 1200 });
      });

      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      const applyOnce = async (deductionId: string) =>
        runTransaction(mgrDb, async (tx) => {
          const leaseRef = doc(mgrDb, 'leases', 'lease_a');
          const chargeRef = doc(mgrDb, 'charges', 'chg_a');
          const [leaseSnap, chargeSnap] = await Promise.all([tx.get(leaseRef), tx.get(chargeRef)]);
          const credit = Number(leaseSnap.data()?.creditBalance ?? 0);
          const data = chargeSnap.data()!;
          const amount = Number(data.amount ?? 0);
          const paid = Number(data.amountPaid ?? 0);
          const prevCreditApplied = Number(data.creditApplied ?? 0);
          const balance = Math.max(0, amount - paid);
          const applied = Math.min(credit, balance);
          if (applied <= 0) return 0;

          const nextPaid = paid + applied;
          const nextBalance = amount - nextPaid;
          tx.update(chargeRef, {
            amountPaid: nextPaid,
            balance: nextBalance,
            creditApplied: prevCreditApplied + applied,
            latestCreditDeductionId: deductionId,
            status: nextBalance === 0 ? 'paid' : 'partially_paid',
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(mgrDb, 'creditDeductions', deductionId), makeCreditDeduction({
            id: deductionId,
            chargeId: 'chg_a',
            chargeTitle: 'December 2026 Rent',
            amount: applied,
            source: 'manual_apply',
          }));
          tx.update(leaseRef, {
            creditBalance: credit - applied,
            lastCreditDeductionId: deductionId,
            updatedAt: serverTimestamp(),
          });
          return applied;
        });

      const firstApplied = await assertSucceeds(applyOnce('cred_manual_1'));
      const secondApplied = await assertSucceeds(applyOnce('cred_manual_2'));
      assert.equal(firstApplied, 1200);
      assert.equal(secondApplied, 0);

      const leaseSnap = await assertSucceeds(getDoc(doc(mgrDb, 'leases', 'lease_a')));
      assert.equal(leaseSnap.data()?.creditBalance, 0);
    });

    it('blocks forged credit bills, under-decremented credit, negative balance, ledger edits, and cross-scope access', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'leases', 'lease_a'), { creditBalance: 2000 });
        await updateDoc(doc(ctx.firestore(), 'leases', 'lease_b'), { creditBalance: 2000 });
        await setDoc(doc(ctx.firestore(), 'creditDeductions', 'cred_existing_a'), {
          id: 'cred_existing_a',
          propertyId: 'prop_a',
          leaseId: 'lease_a',
          chargeId: 'chg_a',
          chargeTitle: 'December 2026 Rent',
          unitLabel: 'Unit 101',
          tenantUid: 'tenant_a',
          tenantName: 'Tenant A',
          tenantEmail: 'tenanta@example.com',
          amount: 500,
          currency: 'PHP',
          source: 'manual_apply',
          appliedDate: '2026-12-27',
          appliedByUid: 'mgr_a',
          appliedByName: 'Manager A',
          createdAt: Timestamp.now(),
        });
        await setDoc(doc(ctx.firestore(), 'creditDeductions', 'cred_existing_b'), {
          id: 'cred_existing_b',
          propertyId: 'prop_b',
          leaseId: 'lease_b',
          chargeId: 'chg_b',
          chargeTitle: 'December 2026 Rent',
          unitLabel: 'Unit 101',
          tenantUid: 'tenant_b',
          tenantName: 'Tenant B',
          tenantEmail: 'tenantb@example.com',
          amount: 500,
          currency: 'PHP',
          source: 'manual_apply',
          appliedDate: '2026-12-27',
          appliedByUid: 'mgr_b',
          appliedByName: 'Manager B',
          createdAt: Timestamp.now(),
        });
      });

      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const tenantADb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();
      const tenantBDb = testEnv.authenticatedContext('tenant_b', { email: 'tenantb@example.com', email_verified: true }).firestore();

      // Denied: creating a paid charge with creditApplied and NO creditDeduction / lease decrement
      await assertFails(setDoc(doc(mgrDb, 'charges', 'chg_forged_paid'), {
        ...makeCharge({
          id: 'chg_forged_paid',
          amount: 1000,
          creditApplied: 1000,
          amountPaid: 1000,
          balance: 0,
          status: 'paid',
          createdByUid: 'mgr_a',
        }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));

      // Denied: under-decrementing lease.creditBalance relative to creditApplied (2000 -> 1500 when applying 1000)
      const underBatch = writeBatch(mgrDb);
      underBatch.set(doc(mgrDb, 'charges', 'chg_under_dec'), {
        ...makeCharge({
          id: 'chg_under_dec',
          amount: 1000,
          creditApplied: 1000,
          amountPaid: 1000,
          balance: 0,
          status: 'paid',
          latestCreditDeductionId: 'cr_chg_under_dec',
          createdByUid: 'mgr_a',
        }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      underBatch.set(doc(mgrDb, 'creditDeductions', 'cr_chg_under_dec'), makeCreditDeduction({
        id: 'cr_chg_under_dec',
        chargeId: 'chg_under_dec',
        amount: 1000,
      }));
      underBatch.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 1500,
        lastCreditDeductionId: 'cr_chg_under_dec',
        updatedAt: serverTimestamp(),
      });
      await assertFails(underBatch.commit());

      // Denied: negative creditBalance
      await assertFails(updateDoc(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: -1,
        updatedAt: serverTimestamp(),
      }));

      // Denied: updating immutable creditDeductions ledger
      await assertFails(updateDoc(doc(mgrDb, 'creditDeductions', 'cred_existing_a'), {
        amount: 100,
      }));

      // Denied: manager reading or creating creditDeductions for unassigned property prop_b
      await assertFails(getDoc(doc(mgrDb, 'creditDeductions', 'cred_existing_b')));
      await assertFails(getDocs(collection(mgrDb, 'creditDeductions')));
      const crossBatch = writeBatch(mgrDb);
      crossBatch.set(doc(mgrDb, 'creditDeductions', 'cred_cross_b'), makeCreditDeduction({
        id: 'cred_cross_b',
        propertyId: 'prop_b',
        leaseId: 'lease_b',
        chargeId: 'chg_b',
        tenantUid: 'tenant_b',
        tenantName: 'Tenant B',
        tenantEmail: 'tenantb@example.com',
        amount: 500,
      }));
      crossBatch.update(doc(mgrDb, 'leases', 'lease_b'), {
        creditBalance: 1500,
        updatedAt: serverTimestamp(),
      });
      await assertFails(crossBatch.commit());

      // Allowed: tenant_a reads own creditDeductions; denied reading tenant_b's
      await assertSucceeds(getDoc(doc(tenantADb, 'creditDeductions', 'cred_existing_a')));
      await assertSucceeds(getDocs(query(collection(tenantADb, 'creditDeductions'), where('tenantEmail', '==', 'tenanta@example.com'))));
      await assertFails(getDoc(doc(tenantADb, 'creditDeductions', 'cred_existing_b')));
      await assertFails(getDoc(doc(tenantBDb, 'creditDeductions', 'cred_existing_a')));
    });
  });

  describe('10. Phase 5 PDF payment receipts (counter-free)', () => {
    const PROP_1 = 'prop_9f3c2a1b4d8e7f';
    const PROP_2 = 'prop_2a7e8b1c9d4f6a';
    const PAY_1 = 'pay_9a8b7c6d5e4f3a';
    const PAY_2 = 'pay_1b2c3d4e5f6a7b';
    const PAY_MANUAL = 'pay_7f6e5d4c3b2a19';
    const PAY_P2 = 'pay_4c3d2e1f0a9b8c';
    const YEAR = 2026;
    const ISSUED = '2026-12-27';

    const receiptNumFor = (paymentId: string, year = YEAR) =>
      `RCP-${year}-${(paymentId.startsWith('pay_') ? paymentId.slice(4) : paymentId).toUpperCase()}`;

    async function seedReceiptFixtures() {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'properties', PROP_1), makeProperty({
          id: PROP_1,
          name: 'Pinewood Residences',
          managerIds: ['mgr_a'],
        }));
        await setDoc(doc(db, 'properties', PROP_2), makeProperty({
          id: PROP_2,
          name: 'Cedar Park Flats',
          managerIds: ['mgr_b'],
        }));
        await updateDoc(doc(db, 'users', 'mgr_a'), {
          assignedPropertyIds: ['prop_a', PROP_1],
        });
        await updateDoc(doc(db, 'users', 'mgr_b'), {
          assignedPropertyIds: ['prop_b', PROP_2],
        });
        await setDoc(doc(db, 'leases', 'lease_p1'), makeLease({
          id: 'lease_p1',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          tenantUid: 'tenant_a',
          tenantEmail: 'tenanta@example.com',
          tenantName: 'Tenant A',
          creditBalance: 0,
        }));
        await setDoc(doc(db, 'leases', 'lease_p2'), makeLease({
          id: 'lease_p2',
          propertyId: PROP_2,
          propertyName: 'Cedar Park Flats',
          tenantUid: 'tenant_b',
          tenantEmail: 'tenantb@example.com',
          tenantName: 'Tenant B',
          creditBalance: 0,
        }));
        await setDoc(doc(db, 'charges', 'chg_p1_1'), makeCharge({
          id: 'chg_p1_1',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          leaseId: 'lease_p1',
          title: 'December Rent 1',
          amount: 10000,
          amountPaid: 0,
          balance: 10000,
          status: 'pending_verification',
          latestPaymentId: PAY_1,
        }));
        await setDoc(doc(db, 'charges', 'chg_p1_2'), makeCharge({
          id: 'chg_p1_2',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          leaseId: 'lease_p1',
          title: 'December Rent 2',
          amount: 5000,
          amountPaid: 0,
          balance: 5000,
          status: 'pending_verification',
          latestPaymentId: PAY_2,
        }));
        await setDoc(doc(db, 'charges', 'chg_p1_manual'), makeCharge({
          id: 'chg_p1_manual',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          leaseId: 'lease_p1',
          title: 'Parking Fee',
          category: 'parking',
          amount: 2500,
          amountPaid: 0,
          balance: 2500,
          status: 'unpaid',
        }));
        await setDoc(doc(db, 'charges', 'chg_p2_1'), makeCharge({
          id: 'chg_p2_1',
          propertyId: PROP_2,
          propertyName: 'Cedar Park Flats',
          leaseId: 'lease_p2',
          tenantUid: 'tenant_b',
          tenantEmail: 'tenantb@example.com',
          tenantName: 'Tenant B',
          title: 'December Rent B',
          amount: 8000,
          amountPaid: 0,
          balance: 8000,
          status: 'pending_verification',
          latestPaymentId: PAY_P2,
        }));
        await setDoc(doc(db, 'payments', PAY_1), makePayment({
          id: PAY_1,
          chargeId: 'chg_p1_1',
          chargeTitle: 'December Rent 1',
          leaseId: 'lease_p1',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          amount: 12000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        await setDoc(doc(db, 'payments', PAY_2), makePayment({
          id: PAY_2,
          chargeId: 'chg_p1_2',
          chargeTitle: 'December Rent 2',
          leaseId: 'lease_p1',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          amount: 5000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        await setDoc(doc(db, 'payments', PAY_P2), makePayment({
          id: PAY_P2,
          chargeId: 'chg_p2_1',
          chargeTitle: 'December Rent B',
          leaseId: 'lease_p2',
          propertyId: PROP_2,
          propertyName: 'Cedar Park Flats',
          tenantUid: 'tenant_b',
          tenantName: 'Tenant B',
          amount: 8000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
      });
    }

    function makeReceiptDoc(overrides: Record<string, unknown> = {}) {
      return {
        id: PAY_1,
        receiptNumber: receiptNumFor(PAY_1),
        paymentId: PAY_1,
        year: YEAR,
        chargeId: 'chg_p1_1',
        leaseId: 'lease_p1',
        propertyId: PROP_1,
        propertyName: 'Pinewood Residences',
        unitLabel: 'Unit 101',
        tenantUid: 'tenant_a',
        tenantName: 'Tenant A',
        billTitle: 'December Rent 1',
        amount: 12000,
        appliedAmount: 10000,
        creditAdded: 2000,
        remainingBalance: 0,
        currency: 'PHP',
        method: 'bank_transfer',
        referenceNumber: 'REF-1001',
        paidDate: '2026-12-04',
        issuedDate: ISSUED,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        isManual: false,
        notes: '',
        createdAt: serverTimestamp(),
        ...overrides,
      };
    }

    async function acceptWithReceiptTx(
      db: ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore'] extends () => infer R ? R : never,
      opts: {
        paymentId: string;
        chargeId: string;
        leaseId: string;
        propertyId: string;
        propertyName: string;
        tenantUid: string;
        tenantName: string;
        billTitle: string;
        amount: number;
        chargeAmount: number;
        reviewerUid: string;
        reviewerName: string;
      },
    ): Promise<string> {
      return runTransaction(db, async (tx) => {
        const payRef = doc(db, 'payments', opts.paymentId);
        const chgRef = doc(db, 'charges', opts.chargeId);
        const leaseRef = doc(db, 'leases', opts.leaseId);
        const [paySnap, chgSnap, leaseSnap] = await Promise.all([
          tx.get(payRef),
          tx.get(chgRef),
          tx.get(leaseRef),
        ]);
        if (!paySnap.exists() || paySnap.data().status !== 'pending') {
          throw new Error('Payment already reviewed');
        }
        const receiptNumber = receiptNumFor(opts.paymentId);
        const paid = Number(chgSnap.data()?.amountPaid ?? 0);
        const balance = Math.max(0, opts.chargeAmount - paid);
        const applied = Math.min(opts.amount, balance);
        const credit = Math.max(0, opts.amount - balance);
        const nextPaid = paid + applied;
        const nextBal = Math.max(0, opts.chargeAmount - nextPaid);

        tx.update(payRef, {
          status: 'accepted',
          appliedAmount: applied,
          creditAmount: credit,
          reviewedByUid: opts.reviewerUid,
          reviewedByName: opts.reviewerName,
          rejectionReason: '',
          receiptNumber,
          updatedAt: serverTimestamp(),
        });
        tx.update(chgRef, {
          status: nextBal === 0 ? 'paid' : 'partially_paid',
          amountPaid: nextPaid,
          balance: nextBal,
          latestPaymentId: opts.paymentId,
          updatedAt: serverTimestamp(),
        });
        if (credit > 0 && leaseSnap.exists()) {
          tx.update(leaseRef, {
            creditBalance: Number(leaseSnap.data().creditBalance ?? 0) + credit,
            lastCreditPaymentId: opts.paymentId,
            updatedAt: serverTimestamp(),
          });
        }
        tx.set(doc(db, 'receipts', opts.paymentId), makeReceiptDoc({
          id: opts.paymentId,
          receiptNumber,
          paymentId: opts.paymentId,
          chargeId: opts.chargeId,
          leaseId: opts.leaseId,
          propertyId: opts.propertyId,
          propertyName: opts.propertyName,
          tenantUid: opts.tenantUid,
          tenantName: opts.tenantName,
          billTitle: opts.billTitle,
          amount: opts.amount,
          appliedAmount: applied,
          creditAdded: credit,
          remainingBalance: nextBal,
          reviewedByUid: opts.reviewerUid,
          reviewedByName: opts.reviewerName,
        }));
        return receiptNumber;
      });
    }

    it('issues RCP-{YYYY}-{paymentIdSuffix} receipts for proof accept and manual payment with tenant and manager isolation', async () => {
      await seedReceiptFixtures();
      const mgrADb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const mgrBDb = testEnv.authenticatedContext('mgr_b', { email: 'mgrb@example.com', email_verified: true }).firestore();
      const tenantADb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();
      const tenantBDb = testEnv.authenticatedContext('tenant_b', { email: 'tenantb@example.com', email_verified: true }).firestore();

      // Property 1 proof acceptance with overpayment
      const r1 = await assertSucceeds(acceptWithReceiptTx(mgrADb, {
        paymentId: PAY_1,
        chargeId: 'chg_p1_1',
        leaseId: 'lease_p1',
        propertyId: PROP_1,
        propertyName: 'Pinewood Residences',
        tenantUid: 'tenant_a',
        tenantName: 'Tenant A',
        billTitle: 'December Rent 1',
        amount: 12000,
        chargeAmount: 10000,
        reviewerUid: 'mgr_a',
        reviewerName: 'Manager A',
      }));
      assert.equal(r1, receiptNumFor(PAY_1));

      // Property 1 manual payment create with matching receipt
      const manualNum = receiptNumFor(PAY_MANUAL);
      await assertSucceeds(runTransaction(mgrADb, async (tx) => {
        tx.set(doc(mgrADb, 'payments', PAY_MANUAL), makePayment({
          id: PAY_MANUAL,
          chargeId: 'chg_p1_manual',
          chargeTitle: 'Parking Fee',
          leaseId: 'lease_p1',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          amount: 2500,
          appliedAmount: 2500,
          creditAmount: 0,
          status: 'accepted',
          reviewedByUid: 'mgr_a',
          reviewedByName: 'Manager A',
          rejectionReason: '',
          proofUrl: '',
          hasInlineProof: false,
          receiptNumber: manualNum,
        }));
        tx.update(doc(mgrADb, 'charges', 'chg_p1_manual'), {
          status: 'paid',
          amountPaid: 2500,
          balance: 0,
          latestPaymentId: PAY_MANUAL,
          updatedAt: serverTimestamp(),
        });
        tx.set(doc(mgrADb, 'receipts', PAY_MANUAL), makeReceiptDoc({
          id: PAY_MANUAL,
          receiptNumber: manualNum,
          paymentId: PAY_MANUAL,
          chargeId: 'chg_p1_manual',
          billTitle: 'Parking Fee',
          amount: 2500,
          appliedAmount: 2500,
          creditAdded: 0,
          remainingBalance: 0,
          isManual: true,
        }));
      }));

      // Property 2 proof acceptance
      const rB = await assertSucceeds(acceptWithReceiptTx(mgrBDb, {
        paymentId: PAY_P2,
        chargeId: 'chg_p2_1',
        leaseId: 'lease_p2',
        propertyId: PROP_2,
        propertyName: 'Cedar Park Flats',
        tenantUid: 'tenant_b',
        tenantName: 'Tenant B',
        billTitle: 'December Rent B',
        amount: 8000,
        chargeAmount: 8000,
        reviewerUid: 'mgr_b',
        reviewerName: 'Manager B',
      }));
      assert.equal(rB, receiptNumFor(PAY_P2));

      // Tenant isolation: tenant_a reads own receipts only; denied tenant_b's receipt
      await assertSucceeds(getDoc(doc(tenantADb, 'receipts', PAY_1)));
      await assertSucceeds(getDocs(query(collection(tenantADb, 'receipts'), where('tenantUid', '==', 'tenant_a'))));
      await assertFails(getDoc(doc(tenantADb, 'receipts', PAY_P2)));
      await assertFails(getDoc(doc(tenantBDb, 'receipts', PAY_1)));

      // Manager isolation: mgr_a cannot read PROP_2 receipts or list all receipts unfiltered
      await assertFails(getDoc(doc(mgrADb, 'receipts', PAY_P2)));
      await assertFails(getDocs(collection(mgrADb, 'receipts')));
      await assertSucceeds(getDocs(query(collection(mgrADb, 'receipts'), where('propertyId', '==', PROP_1))));
    });

    it('handles two staff accepting different payments and the same payment concurrently without lock contention or duplicates', async () => {
      await seedReceiptFixtures();
      const mgrADb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();

      // Two staff concurrently accept two different pending payments on the same property
      const [num1, num2] = await Promise.all([
        acceptWithReceiptTx(mgrADb, {
          paymentId: PAY_1,
          chargeId: 'chg_p1_1',
          leaseId: 'lease_p1',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          tenantUid: 'tenant_a',
          tenantName: 'Tenant A',
          billTitle: 'December Rent 1',
          amount: 12000,
          chargeAmount: 10000,
          reviewerUid: 'mgr_a',
          reviewerName: 'Manager A',
        }),
        acceptWithReceiptTx(ownerDb, {
          paymentId: PAY_2,
          chargeId: 'chg_p1_2',
          leaseId: 'lease_p1',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          tenantUid: 'tenant_a',
          tenantName: 'Tenant A',
          billTitle: 'December Rent 2',
          amount: 5000,
          chargeAmount: 5000,
          reviewerUid: 'owner_uid',
          reviewerName: 'Owner',
        }),
      ]);

      assert.equal(num1, receiptNumFor(PAY_1));
      assert.equal(num2, receiptNumFor(PAY_2));
      assert.notEqual(num1, num2);

      // Two staff concurrently accepting the SAME pending payment on PROP_2 -> exactly one succeeds
      const race = await Promise.allSettled([
        acceptWithReceiptTx(ownerDb, {
          paymentId: PAY_P2,
          chargeId: 'chg_p2_1',
          leaseId: 'lease_p2',
          propertyId: PROP_2,
          propertyName: 'Cedar Park Flats',
          tenantUid: 'tenant_b',
          tenantName: 'Tenant B',
          billTitle: 'December Rent B',
          amount: 8000,
          chargeAmount: 8000,
          reviewerUid: 'owner_uid',
          reviewerName: 'Owner',
        }),
        acceptWithReceiptTx(
          testEnv.authenticatedContext('mgr_b', { email: 'mgrb@example.com', email_verified: true }).firestore(),
          {
            paymentId: PAY_P2,
            chargeId: 'chg_p2_1',
            leaseId: 'lease_p2',
            propertyId: PROP_2,
            propertyName: 'Cedar Park Flats',
            tenantUid: 'tenant_b',
            tenantName: 'Tenant B',
            billTitle: 'December Rent B',
            amount: 8000,
            chargeAmount: 8000,
            reviewerUid: 'mgr_b',
            reviewerName: 'Manager B',
          },
        ),
      ]);
      assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1);
      assert.equal(race.filter((x) => x.status === 'rejected').length, 1);
    });

    it('blocks forged amounts, wrong receipt numbers, lockstep mismatches, unassigned writes, edits, and deletions', async () => {
      await seedReceiptFixtures();
      const mgrADb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();
      const tenantADb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();

      // Denied: tenant pending payment cannot set receiptNumber
      await assertFails(setDoc(doc(tenantADb, 'payments', 'pay_tenant_fake_rcp'), makePayment({
        id: 'pay_tenant_fake_rcp',
        chargeId: 'chg_p1_manual',
        leaseId: 'lease_p1',
        propertyId: PROP_1,
        amount: 1000,
        receiptNumber: receiptNumFor('pay_tenant_fake_rcp'),
      })));

      // Denied: manual payment create with receiptNumber and NO receipt created
      await assertFails(setDoc(doc(mgrADb, 'payments', PAY_MANUAL), makePayment({
        id: PAY_MANUAL,
        chargeId: 'chg_p1_manual',
        leaseId: 'lease_p1',
        propertyId: PROP_1,
        amount: 2500,
        appliedAmount: 2500,
        creditAmount: 0,
        status: 'accepted',
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        proofUrl: '',
        hasInlineProof: false,
        receiptNumber: receiptNumFor(PAY_MANUAL),
      })));

      // Denied: accepting a payment with receiptNumber and NO receipt created
      await assertFails(updateDoc(doc(mgrADb, 'payments', PAY_1), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 2000,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        receiptNumber: receiptNumFor(PAY_1),
        updatedAt: serverTimestamp(),
      }));

      // Denied: rejecting a payment with receiptNumber set
      await assertFails(updateDoc(doc(mgrADb, 'payments', PAY_1), {
        status: 'rejected',
        appliedAmount: 0,
        creditAmount: 0,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: 'Blurry image',
        receiptNumber: receiptNumFor(PAY_1),
        updatedAt: serverTimestamp(),
      }));

      // Denied: forged remainingBalance or creditAdded vs post-tx charge/payment
      const badBalBatch = writeBatch(mgrADb);
      badBalBatch.update(doc(mgrADb, 'payments', PAY_1), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 2000,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        receiptNumber: receiptNumFor(PAY_1),
        updatedAt: serverTimestamp(),
      });
      badBalBatch.update(doc(mgrADb, 'charges', 'chg_p1_1'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: PAY_1,
        updatedAt: serverTimestamp(),
      });
      badBalBatch.update(doc(mgrADb, 'leases', 'lease_p1'), {
        creditBalance: 2000,
        lastCreditPaymentId: PAY_1,
        updatedAt: serverTimestamp(),
      });
      badBalBatch.set(doc(mgrADb, 'receipts', PAY_1), makeReceiptDoc({
        remainingBalance: 999,
      }));
      await assertFails(badBalBatch.commit());

      // Denied: wrong receiptNumber format (does not match RCP-{YYYY}-{paymentIdSuffix})
      const wrongNumBatch = writeBatch(mgrADb);
      wrongNumBatch.update(doc(mgrADb, 'payments', PAY_1), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 2000,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        receiptNumber: 'RCP-2026-WRONGNUMBER',
        updatedAt: serverTimestamp(),
      });
      wrongNumBatch.update(doc(mgrADb, 'charges', 'chg_p1_1'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: PAY_1,
        updatedAt: serverTimestamp(),
      });
      wrongNumBatch.update(doc(mgrADb, 'leases', 'lease_p1'), {
        creditBalance: 2000,
        lastCreditPaymentId: PAY_1,
        updatedAt: serverTimestamp(),
      });
      wrongNumBatch.set(doc(mgrADb, 'receipts', PAY_1), makeReceiptDoc({
        receiptNumber: 'RCP-2026-WRONGNUMBER',
      }));
      await assertFails(wrongNumBatch.commit());

      // Denied: manager A creating receipt for unassigned property PROP_2
      const crossBatch = writeBatch(mgrADb);
      crossBatch.update(doc(mgrADb, 'payments', PAY_P2), {
        status: 'accepted',
        appliedAmount: 8000,
        creditAmount: 0,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        receiptNumber: receiptNumFor(PAY_P2),
        updatedAt: serverTimestamp(),
      });
      crossBatch.update(doc(mgrADb, 'charges', 'chg_p2_1'), {
        status: 'paid',
        amountPaid: 8000,
        balance: 0,
        updatedAt: serverTimestamp(),
      });
      crossBatch.set(doc(mgrADb, 'receipts', PAY_P2), makeReceiptDoc({
        id: PAY_P2,
        receiptNumber: receiptNumFor(PAY_P2),
        paymentId: PAY_P2,
        chargeId: 'chg_p2_1',
        leaseId: 'lease_p2',
        propertyId: PROP_2,
        propertyName: 'Cedar Park Flats',
        tenantUid: 'tenant_b',
        tenantName: 'Tenant B',
        billTitle: 'December Rent B',
        amount: 8000,
        appliedAmount: 8000,
        creditAdded: 0,
        remainingBalance: 0,
      }));
      await assertFails(crossBatch.commit());

      // Valid acceptance creates permanent receipt
      await assertSucceeds(acceptWithReceiptTx(mgrADb, {
        paymentId: PAY_1,
        chargeId: 'chg_p1_1',
        leaseId: 'lease_p1',
        propertyId: PROP_1,
        propertyName: 'Pinewood Residences',
        tenantUid: 'tenant_a',
        tenantName: 'Tenant A',
        billTitle: 'December Rent 1',
        amount: 12000,
        chargeAmount: 10000,
        reviewerUid: 'mgr_a',
        reviewerName: 'Manager A',
      }));

      // Denied: updating or deleting receipt (even by owner)
      await assertFails(updateDoc(doc(ownerDb, 'receipts', PAY_1), { notes: 'Tampered' }));
      await assertFails(deleteDoc(doc(ownerDb, 'receipts', PAY_1)));

      // Deleting charge and property preserves the receipt and keeps it readable by owner & tenant
      await assertSucceeds(deleteDoc(doc(ownerDb, 'charges', 'chg_p1_1')));
      await assertSucceeds(deleteDoc(doc(ownerDb, 'properties', PROP_1)));
      await assertSucceeds(getDoc(doc(ownerDb, 'receipts', PAY_1)));
      await assertSucceeds(getDoc(doc(tenantADb, 'receipts', PAY_1)));
    });
  });

  describe('11. Issue 2 credit and payment integrity', () => {
    it('requires new leases to start with zero credit and blocks direct edits by owner, admin, and manager', async () => {
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();
      const adminDb = testEnv.authenticatedContext('admin_uid', { email: 'admin@example.com', email_verified: true }).firestore();
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      // Denied: creating a lease with non-zero creditBalance
      await assertFails(setDoc(doc(ownerDb, 'leases', 'lease_nonzero_cred'), {
        ...makeLease({ id: 'lease_nonzero_cred', creditBalance: 500 }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));

      // Allowed: creating a lease with creditBalance: 0
      await assertSucceeds(setDoc(doc(ownerDb, 'leases', 'lease_zero_cred'), {
        ...makeLease({ id: 'lease_zero_cred', creditBalance: 0 }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));

      // Denied: direct creditBalance edits by owner, admin, and manager
      for (const db of [ownerDb, adminDb, mgrDb]) {
        await assertFails(updateDoc(doc(db, 'leases', 'lease_a'), {
          creditBalance: 5000,
          updatedAt: serverTimestamp(),
        }));
        await assertFails(updateDoc(doc(db, 'leases', 'lease_a'), {
          creditBalance: 5000,
          lastCreditPaymentId: 'pay_fake_none',
          updatedAt: serverTimestamp(),
        }));
        // Denied: direct edits to amount, amountPaid, balance, creditApplied, and status-only edits
        await assertFails(updateDoc(doc(db, 'charges', 'chg_a'), {
          amount: 100,
          updatedAt: serverTimestamp(),
        }));
        await assertFails(updateDoc(doc(db, 'charges', 'chg_a'), {
          amountPaid: 5000,
          balance: 5000,
          status: 'partially_paid',
          updatedAt: serverTimestamp(),
        }));
        await assertFails(updateDoc(doc(db, 'charges', 'chg_a'), {
          creditApplied: 1000,
          amountPaid: 1000,
          balance: 9000,
          updatedAt: serverTimestamp(),
        }));
        await assertFails(updateDoc(doc(db, 'charges', 'chg_a'), {
          status: 'paid',
          updatedAt: serverTimestamp(),
        }));
      }
    });

    it('blocks reusing an accepted payment, recreating a deleted payment ID with a receipt, and double-spending credit deductions', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();
      const reusedPayId = 'pay_reused_credit';

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'payments', reusedPayId), makePayment({
          id: reusedPayId,
          status: 'accepted',
          amount: 12000,
          appliedAmount: 10000,
          creditAmount: 2000,
          reviewedByUid: 'mgr_a',
          reviewedByName: 'Manager A',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        // Simulate a deleted payment whose receipt still exists permanently
        await setDoc(doc(db, 'receipts', 'pay_deleted_with_rcp'), {
          id: 'pay_deleted_with_rcp',
          receiptNumber: 'RCP-2026-DELETED_WITH_RCP',
          paymentId: 'pay_deleted_with_rcp',
          year: 2026,
          chargeId: 'chg_a',
          leaseId: 'lease_a',
          propertyId: 'prop_a',
          propertyName: 'Maplewood A',
          unitLabel: 'Unit 101',
          tenantUid: 'tenant_a',
          tenantName: 'Tenant A',
          billTitle: 'December 2026 Rent',
          amount: 12000,
          appliedAmount: 10000,
          creditAdded: 2000,
          remainingBalance: 0,
          currency: 'PHP',
          method: 'bank_transfer',
          referenceNumber: 'REF-DEL',
          paidDate: '2026-12-04',
          issuedDate: '2026-12-04',
          reviewedByUid: 'mgr_a',
          reviewedByName: 'Manager A',
          isManual: true,
          notes: '',
          createdAt: Timestamp.now(),
        });
        await updateDoc(doc(db, 'leases', 'lease_a'), { creditBalance: 2000 });
        await setDoc(doc(db, 'creditDeductions', 'cred_already_used'), {
          id: 'cred_already_used',
          propertyId: 'prop_a',
          leaseId: 'lease_a',
          chargeId: 'chg_a',
          chargeTitle: 'December 2026 Rent',
          unitLabel: 'Unit 101',
          tenantUid: 'tenant_a',
          tenantName: 'Tenant A',
          tenantEmail: 'tenanta@example.com',
          amount: 500,
          currency: 'PHP',
          source: 'manual_apply',
          appliedDate: '2026-12-27',
          appliedByUid: 'mgr_a',
          appliedByName: 'Manager A',
          createdAt: Timestamp.now(),
        });
      });

      // Denied: reusing an already-accepted payment to raise creditBalance
      await assertFails(updateDoc(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 4000,
        lastCreditPaymentId: reusedPayId,
        updatedAt: serverTimestamp(),
      }));

      // Denied: manual create reusing a deleted payment ID that already has a receipt
      const replayManual = writeBatch(mgrDb);
      replayManual.set(doc(mgrDb, 'payments', 'pay_deleted_with_rcp'), makePayment({
        id: 'pay_deleted_with_rcp',
        status: 'accepted',
        amount: 12000,
        appliedAmount: 10000,
        creditAmount: 2000,
        receiptNumber: receiptNumberFor('pay_deleted_with_rcp'),
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        proofUrl: '',
        hasInlineProof: false,
      }));
      replayManual.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_deleted_with_rcp',
        updatedAt: serverTimestamp(),
      });
      replayManual.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 4000,
        lastCreditPaymentId: 'pay_deleted_with_rcp',
        updatedAt: serverTimestamp(),
      });
      await assertFails(replayManual.commit());

      // Denied: reusing an existing creditDeduction ID
      const replayDed = writeBatch(ownerDb);
      replayDed.update(doc(ownerDb, 'leases', 'lease_a'), {
        creditBalance: 1500,
        lastCreditDeductionId: 'cred_already_used',
        updatedAt: serverTimestamp(),
      });
      replayDed.update(doc(ownerDb, 'charges', 'chg_a'), {
        amountPaid: 500,
        balance: 9500,
        creditApplied: 500,
        latestCreditDeductionId: 'cred_already_used',
        status: 'partially_paid',
        updatedAt: serverTimestamp(),
      });
      await assertFails(replayDed.commit());
    });

    it('handles legacy bills missing balance and legacy paid bills treated as fully settled', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        // Legacy partially-paid bill missing `balance` (amount 10,000, amountPaid 4,000 -> remaining 6,000)
        await setDoc(doc(db, 'charges', 'chg_legacy_nobal'), makeCharge({
          id: 'chg_legacy_nobal',
          amount: 10000,
          amountPaid: 4000,
          status: 'partially_paid',
        }));
        // Legacy paid bill missing both `amountPaid` and `balance` -> treated as 0 remaining
        await setDoc(doc(db, 'charges', 'chg_legacy_paid'), makeCharge({
          id: 'chg_legacy_paid',
          amount: 10000,
          status: 'paid',
        }));
        await setDoc(doc(db, 'payments', 'pay_legacy_1'), makePayment({
          id: 'pay_legacy_1',
          chargeId: 'chg_legacy_nobal',
          amount: 6000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        await setDoc(doc(db, 'payments', 'pay_legacy_2'), makePayment({
          id: 'pay_legacy_2',
          chargeId: 'chg_legacy_paid',
          amount: 2500,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
      });

      // Accepting 6,000 on legacy bill missing `balance` settles it exactly (applied 6,000, credit 0)
      const rcpLegacy1 = receiptNumberFor('pay_legacy_1');
      const acceptLegacy1 = writeBatch(mgrDb);
      acceptLegacy1.update(doc(mgrDb, 'payments', 'pay_legacy_1'), {
        status: 'accepted',
        appliedAmount: 6000,
        creditAmount: 0,
        receiptNumber: rcpLegacy1,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      acceptLegacy1.update(doc(mgrDb, 'charges', 'chg_legacy_nobal'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_legacy_1',
        updatedAt: serverTimestamp(),
      });
      acceptLegacy1.set(doc(mgrDb, 'receipts', 'pay_legacy_1'), makeReceiptDoc({
        paymentId: 'pay_legacy_1',
        chargeId: 'chg_legacy_nobal',
        amount: 6000,
        appliedAmount: 6000,
        creditAdded: 0,
        remainingBalance: 0,
      }));
      await assertSucceeds(acceptLegacy1.commit());

      // Accepting 2,500 on legacy `paid` bill missing `balance`/`amountPaid` routes 100% to credit
      const rcpLegacy2 = receiptNumberFor('pay_legacy_2');
      const acceptLegacy2 = writeBatch(mgrDb);
      acceptLegacy2.update(doc(mgrDb, 'payments', 'pay_legacy_2'), {
        status: 'accepted',
        appliedAmount: 0,
        creditAmount: 2500,
        receiptNumber: rcpLegacy2,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      acceptLegacy2.update(doc(mgrDb, 'charges', 'chg_legacy_paid'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_legacy_2',
        updatedAt: serverTimestamp(),
      });
      acceptLegacy2.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 2500,
        lastCreditPaymentId: 'pay_legacy_2',
        updatedAt: serverTimestamp(),
      });
      acceptLegacy2.set(doc(mgrDb, 'receipts', 'pay_legacy_2'), makeReceiptDoc({
        paymentId: 'pay_legacy_2',
        chargeId: 'chg_legacy_paid',
        amount: 2500,
        appliedAmount: 0,
        creditAdded: 2500,
        remainingBalance: 0,
      }));
      await assertSucceeds(acceptLegacy2.commit());
    });

    it('handles a bill with two pending payments: accept one, reject the other without losing paid status', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'charges', 'chg_two_pending'), makeCharge({
          id: 'chg_two_pending',
          amount: 10000,
          amountPaid: 0,
          balance: 10000,
          status: 'pending_verification',
          latestPaymentId: 'pay_dup_2',
        }));
        await setDoc(doc(db, 'payments', 'pay_dup_1'), makePayment({
          id: 'pay_dup_1',
          chargeId: 'chg_two_pending',
          amount: 10000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        await setDoc(doc(db, 'payments', 'pay_dup_2'), makePayment({
          id: 'pay_dup_2',
          chargeId: 'chg_two_pending',
          amount: 10000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
      });

      // Accept first pending payment -> bill becomes paid
      const rcpDup1 = receiptNumberFor('pay_dup_1');
      const acceptFirst = writeBatch(mgrDb);
      acceptFirst.update(doc(mgrDb, 'payments', 'pay_dup_1'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 0,
        receiptNumber: rcpDup1,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      acceptFirst.update(doc(mgrDb, 'charges', 'chg_two_pending'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_dup_1',
        updatedAt: serverTimestamp(),
      });
      acceptFirst.set(doc(mgrDb, 'receipts', 'pay_dup_1'), makeReceiptDoc({
        paymentId: 'pay_dup_1',
        chargeId: 'chg_two_pending',
        amount: 10000,
        appliedAmount: 10000,
        creditAdded: 0,
        remainingBalance: 0,
      }));
      await assertSucceeds(acceptFirst.commit());

      // Rejecting second pending payment MUST keep status as 'paid' (not flip to 'rejected')
      const badReject = writeBatch(mgrDb);
      badReject.update(doc(mgrDb, 'payments', 'pay_dup_2'), {
        status: 'rejected',
        appliedAmount: 0,
        creditAmount: 0,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: 'Duplicate transfer',
        updatedAt: serverTimestamp(),
      });
      badReject.update(doc(mgrDb, 'charges', 'chg_two_pending'), {
        status: 'rejected',
        latestPaymentId: 'pay_dup_2',
        updatedAt: serverTimestamp(),
      });
      await assertFails(badReject.commit());

      const goodReject = writeBatch(mgrDb);
      goodReject.update(doc(mgrDb, 'payments', 'pay_dup_2'), {
        status: 'rejected',
        appliedAmount: 0,
        creditAmount: 0,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: 'Duplicate transfer',
        updatedAt: serverTimestamp(),
      });
      goodReject.update(doc(mgrDb, 'charges', 'chg_two_pending'), {
        status: 'paid',
        latestPaymentId: 'pay_dup_2',
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(goodReject.commit());
    });

    it('requires a matching receipt when accepting a payment or creating a manual payment', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      // Denied: accepting pending payment with omitted receiptNumber
      const acceptOmitted = writeBatch(mgrDb);
      acceptOmitted.update(doc(mgrDb, 'payments', 'pay_existing_a'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 0,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      acceptOmitted.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_existing_a',
        updatedAt: serverTimestamp(),
      });
      await assertFails(acceptOmitted.commit());

      // Denied: accepting pending payment with empty receiptNumber
      const acceptEmpty = writeBatch(mgrDb);
      acceptEmpty.update(doc(mgrDb, 'payments', 'pay_existing_a'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 0,
        receiptNumber: '',
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      acceptEmpty.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_existing_a',
        updatedAt: serverTimestamp(),
      });
      await assertFails(acceptEmpty.commit());

      // Denied: creating a manual accepted payment with omitted receiptNumber
      const manualOmitted = writeBatch(mgrDb);
      manualOmitted.set(doc(mgrDb, 'payments', 'pay_manual_norcp'), makePayment({
        id: 'pay_manual_norcp',
        status: 'accepted',
        amount: 10000,
        appliedAmount: 10000,
        creditAmount: 0,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        proofUrl: '',
        hasInlineProof: false,
      }));
      manualOmitted.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_manual_norcp',
        updatedAt: serverTimestamp(),
      });
      await assertFails(manualOmitted.commit());

      // Denied: creating a manual accepted payment with empty receiptNumber
      const manualEmpty = writeBatch(mgrDb);
      manualEmpty.set(doc(mgrDb, 'payments', 'pay_manual_emptyrcp'), makePayment({
        id: 'pay_manual_emptyrcp',
        status: 'accepted',
        amount: 10000,
        appliedAmount: 10000,
        creditAmount: 0,
        receiptNumber: '',
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        proofUrl: '',
        hasInlineProof: false,
      }));
      manualEmpty.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_manual_emptyrcp',
        updatedAt: serverTimestamp(),
      });
      await assertFails(manualEmpty.commit());
    });

    it('blocks unfinished-split deletion for all roles (except property deletion), blocks payments until split completes, and lets each tenant pay their share without reading the original bill', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const adminDb = testEnv.authenticatedContext('admin_uid', { email: 'admin@example.com', email_verified: true }).firestore();
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();
      const tenantADb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();
      const tenantBDb = testEnv.authenticatedContext('tenant_b', { email: 'tenantb@example.com', email_verified: true }).firestore();

      // Seed a second lease on prop_a belonging to tenant_b so both shares belong to prop_a
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'leases', 'lease_a_tb'), makeLease({
          id: 'lease_a_tb',
          propertyId: 'prop_a',
          unitLabel: 'Unit 102',
          tenantUid: 'tenant_b',
          tenantEmail: 'tenantb@example.com',
          tenantName: 'Tenant B',
          creditBalance: 0,
        }));
      });

      // Manager locks original bill with splitPlanJson + share progress counters (0 of 2)
      const planJson = JSON.stringify({ leaseIds: ['lease_a', 'lease_a_tb'], amounts: [5000, 5000], notifyTenants: false });
      await assertSucceeds(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        splitPlanJson: planJson,
        splitTotalShares: 2,
        splitCreatedCount: 0,
        splitLastShareId: '',
        updatedAt: serverTimestamp(),
      }));

      // Denied: deleting unfinished split bill (single deleteDoc & multi-bill writeBatch) for manager, admin, AND owner
      for (const db of [mgrDb, adminDb, ownerDb]) {
        await assertFails(deleteDoc(doc(db, 'charges', 'chg_a')));
        const multiDel = writeBatch(db);
        multiDel.delete(doc(db, 'charges', 'chg_a'));
        multiDel.delete(doc(db, 'charges', 'chg_b'));
        await assertFails(multiDel.commit());
      }

      // Denied: tenant proof on split-locked original bill
      await assertFails(setDoc(doc(tenantADb, 'payments', 'pay_blocked_orig'), makePayment({
        id: 'pay_blocked_orig',
        chargeId: 'chg_a',
        amount: 10000,
      })));

      // Denied: manual payment on split-locked original bill
      await assertFails(setDoc(doc(mgrDb, 'payments', 'pay_manual_orig'), makePayment({
        id: 'pay_manual_orig',
        chargeId: 'chg_a',
        amount: 10000,
        appliedAmount: 10000,
        creditAmount: 0,
        receiptNumber: receiptNumberFor('pay_manual_orig'),
        status: 'accepted',
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        proofUrl: '',
        hasInlineProof: false,
      })));

      // Denied: creating a share without incrementing splitCreatedCount on the original bill
      await assertFails(setDoc(doc(mgrDb, 'charges', 'split_chg_a_lease_a'), {
        ...makeCharge({
          id: 'split_chg_a_lease_a',
          amount: 5000,
          amountPaid: 0,
          balance: 5000,
          splitFromChargeId: 'chg_a',
          createdByUid: 'mgr_a',
        }),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));

      // Allowed: create share 1 atomically with orig splitCreatedCount 0 -> 1
      await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const origRef = doc(mgrDb, 'charges', 'chg_a');
        const shareRef = doc(mgrDb, 'charges', 'split_chg_a_lease_a');
        await tx.get(origRef);
        tx.set(shareRef, {
          ...makeCharge({
            id: 'split_chg_a_lease_a',
            leaseId: 'lease_a',
            tenantUid: 'tenant_a',
            tenantEmail: 'tenanta@example.com',
            tenantName: 'Tenant A',
            amount: 5000,
            amountPaid: 0,
            balance: 5000,
            splitFromChargeId: 'chg_a',
            createdByUid: 'mgr_a',
          }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.update(origRef, {
          splitCreatedCount: 1,
          splitLastShareId: 'split_chg_a_lease_a',
          updatedAt: serverTimestamp(),
        });
      }));

      // Denied: tenant proof on share while original bill still exists (even after 1 share)
      await assertFails(setDoc(doc(tenantADb, 'payments', 'pay_blocked_share'), makePayment({
        id: 'pay_blocked_share',
        chargeId: 'split_chg_a_lease_a',
        amount: 5000,
      })));

      // Denied: deleting original bill while splitCreatedCount (1) < splitTotalShares (2), even for owner
      await assertFails(deleteDoc(doc(ownerDb, 'charges', 'chg_a')));

      // Allowed: create share 2 for tenant_b atomically with orig splitCreatedCount 1 -> 2
      await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const origRef = doc(mgrDb, 'charges', 'chg_a');
        const shareRef = doc(mgrDb, 'charges', 'split_chg_a_lease_a_tb');
        await tx.get(origRef);
        tx.set(shareRef, {
          ...makeCharge({
            id: 'split_chg_a_lease_a_tb',
            leaseId: 'lease_a_tb',
            unitLabel: 'Unit 102',
            tenantUid: 'tenant_b',
            tenantEmail: 'tenantb@example.com',
            tenantName: 'Tenant B',
            amount: 5000,
            amountPaid: 0,
            balance: 5000,
            splitFromChargeId: 'chg_a',
            createdByUid: 'mgr_a',
          }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.update(origRef, {
          splitCreatedCount: 2,
          splitLastShareId: 'split_chg_a_lease_a_tb',
          updatedAt: serverTimestamp(),
        });
      }));

      // Allowed: delete original bill now that splitCreatedCount (2) == splitTotalShares (2)
      await assertSucceeds(deleteDoc(doc(mgrDb, 'charges', 'chg_a')));

      // Exact ProofUploadModal app flow for BOTH tenants:
      // 1) Read ONLY own share (no read on deleted original chg_a)
      // 2) Write payments + proofAssets + update own share status to pending_verification
      for (const t of [
        {
          db: tenantADb,
          uid: 'tenant_a',
          shareId: 'split_chg_a_lease_a',
          otherShareId: 'split_chg_a_lease_a_tb',
          leaseId: 'lease_a',
          payId: 'pay_share_ta',
          unitLabel: 'Unit 101',
          tenantName: 'Tenant A',
        },
        {
          db: tenantBDb,
          uid: 'tenant_b',
          shareId: 'split_chg_a_lease_a_tb',
          otherShareId: 'split_chg_a_lease_a',
          leaseId: 'lease_a_tb',
          payId: 'pay_share_tb',
          unitLabel: 'Unit 102',
          tenantName: 'Tenant B',
        },
      ]) {
        // Isolation: cannot read deleted original bill or the other tenant's share
        await assertFails(getDoc(doc(t.db, 'charges', 'chg_a')));
        await assertFails(getDoc(doc(t.db, 'charges', t.otherShareId)));

        // App flow: get own share -> writeBatch payment + proofAsset + charge status update
        const ownSnap = await assertSucceeds(getDoc(doc(t.db, 'charges', t.shareId)));
        assert.equal(ownSnap.exists(), true);

        const batch = writeBatch(t.db);
        batch.set(doc(t.db, 'payments', t.payId), makePayment({
          id: t.payId,
          chargeId: t.shareId,
          leaseId: t.leaseId,
          unitLabel: t.unitLabel,
          tenantUid: t.uid,
          tenantName: t.tenantName,
          amount: 5000,
          appliedAmount: 0,
          creditAmount: 0,
          hasInlineProof: true,
        }));
        batch.set(doc(t.db, 'proofAssets', t.payId), {
          paymentId: t.payId,
          tenantUid: t.uid,
          propertyId: 'prop_a',
          mimeType: 'image/jpeg',
          dataUrl: TINY_DATA_URL,
          createdAt: serverTimestamp(),
        });
        batch.update(doc(t.db, 'charges', t.shareId), {
          status: 'pending_verification',
          latestPaymentId: t.payId,
          updatedAt: serverTimestamp(),
        });
        await assertSucceeds(batch.commit());
      }

      // Allowed: property deletion removes an unfinished splitPlanJson charge when deleted in the same final batch
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'charges', 'chg_prop_del_split'), makeCharge({
          id: 'chg_prop_del_split',
          propertyId: 'prop_b',
          propertyName: 'Cedar B',
          leaseId: 'lease_b',
          tenantUid: 'tenant_b',
          tenantEmail: 'tenantb@example.com',
          tenantName: 'Tenant B',
          splitPlanJson: planJson,
          splitTotalShares: 2,
          splitCreatedCount: 0,
          splitLastShareId: '',
        }));
      });
      await assertFails(deleteDoc(doc(ownerDb, 'charges', 'chg_prop_del_split')));
      const delPropBatch = writeBatch(ownerDb);
      delPropBatch.delete(doc(ownerDb, 'charges', 'chg_prop_del_split'));
      delPropBatch.delete(doc(ownerDb, 'properties', 'prop_b'));
      await assertSucceeds(delPropBatch.commit());

      // Denied: setting splitPlanJson on a bill with amountPaid > 0
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'charges', 'chg_paid_nosplit'), makeCharge({
          id: 'chg_paid_nosplit',
          amount: 10000,
          amountPaid: 2000,
          balance: 8000,
          status: 'partially_paid',
        }));
      });
      await assertFails(updateDoc(doc(mgrDb, 'charges', 'chg_paid_nosplit'), {
        splitPlanJson: planJson,
        splitTotalShares: 2,
        splitCreatedCount: 0,
        splitLastShareId: '',
        updatedAt: serverTimestamp(),
      }));
    });

    it('supports 20-tenant batch rent, utility, and equal-split billing with one transaction per lease and safe retries', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      // Seed 20 active leases on prop_a (some with advance credit)
      const leaseIds: string[] = [];
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        for (let i = 1; i <= 20; i += 1) {
          const lid = `lease_t${String(i).padStart(2, '0')}`;
          leaseIds.push(lid);
          await setDoc(doc(db, 'leases', lid), makeLease({
            id: lid,
            unitLabel: `U-${String(i).padStart(2, '0')}`,
            creditBalance: i <= 5 ? 1000 : 0,
            monthlyRent: 5000,
          }));
        }
      });

      // Run 20 rent transactions with fixed IDs + automatic credit deduction
      for (const lid of leaseIds) {
        const rentId = `rent_${lid}_2027-01`;
        await assertSucceeds(runTransaction(mgrDb, async (tx) => {
          const chgRef = doc(mgrDb, 'charges', rentId);
          const leaseRef = doc(mgrDb, 'leases', lid);
          const [chgSnap, leaseSnap] = await Promise.all([tx.get(chgRef), tx.get(leaseRef)]);
          if (chgSnap.exists()) return;
          const avail = Number(leaseSnap.data()?.creditBalance ?? 0);
          const applied = Math.min(avail, 5000);
          const dedId = applied > 0 ? `cr_${rentId}` : '';
          tx.set(chgRef, {
            ...makeCharge({
              id: rentId,
              leaseId: lid,
              amount: 5000,
              amountPaid: applied,
              balance: 5000 - applied,
              creditApplied: applied,
              status: applied >= 5000 ? 'paid' : applied > 0 ? 'partially_paid' : 'unpaid',
              latestCreditDeductionId: dedId,
              dueDate: '2027-01-05',
              createdByUid: 'mgr_a',
            }),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          if (dedId) {
            tx.set(doc(mgrDb, 'creditDeductions', dedId), {
              id: dedId,
              propertyId: 'prop_a',
              leaseId: lid,
              chargeId: rentId,
              chargeTitle: 'January 2027 Rent',
              unitLabel: leaseSnap.data()?.unitLabel ?? 'Unit',
              tenantUid: 'tenant_a',
              tenantName: 'Tenant A',
              tenantEmail: 'tenanta@example.com',
              amount: applied,
              currency: 'PHP',
              source: 'auto_new_bill',
              appliedDate: '2026-12-27',
              appliedByUid: 'mgr_a',
              appliedByName: 'Manager A',
              createdAt: serverTimestamp(),
            });
            tx.update(leaseRef, {
              creditBalance: avail - applied,
              lastCreditDeductionId: dedId,
              updatedAt: serverTimestamp(),
            });
          }
        }));
      }

      // Run 20 utility transactions + retry skips all 20 without duplicating
      for (const lid of leaseIds) {
        const utilId = `util_${lid}_electricity_2027-01`;
        await assertSucceeds(runTransaction(mgrDb, async (tx) => {
          const chgRef = doc(mgrDb, 'charges', utilId);
          const leaseRef = doc(mgrDb, 'leases', lid);
          const [chgSnap] = await Promise.all([tx.get(chgRef), tx.get(leaseRef)]);
          if (chgSnap.exists()) return false;
          tx.set(chgRef, {
            ...makeCharge({
              id: utilId,
              leaseId: lid,
              category: 'electricity',
              amount: 500,
              amountPaid: 0,
              balance: 500,
              status: 'unpaid',
              dueDate: '2027-01-15',
              createdByUid: 'mgr_a',
            }),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return true;
        }));
      }
      const retryCreated = await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const chgRef = doc(mgrDb, 'charges', `util_${leaseIds[0]}_electricity_2027-01`);
        const snap = await tx.get(chgRef);
        return !snap.exists();
      }));
      assert.equal(retryCreated, false);

      // Equal split across all 20 tenants using fixed split_ IDs + split progress counters, then delete original
      const planJson = JSON.stringify({
        leaseIds,
        amounts: leaseIds.map(() => 500),
        notifyTenants: false,
      });
      await assertSucceeds(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        splitPlanJson: planJson,
        splitTotalShares: leaseIds.length,
        splitCreatedCount: 0,
        splitLastShareId: '',
        updatedAt: serverTimestamp(),
      }));
      for (const lid of leaseIds) {
        const shareId = `split_chg_a_${lid}`;
        await assertSucceeds(runTransaction(mgrDb, async (tx) => {
          const origRef = doc(mgrDb, 'charges', 'chg_a');
          const shareRef = doc(mgrDb, 'charges', shareId);
          const [origSnap, snap] = await Promise.all([tx.get(origRef), tx.get(shareRef)]);
          if (snap.exists()) return;
          const prevCount = Number(origSnap.data()?.splitCreatedCount ?? 0);
          tx.set(shareRef, {
            ...makeCharge({
              id: shareId,
              leaseId: lid,
              amount: 500,
              amountPaid: 0,
              balance: 500,
              splitFromChargeId: 'chg_a',
              createdByUid: 'mgr_a',
            }),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.update(origRef, {
            splitCreatedCount: prevCount + 1,
            splitLastShareId: shareId,
            updatedAt: serverTimestamp(),
          });
        }));
      }
      await assertSucceeds(deleteDoc(doc(mgrDb, 'charges', 'chg_a')));
    });

    it('supports cancelling an unfinished split with credit reversal, retries half-finished cancels, allows re-splitting with a new attempt ID, and blocks share deletion outside cancel and double reversals', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const adminDb = testEnv.authenticatedContext('admin_uid', { email: 'admin@example.com', email_verified: true }).firestore();
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();
      const tenantADb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();

      // Seed lease_a with 1000 credit and a second lease lease_a2 on prop_a with 2000 credit
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await updateDoc(doc(db, 'leases', 'lease_a'), { creditBalance: 1000 });
        await setDoc(doc(db, 'leases', 'lease_a2'), makeLease({
          id: 'lease_a2',
          propertyId: 'prop_a',
          unitLabel: 'Unit 102',
          tenantUid: 'tenant_b',
          tenantEmail: 'tenantb@example.com',
          tenantName: 'Tenant B',
          creditBalance: 2000,
        }));
      });

      // Attempt 1: lock chg_a with splitAttemptId 'a_try1'
      const attempt1 = 'a_try1';
      const plan1Json = JSON.stringify({
        attemptId: attempt1,
        leaseIds: ['lease_a', 'lease_a2'],
        amounts: [5000, 5000],
        notifyTenants: false,
      });
      await assertSucceeds(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        splitPlanJson: plan1Json,
        splitAttemptId: attempt1,
        splitState: 'splitting',
        splitTotalShares: 2,
        splitCreatedCount: 0,
        splitLastShareId: '',
        updatedAt: serverTimestamp(),
      }));

      const share1A = `split_chg_a_${attempt1}_lease_a`;
      const share1B = `split_chg_a_${attempt1}_lease_a2`;
      const ded1A = `cr_${share1A}`;
      const ded1B = `cr_${share1B}`;
      const rev1A = `rev_${ded1A}`;
      const rev1B = `rev_${ded1B}`;

      // Create both attempt-1 shares with auto_split_bill credit deductions
      const createShareWithCredit = async (
        origId: string,
        shareId: string,
        leaseId: string,
        tenantUid: string,
        unitLabel: string,
        creditToApply: number,
        expectedPrevCredit: number,
        expectedPrevCount: number,
      ) => {
        const dedId = `cr_${shareId}`;
        await assertSucceeds(runTransaction(mgrDb, async (tx) => {
          const origRef = doc(mgrDb, 'charges', origId);
          const shareRef = doc(mgrDb, 'charges', shareId);
          const leaseRef = doc(mgrDb, 'leases', leaseId);
          await Promise.all([tx.get(origRef), tx.get(leaseRef)]);
          tx.set(shareRef, {
            ...makeCharge({
              id: shareId,
              leaseId,
              tenantUid,
              unitLabel,
              amount: 5000,
              amountPaid: creditToApply,
              balance: 5000 - creditToApply,
              creditApplied: creditToApply,
              status: creditToApply >= 5000 ? 'paid' : creditToApply > 0 ? 'partially_paid' : 'unpaid',
              latestCreditDeductionId: dedId,
              splitFromChargeId: origId,
              createdByUid: 'mgr_a',
            }),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(mgrDb, 'creditDeductions', dedId), {
            id: dedId,
            propertyId: 'prop_a',
            leaseId,
            chargeId: shareId,
            chargeTitle: 'December 2026 Rent (Split)',
            unitLabel,
            tenantUid,
            tenantName: 'Tenant',
            tenantEmail: 'tenanta@example.com',
            amount: creditToApply,
            currency: 'PHP',
            source: 'auto_split_bill',
            appliedDate: '2026-12-29',
            appliedByUid: 'mgr_a',
            appliedByName: 'Manager A',
            createdAt: serverTimestamp(),
          });
          tx.update(leaseRef, {
            creditBalance: expectedPrevCredit - creditToApply,
            lastCreditDeductionId: dedId,
            updatedAt: serverTimestamp(),
          });
          tx.update(origRef, {
            splitCreatedCount: expectedPrevCount + 1,
            splitLastShareId: shareId,
            updatedAt: serverTimestamp(),
          });
        }));
      };

      await createShareWithCredit('chg_a', share1A, 'lease_a', 'tenant_a', 'Unit 101', 1000, 1000, 0);
      await createShareWithCredit('chg_a', share1B, 'lease_a2', 'tenant_b', 'Unit 102', 2000, 2000, 1);

      // Denied: deleting a share while original is in 'splitting' state (for manager, admin, AND owner)
      for (const db of [mgrDb, adminDb, ownerDb]) {
        await assertFails(deleteDoc(doc(db, 'charges', share1A)));
      }

      // Transition original to 'cancelling'
      await assertSucceeds(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        splitState: 'cancelling',
        updatedAt: serverTimestamp(),
      }));

      // Denied: reverting splitState back to 'splitting'
      await assertFails(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        splitState: 'splitting',
        updatedAt: serverTimestamp(),
      }));

      // Denied: creating a new share while original is 'cancelling'
      await assertFails(runTransaction(mgrDb, async (tx) => {
        const origRef = doc(mgrDb, 'charges', 'chg_a');
        const extraId = `split_chg_a_${attempt1}_extra`;
        await tx.get(origRef);
        tx.set(doc(mgrDb, 'charges', extraId), {
          ...makeCharge({
            id: extraId,
            leaseId: 'lease_a',
            amount: 5000,
            amountPaid: 0,
            balance: 5000,
            splitFromChargeId: 'chg_a',
            createdByUid: 'mgr_a',
          }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.update(origRef, {
          splitCreatedCount: 3,
          splitLastShareId: extraId,
          updatedAt: serverTimestamp(),
        });
      }));

      // Denied: deleting share during 'cancelling' without decrementing splitCreatedCount (even for owner)
      for (const db of [mgrDb, adminDb, ownerDb]) {
        await assertFails(deleteDoc(doc(db, 'charges', share1A)));
      }

      // Denied: deleting share during 'cancelling' WITH decrement but WITHOUT reversing applied credit
      await assertFails(runTransaction(mgrDb, async (tx) => {
        const origRef = doc(mgrDb, 'charges', 'chg_a');
        const shareRef = doc(mgrDb, 'charges', share1A);
        await Promise.all([tx.get(origRef), tx.get(shareRef)]);
        tx.delete(shareRef);
        tx.update(origRef, {
          splitCreatedCount: 1,
          splitLastShareId: share1A,
          updatedAt: serverTimestamp(),
        });
      }));

      // Half-finished cancel: remove share1A with credit reversal (count 2 -> 1, lease_a credit 0 -> 1000)
      await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const origRef = doc(mgrDb, 'charges', 'chg_a');
        const shareRef = doc(mgrDb, 'charges', share1A);
        const leaseRef = doc(mgrDb, 'leases', 'lease_a');
        await Promise.all([tx.get(origRef), tx.get(shareRef), tx.get(leaseRef)]);
        tx.set(doc(mgrDb, 'creditReversals', rev1A), {
          id: rev1A,
          propertyId: 'prop_a',
          leaseId: 'lease_a',
          originalChargeId: 'chg_a',
          shareChargeId: share1A,
          creditDeductionId: ded1A,
          tenantUid: 'tenant_a',
          amount: 1000,
          currency: 'PHP',
          reason: 'Cancelled unfinished equal split',
          reversedDate: '2026-12-29',
          reversedByUid: 'mgr_a',
          reversedByName: 'Manager A',
          createdAt: serverTimestamp(),
        });
        tx.update(leaseRef, {
          creditBalance: 1000,
          lastCreditReversalId: rev1A,
          updatedAt: serverTimestamp(),
        });
        tx.delete(shareRef);
        tx.update(origRef, {
          splitCreatedCount: 1,
          splitLastShareId: share1A,
          updatedAt: serverTimestamp(),
        });
      }));

      // Tenant A can read their own reversal record; reversal is immutable (cannot update/delete)
      await assertSucceeds(getDoc(doc(tenantADb, 'creditReversals', rev1A)));
      await assertFails(updateDoc(doc(ownerDb, 'creditReversals', rev1A), { reason: 'tampered' }));
      await assertFails(deleteDoc(doc(ownerDb, 'creditReversals', rev1A)));

      // Denied: unlocking original bill while splitCreatedCount is still 1 (half-finished cancel)
      await assertFails(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        splitPlanJson: '',
        splitState: '',
        splitAttemptId: '',
        splitTotalShares: deleteField(),
        splitCreatedCount: 0,
        splitLastShareId: '',
        updatedAt: serverTimestamp(),
      }));

      // Denied: reversing the same deduction (ded1A / rev1A) a second time
      await assertFails(setDoc(doc(mgrDb, 'creditReversals', rev1A), {
        id: rev1A,
        propertyId: 'prop_a',
        leaseId: 'lease_a',
        originalChargeId: 'chg_a',
        shareChargeId: share1A,
        creditDeductionId: ded1A,
        tenantUid: 'tenant_a',
        amount: 1000,
        currency: 'PHP',
        reason: 'Double reversal attempt',
        reversedDate: '2026-12-29',
        reversedByUid: 'mgr_a',
        reversedByName: 'Manager A',
        createdAt: serverTimestamp(),
      }));
      await assertFails(updateDoc(doc(ownerDb, 'leases', 'lease_a'), {
        creditBalance: 2000,
        lastCreditReversalId: rev1A,
        updatedAt: serverTimestamp(),
      }));

      // Retry cancel finishes share1B (skips missing share1A, restores lease_a2 credit 0 -> 2000, count 1 -> 0)
      await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const origRef = doc(mgrDb, 'charges', 'chg_a');
        const shareRef = doc(mgrDb, 'charges', share1B);
        const leaseRef = doc(mgrDb, 'leases', 'lease_a2');
        await Promise.all([tx.get(origRef), tx.get(shareRef), tx.get(leaseRef)]);
        tx.set(doc(mgrDb, 'creditReversals', rev1B), {
          id: rev1B,
          propertyId: 'prop_a',
          leaseId: 'lease_a2',
          originalChargeId: 'chg_a',
          shareChargeId: share1B,
          creditDeductionId: ded1B,
          tenantUid: 'tenant_b',
          amount: 2000,
          currency: 'PHP',
          reason: 'Cancelled unfinished equal split',
          reversedDate: '2026-12-29',
          reversedByUid: 'mgr_a',
          reversedByName: 'Manager A',
          createdAt: serverTimestamp(),
        });
        tx.update(leaseRef, {
          creditBalance: 2000,
          lastCreditReversalId: rev1B,
          updatedAt: serverTimestamp(),
        });
        tx.delete(shareRef);
        tx.update(origRef, {
          splitCreatedCount: 0,
          splitLastShareId: share1B,
          updatedAt: serverTimestamp(),
        });
      }));

      // Unlock original bill now that splitCreatedCount == 0
      await assertSucceeds(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        splitPlanJson: '',
        splitState: '',
        splitAttemptId: '',
        splitTotalShares: deleteField(),
        splitCreatedCount: 0,
        splitLastShareId: '',
        updatedAt: serverTimestamp(),
      }));

      // Split again (Attempt 2) with a brand-new attemptId and credit -> succeeds cleanly!
      const attempt2 = 'a_try2';
      const plan2Json = JSON.stringify({
        attemptId: attempt2,
        leaseIds: ['lease_a', 'lease_a2'],
        amounts: [5000, 5000],
        notifyTenants: false,
      });
      await assertSucceeds(updateDoc(doc(mgrDb, 'charges', 'chg_a'), {
        splitPlanJson: plan2Json,
        splitAttemptId: attempt2,
        splitState: 'splitting',
        splitTotalShares: 2,
        splitCreatedCount: 0,
        splitLastShareId: '',
        updatedAt: serverTimestamp(),
      }));
      const share2A = `split_chg_a_${attempt2}_lease_a`;
      const share2B = `split_chg_a_${attempt2}_lease_a2`;
      await createShareWithCredit('chg_a', share2A, 'lease_a', 'tenant_a', 'Unit 101', 1000, 1000, 0);
      await createShareWithCredit('chg_a', share2B, 'lease_a2', 'tenant_b', 'Unit 102', 2000, 2000, 1);
      await assertSucceeds(deleteDoc(doc(mgrDb, 'charges', 'chg_a')));

      // Property deletion with unfinished split original + its share in the SAME final batch succeeds!
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'charges', 'chg_pb_orig'), makeCharge({
          id: 'chg_pb_orig',
          propertyId: 'prop_b',
          propertyName: 'Cedar B',
          leaseId: 'lease_b',
          tenantUid: 'tenant_b',
          tenantEmail: 'tenantb@example.com',
          tenantName: 'Tenant B',
          splitPlanJson: plan2Json,
          splitAttemptId: attempt2,
          splitState: 'splitting',
          splitTotalShares: 2,
          splitCreatedCount: 1,
          splitLastShareId: 'split_chg_pb_orig_a_try2_lease_b',
        }));
        await setDoc(doc(db, 'charges', 'split_chg_pb_orig_a_try2_lease_b'), makeCharge({
          id: 'split_chg_pb_orig_a_try2_lease_b',
          propertyId: 'prop_b',
          propertyName: 'Cedar B',
          leaseId: 'lease_b',
          tenantUid: 'tenant_b',
          tenantEmail: 'tenantb@example.com',
          tenantName: 'Tenant B',
          amount: 5000,
          splitFromChargeId: 'chg_pb_orig',
        }));
      });
      await assertFails(deleteDoc(doc(ownerDb, 'charges', 'split_chg_pb_orig_a_try2_lease_b')));
      const delPropBatch = writeBatch(ownerDb);
      delPropBatch.delete(doc(ownerDb, 'charges', 'chg_pb_orig'));
      delPropBatch.delete(doc(ownerDb, 'charges', 'split_chg_pb_orig_a_try2_lease_b'));
      delPropBatch.delete(doc(ownerDb, 'properties', 'prop_b'));
      await assertSucceeds(delPropBatch.commit());
    });

    it('blocks non-overpayment lease credit bumps, two payments/deductions against one balance change, unrelated pairings, and old pending proof reuse', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const tenantDb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'leases', 'lease_a2'), makeLease({
          id: 'lease_a2',
          propertyId: 'prop_a',
          unitLabel: 'Unit 102',
          tenantUid: 'tenant_b',
          tenantEmail: 'tenantb@example.com',
          tenantName: 'Tenant B',
          creditBalance: 2000,
        }));
        await updateDoc(doc(db, 'leases', 'lease_a'), { creditBalance: 2000 });
        await setDoc(doc(db, 'charges', 'chg_neg_nonover'), makeCharge({ id: 'chg_neg_nonover', amount: 10000, amountPaid: 0, balance: 10000 }));
        await setDoc(doc(db, 'payments', 'pay_neg_nonover'), makePayment({
          id: 'pay_neg_nonover',
          chargeId: 'chg_neg_nonover',
          amount: 10000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        await setDoc(doc(db, 'charges', 'chg_neg_two_a'), makeCharge({ id: 'chg_neg_two_a', amount: 1000, amountPaid: 0, balance: 1000 }));
        await setDoc(doc(db, 'charges', 'chg_neg_two_b'), makeCharge({ id: 'chg_neg_two_b', amount: 1000, amountPaid: 0, balance: 1000 }));
        await setDoc(doc(db, 'payments', 'pay_neg_pair_1'), makePayment({
          id: 'pay_neg_pair_1',
          chargeId: 'chg_neg_two_a',
          amount: 1500,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        await setDoc(doc(db, 'payments', 'pay_neg_pair_2'), makePayment({
          id: 'pay_neg_pair_2',
          chargeId: 'chg_neg_two_b',
          amount: 1500,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        await setDoc(doc(db, 'charges', 'chg_neg_two_pay'), makeCharge({ id: 'chg_neg_two_pay', amount: 10000, amountPaid: 0, balance: 10000 }));
        await setDoc(doc(db, 'payments', 'pay_neg_chg_1'), makePayment({
          id: 'pay_neg_chg_1',
          chargeId: 'chg_neg_two_pay',
          amount: 3000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        await setDoc(doc(db, 'payments', 'pay_neg_chg_2'), makePayment({
          id: 'pay_neg_chg_2',
          chargeId: 'chg_neg_two_pay',
          amount: 3000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        await setDoc(doc(db, 'charges', 'chg_neg_ded_1'), makeCharge({ id: 'chg_neg_ded_1', amount: 1000, amountPaid: 0, balance: 1000 }));
        await setDoc(doc(db, 'charges', 'chg_neg_ded_2'), makeCharge({ id: 'chg_neg_ded_2', amount: 1000, amountPaid: 0, balance: 1000 }));
        await setDoc(doc(db, 'charges', 'chg_neg_unrel_a'), makeCharge({ id: 'chg_neg_unrel_a', amount: 5000, amountPaid: 0, balance: 5000 }));
        await setDoc(doc(db, 'charges', 'chg_neg_unrel_b'), makeCharge({ id: 'chg_neg_unrel_b', amount: 5000, amountPaid: 0, balance: 5000 }));
        await setDoc(doc(db, 'payments', 'pay_neg_unrel_a'), makePayment({
          id: 'pay_neg_unrel_a',
          chargeId: 'chg_neg_unrel_a',
          amount: 6000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
        await setDoc(doc(db, 'charges', 'chg_neg_pending'), makeCharge({ id: 'chg_neg_pending', amount: 5000, amountPaid: 0, balance: 5000 }));
        await setDoc(doc(db, 'payments', 'pay_neg_old_pending'), makePayment({
          id: 'pay_neg_old_pending',
          chargeId: 'chg_neg_pending',
          amount: 5000,
          status: 'pending',
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        }));
      });

      // 1) Denied: accept a non-overpayment (creditAmount: 0) while raising lease creditBalance
      const nonOverBatch = writeBatch(mgrDb);
      nonOverBatch.update(doc(mgrDb, 'payments', 'pay_neg_nonover'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 0,
        receiptNumber: receiptNumberFor('pay_neg_nonover'),
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      nonOverBatch.update(doc(mgrDb, 'charges', 'chg_neg_nonover'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_neg_nonover',
        updatedAt: serverTimestamp(),
      });
      nonOverBatch.set(doc(mgrDb, 'receipts', 'pay_neg_nonover'), makeReceiptDoc({
        paymentId: 'pay_neg_nonover',
        chargeId: 'chg_neg_nonover',
        amount: 10000,
        appliedAmount: 10000,
        creditAdded: 0,
        remainingBalance: 0,
      }));
      nonOverBatch.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 4000,
        lastCreditPaymentId: 'pay_neg_nonover',
        updatedAt: serverTimestamp(),
      });
      await assertFails(nonOverBatch.commit());

      // 1b) Denied: manual non-overpayment create while raising lease creditBalance
      const manualNonOverBatch = writeBatch(mgrDb);
      manualNonOverBatch.set(doc(mgrDb, 'payments', 'pay_neg_man_nonover'), makePayment({
        id: 'pay_neg_man_nonover',
        chargeId: 'chg_neg_nonover',
        amount: 10000,
        appliedAmount: 10000,
        creditAmount: 0,
        status: 'accepted',
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        receiptNumber: receiptNumberFor('pay_neg_man_nonover'),
      }));
      manualNonOverBatch.update(doc(mgrDb, 'charges', 'chg_neg_nonover'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        latestPaymentId: 'pay_neg_man_nonover',
        updatedAt: serverTimestamp(),
      });
      manualNonOverBatch.set(doc(mgrDb, 'receipts', 'pay_neg_man_nonover'), makeReceiptDoc({
        paymentId: 'pay_neg_man_nonover',
        chargeId: 'chg_neg_nonover',
        amount: 10000,
        appliedAmount: 10000,
        creditAdded: 0,
        remainingBalance: 0,
        isManual: true,
      }));
      manualNonOverBatch.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 3000,
        lastCreditPaymentId: 'pay_neg_man_nonover',
        updatedAt: serverTimestamp(),
      });
      await assertFails(manualNonOverBatch.commit());

      // 2a) Denied: two overpayments against one lease creditBalance increase
      const twoPayLeaseBatch = writeBatch(mgrDb);
      twoPayLeaseBatch.update(doc(mgrDb, 'payments', 'pay_neg_pair_1'), {
        status: 'accepted',
        appliedAmount: 1000,
        creditAmount: 500,
        receiptNumber: receiptNumberFor('pay_neg_pair_1'),
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      twoPayLeaseBatch.update(doc(mgrDb, 'charges', 'chg_neg_two_a'), {
        status: 'paid',
        amountPaid: 1000,
        balance: 0,
        latestPaymentId: 'pay_neg_pair_1',
        updatedAt: serverTimestamp(),
      });
      twoPayLeaseBatch.set(doc(mgrDb, 'receipts', 'pay_neg_pair_1'), makeReceiptDoc({
        paymentId: 'pay_neg_pair_1',
        chargeId: 'chg_neg_two_a',
        amount: 1500,
        appliedAmount: 1000,
        creditAdded: 500,
        remainingBalance: 0,
      }));
      twoPayLeaseBatch.update(doc(mgrDb, 'payments', 'pay_neg_pair_2'), {
        status: 'accepted',
        appliedAmount: 1000,
        creditAmount: 500,
        receiptNumber: receiptNumberFor('pay_neg_pair_2'),
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      twoPayLeaseBatch.update(doc(mgrDb, 'charges', 'chg_neg_two_b'), {
        status: 'paid',
        amountPaid: 1000,
        balance: 0,
        latestPaymentId: 'pay_neg_pair_2',
        updatedAt: serverTimestamp(),
      });
      twoPayLeaseBatch.set(doc(mgrDb, 'receipts', 'pay_neg_pair_2'), makeReceiptDoc({
        paymentId: 'pay_neg_pair_2',
        chargeId: 'chg_neg_two_b',
        amount: 1500,
        appliedAmount: 1000,
        creditAdded: 500,
        remainingBalance: 0,
      }));
      twoPayLeaseBatch.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 2500,
        lastCreditPaymentId: 'pay_neg_pair_1',
        updatedAt: serverTimestamp(),
      });
      await assertFails(twoPayLeaseBatch.commit());

      // 2b) Denied: two payments against one charge balance change
      const twoPayChgBatch = writeBatch(mgrDb);
      twoPayChgBatch.update(doc(mgrDb, 'payments', 'pay_neg_chg_1'), {
        status: 'accepted',
        appliedAmount: 3000,
        creditAmount: 0,
        receiptNumber: receiptNumberFor('pay_neg_chg_1'),
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      twoPayChgBatch.update(doc(mgrDb, 'payments', 'pay_neg_chg_2'), {
        status: 'accepted',
        appliedAmount: 3000,
        creditAmount: 0,
        receiptNumber: receiptNumberFor('pay_neg_chg_2'),
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      twoPayChgBatch.update(doc(mgrDb, 'charges', 'chg_neg_two_pay'), {
        status: 'partially_paid',
        amountPaid: 3000,
        balance: 7000,
        latestPaymentId: 'pay_neg_chg_1',
        updatedAt: serverTimestamp(),
      });
      twoPayChgBatch.set(doc(mgrDb, 'receipts', 'pay_neg_chg_1'), makeReceiptDoc({
        paymentId: 'pay_neg_chg_1',
        chargeId: 'chg_neg_two_pay',
        amount: 3000,
        appliedAmount: 3000,
        creditAdded: 0,
        remainingBalance: 7000,
      }));
      twoPayChgBatch.set(doc(mgrDb, 'receipts', 'pay_neg_chg_2'), makeReceiptDoc({
        paymentId: 'pay_neg_chg_2',
        chargeId: 'chg_neg_two_pay',
        amount: 3000,
        appliedAmount: 3000,
        creditAdded: 0,
        remainingBalance: 7000,
      }));
      await assertFails(twoPayChgBatch.commit());

      // 2c) Denied: two credit deductions against one lease creditBalance decrease
      const twoDedBatch = writeBatch(mgrDb);
      twoDedBatch.set(doc(mgrDb, 'creditDeductions', 'cred_neg_1'), {
        id: 'cred_neg_1',
        propertyId: 'prop_a',
        leaseId: 'lease_a',
        chargeId: 'chg_neg_ded_1',
        chargeTitle: 'Bill 1',
        unitLabel: 'Unit 101',
        tenantUid: 'tenant_a',
        tenantName: 'Tenant A',
        tenantEmail: 'tenanta@example.com',
        amount: 1000,
        currency: 'PHP',
        source: 'manual_apply',
        appliedDate: '2026-12-29',
        appliedByUid: 'mgr_a',
        appliedByName: 'Manager A',
        createdAt: serverTimestamp(),
      });
      twoDedBatch.set(doc(mgrDb, 'creditDeductions', 'cred_neg_2'), {
        id: 'cred_neg_2',
        propertyId: 'prop_a',
        leaseId: 'lease_a',
        chargeId: 'chg_neg_ded_2',
        chargeTitle: 'Bill 2',
        unitLabel: 'Unit 101',
        tenantUid: 'tenant_a',
        tenantName: 'Tenant A',
        tenantEmail: 'tenanta@example.com',
        amount: 1000,
        currency: 'PHP',
        source: 'manual_apply',
        appliedDate: '2026-12-29',
        appliedByUid: 'mgr_a',
        appliedByName: 'Manager A',
        createdAt: serverTimestamp(),
      });
      twoDedBatch.update(doc(mgrDb, 'charges', 'chg_neg_ded_1'), {
        amountPaid: 1000,
        creditApplied: 1000,
        balance: 0,
        status: 'paid',
        latestCreditDeductionId: 'cred_neg_1',
        updatedAt: serverTimestamp(),
      });
      twoDedBatch.update(doc(mgrDb, 'charges', 'chg_neg_ded_2'), {
        amountPaid: 1000,
        creditApplied: 1000,
        balance: 0,
        status: 'paid',
        latestCreditDeductionId: 'cred_neg_2',
        updatedAt: serverTimestamp(),
      });
      twoDedBatch.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 1000,
        lastCreditDeductionId: 'cred_neg_1',
        updatedAt: serverTimestamp(),
      });
      await assertFails(twoDedBatch.commit());

      // 3a) Denied: charge update paired with an unrelated payment (wrong chargeId)
      const unrelPayChgBatch = writeBatch(mgrDb);
      unrelPayChgBatch.update(doc(mgrDb, 'payments', 'pay_neg_unrel_a'), {
        status: 'accepted',
        appliedAmount: 5000,
        creditAmount: 1000,
        receiptNumber: receiptNumberFor('pay_neg_unrel_a'),
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      unrelPayChgBatch.update(doc(mgrDb, 'charges', 'chg_neg_unrel_b'), {
        status: 'paid',
        amountPaid: 5000,
        balance: 0,
        latestPaymentId: 'pay_neg_unrel_a',
        updatedAt: serverTimestamp(),
      });
      unrelPayChgBatch.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 3000,
        lastCreditPaymentId: 'pay_neg_unrel_a',
        updatedAt: serverTimestamp(),
      });
      unrelPayChgBatch.set(doc(mgrDb, 'receipts', 'pay_neg_unrel_a'), makeReceiptDoc({
        paymentId: 'pay_neg_unrel_a',
        chargeId: 'chg_neg_unrel_a',
        amount: 6000,
        appliedAmount: 5000,
        creditAdded: 1000,
        remainingBalance: 0,
      }));
      await assertFails(unrelPayChgBatch.commit());

      // 3b) Denied: lease credit increase paired with an unrelated overpayment (wrong leaseId)
      const unrelPayLeaseBatch = writeBatch(mgrDb);
      unrelPayLeaseBatch.update(doc(mgrDb, 'payments', 'pay_neg_unrel_a'), {
        status: 'accepted',
        appliedAmount: 5000,
        creditAmount: 1000,
        receiptNumber: receiptNumberFor('pay_neg_unrel_a'),
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      unrelPayLeaseBatch.update(doc(mgrDb, 'charges', 'chg_neg_unrel_a'), {
        status: 'paid',
        amountPaid: 5000,
        balance: 0,
        latestPaymentId: 'pay_neg_unrel_a',
        updatedAt: serverTimestamp(),
      });
      unrelPayLeaseBatch.update(doc(mgrDb, 'leases', 'lease_a2'), {
        creditBalance: 3000,
        lastCreditPaymentId: 'pay_neg_unrel_a',
        updatedAt: serverTimestamp(),
      });
      unrelPayLeaseBatch.set(doc(mgrDb, 'receipts', 'pay_neg_unrel_a'), makeReceiptDoc({
        paymentId: 'pay_neg_unrel_a',
        chargeId: 'chg_neg_unrel_a',
        amount: 6000,
        appliedAmount: 5000,
        creditAdded: 1000,
        remainingBalance: 0,
      }));
      await assertFails(unrelPayLeaseBatch.commit());

      // 3c) Denied: charge update paired with an unrelated credit deduction (wrong chargeId)
      const unrelDedChgBatch = writeBatch(mgrDb);
      unrelDedChgBatch.set(doc(mgrDb, 'creditDeductions', 'cred_neg_unrel_a'), {
        id: 'cred_neg_unrel_a',
        propertyId: 'prop_a',
        leaseId: 'lease_a',
        chargeId: 'chg_neg_unrel_a',
        chargeTitle: 'Unrelated A',
        unitLabel: 'Unit 101',
        tenantUid: 'tenant_a',
        tenantName: 'Tenant A',
        tenantEmail: 'tenanta@example.com',
        amount: 1000,
        currency: 'PHP',
        source: 'manual_apply',
        appliedDate: '2026-12-29',
        appliedByUid: 'mgr_a',
        appliedByName: 'Manager A',
        createdAt: serverTimestamp(),
      });
      unrelDedChgBatch.update(doc(mgrDb, 'charges', 'chg_neg_unrel_b'), {
        amountPaid: 1000,
        creditApplied: 1000,
        balance: 4000,
        status: 'partially_paid',
        latestCreditDeductionId: 'cred_neg_unrel_a',
        updatedAt: serverTimestamp(),
      });
      unrelDedChgBatch.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 1000,
        lastCreditDeductionId: 'cred_neg_unrel_a',
        updatedAt: serverTimestamp(),
      });
      await assertFails(unrelDedChgBatch.commit());

      // 3d) Denied: lease credit decrease paired with an unrelated credit deduction (wrong leaseId)
      const unrelDedLeaseBatch = writeBatch(mgrDb);
      unrelDedLeaseBatch.set(doc(mgrDb, 'creditDeductions', 'cred_neg_unrel_lease'), {
        id: 'cred_neg_unrel_lease',
        propertyId: 'prop_a',
        leaseId: 'lease_a',
        chargeId: 'chg_neg_unrel_a',
        chargeTitle: 'Unrelated Lease A',
        unitLabel: 'Unit 101',
        tenantUid: 'tenant_a',
        tenantName: 'Tenant A',
        tenantEmail: 'tenanta@example.com',
        amount: 1000,
        currency: 'PHP',
        source: 'manual_apply',
        appliedDate: '2026-12-29',
        appliedByUid: 'mgr_a',
        appliedByName: 'Manager A',
        createdAt: serverTimestamp(),
      });
      unrelDedLeaseBatch.update(doc(mgrDb, 'charges', 'chg_neg_unrel_a'), {
        amountPaid: 1000,
        creditApplied: 1000,
        balance: 4000,
        status: 'partially_paid',
        latestCreditDeductionId: 'cred_neg_unrel_lease',
        updatedAt: serverTimestamp(),
      });
      unrelDedLeaseBatch.update(doc(mgrDb, 'leases', 'lease_a2'), {
        creditBalance: 1000,
        lastCreditDeductionId: 'cred_neg_unrel_lease',
        updatedAt: serverTimestamp(),
      });
      await assertFails(unrelDedLeaseBatch.commit());

      // 4) Denied: tenant pending_verification handshake pointing at an already-existing pending payment
      await assertFails(updateDoc(doc(tenantDb, 'charges', 'chg_neg_pending'), {
        status: 'pending_verification',
        latestPaymentId: 'pay_neg_old_pending',
        updatedAt: serverTimestamp(),
      }));
    });
  });
});
