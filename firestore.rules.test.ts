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
      const accept1 = writeBatch(mgrDb);
      accept1.update(doc(mgrDb, 'payments', 'pay_part_1'), {
        status: 'accepted',
        appliedAmount: 4000,
        creditAmount: 0,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      accept1.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'partially_paid',
        amountPaid: 4000,
        balance: 6000,
        updatedAt: serverTimestamp(),
      });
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

      const accept2 = writeBatch(mgrDb);
      accept2.update(doc(mgrDb, 'payments', 'pay_part_2'), {
        status: 'accepted',
        appliedAmount: 6000,
        creditAmount: 0,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      accept2.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        updatedAt: serverTimestamp(),
      });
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
      const acceptOver = writeBatch(mgrDb);
      acceptOver.update(doc(mgrDb, 'payments', 'pay_over_ok'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 2000,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      });
      acceptOver.update(doc(mgrDb, 'charges', 'chg_a'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        updatedAt: serverTimestamp(),
      });
      acceptOver.update(doc(mgrDb, 'leases', 'lease_a'), {
        creditBalance: 2000,
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(acceptOver.commit());
    });

    it('prevents two staff members (including owner) from reviewing the same pending payment twice', async () => {
      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();

      // Manager accepts the pending payment first
      await assertSucceeds(updateDoc(doc(mgrDb, 'payments', 'pay_existing_a'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 0,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        updatedAt: serverTimestamp(),
      }));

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

      // Owner can still delete a partially_paid charge when needed
      await assertSucceeds(updateDoc(doc(ownerDb, 'charges', 'chg_a'), {
        status: 'partially_paid',
        amountPaid: 2000,
        balance: 8000,
        updatedAt: serverTimestamp(),
      }));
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
        tx.update(leaseRef, { creditBalance: 0, updatedAt: serverTimestamp() });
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
        tx.update(leaseRef, { creditBalance: 800, updatedAt: serverTimestamp() });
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
          tx.update(leaseRef, { creditBalance: credit - applied, updatedAt: serverTimestamp() });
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

    it('consumes running credit across split bills in one transaction and never drops below zero', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'leases', 'lease_a'), { creditBalance: 2500 });
      });

      const mgrDb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();

      await assertSucceeds(runTransaction(mgrDb, async (tx) => {
        const origRef = doc(mgrDb, 'charges', 'chg_a');
        const leaseRef = doc(mgrDb, 'leases', 'lease_a');
        const [origSnap, leaseSnap] = await Promise.all([tx.get(origRef), tx.get(leaseRef)]);
        assert.equal(origSnap.exists(), true);
        let runningCredit = Number(leaseSnap.data()?.creditBalance ?? 0);

        tx.delete(origRef);

        const items = [
          { id: 'chg_split_1', title: 'Split Rent', amount: 1500 },
          { id: 'chg_split_2', title: 'Split Power', amount: 2000 },
          { id: 'chg_split_3', title: 'Split Water', amount: 500 },
        ];
        for (const item of items) {
          const applied = Math.min(runningCredit, item.amount);
          runningCredit -= applied;
          const balance = item.amount - applied;
          tx.set(doc(mgrDb, 'charges', item.id), {
            ...makeCharge({
              id: item.id,
              title: item.title,
              amount: item.amount,
              creditApplied: applied,
              amountPaid: applied,
              balance,
              status: balance === 0 ? 'paid' : applied > 0 ? 'partially_paid' : 'unpaid',
              createdByUid: 'mgr_a',
            }),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          if (applied > 0) {
            tx.set(doc(mgrDb, 'creditDeductions', `cr_${item.id}`), makeCreditDeduction({
              id: `cr_${item.id}`,
              chargeId: item.id,
              chargeTitle: item.title,
              amount: applied,
              source: 'auto_split_bill',
            }));
          }
        }
        tx.update(leaseRef, { creditBalance: runningCredit, updatedAt: serverTimestamp() });
      }));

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
          tx.update(leaseRef, { creditBalance: credit - applied, updatedAt: serverTimestamp() });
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
});
