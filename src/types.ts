import type { Timestamp } from 'firebase/firestore';

export type UserRole = 'tenant' | 'manager' | 'admin' | 'owner';
export type ChargeCategory =
  | 'rent'
  | 'water'
  | 'electricity'
  | 'parking'
  | 'maintenance'
  | 'penalty'
  | 'other';
export type ChargeStatus =
  | 'unpaid'
  | 'partially_paid'
  | 'pending_verification'
  | 'paid'
  | 'rejected'
  | 'overdue';
export type ChargeFilterKey =
  | 'all'
  | 'open'
  | 'partially_paid'
  | 'overdue'
  | 'pending_verification'
  | 'paid';
export type PaymentMethod = 'bank_transfer' | 'ewallet' | 'cash' | 'check' | 'card' | 'other';
export type PaymentStatus = 'pending' | 'accepted' | 'rejected';
export type PaymentFilterKey = 'all' | PaymentStatus;
export type NotificationType =
  | 'due_reminder'
  | 'billing_notice'
  | 'payment_submitted'
  | 'payment_accepted'
  | 'payment_rejected'
  | 'charge_added'
  | 'chat_message'
  | 'announcement';

export const BOOTSTRAPPED_OWNER_EMAIL = 'ronmangalindan25@gmail.com';
export const GITHUB_REPO = 'Wabi25/Dwelling';

// Verbatim validation bounds synchronized with firebase-blueprint.json
export const SCHEMA_LIMITS = {
  idRegex: /^[a-zA-Z0-9_\-]+$/,
  dateRegex: /^\d{4}-\d{2}-\d{2}$/,
  currencyRegex: /^[A-Z]{3}$/,
  fullNameMax: 100,
  emailMax: 160,
  phoneMax: 30,
  inviteCodeMin: 6,
  inviteCodeMax: 32,
  propertyNameMax: 120,
  addressMax: 250,
  descriptionMax: 400,
  paymentInstructionsMax: 600,
  unitLabelMax: 40,
  titleMax: 120,
  notesMax: 400,
  referenceMax: 100,
  notifTitleMax: 140,
  notifBodyMax: 500,
  chatTextMax: 1000,
  inlineProofMaxChars: 220000,
  monthKeyRegex: /^\d{4}-\d{2}$/,
  receiptNumberMax: 140,
};

