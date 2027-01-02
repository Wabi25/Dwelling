import {
  collection,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  startAfter,
  where,
  type CollectionReference,
  type DocumentData,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { db } from '../firebase';
import type { Charge, ChargeCategory, Lease, Property, UserProfile } from '../types';
import { isManagerRole, isOwnerOrAdminRole, isStaffRole, normalizeEmail } from './format';
import {
  OPEN_CHARGE_STATUSES,
  computeWideMonthBounds,
  fetchAllPagesWithFetcher,
  getManagerAssignedIds,
  type FetchAllOptions,
} from './paginationCore';

export async function fetchAllDocsFromServer<T extends { id: string }>(
  colRef: CollectionReference<DocumentData>,
  baseConstraints: QueryConstraint[],
  options: FetchAllOptions = {},
): Promise<T[]> {
  return fetchAllPagesWithFetcher<T, QueryDocumentSnapshot<DocumentData>>(
    async (cursor, pageSize) => {
      const constraints: QueryConstraint[] = [...baseConstraints];
      if (cursor) {
        constraints.push(startAfter(cursor));
      }
      constraints.push(limit(pageSize));
      const snap = await getDocsFromServer(query(colRef, ...constraints));
      const items = snap.docs.map((d) => d.data() as T);
      const lastCursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
      return {
        items,
        lastCursor,
        rawCount: snap.docs.length,
      };
    },
    options,
  );
}

/**
 * Fetches every property accessible to `user` directly from the Firestore server.
 * Managers are strictly limited to properties containing their uid in `managerIds`.
 */
export async function fetchAllScopedPropertiesFromServer(
  user: UserProfile,
  options: FetchAllOptions = {},
): Promise<Property[]> {
  if (isOwnerOrAdminRole(user.role)) {
    return fetchAllDocsFromServer<Property>(
      collection(db, 'properties'),
      [orderBy('name', 'asc')],
      options,
    );
  }
  if (isManagerRole(user.role)) {
    return fetchAllDocsFromServer<Property>(
      collection(db, 'properties'),
      [where('managerIds', 'array-contains', user.uid), orderBy('name', 'asc')],
      options,
    );
  }
  return [];
}

/**
 * Fetches every active lease accessible to `user` (optionally scoped to one
 * `propertyId`) directly from the Firestore server.
 */
export async function fetchAllActiveLeasesFromServer(params: {
  user: UserProfile;
  propertyId?: string;
  options?: FetchAllOptions;
}): Promise<Lease[]> {
  const { user, propertyId, options } = params;
  const filterProp = propertyId && propertyId !== 'all' ? propertyId : null;
  const col = collection(db, 'leases');

  let all: Lease[];

  if (isOwnerOrAdminRole(user.role)) {
    const constraints: QueryConstraint[] = [];
    if (filterProp) constraints.push(where('propertyId', '==', filterProp));
    constraints.push(orderBy('unitLabel', 'asc'));
    all = await fetchAllDocsFromServer<Lease>(col, constraints, options);
  } else if (isManagerRole(user.role)) {
    const assigned = getManagerAssignedIds(user);
    if (assigned.length === 0) return [];
    if (filterProp) {
      if (!assigned.includes(filterProp)) {
        throw new Error('You are not assigned to this property.');
      }
      all = await fetchAllDocsFromServer<Lease>(
        col,
        [where('propertyId', '==', filterProp), orderBy('unitLabel', 'asc')],
        options,
      );
    } else {
      const buckets = await Promise.all(
        assigned.map((pid) =>
          fetchAllDocsFromServer<Lease>(
            col,
            [where('propertyId', '==', pid), orderBy('unitLabel', 'asc')],
            options,
          ),
        ),
      );
      const map = new Map<string, Lease>();
      for (const bucket of buckets) {
        for (const l of bucket) map.set(l.id, l);
      }
      all = Array.from(map.values());
    }
  } else {
    const email = normalizeEmail(user.email);
    all = await fetchAllDocsFromServer<Lease>(
      col,
      [where('tenantEmail', '==', email), orderBy('unitLabel', 'asc')],
      options,
    );
  }

  return all
    .filter((l) => l.status !== 'ended')
    .sort((a, b) => a.unitLabel.localeCompare(b.unitLabel) || a.id.localeCompare(b.id));
}

/**
 * Fetches all charges for a given category and billing month (using a widened
 * +/- 10 day window so legacy due dates adjusted around month edges are still
 * caught in duplicate checks) directly from the Firestore server.
 */
export async function fetchChargesForMonthFromServer(params: {
  user: UserProfile;
  propertyId?: string;
  category: ChargeCategory;
  monthKey: string;
  options?: FetchAllOptions;
}): Promise<Charge[]> {
  const { user, propertyId, category, monthKey, options } = params;
  const filterProp = propertyId && propertyId !== 'all' ? propertyId : null;
  const { start, end } = computeWideMonthBounds(monthKey);
  const col = collection(db, 'charges');

  if (isOwnerOrAdminRole(user.role)) {
    const constraints: QueryConstraint[] = [];
    if (filterProp) constraints.push(where('propertyId', '==', filterProp));
    constraints.push(
      where('category', '==', category),
      where('dueDate', '>=', start),
      where('dueDate', '<=', end),
      orderBy('dueDate', 'asc'),
    );
    return fetchAllDocsFromServer<Charge>(col, constraints, options);
  }

  if (isManagerRole(user.role)) {
    const assigned = getManagerAssignedIds(user);
    if (assigned.length === 0) return [];
    const targetProps = filterProp ? [filterProp] : assigned;
    if (filterProp && !assigned.includes(filterProp)) {
      throw new Error('You are not assigned to this property.');
    }
    const buckets = await Promise.all(
      targetProps.map((pid) =>
        fetchAllDocsFromServer<Charge>(
          col,
          [
            where('propertyId', '==', pid),
            where('category', '==', category),
            where('dueDate', '>=', start),
            where('dueDate', '<=', end),
            orderBy('dueDate', 'asc'),
          ],
          options,
        ),
      ),
    );
    const map = new Map<string, Charge>();
    for (const bucket of buckets) {
      for (const c of bucket) map.set(c.id, c);
    }
    return Array.from(map.values());
  }

  const email = normalizeEmail(user.email);
  return fetchAllDocsFromServer<Charge>(
    col,
    [
      where('tenantEmail', '==', email),
      where('category', '==', category),
      where('dueDate', '>=', start),
      where('dueDate', '<=', end),
      orderBy('dueDate', 'asc'),
    ],
    options,
  );
}

/**
 * Fetches every open charge accessible to `user` directly from the server.
 * Used by ReminderModal ("all_unpaid") and tenant scheduled Android reminders.
 */
export async function fetchAllOpenChargesFromServer(params: {
  user: UserProfile;
  options?: FetchAllOptions;
}): Promise<Charge[]> {
  const { user, options } = params;
  const col = collection(db, 'charges');
  const openList = [...OPEN_CHARGE_STATUSES];

  if (isOwnerOrAdminRole(user.role)) {
    return fetchAllDocsFromServer<Charge>(
      col,
      [where('status', 'in', openList), orderBy('dueDate', 'asc')],
      options,
    );
  }

  if (isManagerRole(user.role)) {
    const assigned = getManagerAssignedIds(user);
    if (assigned.length === 0) return [];
    const buckets = await Promise.all(
      assigned.map((pid) =>
        fetchAllDocsFromServer<Charge>(
          col,
          [where('propertyId', '==', pid), where('status', 'in', openList), orderBy('dueDate', 'asc')],
          options,
        ),
      ),
    );
    const map = new Map<string, Charge>();
    for (const bucket of buckets) {
      for (const c of bucket) map.set(c.id, c);
    }
    return Array.from(map.values()).sort(
      (a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id),
    );
  }

  if (!isStaffRole(user.role)) {
    const email = normalizeEmail(user.email);
    return fetchAllDocsFromServer<Charge>(
      col,
      [where('tenantEmail', '==', email), where('status', 'in', openList), orderBy('dueDate', 'asc')],
      options,
    );
  }

  return [];
}
