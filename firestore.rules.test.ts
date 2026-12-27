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

  describe('10. Phase 5 PDF payment receipts & counters', () => {
    const PROP_1 = 'prop_9f3c2a1b4d8e7f';
    const PROP_2 = 'prop_2a7e8b1c9d4f6a';
    const CODE_1 = '9F3C2A1B';
    const CODE_2 = '2A7E8B1C';
    const YEAR = 2026;
    const ISSUED = '2026-12-27';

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
          latestPaymentId: 'pay_p1_1',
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
          latestPaymentId: 'pay_p1_2',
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
          latestPaymentId: 'pay_p2_1',
        }));
        await setDoc(doc(db, 'payments', 'pay_p1_1'), makePayment({
          id: 'pay_p1_1',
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
        await setDoc(doc(db, 'payments', 'pay_p1_2'), makePayment({
          id: 'pay_p1_2',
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
        await setDoc(doc(db, 'payments', 'pay_p2_1'), makePayment({
          id: 'pay_p2_1',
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
        id: 'pay_p1_1',
        receiptNumber: `RCP-${CODE_1}-${YEAR}-0001`,
        paymentId: 'pay_p1_1',
        year: YEAR,
        sequenceNumber: 1,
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
        code: string;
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
        const counterRef = doc(db, 'receiptCounters', `${opts.propertyId}_${YEAR}`);
        const [paySnap, chgSnap, leaseSnap, counterSnap] = await Promise.all([
          tx.get(payRef),
          tx.get(chgRef),
          tx.get(leaseRef),
          tx.get(counterRef),
        ]);
        if (!paySnap.exists() || paySnap.data().status !== 'pending') {
          throw new Error('Payment already reviewed');
        }
        const prevSeq = counterSnap.exists() ? Number(counterSnap.data().lastNumber) : 0;
        const nextSeq = prevSeq + 1;
        const seqStr = String(nextSeq).padStart(4, '0');
        const receiptNumber = `RCP-${opts.code}-${YEAR}-${seqStr}`;
        const paid = Number(chgSnap.data()?.amountPaid ?? 0);
        const balance = Math.max(0, opts.chargeAmount - paid);
        const applied = Math.min(opts.amount, balance);
        const credit = Math.max(0, opts.amount - balance);
        const nextPaid = paid + applied;
        const nextBal = Math.max(0, opts.chargeAmount - nextPaid);

        const counterPayload = {
          propertyId: opts.propertyId,
          year: YEAR,
          lastNumber: nextSeq,
          lastPaymentId: opts.paymentId,
          lastReceiptNumber: receiptNumber,
          updatedAt: serverTimestamp(),
        };
        if (counterSnap.exists()) tx.update(counterRef, counterPayload);
        else tx.set(counterRef, counterPayload);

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
          updatedAt: serverTimestamp(),
        });
        if (credit > 0 && leaseSnap.exists()) {
          tx.update(leaseRef, {
            creditBalance: Number(leaseSnap.data().creditBalance ?? 0) + credit,
            updatedAt: serverTimestamp(),
          });
        }
        tx.set(doc(db, 'receipts', opts.paymentId), makeReceiptDoc({
          id: opts.paymentId,
          receiptNumber,
          paymentId: opts.paymentId,
          sequenceNumber: nextSeq,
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

    it('issues sequential receipts per property with 8-char code for proof accept and manual payment, and isolates two properties', async () => {
      await seedReceiptFixtures();
      const mgrADb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const mgrBDb = testEnv.authenticatedContext('mgr_b', { email: 'mgrb@example.com', email_verified: true }).firestore();
      const tenantADb = testEnv.authenticatedContext('tenant_a', { email: 'tenanta@example.com', email_verified: true }).firestore();
      const tenantBDb = testEnv.authenticatedContext('tenant_b', { email: 'tenantb@example.com', email_verified: true }).firestore();

      // Property 1 proof acceptance with overpayment -> 0001
      const r1 = await assertSucceeds(acceptWithReceiptTx(mgrADb, {
        paymentId: 'pay_p1_1',
        chargeId: 'chg_p1_1',
        leaseId: 'lease_p1',
        propertyId: PROP_1,
        propertyName: 'Pinewood Residences',
        code: CODE_1,
        tenantUid: 'tenant_a',
        tenantName: 'Tenant A',
        billTitle: 'December Rent 1',
        amount: 12000,
        chargeAmount: 10000,
        reviewerUid: 'mgr_a',
        reviewerName: 'Manager A',
      }));
      assert.equal(r1, `RCP-${CODE_1}-${YEAR}-0001`);

      // Property 1 manual payment -> 0002
      const r2 = await assertSucceeds(runTransaction(mgrADb, async (tx) => {
        const counterRef = doc(mgrADb, 'receiptCounters', `${PROP_1}_${YEAR}`);
        const counterSnap = await tx.get(counterRef);
        const nextSeq = Number(counterSnap.data()!.lastNumber) + 1;
        const receiptNumber = `RCP-${CODE_1}-${YEAR}-${String(nextSeq).padStart(4, '0')}`;
        tx.update(counterRef, {
          propertyId: PROP_1,
          year: YEAR,
          lastNumber: nextSeq,
          lastPaymentId: 'pay_p1_manual',
          lastReceiptNumber: receiptNumber,
          updatedAt: serverTimestamp(),
        });
        tx.set(doc(mgrADb, 'payments', 'pay_p1_manual'), makePayment({
          id: 'pay_p1_manual',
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
          receiptNumber,
        }));
        tx.update(doc(mgrADb, 'charges', 'chg_p1_manual'), {
          status: 'paid',
          amountPaid: 2500,
          balance: 0,
          latestPaymentId: 'pay_p1_manual',
          updatedAt: serverTimestamp(),
        });
        tx.set(doc(mgrADb, 'receipts', 'pay_p1_manual'), makeReceiptDoc({
          id: 'pay_p1_manual',
          receiptNumber,
          paymentId: 'pay_p1_manual',
          sequenceNumber: nextSeq,
          chargeId: 'chg_p1_manual',
          billTitle: 'Parking Fee',
          amount: 2500,
          appliedAmount: 2500,
          creditAdded: 0,
          remainingBalance: 0,
          isManual: true,
        }));
        return receiptNumber;
      }));
      assert.equal(r2, `RCP-${CODE_1}-${YEAR}-0002`);

      // Property 2 starts its own independent sequence at 0001
      const rB = await assertSucceeds(acceptWithReceiptTx(mgrBDb, {
        paymentId: 'pay_p2_1',
        chargeId: 'chg_p2_1',
        leaseId: 'lease_p2',
        propertyId: PROP_2,
        propertyName: 'Cedar Park Flats',
        code: CODE_2,
        tenantUid: 'tenant_b',
        tenantName: 'Tenant B',
        billTitle: 'December Rent B',
        amount: 8000,
        chargeAmount: 8000,
        reviewerUid: 'mgr_b',
        reviewerName: 'Manager B',
      }));
      assert.equal(rB, `RCP-${CODE_2}-${YEAR}-0001`);

      // Tenant isolation: tenant_a reads own receipt only; tenant_b reads own only
      await assertSucceeds(getDoc(doc(tenantADb, 'receipts', 'pay_p1_1')));
      await assertSucceeds(getDocs(query(collection(tenantADb, 'receipts'), where('tenantUid', '==', 'tenant_a'))));
      await assertFails(getDoc(doc(tenantADb, 'receipts', 'pay_p2_1')));
      await assertFails(getDoc(doc(tenantBDb, 'receipts', 'pay_p1_1')));
      await assertFails(getDoc(doc(tenantADb, 'receiptCounters', `${PROP_1}_${YEAR}`)));

      // Manager isolation: mgr_a cannot read PROP_2 receipt or counter, and cannot list counters
      await assertFails(getDoc(doc(mgrADb, 'receipts', 'pay_p2_1')));
      await assertFails(getDoc(doc(mgrADb, 'receiptCounters', `${PROP_2}_${YEAR}`)));
      await assertFails(getDocs(collection(mgrADb, 'receiptCounters')));
      await assertFails(getDoc(doc(mgrADb, 'receiptCounters', `${PROP_2}_2027`)));
    });

    it('handles two staff accepting different payments and the same payment concurrently without duplicate numbers', async () => {
      await seedReceiptFixtures();
      const mgrADb = testEnv.authenticatedContext('mgr_a', { email: 'mgra@example.com', email_verified: true }).firestore();
      const ownerDb = testEnv.authenticatedContext('owner_uid', { email: 'ronmangalindan25@gmail.com', email_verified: true }).firestore();

      // Two staff concurrently accept two different pending payments on the same property
      const [num1, num2] = await Promise.all([
        acceptWithReceiptTx(mgrADb, {
          paymentId: 'pay_p1_1',
          chargeId: 'chg_p1_1',
          leaseId: 'lease_p1',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          code: CODE_1,
          tenantUid: 'tenant_a',
          tenantName: 'Tenant A',
          billTitle: 'December Rent 1',
          amount: 12000,
          chargeAmount: 10000,
          reviewerUid: 'mgr_a',
          reviewerName: 'Manager A',
        }),
        acceptWithReceiptTx(ownerDb, {
          paymentId: 'pay_p1_2',
          chargeId: 'chg_p1_2',
          leaseId: 'lease_p1',
          propertyId: PROP_1,
          propertyName: 'Pinewood Residences',
          code: CODE_1,
          tenantUid: 'tenant_a',
          tenantName: 'Tenant A',
          billTitle: 'December Rent 2',
          amount: 5000,
          chargeAmount: 5000,
          reviewerUid: 'owner_uid',
          reviewerName: 'Owner',
        }),
      ]);

      const issuedNumbers = new Set([num1, num2]);
      assert.equal(issuedNumbers.size, 2);
      assert.ok(issuedNumbers.has(`RCP-${CODE_1}-${YEAR}-0001`));
      assert.ok(issuedNumbers.has(`RCP-${CODE_1}-${YEAR}-0002`));

      // Two staff concurrently accepting the SAME pending payment on PROP_2 -> exactly one succeeds
      const race = await Promise.allSettled([
        acceptWithReceiptTx(ownerDb, {
          paymentId: 'pay_p2_1',
          chargeId: 'chg_p2_1',
          leaseId: 'lease_p2',
          propertyId: PROP_2,
          propertyName: 'Cedar Park Flats',
          code: CODE_2,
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
            paymentId: 'pay_p2_1',
            chargeId: 'chg_p2_1',
            leaseId: 'lease_p2',
            propertyId: PROP_2,
            propertyName: 'Cedar Park Flats',
            code: CODE_2,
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

    it('enforces payment receiptNumber lockstep, counter integrity, amount validation, and permanent retention', async () => {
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
        receiptNumber: `RCP-${CODE_1}-${YEAR}-0099`,
      })));

      // Denied: manual payment create with receiptNumber and NO receipt created
      await assertFails(setDoc(doc(mgrADb, 'payments', 'pay_manual_no_rcp'), makePayment({
        id: 'pay_manual_no_rcp',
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
        receiptNumber: `RCP-${CODE_1}-${YEAR}-0001`,
      })));

      // Denied: accepting a payment with receiptNumber and NO receipt created
      await assertFails(updateDoc(doc(mgrADb, 'payments', 'pay_p1_1'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 2000,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        receiptNumber: `RCP-${CODE_1}-${YEAR}-0001`,
        updatedAt: serverTimestamp(),
      }));

      // Denied: rejecting a payment with receiptNumber set
      await assertFails(updateDoc(doc(mgrADb, 'payments', 'pay_p1_1'), {
        status: 'rejected',
        appliedAmount: 0,
        creditAmount: 0,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: 'Blurry image',
        receiptNumber: `RCP-${CODE_1}-${YEAR}-0001`,
        updatedAt: serverTimestamp(),
      }));

      // Denied: bumping counter without creating a receipt
      await assertFails(setDoc(doc(mgrADb, 'receiptCounters', `${PROP_1}_${YEAR}`), {
        propertyId: PROP_1,
        year: YEAR,
        lastNumber: 1,
        lastPaymentId: 'pay_p1_1',
        lastReceiptNumber: `RCP-${CODE_1}-${YEAR}-0001`,
        updatedAt: serverTimestamp(),
      }));

      // Denied: receipt with wrong remainingBalance or creditAdded vs post-tx charge/payment
      const badBalBatch = writeBatch(mgrADb);
      badBalBatch.set(doc(mgrADb, 'receiptCounters', `${PROP_1}_${YEAR}`), {
        propertyId: PROP_1,
        year: YEAR,
        lastNumber: 1,
        lastPaymentId: 'pay_p1_1',
        lastReceiptNumber: `RCP-${CODE_1}-${YEAR}-0001`,
        updatedAt: serverTimestamp(),
      });
      badBalBatch.update(doc(mgrADb, 'payments', 'pay_p1_1'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 2000,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        receiptNumber: `RCP-${CODE_1}-${YEAR}-0001`,
        updatedAt: serverTimestamp(),
      });
      badBalBatch.update(doc(mgrADb, 'charges', 'chg_p1_1'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        updatedAt: serverTimestamp(),
      });
      badBalBatch.set(doc(mgrADb, 'receipts', 'pay_p1_1'), makeReceiptDoc({
        remainingBalance: 999, // Wrong!
      }));
      await assertFails(badBalBatch.commit());

      // Denied: mismatched payment.receiptNumber vs receipt.receiptNumber
      const badNumBatch = writeBatch(mgrADb);
      badNumBatch.set(doc(mgrADb, 'receiptCounters', `${PROP_1}_${YEAR}`), {
        propertyId: PROP_1,
        year: YEAR,
        lastNumber: 1,
        lastPaymentId: 'pay_p1_1',
        lastReceiptNumber: `RCP-${CODE_1}-${YEAR}-0001`,
        updatedAt: serverTimestamp(),
      });
      badNumBatch.update(doc(mgrADb, 'payments', 'pay_p1_1'), {
        status: 'accepted',
        appliedAmount: 10000,
        creditAmount: 2000,
        reviewedByUid: 'mgr_a',
        reviewedByName: 'Manager A',
        rejectionReason: '',
        receiptNumber: `RCP-${CODE_1}-${YEAR}-9999`, // Mismatch!
        updatedAt: serverTimestamp(),
      });
      badNumBatch.update(doc(mgrADb, 'charges', 'chg_p1_1'), {
        status: 'paid',
        amountPaid: 10000,
        balance: 0,
        updatedAt: serverTimestamp(),
      });
      badNumBatch.set(doc(mgrADb, 'receipts', 'pay_p1_1'), makeReceiptDoc());
      await assertFails(badNumBatch.commit());

      // Valid acceptance creates receipt 0001
      await assertSucceeds(acceptWithReceiptTx(mgrADb, {
        paymentId: 'pay_p1_1',
        chargeId: 'chg_p1_1',
        leaseId: 'lease_p1',
        propertyId: PROP_1,
        propertyName: 'Pinewood Residences',
        code: CODE_1,
        tenantUid: 'tenant_a',
        tenantName: 'Tenant A',
        billTitle: 'December Rent 1',
        amount: 12000,
        chargeAmount: 10000,
        reviewerUid: 'mgr_a',
        reviewerName: 'Manager A',
      }));

      // Denied: bumping counter pointing at an ALREADY existing receipt
      await assertFails(updateDoc(doc(mgrADb, 'receiptCounters', `${PROP_1}_${YEAR}`), {
        lastNumber: 2,
        lastPaymentId: 'pay_p1_1',
        lastReceiptNumber: `RCP-${CODE_1}-${YEAR}-0002`,
        updatedAt: serverTimestamp(),
      }));

      // Denied: skipping counter sequence (1 -> 3)
      await assertFails(updateDoc(doc(mgrADb, 'receiptCounters', `${PROP_1}_${YEAR}`), {
        lastNumber: 3,
        lastPaymentId: 'pay_p1_2',
        lastReceiptNumber: `RCP-${CODE_1}-${YEAR}-0003`,
        updatedAt: serverTimestamp(),
      }));

      // Denied: updating or deleting receipt or counter (even by owner)
      await assertFails(updateDoc(doc(ownerDb, 'receipts', 'pay_p1_1'), { notes: 'Tampered' }));
      await assertFails(deleteDoc(doc(ownerDb, 'receipts', 'pay_p1_1')));
      await assertFails(deleteDoc(doc(ownerDb, 'receiptCounters', `${PROP_1}_${YEAR}`)));

      // Deleting charge and property preserves the receipt and keeps it readable by owner & tenant
      await assertSucceeds(deleteDoc(doc(ownerDb, 'charges', 'chg_p1_1')));
      await assertSucceeds(deleteDoc(doc(ownerDb, 'properties', PROP_1)));
      await assertSucceeds(getDoc(doc(ownerDb, 'receipts', 'pay_p1_1')));
      await assertSucceeds(getDoc(doc(tenantADb, 'receipts', 'pay_p1_1')));
    });
  });
});
