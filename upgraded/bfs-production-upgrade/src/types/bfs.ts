export type UserRole = 'admin' | 'staff' | 'agent' | 'applicant';
export type AgentType = 'csc' | 'sales';
export type LeadStatus = 'New' | 'Contacted' | 'Processing' | 'Approved' | 'Rejected';
export type LoanType =
  | 'Home Loan'
  | 'Personal Loan'
  | 'Loan Against Property'
  | 'New Car Loan'
  | 'Used Car Loan'
  | 'Business Loan';

export interface SessionUser {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  agentType?: AgentType;
  agentId?: string;
  staffRoleId?: string;
  staffRoleName?: string;
  agentTypeScope?: 'all' | 'csc' | 'sales';
  permissions: string[];
}

export interface ExternalPaymentInfo {
  linkId: string;
  orderId?: string;
  status: 'PENDING' | 'PARTIAL' | 'PAID' | 'PAID_VERIFIED' | 'EXPIRED' | 'CANCELLED' | 'DUPLICATE_PAID' | 'UNDERPAID';
  amountPaid: number;
  expectedAmount: number;
  amountComparison: 'EXACT' | 'UNDERPAID' | 'OVERPAID' | 'PENDING';
  paymentUrl?: string;
  gateway: 'direct-upi';
  utr?: string;
  syncedAt: number;
}

export interface LeadDocument {
  id: string;
  name: string;
  kind: 'document' | 'visit-image' | 'generated';
  category?: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedBy: string;
  uploadedAt: number;
}

export interface TelephoneCallRecord {
  id: string;
  calledAt: number;
  calledBy: string;
  outcome: string;
  notes: string;
  answers: Record<string, string>;
}

export interface LoanTeleverificationRecord {
  revision: number;
  status: 'draft' | 'completed';
  updatedAt: number;
  updatedBy: string;
  applicant: {
    name: string;
    fatherOrSpouseName: string;
    dateOfBirth: string;
    gender: string;
    maritalStatus: string;
    dependents: string;
    residenceType: string;
  };
  contact: {
    primaryMobile: string;
    alternateMobile: string;
    email: string;
    whatsapp: string;
  };
  address: {
    line1: string;
    landmark: string;
    pinCode: string;
    city: string;
    district: string;
    state: string;
    yearsCurrentAddress: string;
    isPermanent: boolean;
  };
  employment: {
    type: 'salaried_private' | 'salaried_government' | 'self_employed';
    organisation: string;
    designation: string;
    officeAddress: string;
    officeCity: string;
    officialPhone: string;
    officialEmail: string;
    totalExperienceYears: string;
    currentTenureYears: string;
    netMonthlyIncome: string;
    lastYearItrAmount: string;
  };
  loan: {
    product: string;
    requestedAmount: string;
    requestedTenureMonths: string;
    offeredAmount: string;
    offeredTenureMonths: string;
    estimatedEmi: string;
    purpose: string;
    repaymentMode: string;
  };
  bank: {
    bankName: string;
    branchName: string;
    ifsc: string;
    accountHolderName: string;
    accountLast4: string;
  };
  kyc: {
    panLast4: string;
    identityProofType: string;
    identityNumberLast4: string;
  };
  references: Array<{ name: string; relationship: string; contactLast4: string }>;
  nominee: {
    name: string;
    relationship: string;
    gender: string;
    contactLast4: string;
  };
  manager: {
    name: string;
    code: string;
  };
  documentsProvided: string[];
  call: {
    outcome: 'connected' | 'no_answer' | 'callback_requested' | 'wrong_number' | 'customer_unavailable' | 'declined';
    language: string;
    customerConsent: boolean;
    customerConfirmed: boolean;
    callbackAt: string;
    remarks: string;
  };
  postSanction: {
    approvedAmount: string;
    approvedTenureMonths: string;
    processingFees: string;
    disbursedAmount: string;
    disbursementDate: string;
    lenderLoanAccountLast4: string;
  };
}

export interface LeadActivity {
  id: string;
  at: number;
  actor: string;
  action: string;
  detail: string;
}

export interface Lead {
  id: string;
  name: string;
  mobile: string;
  alt?: string;
  loan: LoanType;
  amount: number;
  city: string;
  state: string;
  employment: 'Salaried' | 'Self-employed' | 'Business';
  income: number;
  remarks: string;
  status: LeadStatus;
  date: number;
  updatedAt: number;
  agentType: AgentType;
  agentTypeLabel: string;
  agent: string;
  agentId: string;
  submittedBy: string;
  submittedByRole: UserRole;
  ownerUid: string;
  ownerEmail: string;
  assignedStaffUids: string[];
  assignedStaffNames: string[];
  externalPayment?: ExternalPaymentInfo | null;
  upiPayment?: ExternalPaymentInfo | null;
  televerificationStatus?: 'none' | 'draft' | 'completed';
  televerificationOutcome?: string;
  internalNotes?: string;
  documents?: LeadDocument[];
  callRecords?: TelephoneCallRecord[];
  activity?: LeadActivity[];
}

