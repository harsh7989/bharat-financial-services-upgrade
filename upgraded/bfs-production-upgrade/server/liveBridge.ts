import express from 'express';
import crypto from 'node:crypto';
import { FUNCTION_REGISTRY, loadSharedAdminSdk } from './functionRegistry';
import type {
  AgentApplication,
  AgentProfile,
  DashboardNotification,
  FeeSettings,
  Lead,
  LeadDocument,
  LoanTeleverificationRecord,
  PaymentRecord,
  SessionUser,
  StaffMember,
  StaffRoleTemplate,
  VerificationQuestion,
} from '../src/types/bfs';
import { createDefaultTeleverification } from '../src/data/demoSeed';

export interface PublicFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

const ALLOWED_NETLIFY_FUNCTIONS = new Set([
  'admin-agent-applications',
  'admin-create-agent-application',
  'admin-dashboard-summary',
  'admin-list-agents',
  'admin-manage-agent',
  'admin-payment-records',
  'admin-reset-agent-claim-code',
  'admin-staff-access',
  'admin-upi-action',
  'admin-upi-payments',
  'applicant-status',
  'bootstrap-admin',
  'confirm-upload',
  'create-agent-application',
  'create-download-url',
  'create-lead',
  'create-upload-url',
  'delete-lead-file',
  'file-job-status',
  'generate-loan-televerification-pdf',
  'get-lead-internal-notes',
  'get-loan-televerification',
  'list-applicant-notifications',
  'list-application-files',
  'list-lead-files',
  'list-telephone-verifications',
  'list-verification-questions',
  'list-workspace-leads',
  'log-lead-share',
  'manage-lead-assignment',
  'manage-verification-question',
  'registration-fee',
  'review-agent-application',
  'save-loan-televerification',
  'save-telephone-verification',
  'update-agent-application',
  'update-lead',
  'update-registration-fee',
  'upi-create-order',
  'upi-create-payment-link',
  'upi-public-checkout',
  'upi-webhook',
]);

function normalizeOrigin(value: string): string {
  return String(value || '').trim().replace(/\/+$/, '').toLowerCase();
}

export function isLiveFirebaseServerConfigured(): boolean {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw);
    return Boolean(parsed?.project_id && parsed?.client_email && parsed?.private_key);
  } catch {
    return false;
  }
}

export function getPublicFirebaseConfig(): PublicFirebaseConfig | null {
  const apiKey = String(process.env.VITE_FIREBASE_API_KEY || '').trim();
  const authDomain = String(process.env.VITE_FIREBASE_AUTH_DOMAIN || '').trim();
  const projectId = String(process.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  const storageBucket = String(process.env.VITE_FIREBASE_STORAGE_BUCKET || '').trim();
  const messagingSenderId = String(process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim();
  const appId = String(process.env.VITE_FIREBASE_APP_ID || '').trim();
  if (!apiKey || !authDomain || !projectId || !appId) return null;
  return { apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId };
}

function isAllowedExpressOrigin(req: express.Request): boolean {
  const originHeader = req.headers.origin;
  if (!originHeader) return true;
  const origin = normalizeOrigin(originHeader);
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
  try {
    const originHost = new URL(origin).host.toLowerCase();
    if (host && originHost === host) return true;
  } catch {
    return false;
  }
  const configured = [
    ...(process.env.APP_ORIGINS || '').split(','),
    process.env.APP_ORIGIN || '',
    process.env.APP_URL || '',
  ]
    .map(normalizeOrigin)
    .filter(Boolean);
  if (configured.includes(origin)) return true;
  if (/^https:\/\/deploy-preview-\d+--bharatfinservadmin\.netlify\.app$/i.test(origin)) return true;
  return false;
}

const fnCache = new Map<string, (request: Request) => Promise<Response>>();

async function loadNetlifyFunction(name: string): Promise<(request: Request) => Promise<Response>> {
  if (!ALLOWED_NETLIFY_FUNCTIONS.has(name)) {
    throw Object.assign(new Error('Unknown backend function.'), { status: 404 });
  }
  const cached = fnCache.get(name);
  if (cached) return cached;
  const loader = FUNCTION_REGISTRY[name];
  if (!loader) {
    throw Object.assign(new Error('Unknown backend function.'), { status: 404 });
  }
  const mod = await loader();
  if (typeof mod.default !== 'function') {
    throw Object.assign(new Error(`Backend handler ${name} is unavailable.`), { status: 500 });
  }
  fnCache.set(name, mod.default);
  return mod.default;
}

async function loadAdminSdk() {
  return loadSharedAdminSdk();
}

async function callNetlifyFunction(
  name: string,
  req: express.Request,
  opts: { method?: string; query?: Record<string, string>; body?: unknown; rawBody?: string } = {}
): Promise<{ status: number; data: any; response: Response }> {
  if (!isAllowedExpressOrigin(req)) {
    return {
      status: 403,
      data: { error: 'Request origin is not allowed.' },
      response: new Response(JSON.stringify({ error: 'Request origin is not allowed.' }), { status: 403 }),
    };
  }
  const handler = await loadNetlifyFunction(name);
  const method = opts.method || req.method;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim();
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const url = new URL(`${proto}://${host}/.netlify/functions/${name}`);
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined && v !== '') url.searchParams.set(k, v);
    }
  }
  const headers = new Headers();
  if (req.headers.authorization) headers.set('authorization', req.headers.authorization);
  if (req.headers['x-webhook-signature']) headers.set('x-webhook-signature', String(req.headers['x-webhook-signature']));
  if (req.headers['x-webhook-timestamp']) headers.set('x-webhook-timestamp', String(req.headers['x-webhook-timestamp']));
  if (req.headers['x-gateway-event']) headers.set('x-gateway-event', String(req.headers['x-gateway-event']));
  if (req.headers['x-gateway-delivery-id']) headers.set('x-gateway-delivery-id', String(req.headers['x-gateway-delivery-id']));
  if (req.headers['x-gateway-timestamp']) headers.set('x-gateway-timestamp', String(req.headers['x-gateway-timestamp']));
  if (req.headers['x-gateway-signature']) headers.set('x-gateway-signature', String(req.headers['x-gateway-signature']));
  if (req.headers['x-gateway-signature-v2']) headers.set('x-gateway-signature-v2', String(req.headers['x-gateway-signature-v2']));
  if (req.headers['x-merchant-id']) headers.set('x-merchant-id', String(req.headers['x-merchant-id']));
  if (req.headers['idempotency-key']) headers.set('idempotency-key', String(req.headers['idempotency-key']));
  if (req.headers['x-backup-token']) headers.set('x-backup-token', String(req.headers['x-backup-token']));
  let bodyInit: string | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    if (opts.rawBody !== undefined) {
      bodyInit = opts.rawBody;
      headers.set('content-type', String(req.headers['content-type'] || 'application/json'));
    } else if (opts.body !== undefined) {
      bodyInit = JSON.stringify(opts.body);
      headers.set('content-type', 'application/json');
    } else if (req.body && Object.keys(req.body).length > 0) {
      bodyInit = JSON.stringify(req.body);
      headers.set('content-type', 'application/json');
    }
  }
  // Omit origin header after Express verifies same-origin so Netlify's originAllowed() stays untouched.
  const webReq = new Request(url.toString(), { method, headers, body: bodyInit });
  const response = await handler(webReq);
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json().catch(() => ({})) : null;
  return { status: response.status, data, response };
}

