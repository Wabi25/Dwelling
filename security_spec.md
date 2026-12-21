# Dwelling Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Identity & Role Integrity**: A newly registering user cannot self-assign `manager`, `admin`, or `owner` unless their verified email (`email_verified == true`) matches the bootstrapped owner email OR matches an unused `staffInvites/{inviteCode}` created by an owner/admin.
2. **PII Isolation**: User profiles (`users/{uid}`) contain email and phone and are strictly readable only by the user themselves (`uid == request.auth.uid`) or verified staff (`manager`/`admin`/`owner`).
3. **Property & Lease Ownership**: Only verified staff can create/modify properties, leases, and charges. Every lease references an existing property. Every charge references an existing lease and property.
4. **Tenant Scoping**: Tenants can only read/list leases, charges, payments, and notifications where `tenantUid == request.auth.uid` (or `recipientUid == request.auth.uid` for notifications).
5. **Payment Verification Integrity**: Only a charge's owning tenant can create a `pending` payment submission referencing an existing charge. Tenants can NEVER mark a payment `accepted` or `rejected` or modify `reviewedByUid`. Only verified staff can accept or reject a `pending` payment (and terminal outcomes are locked for non-owners/admins).
6. **Temporal Integrity**: All `createdAt` and `updatedAt` fields must equal `request.time`. Immortal fields (`uid`, `createdAt`, `createdByUid`, `tenantUid`, `propertyId`, `leaseId`, `chargeId`) cannot change on update.

## 2. The "Dirty Dozen" Attack Payloads
1. **Self-Assigned Owner Role**: Tenant calls `setDoc('/users/attacker', { ..., role: 'owner' })` with no valid invite code -> DENIED.
2. **Email Spoofing Admin**: Unverified account with `email: 'ronmangalindan25@gmail.com'` and `email_verified: false` tries to create a property -> DENIED.
3. **Shadow Ghost Field**: Tenant adds `{ isVerified: true }` when creating a payment -> DENIED by `hasOnly`.
4. **Cross-Tenant Charge Read**: Tenant A queries `charges` without `where('tenantUid', '==', tenantA.uid)` -> DENIED by `allow list`.
5. **Tenant Self-Approving Payment**: Tenant updates `payments/{id}` changing `status: 'accepted'` -> DENIED.
6. **Terminal Outcome Tampering**: Manager tries to reopen an `accepted` payment back to `pending` -> DENIED.
7. **Orphan Charge Creation**: Manager creates a charge referencing a non-existent `leaseId` -> DENIED by `exists()`.
8. **ID Poisoning**: Attacker creates a document with a 500-char ID or invalid characters -> DENIED by `isValidId()`.
9. **Spoofed Timestamp**: Client writes `createdAt: Timestamp(2020-01-01)` instead of `serverTimestamp()` -> DENIED by `== request.time`.
10. **PII Leak**: Tenant A attempts `get('/users/tenantB')` -> DENIED.
11. **Value Poisoning**: Tenant updates `notifications/{id}` setting `read: "yes"` (string instead of bool) or modifying `title` -> DENIED by `isValidAppNotification` + `affectedKeys().hasOnly(['read', 'updatedAt'])`.
12. **Fake Payment Submission for Another Tenant**: Tenant A creates a payment with `tenantUid: tenantB.uid` -> DENIED.