export interface AgentApplication {
  applicationId: string;
  fullName: string;
  fatherName: string;
  email: string;
  mobile: string;
  city: string;
  district: string;
  state: string;
  pinCode: string;
  agentType: AgentType;
  shopName?: string;
  cscId?: string;
  bankName?: string;
  preferredTerritory?: string;
  salesExperience?: string;
  registrationFee: number;
  paymentRequired: boolean;
  paymentStatus: 'paid' | 'pending' | 'waived' | 'underpaid';
  status: 'payment_pending' | 'manual_verification_pending' | 'additional_information_requested' | 'approved' | 'rejected';
  agentId?: string;
  documentsCount: number;
  documentsUploaded?: boolean;
  approvedWithoutDocuments?: boolean;
  accountClaimed?: boolean;
  source: 'online' | 'manual_admin';
  rejectionReason?: string;
  additionalInformationRequest?: string;
  externalPaymentLinkId?: string;
  createdAt: number;
}

export interface ApplicationDocument {
  fileId: string;
  fileName: string;
  contentType: string;
  size: number;
  category: string;
  description?: string;
  uploadedAt: number;
  uploadedByUid?: string;
  sha256?: string;
}

export interface AgentProfile {
  uid: string;
  agentId: string;
  displayName: string;
  email: string;
  mobile: string;
  city: string;
  state: string;
  agentType: AgentType;
  status: 'active' | 'suspended';
  leadsCount: number;
  approvedLeadsCount: number;
  disbursedVolume: number;
  joinedAt: number;
}

export interface PermissionCatalogItem {
  id: string;
  group: string;
  label: string;
  description: string;
}

export interface StaffRoleTemplate {
  id: string;
  name: string;
  description: string;
  agentTypeScope: 'all' | 'csc' | 'sales';
  leadScope?: 'all' | 'assigned';
  builtIn: boolean;
  active: boolean;
  permissions: Record<string, boolean>;
}

export interface StaffMember {
  uid: string;
  displayName: string;
  email: string;
  roleId: string;
  roleName: string;
  role?: string;
  staffStatus?: string;
  isSystemOwner?: boolean;
  agentTypeScope: 'all' | 'csc' | 'sales';
  active: boolean;
  emailVerified: boolean;
  invitationStatus: 'accepted' | 'pending';
  lastSignInAt?: number;
}

export interface VerificationQuestion {
  id: string;
  prompt: string;
  options: string[];
  required: boolean;
  active: boolean;
  order: number;
}

export interface PaymentRecord {
  id: string;
  orderId?: string;
  gateway: 'direct-upi';
  targetType: 'application' | 'lead' | 'standalone';
  targetId: string;
  targetName: string;
  label?: string;
  expectedAmount: number;
  amountPaid: number;
  status: 'PAID_VERIFIED' | 'PAID' | 'PENDING' | 'PARTIAL' | 'UNDERPAID' | 'DUPLICATE_PAID' | 'EXPIRED' | 'CANCELLED' | 'AMOUNT_MISMATCH_REVIEW';
  referenceId: string;
  linkId?: string;
  utr?: string;
  payerSubmittedUtr?: string;
  bankCode?: string;
  environment: 'sandbox' | 'production';
  createdAt: number;
  syncedAt: number;
}

export interface UpiPaymentLink {
  linkId: string;
  mode: 'test' | 'live';
  targetType: 'lead' | 'application' | 'standalone';
  targetId: string;
  targetName: string;
  purpose: string;
  amount: number;
  amountPaid: number;
  status: 'ACTIVE' | 'PAID' | 'PARTIAL' | 'UNDERPAID' | 'DUPLICATE_PAID' | 'EXPIRED' | 'CANCELLED';
  paymentUrl: string;
  utr?: string;
  payerSubmittedUtr?: string;
  expiresAtMs: number;
  createdAt: number;
}

export interface UnmatchedCredit {
  eventId: string;
  bankCode: string;
  channel: string;
  amount: number;
  amountPaise: number;
  utr: string;
  senderVpa: string;
  confidence: 'high' | 'medium' | 'review';
  trustedSender: boolean;
  snippet: string;
  occurredAtMs: number;
  status: 'OPEN' | 'MATCHED' | 'DISMISSED';
}

export interface FeeSettings {
  cscFee: number;
  salesFee: number;
}

export interface DirectUpiGatewayStatus {
  configured: boolean;
  reachable: boolean;
  mode: 'test' | 'live';
  merchantVpa: string;
  merchantName: string;
  bankFilterMode: string;
  imapEnabled: boolean;
  imapConnected: boolean;
  activeOrders: number;
  unmatchedCredits: number;
  pendingWebhooks: number;
  lastImapSyncAtMs: number | null;
}

export interface PublicCheckoutState {
  businessName: string;
  reference: string;
  customerName?: string;
  purpose: string;
  amount: number;
  payableAmount: number;
  payableAmountPaise?: number;
  paiseOffset?: number;
  upiUri?: string;
  status: 'PENDING' | 'PAID_VERIFIED' | 'EXPIRED' | 'CANCELLED';
  expiresAtMs?: number;
  utrSubmitted?: boolean;
  utrMasked?: string;
  mode: 'test' | 'live';
}

export interface AuditItem {
  id: string;
  area: string;
  severity: 'High' | 'Medium' | 'Low';
  status: 'Fixed' | 'Verified' | 'Requires Setup';
  file: string;
  summary: string;
  remediation: string;
}

export interface DashboardNotification {
  id: string;
  title: string;
  message: string;
  createdAt: number;
  read: boolean;
  leadId?: string;
}