export interface UserProfile {
  uid: string;
  fullName: string;
  email: string;
  phone: string;
  role: UserRole;
  status: 'active' | 'inactive';
  inviteCode: string;
  assignedPropertyIds: string[];
  tenantPropertyIds?: string[];
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface TenantAccess {
  propertyId: string;
  tenantUid: string;
  leaseId: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface StaffInvite {
  inviteCode: string;
  email: string;
  fullName: string;
  role: 'manager' | 'admin' | 'owner';
  propertyIds: string[];
  used: boolean;
  usedByUid: string;
  createdByUid: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface Property {
  id: string;
  name: string;
  address: string;
  description: string;
  totalUnits: number;
  currency: string;
  paymentInstructions: string;
  imagePath: string;
  ownerId: string;
  managerIds: string[];
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface Lease {
  id: string;
  propertyId: string;
  propertyName: string;
  unitLabel: string;
  tenantUid: string;
  tenantEmail: string;
  tenantName: string;
  tenantPhone: string;
  monthlyRent: number;
  dueDayOfMonth: number;
  leaseStartDate: string;
  leaseEndDate: string;
  depositAmount: number;
  creditBalance?: number;
  lastCreditPaymentId?: string;
  lastCreditDeductionId?: string;
  lastCreditReversalId?: string;
  status: 'active' | 'ended' | 'pending_link';
  currency: string;
  createdByUid: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface Charge {
  id: string;
  propertyId: string;
  propertyName: string;
  leaseId: string;
  unitLabel: string;
  tenantUid: string;
  tenantName: string;
  tenantEmail: string;
  title: string;
  category: ChargeCategory;
  amount: number;
  amountPaid?: number;
  balance?: number;
  creditApplied?: number;
  currency: string;
  dueDate: string;
  notes: string;
  status: ChargeStatus;
  latestPaymentId: string;
  latestCreditDeductionId?: string;
  splitFromChargeId?: string;
  splitPlanJson?: string;
  splitAttemptId?: string;
  splitState?: SplitState;
  splitTotalShares?: number;
  splitCreatedCount?: number;
  splitLastShareId?: string;
  createdByUid: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface Payment {
  id: string;
  chargeId: string;
  chargeTitle: string;
  leaseId: string;
  propertyId: string;
  propertyName: string;
  unitLabel: string;
  tenantUid: string;
  tenantName: string;
  amount: number;
  appliedAmount?: number;
  creditAmount?: number;
  currency: string;
  method: PaymentMethod;
  referenceNumber: string;
  paidDate: string;
  tenantNote: string;
  proofUrl: string;
  proofFileName: string;
  proofMimeType: string;
  hasInlineProof: boolean;
  status: PaymentStatus;
  reviewedByUid: string;
  reviewedByName: string;
  rejectionReason: string;
  receiptNumber?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface PaymentReceipt {
  id: string;
  receiptNumber: string;
  paymentId: string;
  year: number;
  chargeId: string;
  leaseId: string;
  propertyId: string;
  propertyName: string;
  unitLabel: string;
  tenantUid: string;
  tenantName: string;
  billTitle: string;
  amount: number;
  appliedAmount: number;
  creditAdded: number;
  remainingBalance: number;
  currency: string;
  method: PaymentMethod;
  referenceNumber: string;
  paidDate: string;
  issuedDate: string;
  reviewedByUid: string;
  reviewedByName: string;
  isManual: boolean;
  notes: string;
  createdAt?: Timestamp | null;
}

export interface PortfolioTotals {
  totalBilled: number;
  totalCollected: number;
  totalOutstanding: number;
  totalAdvanceCredit: number;
  totalChargesCount: number;
  openChargesCount: number;
  partiallyPaidCount: number;
  overdueChargesCount: number;
  paidChargesCount: number;
  pendingPaymentsCount: number;
  acceptedPaymentsCount: number;
  rejectedPaymentsCount: number;
  totalPaymentsCount: number;
  unreadNotificationsCount: number;
  loaded: boolean;
}

export interface AppNotification {
  id: string;
  recipientUid: string;
  senderUid: string;
  senderName: string;
  type: NotificationType;
  title: string;
  body: string;
  relatedId: string;
  read: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface StaffMessage {
  id: string;
  senderUid: string;
  senderName: string;
  senderRole: 'manager' | 'admin' | 'owner';
  text: string;
  createdAt?: Timestamp | null;
}

export type CreditDeductionSource =
  | 'auto_new_bill'
  | 'auto_split_bill'
  | 'auto_utility_bill'
  | 'manual_apply';

export interface CreditDeduction {
  id: string;
  propertyId: string;
  leaseId: string;
  chargeId: string;
  chargeTitle: string;
  unitLabel: string;
  tenantUid: string;
  tenantName: string;
  tenantEmail: string;
  amount: number;
  currency: string;
  source: CreditDeductionSource;
  appliedDate: string;
  appliedByUid: string;
  appliedByName: string;
  createdAt?: Timestamp | null;
}

export type SplitState = '' | 'splitting' | 'cancelling';

export interface CreditReversal {
  id: string;
  propertyId: string;
  leaseId: string;
  originalChargeId: string;
  shareChargeId: string;
  creditDeductionId: string;
  tenantUid: string;
  amount: number;
  currency: string;
  reason: string;
  reversedDate: string;
  reversedByUid: string;
  reversedByName: string;
  createdAt?: Timestamp | null;
}

export interface UtilitySchedule {
  id: string;
  propertyId: string;
  propertyName: string;
  category: 'electricity' | 'water';
  splitBasis: 'tenant' | 'unit';
  defaultTotalAmount: number;
  dueDayOfMonth: number;
  enabled: boolean;
  autoApplyOnOpen: boolean;
  lastAppliedMonth: string;
  notes: string;
  updatedByUid: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export type AppTab =
  | 'home'
  | 'charges'
  | 'properties'
  | 'payments'
  | 'chat'
  | 'notifications'
  | 'account'
  | 'settings';