function toMs(val: any): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (Number.isFinite(val?._seconds)) return val._seconds * 1000;
  const parsed = Date.parse(val || '');
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function mapFirestoreLead(raw: any): Lead {
  const agentType = raw.agentType === 'sales' ? 'sales' : 'csc';
  const agentTypeLabel =
    raw.agentTypeLabel ||
    (raw.submittedByRole === 'admin'
      ? 'Administrator'
      : raw.submittedByRole === 'staff'
        ? 'BFS Staff'
        : agentType === 'sales'
          ? 'Freelance Sales Representative'
          : 'Freelance Agent');
  return {
    id: String(raw.id || ''),
    name: String(raw.name || 'Unnamed applicant'),
    mobile: String(raw.mobile || ''),
    alt: raw.alt || '',
    loan: (raw.loan || 'Home Loan') as Lead['loan'],
    amount: Number(raw.amount || 0),
    city: String(raw.city || ''),
    state: String(raw.state || ''),
    employment: (raw.employment || 'Salaried') as Lead['employment'],
    income: Number(raw.income || 0),
    remarks: String(raw.remarks || ''),
    status: (raw.status || 'New') as Lead['status'],
    date: toMs(raw.date || raw.createdAt),
    updatedAt: toMs(raw.updatedAt || raw.date || raw.createdAt),
    agentType,
    agentTypeLabel,
    agent: String(raw.agent || agentTypeLabel),
    agentId: String(raw.agentId || ''),
    submittedBy: String(raw.submittedBy || raw.ownerEmail || 'BFS User'),
    submittedByRole: (raw.submittedByRole || 'agent') as Lead['submittedByRole'],
    ownerUid: String(raw.ownerUid || ''),
    ownerEmail: String(raw.ownerEmail || raw.username || ''),
    assignedStaffUids: Array.isArray(raw.assignedStaffUids) ? raw.assignedStaffUids : [],
    assignedStaffNames: Array.isArray(raw.assignedStaffNames) ? raw.assignedStaffNames : [],
    externalPayment: raw.externalPayment || null,
    upiPayment: raw.upiPayment || null,
    televerificationStatus: raw.televerificationStatus || 'none',
    televerificationOutcome: raw.televerificationOutcome || '',
    documents: Array.isArray(raw.documents) ? raw.documents : [],
    callRecords: Array.isArray(raw.callRecords) ? raw.callRecords : [],
    activity: Array.isArray(raw.activity) ? raw.activity : [],
  };
}

function mapFirestoreApplication(raw: any): AgentApplication {
  const statusMap: Record<string, AgentApplication['status']> = {
    pending: 'payment_pending',
    payment_pending: 'payment_pending',
    manual_verification_pending: 'manual_verification_pending',
    additional_information_requested: 'additional_information_requested',
    approved: 'approved',
    rejected: 'rejected',
  };
  const payStatusRaw = String(raw.payment?.status || (raw.paymentVerified ? 'paid' : 'pending')).toLowerCase();
  const paymentStatus: AgentApplication['paymentStatus'] =
    payStatusRaw === 'success' || payStatusRaw === 'paid'
      ? 'paid'
      : raw.paymentRequired === false
        ? 'waived'
        : raw.payment?.amountComparison === 'UNDERPAID'
          ? 'underpaid'
          : 'pending';
  return {
    applicationId: String(raw.id || raw.applicationId || ''),
    fullName: String(raw.fullName || raw.name || 'Applicant'),
    fatherName: String(raw.fatherName || ''),
    email: String(raw.email || ''),
    mobile: String(raw.mobile || ''),
    city: String(raw.city || ''),
    district: String(raw.district || raw.city || ''),
    state: String(raw.state || ''),
    pinCode: String(raw.pinCode || ''),
    agentType: raw.agentType === 'sales' ? 'sales' : 'csc',
    shopName: raw.shopName,
    cscId: raw.cscId,
    bankName: raw.bankName,
    preferredTerritory: raw.preferredTerritory,
    salesExperience: raw.salesExperience,
    registrationFee: Number(raw.registrationFee || 0),
    paymentRequired: Boolean(raw.paymentRequired),
    paymentStatus,
    status: statusMap[String(raw.status || '')] || 'manual_verification_pending',
    agentId: raw.agentId || undefined,
    documentsCount: Number(raw.documentCount || 0),
    documentsUploaded: Boolean(raw.automaticVerification?.documentsUploaded ?? Number(raw.documentCount || 0) > 0),
    approvedWithoutDocuments: Boolean(raw.automaticVerification?.adminApprovedWithoutDocuments),
    accountClaimed: raw.accountClaimed !== undefined ? Boolean(raw.accountClaimed) : Boolean(raw.uid && raw.accountClaimStatus !== 'pending'),
    source: raw.source === 'manual_admin' ? 'manual_admin' : 'online',
    rejectionReason: raw.rejectionReason,
    additionalInformationRequest: raw.additionalInformationRequest,
    externalPaymentLinkId: raw.payment?.linkId,
    createdAt: toMs(raw.createdAt),
  };
}

function mapFirestoreAgent(raw: any): AgentProfile {
  return {
    uid: String(raw.uid || ''),
    agentId: String(raw.agentId || 'Pending'),
    displayName: String(raw.name || raw.displayName || 'Agent'),
    email: String(raw.email || ''),
    mobile: String(raw.mobile || ''),
    city: String(raw.city || ''),
    state: String(raw.state || ''),
    agentType: raw.agentType === 'sales' ? 'sales' : 'csc',
    status: raw.status === 'suspended' ? 'suspended' : 'active',
    leadsCount: 0,
    approvedLeadsCount: 0,
    disbursedVolume: 0,
    joinedAt: toMs(raw.createdAt),
  };
}

function mapFirestoreTeleverification(leadId: string, apiData: any): LoanTeleverificationRecord {
  const prefill = apiData?.prefill || {};
  const form = apiData?.current?.form || {};
  const fallback = createDefaultTeleverification({
    id: leadId,
    name: prefill.applicant?.name || '',
    mobile: prefill.contact?.primaryMobile || '',
    alt: prefill.contact?.alternateMobile || '',
    city: prefill.address?.city || '',
    state: prefill.address?.state || '',
    employment: prefill.employment?.type === 'self_employed' ? 'Self-employed' : 'Salaried',
    income: Number(prefill.employment?.netMonthlyIncome || 0),
    loan: prefill.loan?.product || 'Home Loan',
    amount: Number(prefill.loan?.requestedAmount || 0),
    remarks: '',
    status: 'New',
    date: Date.now(),
    updatedAt: Date.now(),
    agentType: 'csc',
    agentTypeLabel: '',
    agent: '',
    agentId: '',
    submittedBy: '',
    submittedByRole: 'admin',
    ownerUid: '',
    ownerEmail: '',
    assignedStaffUids: [],
    assignedStaffNames: [],
  });
  const normalizeChoice = (val: any, map: Record<string, string>) => {
    if (val === undefined || val === null) return undefined;
    const raw = String(val).trim();
    if (!raw) return '';
    const key = raw.toLowerCase().replace(/[\s/_-]+/g, ' ').trim();
    return map[key] || raw;
  };
  const residenceMap: Record<string, string> = {
    owned: 'self_owned',
    own: 'self_owned',
    'own house': 'self_owned',
    'self owned': 'self_owned',
    rent: 'rented',
    rented: 'rented',
    lease: 'rented',
    parental: 'family_owned',
    'family owned': 'family_owned',
    'company provided': 'company_provided',
    pg: 'paying_guest',
    'paying guest': 'paying_guest',
    hostel: 'hostel',
    other: 'other',
  };
  const genderMap: Record<string, string> = {
    male: 'male',
    female: 'female',
    other: 'third_gender',
    'third gender': 'third_gender',
    'prefer not to say': 'prefer_not_to_say',
  };
  const maritalMap: Record<string, string> = {
    married: 'married',
    single: 'single',
    unmarried: 'single',
    divorced: 'divorced',
    widowed: 'widowed',
    other: 'other',
  };
  const repaymentMap: Record<string, string> = {
    nach: 'NACH',
    'nach auto debit': 'NACH',
    'auto debit': 'NACH',
    enach: 'NACH',
    ecs: 'ECS',
    upi: 'UPI',
    'upi autopay': 'UPI',
    si: 'Standing Instruction',
    'standing instruction': 'Standing Instruction',
    other: 'Other',
  };
  const rawApplicant = form.applicant || {};
  const rawNominee = form.nominee || {};
  const rawLoan = form.loan || {};
  const rawCall = form.call || {};
  return {
    ...fallback,
    revision: Number(apiData?.current?.revision || 0),
    status: apiData?.current?.formStatus === 'completed' ? 'completed' : 'draft',
    updatedAt: toMs(apiData?.current?.updatedAt || Date.now()),
    updatedBy: String(apiData?.current?.verifier?.name || ''),
    applicant: {
      ...fallback.applicant,
      ...rawApplicant,
      dependents: String(rawApplicant.dependents ?? fallback.applicant.dependents ?? ''),
      gender: normalizeChoice(rawApplicant.gender, genderMap) ?? fallback.applicant.gender,
      maritalStatus: normalizeChoice(rawApplicant.maritalStatus, maritalMap) ?? fallback.applicant.maritalStatus,
      residenceType: normalizeChoice(rawApplicant.residenceType, residenceMap) ?? fallback.applicant.residenceType,
    },
    contact: { ...fallback.contact, ...(form.contact || {}) },
    address: {
      ...fallback.address,
      ...(form.address || {}),
      yearsCurrentAddress: String(form.address?.yearsCurrentAddress ?? fallback.address.yearsCurrentAddress ?? ''),
      isPermanent: Boolean(form.address?.isPermanent ?? fallback.address.isPermanent),
    },
    employment: {
      ...fallback.employment,
      ...(form.employment || {}),
      netMonthlyIncome: String(form.employment?.netMonthlyIncome ?? fallback.employment.netMonthlyIncome ?? ''),
      lastYearItrAmount: String(form.employment?.lastYearItrAmount ?? ''),
      totalExperienceYears: String(form.employment?.totalExperienceYears ?? ''),
      currentTenureYears: String(form.employment?.currentTenureYears ?? ''),
    },
    loan: {
      ...fallback.loan,
      ...rawLoan,
      requestedAmount: String(rawLoan.requestedAmount ?? fallback.loan.requestedAmount ?? ''),
      requestedTenureMonths: String(rawLoan.requestedTenureMonths ?? ''),
      offeredAmount: String(rawLoan.offeredAmount ?? ''),
      offeredTenureMonths: String(rawLoan.offeredTenureMonths ?? ''),
      estimatedEmi: String(rawLoan.estimatedEmi ?? ''),
      repaymentMode: normalizeChoice(rawLoan.repaymentMode, repaymentMap) ?? fallback.loan.repaymentMode,
    },
    bank: { ...fallback.bank, ...(form.bank || {}) },
    kyc: { ...fallback.kyc, ...(form.kyc || {}) },
    references: Array.isArray(form.references) ? form.references : [],
    nominee: {
      ...fallback.nominee,
      ...rawNominee,
      gender: normalizeChoice(rawNominee.gender, genderMap) ?? fallback.nominee.gender,
    },
    manager: { ...fallback.manager, ...(form.manager || {}) },
    documentsProvided: Array.isArray(form.documentsProvided) ? form.documentsProvided : [],
    call: {
      ...fallback.call,
      ...rawCall,
      outcome: rawCall.outcome || fallback.call.outcome,
      customerConsent: Boolean(rawCall.customerConsent ?? fallback.call.customerConsent),
      customerConfirmed: Boolean(rawCall.customerConfirmed ?? fallback.call.customerConfirmed),
    },
    postSanction: {
      ...fallback.postSanction,
      ...(form.postSanction || {}),
      approvedAmount: String(form.postSanction?.approvedAmount ?? ''),
      approvedTenureMonths: String(form.postSanction?.approvedTenureMonths ?? ''),
      processingFees: String(form.postSanction?.processingFees ?? ''),
      disbursedAmount: String(form.postSanction?.disbursedAmount ?? ''),
    },
  };
}

async function verifyLiveBearerUser(req: express.Request): Promise<{
  user: SessionUser | null;
  error?: string;
  needsBootstrap?: boolean;
  bootstrapStatus?: any;
}> {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return { user: null, error: 'Sign in is required.' };
  const { adminAuth, db, getStaffRole, isAgentSuspended, staffAuthTimeIsFresh } = await loadAdminSdk();
  let decoded: any;
  try {
    decoded = await adminAuth.verifyIdToken(match[1], true);
  } catch {
    return { user: null, error: 'Your Firebase session is invalid or expired. Please sign in again.' };
  }
  const role = typeof decoded.role === 'string' ? decoded.role : 'unassigned';
  const [userSnap, agentSnap] = await Promise.all([
    db.collection('users').doc(decoded.uid).get().catch(() => null),
    role === 'agent' ? db.collection('agentProfiles').doc(decoded.uid).get().catch(() => null) : Promise.resolve(null),
  ]);
  const userProfile = userSnap?.exists ? userSnap.data() : {};
  const agentProfile = agentSnap?.exists ? agentSnap.data() : {};

  if (role === 'admin') {
    const marker = await db.collection('settings').doc('adminBootstrap').get();
    if (!marker.exists || marker.data()?.uid !== decoded.uid) {
      const bootRes = await callNetlifyFunction('bootstrap-admin', req, { method: 'GET' });
      return {
        user: null,
        needsBootstrap: Boolean(bootRes.data?.isBootstrapEmail),
        bootstrapStatus: bootRes.data,
        error: bootRes.data?.message || 'Administrator marker requires confirmation.',
      };
    }
    return {
      user: {
        uid: decoded.uid,
        email: decoded.email || '',
        displayName: userProfile?.displayName || decoded.name || decoded.email || 'System Owner',
        role: 'admin',
        permissions: ['*'],
      },
    };
  }

  if (role === 'staff') {
    const roleId = String(decoded.staffRoleId || '');
    const accessSnap = await db.collection('staffAccess').doc(decoded.uid).get();
    const access = accessSnap.exists ? accessSnap.data() : null;
    if (!access || access.active !== true || access.roleId !== roleId || !staffAuthTimeIsFresh(decoded.auth_time, access.validAfter)) {
      return { user: null, error: 'Your staff access has changed or been suspended. Contact the System Owner.' };
    }
    const staffRole = await getStaffRole(roleId);
    if (!staffRole) return { user: null, error: 'Your staff role is disabled. Contact the System Owner.' };
    const permissions = Object.keys(staffRole.permissions || {}).filter(k => staffRole.permissions[k] === true);
    return {
      user: {
        uid: decoded.uid,
        email: decoded.email || '',
        displayName: userProfile?.displayName || decoded.name || decoded.email || 'BFS Staff',
        role: 'staff',
        staffRoleId: roleId,
        staffRoleName: staffRole.name,
        agentTypeScope: staffRole.agentTypeScope || 'all',
        permissions,
      },
    };
  }

  if (role === 'agent') {
    if (isAgentSuspended({ userProfile, agentProfile })) {
      return { user: null, error: 'This agent account is suspended. Contact the System Owner.' };
    }
    return {
      user: {
        uid: decoded.uid,
        email: decoded.email || '',
        displayName: agentProfile?.displayName || userProfile?.displayName || decoded.name || decoded.email || 'Partner Agent',
        role: 'agent',
        agentType: decoded.agentType === 'sales' ? 'sales' : 'csc',
        agentId: agentProfile?.agentId || decoded.agentId || '',
        permissions: ['leads.read_own', 'leads.create'],
      },
    };
  }

  // Check if this unassigned user is the primary admin eligible for bootstrap
  const bootRes = await callNetlifyFunction('bootstrap-admin', req, { method: 'GET' });
  if (bootRes.data?.isBootstrapEmail) {
    return {
      user: null,
      needsBootstrap: true,
      bootstrapStatus: bootRes.data,
      error: bootRes.data?.message || 'Initial administrator activation required.',
    };
  }

  return {
    user: {
      uid: decoded.uid,
      email: decoded.email || '',
      displayName: userProfile?.displayName || decoded.name || decoded.email || 'Applicant',
      role: 'applicant',
      permissions: [],
    },
  };
}

export interface LiveRouteOptions {
  strictProduction?: boolean;
}

export function registerLiveRoutes(
  app: express.Express,
  buildEnvStatus: () => Array<{ key: string; configured: boolean; scope: string }>,
  securityAuditItems: any[],
  options: LiveRouteOptions = {},
) {
  const strictProduction = Boolean(options.strictProduction);
  const liveReady = () => isLiveFirebaseServerConfigured();

  // Always expose auth mode & ONLY public Firebase web identifiers (never server secrets)
  app.get('/api/auth/config', (_req, res) => {
    const serverConfigured = liveReady();
    const firebaseConfig = getPublicFirebaseConfig();
    const isLive = serverConfigured && Boolean(firebaseConfig);
    res.json({
      mode: isLive ? 'live' : strictProduction ? 'unconfigured' : 'preview',
      serverConfigured,
      firebaseWebConfigured: Boolean(firebaseConfig),
      firebaseConfig: isLive ? firebaseConfig : null,
    });
  });

  // Fail-closed guard in production: never fall through to demo/in-memory routes when Firebase is unavailable.
  if (strictProduction) {
    app.use(['/api', '/.netlify/functions'], (req, res, next) => {
      if (req.baseUrl === '/api' && (req.path === '/auth/config' || req.path === '/health')) {
        next();
        return;
      }
      if (!liveReady()) {
        res.status(503).json({ error: 'Live Firebase backend is not configured on this server.' });
        return;
      }
      next();
    });
  }

  // Live Netlify-compatible endpoint passthrough (strict allowlist + origin guard)
  app.all('/.netlify/functions/:fnName', async (req, res) => {
    if (!liveReady()) {
      res.status(503).json({ error: 'Live Firebase backend is not configured on this server.' });
      return;
    }
    const fnName = String(req.params.fnName || '');
    if (!ALLOWED_NETLIFY_FUNCTIONS.has(fnName)) {
      res.status(404).json({ error: 'Function not found.' });
      return;
    }
    try {
      const query: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.query)) {
        if (typeof v === 'string') query[k] = v;
      }
      const rawBody = typeof req.body === 'string' ? req.body : undefined;
      const { status, data, response } = await callNetlifyFunction(fnName, req, { query, rawBody });
      if (data !== null) {
        res.status(status).json(data);
      } else {
        const buf = Buffer.from(await response.arrayBuffer());
        res.status(status).type(response.headers.get('content-type') || 'application/octet-stream').send(buf);
      }
    } catch (err: any) {
      res.status(Number.isInteger(err?.status) ? err.status : 500).json({ error: err?.message || 'Backend error.' });
    }
  });

  // Authenticated profile + bootstrap check
  app.get('/api/auth/me', async (req, res) => {
    if (!liveReady()) {
      res.status(503).json({ error: 'Live Firebase backend is not configured.' });
      return;
    }
    try {
      const result = await verifyLiveBearerUser(req);
      if (result.needsBootstrap) {
        res.status(200).json({ ok: false, needsBootstrap: true, bootstrapStatus: result.bootstrapStatus, error: result.error });
        return;
      }
      if (!result.user) {
        res.status(401).json({ error: result.error || 'Authentication required.' });
        return;
      }
      res.json({ ok: true, user: result.user });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not verify session.' });
    }
  });

  app.post('/api/auth/bootstrap-admin', async (req, res) => {
    if (!liveReady()) {
      res.status(503).json({ error: 'Live Firebase backend is not configured.' });
      return;
    }
    try {
      const out = await callNetlifyFunction('bootstrap-admin', req, { method: 'POST' });
      res.status(out.status).json(out.data);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Bootstrap failed.' });
    }
  });

  // Override /api/* routes when live Firebase backend is configured
  app.get('/api/public/registration-fee', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('registration-fee', req, { method: 'GET' });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      res.json({
        cscFee: Number(out.data?.fees?.csc ?? 499),
        salesFee: Number(out.data?.fees?.sales ?? 0),
        currency: 'INR',
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Fee lookup failed.' });
    }
  });

  app.post('/api/public/applications', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('create-agent-application', req, { method: 'POST', body: req.body });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      res.status(out.status).json({ ok: true, application: mapFirestoreApplication(out.data?.application || out.data) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not submit application.' });
    }
  });

  app.get('/api/leads', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const out = await callNetlifyFunction('list-workspace-leads', req, { method: 'GET', query: q ? { q } : undefined });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const leads = Array.isArray(out.data?.leads) ? out.data.leads.map(mapFirestoreLead) : [];
      res.json({ ok: true, leads, totalVisible: Number(out.data?.totalVisible ?? leads.length) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load leads.' });
    }
  });

  app.post('/api/leads', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const idempotencyKey = req.body?.idempotencyKey || `bfs_${crypto.randomUUID().replace(/-/g, '')}`;
      const out = await callNetlifyFunction('create-lead', req, {
        method: 'POST',
        body: { ...req.body, idempotencyKey },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      res.status(out.status).json({ ok: true, lead: mapFirestoreLead(out.data?.lead || out.data) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not create lead.' });
    }
  });

  app.get('/api/leads/:leadId/internal-notes', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('get-lead-internal-notes', req, {
        method: 'GET',
        query: { leadId: String(req.params.leadId) },
      });
      res.status(out.status).json(out.data);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load internal notes.' });
    }
  });

  app.patch('/api/leads/:leadId', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const leadId = String(req.params.leadId);
      let updatedLead: any = null;
      if (req.body?.status !== undefined || req.body?.internalNotes !== undefined) {
        const out = await callNetlifyFunction('update-lead', req, {
          method: 'PATCH',
          body: {
            leadId,
            ...(req.body.status !== undefined ? { status: req.body.status } : {}),
            ...(req.body.internalNotes !== undefined ? { internal: req.body.internalNotes } : {}),
          },
        });
        if (out.status >= 400) return res.status(out.status).json(out.data);
        updatedLead = out.data?.lead;
      }
      if (Array.isArray(req.body?.assignedStaffUids)) {
        const currentRes = await callNetlifyFunction('manage-lead-assignment', req, {
          method: 'GET',
          query: { leadId },
        });
        const expected = currentRes.data?.assignedStaffUids || [];
        const saveRes = await callNetlifyFunction('manage-lead-assignment', req, {
          method: 'POST',
          body: {
            leadId,
            assignedStaffUids: req.body.assignedStaffUids,
            expectedAssignedStaffUids: expected,
          },
        });
        if (saveRes.status >= 400) return res.status(saveRes.status).json(saveRes.data);
      }
      const listOut = await callNetlifyFunction('list-workspace-leads', req, { method: 'GET', query: { q: leadId } });
      const fresh = (listOut.data?.leads || []).find((l: any) => l.id === leadId) || updatedLead;
      if (!fresh) return res.status(404).json({ error: 'Lead not found.' });
      res.json({ ok: true, lead: mapFirestoreLead(fresh) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not update lead.' });
    }
  });

  app.get('/api/leads/:leadId/televerification', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const leadId = String(req.params.leadId);
      const out = await callNetlifyFunction('get-loan-televerification', req, {
        method: 'GET',
        query: { leadId },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      res.json({ ok: true, record: mapFirestoreTeleverification(leadId, out.data) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load televerification form.' });
    }
  });

  app.put('/api/leads/:leadId/televerification', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const leadId = String(req.params.leadId);
      const body = req.body || {};
      const out = await callNetlifyFunction('save-loan-televerification', req, {
        method: 'POST',
        body: {
          leadId,
          submissionId: `bfs_tv_${crypto.randomUUID().replace(/-/g, '')}`,
          expectedRevision: Number(body.revision || 0),
          formStatus: body.status === 'completed' ? 'completed' : 'draft',
          form: {
            applicant: body.applicant,
            contact: body.contact,
            address: body.address,
            employment: body.employment,
            loan: body.loan,
            bank: body.bank,
            kyc: body.kyc,
            references: body.references,
            nominee: body.nominee,
            manager: body.manager,
            documentsProvided: body.documentsProvided,
            call: body.call,
            postSanction: body.postSanction,
          },
        },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const refreshed = await callNetlifyFunction('get-loan-televerification', req, { method: 'GET', query: { leadId } });
      res.json({ ok: true, record: mapFirestoreTeleverification(leadId, refreshed.data) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not save televerification form.' });
    }
  });

  app.get('/api/leads/:leadId/televerification/pdf', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const leadId = String(req.params.leadId);
      const out = await callNetlifyFunction('generate-loan-televerification-pdf', req, {
        method: 'POST',
        body: { leadId },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      if (out.data?.fileId) {
        const dl = await callNetlifyFunction('create-download-url', req, {
          method: 'GET',
          query: { leadId, fileId: String(out.data.fileId), kind: 'televerification-pdf' },
        });
        const signedUrl = dl.data?.downloadUrl || dl.data?.url;
        if (signedUrl) {
          const pdfRes = await fetch(signedUrl);
          if (pdfRes.ok) {
            const buf = Buffer.from(await pdfRes.arrayBuffer());
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `attachment; filename="BFS_Loan_Application_${leadId}.pdf"`);
            res.send(buf);
            return;
          }
        }
      }
      res.status(502).json({ error: 'PDF was generated but download URL could not be retrieved.' });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not generate PDF.' });
    }
  });

  app.get('/api/leads/:leadId/documents', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const leadId = String(req.params.leadId);
      const out = await callNetlifyFunction('list-lead-files', req, {
        method: 'GET',
        query: { leadId },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const mapFile = (f: any, kind: 'document' | 'visit-image' | 'generated'): LeadDocument => ({
        id: String(f.fileId || f.id || ''),
        name: String(f.fileName || f.name || 'Document'),
        kind,
        category: f.category ? String(f.category) : undefined,
        mimeType: String(f.contentType || 'application/pdf'),
        sizeBytes: Number(f.size || 0),
        sha256: String(f.sha256 || '').slice(0, 12),
        uploadedBy: String(f.uploadedByName || f.uploadedByUid || f.createdByUid || 'BFS'),
        uploadedAt: toMs(f.uploadedAt || f.createdAt),
      });
      const docs = Array.isArray(out.data?.documents) ? out.data.documents.map((f: any) => mapFile(f, 'document')) : [];
      const imgs = Array.isArray(out.data?.visitImages) ? out.data.visitImages.map((f: any) => mapFile(f, 'visit-image')) : [];
      const gen = Array.isArray(out.data?.generatedFiles) ? out.data.generatedFiles.map((f: any) => mapFile(f, 'generated')) : [];
      res.json({ ok: true, documents: [...docs, ...imgs, ...gen] });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load lead documents.' });
    }
  });

  app.post('/api/leads/:leadId/documents', async (req, res, next) => {
    if (!liveReady()) return next();
    const { user, error } = await verifyLiveBearerUser(req);
    if (!user) return res.status(401).json({ error: error || 'Authentication required.' });
    return res.status(400).json({
      error: 'Select a real PDF, JPG, PNG, DOC, or DOCX file to upload to the lead vault.',
    });
  });

  app.post('/api/leads/:leadId/documents/upload', express.json({ limit: '6mb' }), async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const leadId = String(req.params.leadId);
      const body = req.body || {};
      const fileName = String(body.fileName || '').trim().replace(/[\\/]/g, '_').slice(0, 160);
      const contentType = String(body.contentType || '').trim().toLowerCase();
      const kind = body.kind === 'visit-image' ? 'visit-image' : 'document';
      const category = kind === 'visit-image' ? 'Visit Image' : String(body.category || 'Other').trim();
      const description = String(body.description || '').trim().slice(0, 300);
      const rawBase64 = String(body.contentBase64 || '');
      if (!fileName || !contentType || !rawBase64) {
        return res.status(400).json({ error: 'Select a valid PDF, JPG, PNG, DOC, or DOCX file.' });
      }
      const bytes = Buffer.from(rawBase64, 'base64');
      if (!bytes.length || bytes.length > 4 * 1024 * 1024) {
        return res.status(400).json({ error: 'File must be between 1 byte and 4 MB.' });
      }

      const prep = await callNetlifyFunction('create-upload-url', req, {
        method: 'POST',
        body: {
          leadId,
          fileName,
          contentType,
          size: bytes.length,
          category,
          kind,
          description,
        },
      });
      if (prep.status >= 400) return res.status(prep.status).json(prep.data);

      const { fileId, uploadUrl } = prep.data || {};
      if (!fileId || !uploadUrl) {
        return res.status(502).json({ error: 'Storage server did not return an upload link.' });
      }

      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        body: bytes,
      });
      if (!putRes.ok) {
        return res.status(502).json({ error: `Storage upload failed (${putRes.status}). Check bucket credentials and try again.` });
      }

      const confirmed = await callNetlifyFunction('confirm-upload', req, {
        method: 'POST',
        body: { fileId },
      });
      if (confirmed.status >= 400) return res.status(confirmed.status).json(confirmed.data);

      const f = confirmed.data?.file || {};
      const document: LeadDocument = {
        id: String(f.fileId || fileId),
        name: String(f.fileName || fileName),
        kind,
        category: String(f.category || category),
        mimeType: String(f.contentType || contentType),
        sizeBytes: Number(f.size || bytes.length),
        sha256: String(f.sha256 || '').slice(0, 12),
        uploadedBy: String(f.uploadedByName || f.uploadedByUid || 'BFS'),
        uploadedAt: toMs(f.uploadedAt || Date.now()),
      };
      res.status(201).json({ ok: true, document });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not upload lead document.' });
    }
  });

  app.get('/api/leads/:leadId/documents/:fileId/download-url', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const leadId = String(req.params.leadId);
      const fileId = String(req.params.fileId);
      const kind = req.query.kind === 'visit-image' ? 'visit-image' : 'document';
      const query: Record<string, string> = { leadId, fileId, kind };
      if (req.query.preview === '1') query.preview = '1';
      const out = await callNetlifyFunction('create-download-url', req, {
        method: 'GET',
        query,
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      res.json({ ok: true, downloadUrl: out.data?.downloadUrl, expiresIn: out.data?.expiresIn || 60 });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not create download link.' });
    }
  });

  app.delete('/api/leads/:leadId/documents/:docId', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const leadId = String(req.params.leadId);
      const fileId = String(req.params.docId);
      const rawKind = String(req.query.kind || 'document');
      const kind = rawKind === 'visit-image' || rawKind === 'generated' ? rawKind : 'document';
      const out = await callNetlifyFunction('delete-lead-file', req, {
        method: 'DELETE',
        body: { leadId, fileId, kind },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not delete document.' });
    }
  });

  app.get('/api/dashboard/summary', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const { user, error } = await verifyLiveBearerUser(req);
      if (!user) return res.status(401).json({ error: error || 'Authentication required.' });
      const [leadsOut, feeOut, sumOut] = await Promise.all([
        callNetlifyFunction('list-workspace-leads', req, { method: 'GET' }),
        callNetlifyFunction('registration-fee', req, { method: 'GET' }),
        user.role === 'admin' || user.role === 'staff'
          ? callNetlifyFunction('admin-dashboard-summary', req, { method: 'GET' })
          : Promise.resolve({ status: 200, data: {} }),
      ]);
      const visibleLeads: Lead[] = Array.isArray(leadsOut.data?.leads) ? leadsOut.data.leads.map(mapFirestoreLead) : [];
      const statusCounts: Record<string, number> = { New: 0, Contacted: 0, Processing: 0, Approved: 0, Rejected: 0 };
      let totalPipeline = 0;
      let approvedVolume = 0;
      let cscCount = 0;
      let salesCount = 0;
      for (const l of visibleLeads) {
        statusCounts[l.status] = (statusCounts[l.status] || 0) + 1;
        totalPipeline += l.amount;
        if (l.status === 'Approved') approvedVolume += l.amount;
        if (l.agentType === 'sales') salesCount++;
        else cscCount++;
      }
      const s = sumOut.data || {};
      res.json({
        totalLeads: visibleLeads.length,
        statusCounts,
        totalPipeline,
        approvedVolume,
        cscCount,
        salesCount,
        totalAgents: Number(s.totalAgents || 0),
        pendingApplications: Number(s.pendingApplications || 0),
        totalCollected: Number(s.totalRegistrationRevenue || 0),
        paymentIssuesCount: Number(s.unmatchedCredits || 0),
        storageUsedMb: 0,
        storageQuotaMb: 5120,
        environment: s.upiMode === 'live' || process.env.UPI_MODE === 'live' ? 'production' : 'sandbox',
        fees: {
          cscFee: Number(feeOut.data?.fees?.csc ?? s.cscRegistrationFee ?? 499),
          salesFee: Number(feeOut.data?.fees?.sales ?? s.salesRegistrationFee ?? 0),
        },
        unreadNotifications: 0,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load dashboard summary.' });
    }
  });

  app.get('/api/applications', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('admin-agent-applications', req, { method: 'GET' });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const items = Array.isArray(out.data?.items) ? out.data.items.map(mapFirestoreApplication) : [];
      res.json({ ok: true, applications: items });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load applications.' });
    }
  });

  app.patch('/api/applications/:id/review', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const applicationId = String(req.params.id);
      const out = await callNetlifyFunction('review-agent-application', req, {
        method: 'POST',
        body: {
          applicationId,
          action: req.body?.decision,
          message: req.body?.reason,
          reason: req.body?.reason,
        },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const refreshed = await callNetlifyFunction('admin-agent-applications', req, { method: 'GET' });
      const found = (refreshed.data?.items || []).find((a: any) => a.id === applicationId);
      res.json({ ok: true, application: found ? mapFirestoreApplication(found) : null });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Review failed.' });
    }
  });

  app.get('/api/applications/:id/documents', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const applicationId = String(req.params.id);
      const out = await callNetlifyFunction('list-application-files', req, {
        method: 'GET',
        query: { applicationId },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const documents = Array.isArray(out.data?.items)
        ? out.data.items.map((f: any) => ({
            fileId: String(f.fileId || f.id || ''),
            fileName: String(f.fileName || 'Document'),
            contentType: String(f.contentType || 'application/pdf'),
            size: Number(f.size || 0),
            category: String(f.category || 'Other'),
            description: String(f.description || ''),
            uploadedAt: toMs(f.uploadedAt),
            uploadedByUid: String(f.uploadedByUid || ''),
            sha256: String(f.sha256 || ''),
          }))
        : [];
      res.json({ ok: true, documents });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load application documents.' });
    }
  });

  app.post('/api/applications/:id/documents/upload', express.json({ limit: '6mb' }), async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const applicationId = String(req.params.id);
      const body = req.body || {};
      const fileName = String(body.fileName || '').trim().replace(/[\\/]/g, '_').slice(0, 160);
      const contentType = String(body.contentType || '').trim().toLowerCase();
      const category = String(body.category || 'Other').trim();
      const description = String(body.description || '').trim().slice(0, 300);
      const rawBase64 = String(body.contentBase64 || '');
      if (!fileName || !contentType || !rawBase64) {
        return res.status(400).json({ error: 'Select a valid PDF, JPG, PNG, DOC, or DOCX file.' });
      }
      const bytes = Buffer.from(rawBase64, 'base64');
      if (!bytes.length || bytes.length > 4 * 1024 * 1024) {
        return res.status(400).json({ error: 'File must be between 1 byte and 4 MB.' });
      }

      // Step 1: reserve quota and create signed PUT URL using existing Netlify function
      const prep = await callNetlifyFunction('create-upload-url', req, {
        method: 'POST',
        body: {
          applicationId,
          fileName,
          contentType,
          size: bytes.length,
          category,
          kind: 'document',
          description,
        },
      });
      if (prep.status >= 400) return res.status(prep.status).json(prep.data);

      const { fileId, uploadUrl } = prep.data || {};
      if (!fileId || !uploadUrl) {
        return res.status(502).json({ error: 'Storage server did not return an upload link.' });
      }

      // Step 2: upload bytes server-side to avoid browser R2/Filebase CORS failures
      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        body: bytes,
      });
      if (!putRes.ok) {
        return res.status(502).json({ error: `Storage upload failed (${putRes.status}). Check bucket credentials and try again.` });
      }

      // Step 3: confirm upload (magic-byte validation, SHA-256 dedupe, permanent promotion)
      const confirmed = await callNetlifyFunction('confirm-upload', req, {
        method: 'POST',
        body: { fileId },
      });
      if (confirmed.status >= 400) return res.status(confirmed.status).json(confirmed.data);

      const f = confirmed.data?.file || {};
      res.status(201).json({
        ok: true,
        document: {
          fileId: String(f.fileId || fileId),
          fileName: String(f.fileName || fileName),
          contentType: String(f.contentType || contentType),
          size: Number(f.size || bytes.length),
          category: String(f.category || category),
          description: String(f.description || description),
          uploadedAt: toMs(f.uploadedAt || Date.now()),
          uploadedByUid: String(f.uploadedByUid || ''),
          sha256: String(f.sha256 || ''),
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not upload document.' });
    }
  });

  app.get('/api/applications/:id/documents/:fileId/download-url', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const applicationId = String(req.params.id);
      const fileId = String(req.params.fileId);
      const preview = req.query.preview === '1' ? '1' : '';
      const query: Record<string, string> = { applicationId, fileId, kind: 'document' };
      if (preview) query.preview = '1';
      const out = await callNetlifyFunction('create-download-url', req, {
        method: 'GET',
        query,
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      res.json({ ok: true, downloadUrl: out.data?.downloadUrl, expiresIn: out.data?.expiresIn || 60 });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not create download link.' });
    }
  });

  app.get('/api/agents', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('admin-list-agents', req, { method: 'GET' });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const items = Array.isArray(out.data?.items) ? out.data.items.map(mapFirestoreAgent) : [];
      res.json({ ok: true, agents: items });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load agents.' });
    }
  });

  app.patch('/api/agents/:uid/status', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const uid = String(req.params.uid);
      const action = req.body?.status === 'suspended' ? 'suspend' : 'reactivate';
      const reason = String(req.body?.reason || '').trim().slice(0, 1000);
      if (!reason) {
        return res.status(400).json({ error: 'A reason is required to suspend or reactivate an agent.' });
      }
      const out = await callNetlifyFunction('admin-manage-agent', req, {
        method: 'POST',
        body: { uid, action, reason },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const refreshed = await callNetlifyFunction('admin-list-agents', req, { method: 'GET' });
      const found = (refreshed.data?.items || []).find((a: any) => a.uid === uid);
      res.json({ ok: true, agent: found ? mapFirestoreAgent(found) : null });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not update agent status.' });
    }
  });

  app.get('/api/payments', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const [payOut, feeOut] = await Promise.all([
        callNetlifyFunction('admin-upi-payments', req, { method: 'GET' }),
        callNetlifyFunction('registration-fee', req, { method: 'GET' }),
      ]);
      if (payOut.status >= 400) return res.status(payOut.status).json(payOut.data);
      const fees: FeeSettings = {
        cscFee: Number(feeOut.data?.fees?.csc ?? 499),
        salesFee: Number(feeOut.data?.fees?.sales ?? 0),
      };
      res.json({
        ok: true,
        mode: payOut.data?.mode === 'live' ? 'live' : 'test',
        payments: (payOut.data?.orders || []) as PaymentRecord[],
        links: payOut.data?.links || [],
        unmatchedCredits: payOut.data?.unmatchedCredits || [],
        gateway: payOut.data?.gateway || {
          configured: false,
          reachable: false,
          mode: 'test',
          merchantVpa: '',
          merchantName: 'Bharat Financial Services',
          bankFilterMode: 'all',
          imapEnabled: false,
          imapConnected: false,
          activeOrders: 0,
          unmatchedCredits: 0,
          pendingWebhooks: 0,
          lastImapSyncAtMs: null,
        },
        fees,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load Direct UPI payments.' });
    }
  });

  app.put('/api/payments/fees', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const cscFee = Number(req.body?.cscFee);
      const salesFee = Number(req.body?.salesFee);
      const [cscOut, salesOut] = await Promise.all([
        callNetlifyFunction('update-registration-fee', req, { method: 'PUT', body: { agentType: 'csc', fee: cscFee } }),
        callNetlifyFunction('update-registration-fee', req, { method: 'PUT', body: { agentType: 'sales', fee: salesFee } }),
      ]);
      if (cscOut.status >= 400) return res.status(cscOut.status).json(cscOut.data);
      if (salesOut.status >= 400) return res.status(salesOut.status).json(salesOut.data);
      res.json({ ok: true, fees: { cscFee, salesFee } });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not update fees.' });
    }
  });

  app.post('/api/payments/upi/orders', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('upi-create-order', req, { method: 'POST', body: req.body });
      res.status(out.status).json(out.data);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not create UPI order.' });
    }
  });

  app.post('/api/payments/upi/links', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('upi-create-payment-link', req, { method: 'POST', body: req.body });
      res.status(out.status).json(out.data);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not create UPI payment link.' });
    }
  });

  app.post('/api/payments/upi/action', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('admin-upi-action', req, { method: 'POST', body: req.body });
      res.status(out.status).json(out.data);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Action failed.' });
    }
  });

  app.get('/api/public/checkout/:token', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('upi-public-checkout', req, {
        method: 'GET',
        query: { token: String(req.params.token || '') },
      });
      res.status(out.status).json(out.data);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load checkout.' });
    }
  });

  app.post('/api/public/checkout/:token/utr', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('upi-public-checkout', req, {
        method: 'POST',
        body: { token: String(req.params.token || ''), action: 'submit_utr', utr: req.body?.utr },
      });
      res.status(out.status).json(out.data);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not submit UTR.' });
    }
  });

  app.post('/api/webhooks/upi', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
      const out = await callNetlifyFunction('upi-webhook', req, { method: 'POST', rawBody });
      res.status(out.status).json(out.data);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Webhook error.' });
    }
  });

  app.post('/api/public/applications/:applicationId/pay', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('upi-create-order', req, {
        method: 'POST',
        body: { targetType: 'application', targetId: String(req.params.applicationId || '') },
      });
      res.status(out.status).json(out.data);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not start registration payment.' });
    }
  });

  app.get('/api/public/applications/:applicationId/pay', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const authHeader = String(req.headers.authorization || '');
      const match = authHeader.match(/^Bearer\s+(.+)$/i);
      if (!match) return res.status(401).json({ error: 'Sign in is required.' });
      const { adminAuth, db, getStaffRole, staffAuthTimeIsFresh } = await loadAdminSdk();
      let decoded: any;
      try {
        decoded = await adminAuth.verifyIdToken(match[1], true);
      } catch {
        return res.status(401).json({ error: 'Your session expired. Sign in again.' });
      }
      const role = String(decoded.role || 'unassigned');
      const applicationId = String(req.params.applicationId || '');
      const appSnap = await db.collection('agentApplications').doc(applicationId).get();
      if (!appSnap.exists) return res.status(404).json({ error: 'Application not found.' });
      const data = appSnap.data() || {};

      let allowed = role === 'admin' || data.uid === decoded.uid;
      if (!allowed && role === 'staff') {
        const accessSnap = await db.collection('staffAccess').doc(decoded.uid).get();
        const access = accessSnap.exists ? accessSnap.data() : null;
        if (access?.active === true && access.roleId && staffAuthTimeIsFresh(decoded.auth_time, access.validAfter)) {
          const staffRole = await getStaffRole(access.roleId);
          const perms = staffRole?.permissions || {};
          const appAgentType = data.agentType === 'sales' ? 'sales' : 'csc';
          const roleScope = staffRole?.agentTypeScope || 'none';
          const scopeAllowed = roleScope === 'all' || roleScope === appAgentType;
          allowed = Boolean(
            staffRole?.active !== false &&
            scopeAllowed &&
            (perms['applications.read'] || perms['payments.read'])
          );
        }
      }
      if (!allowed) {
        return res.status(403).json({ error: 'You do not have permission to view this payment status.' });
      }

      if (data.paymentVerified === true || data.payment?.status === 'PAID_VERIFIED') {
        return res.json({
          ok: true,
          status: 'PAID_VERIFIED',
          utrMasked: data.payment?.utr ? `••••${String(data.payment.utr).slice(-4)}` : '',
          amountPaid: Number(data.payment?.amountPaid || data.registrationFee || 0),
        });
      }
      return res.json({ ok: true, status: 'PENDING' });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not check payment status.' });
    }
  });

  app.get('/api/staff', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('admin-staff-access', req, { method: 'GET' });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const roles: StaffRoleTemplate[] = (out.data?.roles || []).map((r: any) => ({
        id: String(r.id),
        name: String(r.name),
        description: String(r.description || ''),
        agentTypeScope: r.agentTypeScope || 'all',
        leadScope: r.leadScope === 'assigned' ? 'assigned' : 'all',
        builtIn: Boolean(r.builtIn),
        active: r.active !== false,
        permissions: r.permissions || {},
      }));
      const roleNameMap = new Map(roles.map(r => [r.id, r.name]));
      const roleScopeMap = new Map(roles.map(r => [r.id, r.agentTypeScope]));
      const members: StaffMember[] = (out.data?.users || []).map((u: any) => ({
        uid: String(u.uid),
        displayName: String(u.displayName || u.email),
        email: String(u.email || ''),
        roleId: String(u.staffRoleId || u.role || ''),
        roleName: roleNameMap.get(String(u.staffRoleId || '')) || (u.isSystemOwner ? 'System Owner' : u.role),
        role: String(u.role || ''),
        staffStatus: String(u.staffStatus || ''),
        isSystemOwner: Boolean(u.isSystemOwner || u.role === 'admin'),
        agentTypeScope: roleScopeMap.get(String(u.staffRoleId || '')) || 'all',
        active: !u.disabled && u.staffStatus !== 'suspended' && u.staffStatus !== 'revoked',
        emailVerified: Boolean(u.emailVerified),
        invitationStatus: u.staffStatus === 'pending_verification' ? 'pending' : 'accepted',
      }));
      res.json({
        ok: true,
        roles,
        members,
        permissionCatalog: Array.isArray(out.data?.permissionCatalog) ? out.data.permissionCatalog : [],
        canManageStaff: Boolean(out.data?.canManageStaff),
        canManageRoles: Boolean(out.data?.canManageRoles),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load staff.' });
    }
  });

  app.post('/api/staff/roles', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const permissionsInput = req.body?.permissions;
      const permissionList = Array.isArray(permissionsInput)
        ? permissionsInput
        : Object.entries(permissionsInput || {})
            .filter(([, enabled]) => Boolean(enabled))
            .map(([id]) => id);
      const out = await callNetlifyFunction('admin-staff-access', req, {
        method: 'POST',
        body: {
          action: 'create-role',
          role: {
            id: req.body?.id,
            name: req.body?.name,
            description: req.body?.description,
            agentTypeScope: req.body?.agentTypeScope,
            leadScope: req.body?.leadScope,
            permissions: permissionList,
          },
        },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const roleId = String(out.data?.roleId || req.body?.id || '');
      res.status(201).json({
        ok: true,
        role: {
          id: roleId,
          name: String(req.body?.name || roleId),
          description: String(req.body?.description || ''),
          agentTypeScope: ['all', 'csc', 'sales'].includes(req.body?.agentTypeScope) ? req.body.agentTypeScope : 'all',
          leadScope: req.body?.leadScope === 'assigned' ? 'assigned' : 'all',
          builtIn: false,
          active: true,
          permissions: Object.fromEntries(permissionList.map((id: string) => [id, true])),
        } as StaffRoleTemplate,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not create custom role.' });
    }
  });

  app.put('/api/staff/roles/:roleId', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const permissionsInput = req.body?.permissions;
      const permissionList = Array.isArray(permissionsInput)
        ? permissionsInput
        : Object.entries(permissionsInput || {})
            .filter(([, enabled]) => Boolean(enabled))
            .map(([id]) => id);
      const roleId = String(req.params.roleId || '').trim();
      const out = await callNetlifyFunction('admin-staff-access', req, {
        method: 'POST',
        body: {
          action: 'update-role',
          role: {
            id: roleId,
            name: req.body?.name,
            description: req.body?.description,
            agentTypeScope: req.body?.agentTypeScope,
            leadScope: req.body?.leadScope,
            permissions: permissionList,
          },
        },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      res.json({
        ok: true,
        role: {
          id: String(out.data?.roleId || roleId),
          name: String(req.body?.name || roleId),
          description: String(req.body?.description || ''),
          agentTypeScope: ['all', 'csc', 'sales'].includes(req.body?.agentTypeScope) ? req.body.agentTypeScope : 'all',
          leadScope: req.body?.leadScope === 'assigned' ? 'assigned' : 'all',
          builtIn: false,
          active: true,
          permissions: Object.fromEntries(permissionList.map((id: string) => [id, true])),
        } as StaffRoleTemplate,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not update custom role.' });
    }
  });

  app.post('/api/staff/members', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('admin-staff-access', req, {
        method: 'POST',
        body: {
          action: 'create-or-assign',
          displayName: req.body?.displayName,
          email: req.body?.email,
          roleId: req.body?.roleId,
        },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      res.json({
        ok: true,
        member: {
          uid: String(out.data?.uid || out.data?.email || Date.now()),
          displayName: String(req.body?.displayName || req.body?.email),
          email: String(req.body?.email || ''),
          roleId: String(req.body?.roleId || ''),
          roleName: String(out.data?.roleName || req.body?.roleId),
          agentTypeScope: 'all',
          active: Boolean(out.data?.activated),
          emailVerified: Boolean(out.data?.activated),
          invitationStatus: out.data?.pendingVerification ? 'pending' : 'accepted',
        } as StaffMember,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not invite staff member.' });
    }
  });

  app.patch('/api/staff/members/:uid/toggle', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const uid = String(req.params.uid || '').trim();
      if (!uid) return res.status(400).json({ error: 'Employee UID is required.' });
      const requestedAction = String(req.body?.action || 'toggle').trim();
      if (!['toggle', 'suspend', 'resume', 'revoke'].includes(requestedAction)) {
        return res.status(400).json({ error: 'Choose a valid staff action.' });
      }
      const out = await callNetlifyFunction('admin-staff-access', req, {
        method: 'POST',
        body: { action: requestedAction, uid },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const nextStatus = String(out.data?.status || (out.data?.active ? 'active' : 'suspended'));
      res.json({
        ok: true,
        message: out.data?.message || '',
        status: nextStatus,
        member: {
          uid: String(out.data?.uid || uid),
          email: String(out.data?.email || ''),
          active: Boolean(out.data?.active),
          staffStatus: nextStatus,
        },
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not update staff access.' });
    }
  });

  app.get('/api/verification-questions', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('list-verification-questions', req, {
        method: 'GET',
        query: { includeDisabled: '1' },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      const questions: VerificationQuestion[] = (out.data?.items || []).map((q: any, i: number) => ({
        id: String(q.id),
        prompt: String(q.label || q.prompt || ''),
        options: Array.isArray(q.options) ? q.options : [],
        required: Boolean(q.required),
        active: q.active !== false,
        order: Number(q.order || i + 1),
      }));
      res.json({ ok: true, questions });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load questions.' });
    }
  });

  app.post('/api/verification-questions', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const out = await callNetlifyFunction('manage-verification-question', req, {
        method: 'POST',
        body: { label: req.body?.prompt, options: req.body?.options, active: true },
      });
      if (out.status >= 400) return res.status(out.status).json(out.data);
      res.status(201).json({
        ok: true,
        question: {
          id: String(out.data?.id || ''),
          prompt: String(req.body?.prompt || ''),
          options: Array.isArray(req.body?.options) ? req.body.options : [],
          required: true,
          active: true,
          order: 100,
        } as VerificationQuestion,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not save question.' });
    }
  });

  app.get('/api/notifications', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const { user } = await verifyLiveBearerUser(req);
      if (!user) return res.status(401).json({ error: 'Authentication required.' });
      const { db } = await loadAdminSdk();
      const query = user.role === 'admin'
        ? db.collection('notifications').where('recipientRole', '==', 'admin').limit(30)
        : db.collection('notifications').where('recipientUid', '==', user.uid).limit(30);
      const snap = await query.get().catch(() => null);
      const notifications: DashboardNotification[] = (snap?.docs || [])
        .map((d: any) => ({
          id: d.id,
          title: String(d.data().title || 'Update'),
          message: String(d.data().message || ''),
          createdAt: toMs(d.data().createdAt),
          read: Boolean(d.data().read),
          leadId: d.data().leadId,
        }))
        .sort((a: DashboardNotification, b: DashboardNotification) => b.createdAt - a.createdAt);
      res.json({ ok: true, notifications });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load notifications.' });
    }
  });

  app.post('/api/notifications/mark-read', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const { user } = await verifyLiveBearerUser(req);
      if (!user) return res.status(401).json({ error: 'Authentication required.' });
      const { db } = await loadAdminSdk();
      const query = user.role === 'admin'
        ? db.collection('notifications').where('recipientRole', '==', 'admin').where('read', '==', false).limit(50)
        : db.collection('notifications').where('recipientUid', '==', user.uid).where('read', '==', false).limit(50);
      const snap = await query.get().catch(() => null);
      if (snap && !snap.empty) {
        const batch = db.batch();
        for (const doc of snap.docs) batch.update(doc.ref, { read: true });
        await batch.commit();
      }
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not mark notifications read.' });
    }
  });

  app.get('/api/audit', async (req, res, next) => {
    if (!liveReady()) return next();
    try {
      const { user } = await verifyLiveBearerUser(req);
      if (!user || (user.role !== 'admin' && user.role !== 'staff')) {
        return res.status(403).json({ error: 'Admin or staff permission required.' });
      }
      res.json({ ok: true, items: securityAuditItems, envStatus: buildEnvStatus() });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Could not load audit status.' });
    }
  });
}
