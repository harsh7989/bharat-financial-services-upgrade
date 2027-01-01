import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { buildEnvStatus, createBaseApp, isStrictProductionMode } from './server/createApp';
import {
  DEMO_ACCOUNTS,
  INITIAL_AGENTS,
  INITIAL_APPLICATIONS,
  INITIAL_LEADS,
  INITIAL_NOTIFICATIONS,
  INITIAL_PAYMENTS,
  INITIAL_QUESTIONS,
  INITIAL_STAFF_MEMBERS,
  INITIAL_STAFF_ROLES,
  INITIAL_UNMATCHED_CREDITS,
  INITIAL_UPI_LINKS,
  SECURITY_AUDIT_ITEMS,
  createDefaultTeleverification,
} from './src/data/demoSeed';
import { DEFAULT_LEAD_FILTERS, filterAndSortLeads } from './src/utils/leadSearch';
import type {
  AgentApplication,
  AgentProfile,
  ApplicationDocument,
  DashboardNotification,
  FeeSettings,
  Lead,
  LoanTeleverificationRecord,
  PaymentRecord,
  SessionUser,
  StaffMember,
  StaffRoleTemplate,
  UnmatchedCredit,
  UpiPaymentLink,
  VerificationQuestion,
} from './src/types/bfs';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const strictProduction = isStrictProductionMode();

// In-memory store seeded with deterministic BFS data for client demonstration.
// When deployed to Netlify with Firebase credentials, netlify/functions/* handles persistence.
const sessions = new Map<string, { user: SessionUser; expiresAt: number }>();
let leads: Lead[] = structuredClone(INITIAL_LEADS);
let applications: AgentApplication[] = structuredClone(INITIAL_APPLICATIONS);
let agents: AgentProfile[] = structuredClone(INITIAL_AGENTS);
let staffRoles: StaffRoleTemplate[] = structuredClone(INITIAL_STAFF_ROLES);
let staffMembers: StaffMember[] = structuredClone(INITIAL_STAFF_MEMBERS);
let payments: PaymentRecord[] = structuredClone(INITIAL_PAYMENTS);
let upiLinks: UpiPaymentLink[] = structuredClone(INITIAL_UPI_LINKS);
const upiLinkTokenMap = new Map<string, string>([
  ['demo-bfs-pay-link', 'BFS-LNK-88405C'],
  ['demo-bfs-paid-link', 'BFS-LNK-88412A'],
]);
let unmatchedCredits: UnmatchedCredit[] = structuredClone(INITIAL_UNMATCHED_CREDITS);
let questions: VerificationQuestion[] = structuredClone(INITIAL_QUESTIONS);
let notifications: DashboardNotification[] = structuredClone(INITIAL_NOTIFICATIONS);
const televerifications = new Map<string, LoanTeleverificationRecord>();
const applicationDocuments = new Map<string, Array<ApplicationDocument & { bytes?: Buffer }>>();
let feeSettings: FeeSettings = { cscFee: 499, salesFee: 0 };

function buildPreviewUpiUri(amountRupees: number, ref: string, note: string): string {
  const vpa = process.env.UPI_MERCHANT_VPA || 'bharatfinance@pnb';
  const pn = process.env.UPI_MERCHANT_NAME || 'Bharat Financial Services';
  const params = new URLSearchParams({
    pa: vpa,
    pn,
    am: amountRupees.toFixed(2),
    cu: 'INR',
    tr: ref.slice(0, 35),
    tn: note.slice(0, 60),
  });
  return `upi://pay?${params.toString()}`;
}

for (const lead of leads) {
  if (lead.televerificationStatus && lead.televerificationStatus !== 'none') {
    televerifications.set(lead.id, createDefaultTeleverification(lead));
  }
}

function getSessionUser(req: express.Request): SessionUser | null {
  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const entry = sessions.get(match[1]);
  if (!entry || entry.expiresAt < Date.now()) {
    if (entry) sessions.delete(match[1]);
    return null;
  }
  return entry.user;
}

function requireAuth(allowedRoles?: SessionUser['role'][]): express.RequestHandler {
  return (req, res, next) => {
    const user = getSessionUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required. Sign in to continue.' });
      return;
    }
    if (allowedRoles && !allowedRoles.includes(user.role)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.' });
      return;
    }
    (req as express.Request & { user?: SessionUser }).user = user;
    next();
  };
}

function canViewLead(user: SessionUser, lead: Lead): boolean {
  if (user.role === 'admin') return true;
  if (user.role === 'agent') return lead.ownerUid === user.uid;
  if (user.role === 'staff') {
    const scope = user.agentTypeScope || 'all';
    if (scope !== 'all' && lead.agentType !== scope) return false;
    if (user.permissions.includes('leads.read_all')) return true;
    if (user.permissions.includes('leads.read_assigned')) {
      return lead.ownerUid === user.uid || lead.assignedStaffUids.includes(user.uid);
    }
  }
  return false;
}

function sanitizeLeadForUser(user: SessionUser, lead: Lead): Lead {
  if (user.role === 'admin') return lead;
  const { internalNotes: _private, ...safe } = lead;
  return safe;
}

async function generateTeleverificationPdfBytes(lead: Lead, record: LoanTeleverificationRecord): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const navy = rgb(0.06, 0.09, 0.16);
  const muted = rgb(0.39, 0.45, 0.55);
  const accent = rgb(0.11, 0.31, 0.85);
  const lineCol = rgb(0.89, 0.91, 0.94);

  let page = doc.addPage([595.28, 841.89]);
  let y = 795;

  const ensureSpace = (needed: number) => {
    if (y - needed < 56) {
      page = doc.addPage([595.28, 841.89]);
      y = 795;
    }
  };

  const drawHeader = () => {
    page.drawRectangle({ x: 0, y: 775, width: 595.28, height: 67, color: navy });
    page.drawText('BHARAT FINANCIAL SERVICES', { x: 40, y: 811, size: 13, font: bold, color: rgb(1, 1, 1) });
    page.drawText('Loan Application & Televerification Dossier', { x: 40, y: 792, size: 9.5, font, color: rgb(0.8, 0.85, 0.95) });
    page.drawText(`Lead: ${lead.id}`, { x: 430, y: 811, size: 9, font: bold, color: rgb(1, 1, 1) });
    page.drawText(`Status: ${record.status.toUpperCase()} (Rev ${record.revision})`, {
      x: 430,
      y: 794,
      size: 8.5,
      font,
      color: rgb(0.8, 0.85, 0.95),
    });
    y = 748;
  };

  const drawSection = (title: string, rows: Array<[string, string]>) => {
    ensureSpace(34 + rows.length * 16);
    page.drawText(title, { x: 40, y, size: 10.5, font: bold, color: accent });
    y -= 6;
    page.drawLine({ start: { x: 40, y }, end: { x: 555, y }, thickness: 0.75, color: lineCol });
    y -= 14;
    for (const [label, value] of rows) {
      const safeVal = String(value || '—').replace(/[^\x20-\x7E]/g, ' ').slice(0, 95);
      ensureSpace(16);
      page.drawText(label, { x: 40, y, size: 8.8, font: bold, color: muted });
      page.drawText(safeVal, { x: 195, y, size: 9, font, color: navy });
      y -= 15;
    }
    y -= 10;
  };

  drawHeader();
  drawSection('01. Source & Attribution', [
    ['Lead Reference', lead.id],
    ['Programme', lead.agentTypeLabel],
    ['Agent ID', lead.agentId || 'Direct / Admin'],
    ['Uploaded By', `${lead.submittedBy} (${lead.submittedByRole})`],
    ['Current Status', lead.status],
  ]);
  drawSection('02. Applicant & Contact', [
    ['Full Name', record.applicant.name],
    ['Father / Spouse', record.applicant.fatherOrSpouseName],
    ['Date of Birth', record.applicant.dateOfBirth],
    ['Gender / Marital', `${record.applicant.gender || '—'} / ${record.applicant.maritalStatus || '—'}`],
    ['Primary Mobile', record.contact.primaryMobile],
    ['Alternate Mobile', record.contact.alternateMobile],
    ['Email', record.contact.email],
  ]);
  drawSection('03. Residence Address', [
    ['Street Address', record.address.line1],
    ['Landmark', record.address.landmark],
    ['City / State / PIN', `${record.address.city}, ${record.address.state} - ${record.address.pinCode}`],
    ['Residence Type', record.applicant.residenceType],
    ['Years at Address', record.address.yearsCurrentAddress],
  ]);
  drawSection('04. Employment & Income', [
    ['Employment Type', record.employment.type],
    ['Organisation', record.employment.organisation],
    ['Designation', record.employment.designation],
    ['Total / Current Tenure', `${record.employment.totalExperienceYears || '0'} yrs / ${record.employment.currentTenureYears || '0'} yrs`],
    ['Net Monthly Income', `INR ${record.employment.netMonthlyIncome || '0'}`],
    ['Last Year ITR', `INR ${record.employment.lastYearItrAmount || '0'}`],
  ]);
  drawSection('05. Loan Requirement & Bank', [
    ['Loan Product', record.loan.product],
    ['Requested Amount', `INR ${record.loan.requestedAmount || '0'}`],
    ['Requested Tenure', `${record.loan.requestedTenureMonths || '0'} months`],
    ['Estimated EMI', `INR ${record.loan.estimatedEmi || '0'}`],
    ['Bank & Branch', `${record.bank.bankName || '—'} / ${record.bank.branchName || '—'}`],
    ['IFSC / Acct Last 4', `${record.bank.ifsc || '—'} / XXXX${record.bank.accountLast4 || '____'}`],
  ]);
  drawSection('06. Masked KYC, Documents & Call Outcome', [
    ['PAN (Last 4)', record.kyc.panLast4 ? `XXXXXX${record.kyc.panLast4}` : '—'],
    ['ID Proof (Last 4)', `${record.kyc.identityProofType} / XXXX${record.kyc.identityNumberLast4 || '____'}`],
    ['Documents Checked', record.documentsProvided.join(', ') || 'None marked'],
    ['Call Outcome', record.call.outcome],
    ['Customer Consent', record.call.customerConsent ? 'Confirmed' : 'Pending'],
    ['Verifier Remarks', record.call.remarks],
  ]);
  drawSection('07. References & Nominee (Masked)', [
    [
      'Reference 1',
      record.references?.[0]?.name
        ? `${record.references[0].name} (${record.references[0].relationship || 'Ref'}) · XXXXXX${record.references[0].contactLast4 || '____'}`
        : '—',
    ],
    [
      'Nominee',
      record.nominee?.name
        ? `${record.nominee.name} (${record.nominee.relationship || 'Nominee'})`
        : '—',
    ],
  ]);
  drawSection('08. Manager & Post-Sanction', [
    ['Assigned Manager', `${record.manager?.name || '—'} (${record.manager?.code || '—'})`],
    ['Approved Amount', record.postSanction?.approvedAmount ? `INR ${record.postSanction.approvedAmount}` : '—'],
    ['Disbursed Amount', record.postSanction?.disbursedAmount ? `INR ${record.postSanction.disbursedAmount}` : '—'],
    ['Disbursement Date', record.postSanction?.disbursementDate || '—'],
    ['Loan Acct (Last 4)', record.postSanction?.lenderLoanAccountLast4 ? `XXXX${record.postSanction.lenderLoanAccountLast4}` : '—'],
  ]);

  const footerY = 28;
  page.drawLine({ start: { x: 40, y: footerY + 12 }, end: { x: 555, y: footerY + 12 }, thickness: 0.5, color: lineCol });
  page.drawText('Bharat Financial Services · Confidential internal verification document · Masked identifiers only', {
    x: 40,
    y: footerY,
    size: 7.5,
    font,
    color: muted,
  });

  return doc.save();
}

const app = createBaseApp({ strictProduction });

// Preview-only in-memory demo fallback routes (NEVER registered in strict production / Netlify).
if (!strictProduction) {
app.get('/api/leads/:leadId/internal-notes', requireAuth(['admin']), (req, res) => {
  const lead = leads.find(l => l.id === req.params.leadId);
  res.json({ internal: lead?.internalNotes || '' });
});

app.get('/api/public/registration-fee', (_req, res) => {
  res.json({ cscFee: feeSettings.cscFee, salesFee: feeSettings.salesFee, currency: 'INR' });
});

app.post('/api/public/applications', (req, res) => {
  const { fullName, fatherName, email, mobile, city, district, state, pinCode, agentType, shopName, cscId, bankName, preferredTerritory, salesExperience } = req.body || {};
  if (!fullName || !mobile || !/^[6-9]\d{9}$/.test(String(mobile))) {
    res.status(400).json({ error: 'Enter a valid full name and 10-digit Indian mobile number.' });
    return;
  }
  const type = agentType === 'sales' ? 'sales' : 'csc';
  const fee = type === 'sales' ? feeSettings.salesFee : feeSettings.cscFee;
  const applicationId = `APP-${type.toUpperCase()}-2026-${Math.floor(1000 + Math.random() * 8999)}`;
  const appRecord: AgentApplication = {
    applicationId,
    fullName: String(fullName).trim().slice(0, 100),
    fatherName: String(fatherName || '').trim().slice(0, 100),
    email: String(email || '').trim().slice(0, 120),
    mobile: String(mobile).trim(),
    city: String(city || '').trim().slice(0, 80),
    district: String(district || city || '').trim().slice(0, 80),
    state: String(state || 'Uttar Pradesh').trim().slice(0, 80),
    pinCode: String(pinCode || '').replace(/\D/g, '').slice(0, 6),
    agentType: type,
    shopName: shopName ? String(shopName).trim().slice(0, 120) : undefined,
    cscId: cscId ? String(cscId).trim().slice(0, 32) : undefined,
    bankName: bankName ? String(bankName).trim().slice(0, 100) : undefined,
    preferredTerritory: preferredTerritory ? String(preferredTerritory).trim().slice(0, 100) : undefined,
    salesExperience: salesExperience ? String(salesExperience).trim().slice(0, 120) : undefined,
    registrationFee: fee,
    paymentRequired: fee > 0,
    paymentStatus: fee > 0 ? 'pending' : 'waived',
    status: fee > 0 ? 'payment_pending' : 'manual_verification_pending',
    documentsCount: 0,
    source: 'online',
    createdAt: Date.now(),
  };
  applications = [appRecord, ...applications];
  notifications = [
    {
      id: `notif-${crypto.randomUUID().slice(0, 8)}`,
      title: `New ${type === 'csc' ? 'CSC VLE' : 'Sales Rep'} application`,
      message: `${appRecord.fullName} (${applicationId}) submitted from ${appRecord.city || appRecord.state}.`,
      createdAt: Date.now(),
      read: false,
    },
    ...notifications,
  ];
  res.status(201).json({ ok: true, application: appRecord });
});

// Session auth (demo role accounts for client presentation)
app.get('/api/auth/demo-accounts', (_req, res) => {
  res.json({ accounts: DEMO_ACCOUNTS });
});

app.post('/api/auth/session', (req, res) => {
  const uid = String(req.body?.uid || '');
  const match = DEMO_ACCOUNTS.find(a => a.uid === uid);
  if (!match) {
    res.status(400).json({ error: 'Unknown account selection.' });
    return;
  }
  const token = crypto.randomBytes(24).toString('hex');
  const { label: _l, description: _d, ...user } = match;
  sessions.set(token, { user, expiresAt: Date.now() + 8 * 3600 * 1000 });
  res.json({ ok: true, token, user });
});

app.get('/api/auth/me', requireAuth(), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  res.json({ user });
});

app.post('/api/auth/logout', (req, res) => {
  const auth = req.headers.authorization || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match) sessions.delete(match[1]);
  res.json({ ok: true });
});

// Workspace overview summary
app.get('/api/dashboard/summary', requireAuth(['admin', 'staff', 'agent']), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  const visible = leads.filter(l => canViewLead(user, l));
  const statusCounts = { New: 0, Contacted: 0, Processing: 0, Approved: 0, Rejected: 0 };
  let totalPipeline = 0;
  let approvedVolume = 0;
  let cscCount = 0;
  let salesCount = 0;

  for (const lead of visible) {
    statusCounts[lead.status] = (statusCounts[lead.status] || 0) + 1;
    totalPipeline += lead.amount;
    if (lead.status === 'Approved') approvedVolume += lead.amount;
    if (lead.agentType === 'sales') salesCount += 1;
    else cscCount += 1;
  }

  const totalCollected = user.role === 'agent'
    ? 0
    : payments.filter(p => p.status === 'PAID' || p.status === 'PARTIAL').reduce((sum, p) => sum + p.amountPaid, 0);

  const pendingApps = user.role === 'agent'
    ? 0
    : applications.filter(a => a.status === 'manual_verification_pending' || a.status === 'additional_information_requested').length;

  res.json({
    totalLeads: visible.length,
    statusCounts,
    totalPipeline,
    approvedVolume,
    cscCount,
    salesCount,
    totalAgents: agents.filter(a => a.status === 'active').length,
    pendingApplications: pendingApps,
    totalCollected,
    paymentIssuesCount:
      payments.filter(p => ['PARTIAL', 'UNDERPAID', 'DUPLICATE_PAID', 'AMOUNT_MISMATCH_REVIEW'].includes(p.status)).length +
      unmatchedCredits.filter(c => c.status === 'OPEN').length,
    storageUsedMb: 184.6,
    storageQuotaMb: 5120,
    environment: process.env.UPI_MODE === 'live' ? 'production' : 'sandbox',
    fees: feeSettings,
    unreadNotifications: notifications.filter(n => !n.read).length,
  });
});

// Comprehensive leads list & search
app.get('/api/leads', requireAuth(['admin', 'staff', 'agent']), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  const q = String(req.query.q || '');
  const visible = leads.filter(l => canViewLead(user, l)).map(l => sanitizeLeadForUser(user, l));
  const filtered = filterAndSortLeads(visible, q, DEFAULT_LEAD_FILTERS, {
    includeInternalNotes: user.role === 'admin',
  });
  res.json({ ok: true, leads: filtered, totalVisible: visible.length });
});

app.post('/api/leads', requireAuth(['admin', 'staff', 'agent']), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  const body = req.body || {};
  const name = String(body.name || '').trim().slice(0, 100);
  const mobile = String(body.mobile || '').replace(/\D/g, '').slice(0, 10);
  const amount = Number(body.amount);
  if (name.length < 2 || !/^[6-9]\d{9}$/.test(mobile) || !body.city || !body.loan || !Number.isFinite(amount) || amount < 10000) {
    res.status(400).json({ error: 'Provide a valid name, 10-digit Indian mobile, city, loan type, and amount (min ₹10,000).' });
    return;
  }
  const agentType = user.role === 'agent'
    ? (user.agentType || 'csc')
    : (body.agentType === 'sales' ? 'sales' : 'csc');
  const leadId = 'BFS-' + Date.now().toString(36).toUpperCase().slice(-5) + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
  const newLead: Lead = {
    id: leadId,
    name,
    mobile,
    alt: String(body.alt || '').replace(/\D/g, '').slice(0, 10),
    loan: body.loan,
    amount,
    city: String(body.city).trim().slice(0, 80),
    state: String(body.state || 'Uttar Pradesh').trim().slice(0, 80),
    employment: body.employment || 'Salaried',
    income: Math.max(0, Number(body.income) || 0),
    remarks: String(body.remarks || '').trim().slice(0, 1500),
    status: 'New',
    date: Date.now(),
    updatedAt: Date.now(),
    agentType,
    agentTypeLabel: user.role === 'admin'
      ? 'Administrator'
      : user.role === 'staff'
        ? 'BFS Staff'
        : agentType === 'sales' ? 'Banking Sales Representative' : 'Digital Seva Partner (CSC VLE)',
    agent: agentType === 'sales' ? 'Banking Sales Representative' : 'Digital Seva Partner (CSC VLE)',
    agentId: user.agentId || '',
    submittedBy: user.displayName,
    submittedByRole: user.role,
    ownerUid: user.uid,
    ownerEmail: user.email,
    assignedStaffUids: user.role === 'staff' ? [user.uid] : [],
    assignedStaffNames: user.role === 'staff' ? [user.displayName] : [],
    externalPayment: null,
    televerificationStatus: 'none',
    documents: [],
    callRecords: [],
    activity: [
      {
        id: `act-${crypto.randomUUID().slice(0, 8)}`,
        at: Date.now(),
        actor: user.agentId ? `${user.displayName} (${user.agentId})` : user.displayName,
        action: 'Lead created',
        detail: `${body.loan} enquiry for ₹${amount.toLocaleString('en-IN')}.`,
      },
    ],
  };
  leads = [newLead, ...leads];
  notifications = [
    {
      id: `notif-${crypto.randomUUID().slice(0, 8)}`,
      title: 'New lead submitted',
      message: `${name} · ${body.loan} · Uploaded by ${user.displayName}${user.agentId ? ` (${user.agentId})` : ''}`,
      createdAt: Date.now(),
      read: false,
      leadId,
    },
    ...notifications,
  ];
  res.status(201).json({ ok: true, lead: sanitizeLeadForUser(user, newLead) });
});

app.patch('/api/leads/:leadId', requireAuth(['admin', 'staff']), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  const idx = leads.findIndex(l => l.id === req.params.leadId);
  if (idx === -1) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }
  const current = leads[idx];
  if (!canViewLead(user, current)) {
    res.status(403).json({ error: 'Not authorized for this lead.' });
    return;
  }
  const { status, internalNotes, assignedStaffUids } = req.body || {};
  if (internalNotes !== undefined && user.role !== 'admin') {
    res.status(403).json({ error: 'Private internal notes are System Owner only.' });
    return;
  }
  const updated: Lead = { ...current, updatedAt: Date.now() };
  const changes: string[] = [];
  if (status && ['New', 'Contacted', 'Processing', 'Approved', 'Rejected'].includes(status)) {
    updated.status = status;
    changes.push(`Status changed to ${status}`);
  }
  if (internalNotes !== undefined && user.role === 'admin') {
    updated.internalNotes = String(internalNotes).slice(0, 3000);
    changes.push('Private internal note updated');
  }
  if (Array.isArray(assignedStaffUids)) {
    const validIds = assignedStaffUids.filter(id => staffMembers.some(s => s.uid === id));
    updated.assignedStaffUids = validIds;
    updated.assignedStaffNames = validIds
      .map(id => staffMembers.find(s => s.uid === id)?.displayName || '')
      .filter(Boolean);
    changes.push(`Assigned to ${updated.assignedStaffNames.join(', ') || 'Unassigned'}`);
  }
  if (changes.length) {
    updated.activity = [
      {
        id: `act-${crypto.randomUUID().slice(0, 8)}`,
        at: Date.now(),
        actor: user.displayName,
        action: changes[0],
        detail: changes.join(' · '),
      },
      ...(updated.activity || []),
    ];
  }
  leads[idx] = updated;
  res.json({ ok: true, lead: sanitizeLeadForUser(user, updated) });
});

// Loan Televerification Form & real pdf-lib generation
app.get('/api/leads/:leadId/televerification', requireAuth(['admin', 'staff']), (req, res) => {
  const lead = leads.find(l => l.id === req.params.leadId);
  if (!lead) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }
  const record = televerifications.get(lead.id) || createDefaultTeleverification(lead);
  res.json({ ok: true, record });
});

app.put('/api/leads/:leadId/televerification', requireAuth(['admin', 'staff']), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  const idx = leads.findIndex(l => l.id === req.params.leadId);
  if (idx === -1) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }
  const existing = televerifications.get(req.params.leadId);
  const incoming = req.body as Partial<LoanTeleverificationRecord>;
  const saved: LoanTeleverificationRecord = {
    ...(existing || createDefaultTeleverification(leads[idx])),
    ...incoming,
    revision: (existing?.revision || 0) + 1,
    status: incoming.status === 'completed' ? 'completed' : 'draft',
    updatedAt: Date.now(),
    updatedBy: user.displayName,
  };
  televerifications.set(req.params.leadId, saved);
  leads[idx] = {
    ...leads[idx],
    televerificationStatus: saved.status,
    televerificationOutcome: saved.call.outcome,
    updatedAt: Date.now(),
    activity: [
      {
        id: `act-${crypto.randomUUID().slice(0, 8)}`,
        at: Date.now(),
        actor: user.displayName,
        action: saved.status === 'completed' ? 'Televerification completed' : 'Televerification draft saved',
        detail: `Saved revision ${saved.revision} (${saved.call.outcome}).`,
      },
      ...(leads[idx].activity || []),
    ],
  };
  res.json({ ok: true, record: saved });
});

app.get('/api/leads/:leadId/televerification/pdf', requireAuth(['admin', 'staff']), async (req, res) => {
  const lead = leads.find(l => l.id === req.params.leadId);
  if (!lead) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }
  const record = televerifications.get(lead.id) || createDefaultTeleverification(lead);
  const pdfBytes = await generateTeleverificationPdfBytes(lead, record);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="BFS_Loan_Application_${lead.id}.pdf"`);
  res.send(Buffer.from(pdfBytes));
});

// Documents metadata & call questionnaire records
app.post('/api/leads/:leadId/documents', requireAuth(['admin', 'staff', 'agent']), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  const idx = leads.findIndex(l => l.id === req.params.leadId);
  if (idx === -1) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }
  if (!canViewLead(user, leads[idx])) {
    res.status(403).json({ error: 'Access denied.' });
    return;
  }
  const { name, kind, sizeBytes, mimeType } = req.body || {};
  const docRecord = {
    id: `doc-${crypto.randomUUID().slice(0, 8)}`,
    name: String(name || 'Document.pdf').replace(/[^\w.\- ]/g, '_').slice(0, 120),
    kind: (kind === 'visit-image' || kind === 'generated' ? kind : 'document') as 'document' | 'visit-image' | 'generated',
    mimeType: String(mimeType || 'application/pdf').slice(0, 80),
    sizeBytes: Math.max(1024, Number(sizeBytes) || 128000),
    sha256: crypto.randomBytes(8).toString('hex') + '...' + crypto.randomBytes(2).toString('hex'),
    uploadedBy: user.displayName,
    uploadedAt: Date.now(),
  };
  leads[idx] = {
    ...leads[idx],
    documents: [docRecord, ...(leads[idx].documents || [])],
    updatedAt: Date.now(),
  };
  res.status(201).json({ ok: true, document: docRecord });
});

app.delete('/api/leads/:leadId/documents/:docId', requireAuth(['admin', 'staff']), (req, res) => {
  const idx = leads.findIndex(l => l.id === req.params.leadId);
  if (idx === -1) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }
  leads[idx] = {
    ...leads[idx],
    documents: (leads[idx].documents || []).filter(d => d.id !== req.params.docId),
    updatedAt: Date.now(),
  };
  res.json({ ok: true });
});

app.post('/api/leads/:leadId/calls', requireAuth(['admin', 'staff']), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  const idx = leads.findIndex(l => l.id === req.params.leadId);
  if (idx === -1) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }
  const record = {
    id: `call-${crypto.randomUUID().slice(0, 8)}`,
    calledAt: Date.now(),
    calledBy: user.displayName,
    outcome: String(req.body?.outcome || 'Connected & Confirmed').slice(0, 80),
    notes: String(req.body?.notes || '').slice(0, 1000),
    answers: typeof req.body?.answers === 'object' && req.body.answers ? req.body.answers : {},
  };
  leads[idx] = {
    ...leads[idx],
    callRecords: [record, ...(leads[idx].callRecords || [])],
    updatedAt: Date.now(),
  };
  res.status(201).json({ ok: true, callRecord: record });
});

// Applications & Agents
app.get('/api/applications', requireAuth(['admin', 'staff']), (_req, res) => {
  res.json({ ok: true, applications });
});

app.patch('/api/applications/:id/review', requireAuth(['admin', 'staff']), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  const idx = applications.findIndex(a => a.applicationId === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'Application not found.' });
    return;
  }
  const { decision, reason } = req.body || {};
  const appRec = applications[idx];
  const hasDocs = (applicationDocuments.get(appRec.applicationId)?.length ?? appRec.documentsCount) > 0;
  if (decision === 'approve') {
    if (user.role === 'staff' && !hasDocs) {
      res.status(409).json({ error: 'At least one supporting document must be uploaded before staff approval. Use Request Info to ask the applicant.' });
      return;
    }
    const newAgentId = appRec.agentId || `BFS-${appRec.agentType.toUpperCase()}-${Math.floor(1100 + Math.random() * 8800)}`;
    applications[idx] = {
      ...appRec,
      status: 'approved',
      agentId: newAgentId,
      documentsUploaded: hasDocs,
      approvedWithoutDocuments: user.role === 'admin' && !hasDocs,
    };
    if (!agents.some(a => a.agentId === newAgentId)) {
      agents = [
        {
          uid: `uid-agent-${crypto.randomUUID().slice(0, 6)}`,
          agentId: newAgentId,
          displayName: appRec.fullName,
          email: appRec.email,
          mobile: appRec.mobile,
          city: appRec.city,
          state: appRec.state,
          agentType: appRec.agentType,
          status: 'active',
          leadsCount: 0,
          approvedLeadsCount: 0,
          disbursedVolume: 0,
          joinedAt: Date.now(),
        },
        ...agents,
      ];
    }
  } else if (decision === 'reject') {
    applications[idx] = { ...appRec, status: 'rejected', rejectionReason: String(reason || 'Incomplete documentation.') };
  } else if (decision === 'request_info') {
    applications[idx] = {
      ...appRec,
      status: 'additional_information_requested',
      additionalInformationRequest: String(reason || 'Please upload clear KYC/shop proof.'),
    };
  }
  res.json({ ok: true, application: applications[idx] });
});

app.get('/api/applications/:id/documents', requireAuth(['admin', 'staff']), (req, res) => {
  const id = String(req.params.id);
  const docs = (applicationDocuments.get(id) || []).map(({ bytes: _b, ...safe }) => safe);
  res.json({ ok: true, documents: docs });
});

app.post('/api/applications/:id/documents/upload', express.json({ limit: '22mb' }), requireAuth(['admin', 'staff']), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  const id = String(req.params.id);
  const idx = applications.findIndex(a => a.applicationId === id);
  if (idx === -1) {
    res.status(404).json({ error: 'Application not found.' });
    return;
  }
  const { fileName, contentType, category, description, contentBase64 } = req.body || {};
  const allowed = new Set(['application/pdf', 'image/jpeg', 'image/png', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']);
  const mime = String(contentType || '').toLowerCase();
  if (!fileName || !allowed.has(mime) || !contentBase64) {
    res.status(400).json({ error: 'Allowed formats: PDF, JPG, PNG, DOC, DOCX.' });
    return;
  }
  const bytes = Buffer.from(String(contentBase64), 'base64');
  if (!bytes.length || bytes.length > 15 * 1024 * 1024) {
    res.status(400).json({ error: 'File must be between 1 byte and 15 MB.' });
    return;
  }
  const fileId = crypto.randomUUID();
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const existing = applicationDocuments.get(id) || [];
  if (existing.some(d => d.sha256 === sha256)) {
    res.status(409).json({ error: 'An identical file is already attached to this application.' });
    return;
  }
  const docRecord: ApplicationDocument & { bytes?: Buffer } = {
    fileId,
    fileName: String(fileName).replace(/[\\/]/g, '_').slice(0, 160),
    contentType: mime,
    size: bytes.length,
    category: String(category || 'Other').slice(0, 80),
    description: String(description || '').slice(0, 300),
    uploadedAt: Date.now(),
    uploadedByUid: user.uid,
    sha256,
    bytes,
  };
  const next = [docRecord, ...existing];
  applicationDocuments.set(id, next);
  applications[idx] = {
    ...applications[idx],
    documentsCount: next.length,
    documentsUploaded: true,
  };
  const { bytes: _b, ...safe } = docRecord;
  res.status(201).json({ ok: true, document: safe });
});

app.get('/api/applications/:id/documents/:fileId/download-url', requireAuth(['admin', 'staff']), (req, res) => {
  const id = String(req.params.id);
  const fileId = String(req.params.fileId);
  const found = (applicationDocuments.get(id) || []).find(d => d.fileId === fileId);
  if (!found) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }
  const preview = req.query.preview === '1' ? '&preview=1' : '';
  const auth = req.headers.authorization || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  res.json({
    ok: true,
    downloadUrl: `/api/applications/${encodeURIComponent(id)}/documents/${encodeURIComponent(fileId)}/file?t=${encodeURIComponent(token)}${preview}`,
    expiresIn: 60,
  });
});

app.get('/api/applications/:id/documents/:fileId/file', (req, res) => {
  const token = String(req.query.t || '');
  const entry = sessions.get(token);
  if (!entry || entry.expiresAt < Date.now()) {
    res.status(401).json({ error: 'Sign in required.' });
    return;
  }
  const id = String(req.params.id);
  const fileId = String(req.params.fileId);
  const found = (applicationDocuments.get(id) || []).find(d => d.fileId === fileId);
  if (!found || !found.bytes) {
    res.status(404).json({ error: 'File not found.' });
    return;
  }
  const disp = req.query.preview === '1' ? 'inline' : 'attachment';
  const safeName = found.fileName.replace(/[\r\n"\\]/g, '_');
  res.setHeader('Content-Type', found.contentType);
  res.setHeader('Content-Disposition', `${disp}; filename="${safeName}"`);
  res.send(found.bytes);
});

app.get('/api/agents', requireAuth(['admin', 'staff']), (_req, res) => {
  res.json({ ok: true, agents });
});

app.patch('/api/agents/:uid/status', requireAuth(['admin']), (req, res) => {
  const idx = agents.findIndex(a => a.uid === req.params.uid);
  if (idx === -1) {
    res.status(404).json({ error: 'Agent not found.' });
    return;
  }
  const nextStatus = req.body?.status === 'suspended' ? 'suspended' : 'active';
  agents[idx] = { ...agents[idx], status: nextStatus };
  res.json({ ok: true, agent: agents[idx] });
});

// Direct-to-Bank UPI Payments, Custom Links, Checkout & Reconciliation (Preview Mode)
app.get('/api/payments', requireAuth(['admin', 'staff']), (_req, res) => {
  const openUnmatched = unmatchedCredits.filter(c => c.status === 'OPEN');
  res.json({
    ok: true,
    mode: process.env.UPI_MODE === 'live' ? 'live' : 'test',
    payments,
    links: upiLinks,
    unmatchedCredits: openUnmatched,
    fees: feeSettings,
    gateway: {
      configured: Boolean(process.env.UPI_GATEWAY_URL && process.env.UPI_APP_ID && process.env.UPI_API_KEY),
      reachable: false,
      mode: process.env.UPI_MODE === 'live' ? 'live' : 'test',
      merchantVpa: process.env.UPI_MERCHANT_VPA || 'bharatfinance@pnb',
      merchantName: process.env.UPI_MERCHANT_NAME || 'Bharat Financial Services',
      bankFilterMode: process.env.UPI_BANK_FILTER || 'famapp,pnb',
      imapEnabled: true,
      imapConnected: false,
      activeOrders: payments.filter(p => p.status === 'PENDING').length,
      unmatchedCredits: openUnmatched.length,
      pendingWebhooks: 0,
      lastImapSyncAtMs: Date.now() - 45_000,
    },
  });
});

app.put('/api/payments/fees', requireAuth(['admin']), (req, res) => {
  const cscFee = Number(req.body?.cscFee);
  const salesFee = Number(req.body?.salesFee);
  if (!Number.isFinite(cscFee) || cscFee < 0 || cscFee > 10000 || !Number.isFinite(salesFee) || salesFee < 0 || salesFee > 10000) {
    res.status(400).json({ error: 'Fees must be between ₹0 and ₹10,000.' });
    return;
  }
  feeSettings = { cscFee, salesFee };
  res.json({ ok: true, fees: feeSettings });
});

app.post('/api/payments/upi/orders', requireAuth(['admin', 'staff']), (req, res) => {
  const targetType = req.body?.targetType === 'application' ? 'application' : req.body?.targetType === 'lead' ? 'lead' : 'standalone';
  const targetId = String(req.body?.targetId || '').trim();
  const amount = Math.max(1, Math.min(100000, Number(req.body?.amount || 499)));
  const label = String(req.body?.label || 'Direct UPI Payment').trim().slice(0, 80);
  const orderId = `BFS-UPI-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const baseAmountPaise = Math.round(amount * 100);
  const upiUri = buildPreviewUpiUri(amount, orderId, label);
  const expiresAtMs = Date.now() + 15 * 60_000;
  const targetName =
    leads.find(l => l.id === targetId)?.name ||
    applications.find(a => a.applicationId === targetId)?.fullName ||
    String(req.body?.customerName || 'Customer');

  const payment: PaymentRecord = {
    id: orderId,
    orderId,
    gateway: 'direct-upi',
    targetType,
    targetId,
    targetName,
    label,
    expectedAmount: amount,
    amountPaid: 0,
    status: 'PENDING',
    referenceId: orderId,
    environment: 'sandbox',
    createdAt: Date.now(),
    syncedAt: Date.now(),
  };
  payments = [payment, ...payments];
  res.status(201).json({
    ok: true,
    order: {
      orderId,
      gatewayOrderId: `gw-${orderId}`,
      mode: 'test',
      targetType,
      targetId,
      targetName,
      label,
      baseAmountPaise,
      payableAmountPaise: baseAmountPaise,
      payableAmount: amount,
      upiUri,
      status: 'PENDING',
      expiresAtMs,
    },
  });
});

app.post('/api/payments/upi/links', requireAuth(['admin', 'staff']), (req, res) => {
  const targetType = req.body?.targetType === 'application' ? 'application' : req.body?.targetType === 'lead' ? 'lead' : 'standalone';
  const targetId = String(req.body?.targetId || '').trim();
  const amount = Number(req.body?.amount);
  const purpose = String(req.body?.purpose || 'Service Fee').trim().slice(0, 80);
  const expiresInHours = Math.max(1, Math.min(720, Number(req.body?.expiresInHours || 72)));
  if (!Number.isFinite(amount) || amount < 1 || amount > 100000) {
    res.status(400).json({ error: 'Amount must be between ₹1 and ₹1,00,000.' });
    return;
  }
  const linkId = `BFS-LNK-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const rawToken = crypto.randomBytes(18).toString('base64url');
  const origin = `${req.protocol}://${req.get('host')}`;
  const paymentUrl = `${origin}/pay/${rawToken}`;
  const targetName =
    leads.find(l => l.id === targetId)?.name ||
    applications.find(a => a.applicationId === targetId)?.fullName ||
    String(req.body?.customerName || 'Customer').trim();

  const link: UpiPaymentLink = {
    linkId,
    mode: 'test',
    targetType,
    targetId,
    targetName,
    purpose,
    amount,
    amountPaid: 0,
    status: 'ACTIVE',
    paymentUrl,
    expiresAtMs: Date.now() + expiresInHours * 3600_000,
    createdAt: Date.now(),
  };
  upiLinks = [link, ...upiLinks];
  upiLinkTokenMap.set(rawToken, linkId);

  const lIdx = leads.findIndex(l => l.id === targetId);
  if (targetType === 'lead' && lIdx !== -1) {
    leads[lIdx] = {
      ...leads[lIdx],
      upiPayment: {
        linkId,
        orderId: '',
        status: 'PENDING',
        amountPaid: 0,
        expectedAmount: amount,
        amountComparison: 'PENDING',
        paymentUrl,
        gateway: 'direct-upi',
        syncedAt: Date.now(),
      },
      updatedAt: Date.now(),
    };
  }
  res.status(201).json({ ok: true, link });
});

app.post('/api/payments/upi/action', requireAuth(['admin', 'staff']), (req, res) => {
  const user = (req as express.Request & { user: SessionUser }).user;
  const action = String(req.body?.action || '');

  if (action === 'cancel_link') {
    const linkId = String(req.body?.linkId || '');
    const idx = upiLinks.findIndex(l => l.linkId === linkId);
    if (idx === -1) return res.status(404).json({ error: 'Payment link not found.' });
    if (upiLinks[idx].status === 'PAID') return res.status(409).json({ error: 'A paid link cannot be cancelled.' });
    upiLinks[idx] = { ...upiLinks[idx], status: 'CANCELLED' };
    return res.json({ ok: true, status: 'CANCELLED' });
  }

  if (user.role !== 'admin') {
    return res.status(403).json({ error: 'Only the System Owner can reconcile unmatched credits or override UTRs.' });
  }

  if (action === 'dismiss_credit') {
    const eventId = String(req.body?.eventId || '');
    unmatchedCredits = unmatchedCredits.map(c => (c.eventId === eventId ? { ...c, status: 'DISMISSED' } : c));
    return res.json({ ok: true, status: 'DISMISSED' });
  }

  if (action === 'match_credit') {
    const eventId = String(req.body?.eventId || '');
    const orderId = String(req.body?.orderId || '');
    const credit = unmatchedCredits.find(c => c.eventId === eventId && c.status === 'OPEN');
    const pIdx = payments.findIndex(p => p.id === orderId || p.orderId === orderId);
    if (!credit || pIdx === -1) return res.status(404).json({ error: 'Credit alert or order not found.' });
    payments[pIdx] = {
      ...payments[pIdx],
      amountPaid: credit.amount,
      status: 'PAID_VERIFIED',
      utr: credit.utr,
      bankCode: credit.bankCode,
      syncedAt: Date.now(),
    };
    unmatchedCredits = unmatchedCredits.map(c => (c.eventId === eventId ? { ...c, status: 'MATCHED' } : c));
    const linkId = payments[pIdx].linkId;
    if (linkId) {
      upiLinks = upiLinks.map(l => (l.linkId === linkId ? { ...l, status: 'PAID', amountPaid: credit.amount, utr: credit.utr } : l));
    }
    return res.json({ ok: true, matched: true, status: 'PAID_VERIFIED' });
  }

  if (action === 'manual_mark_paid') {
    const orderId = String(req.body?.orderId || '');
    const utr = String(req.body?.utr || '').replace(/\s+/g, '').toUpperCase();
    const pIdx = payments.findIndex(p => p.id === orderId || p.orderId === orderId);
    if (pIdx === -1 || !/^[A-Z0-9]{10,22}$/.test(utr)) {
      return res.status(400).json({ error: 'Provide a valid orderId and 10–22 character UTR.' });
    }
    const amt = Number(req.body?.amount) || payments[pIdx].expectedAmount;
    payments[pIdx] = {
      ...payments[pIdx],
      amountPaid: amt,
      status: 'PAID_VERIFIED',
      utr,
      bankCode: String(req.body?.bankCode || 'manual'),
      syncedAt: Date.now(),
    };
    return res.json({ ok: true, status: 'PAID_VERIFIED' });
  }

  return res.status(400).json({ error: 'Unsupported action.' });
});

// Public /pay/:token checkout endpoints (preview mode)
app.get('/api/public/checkout/:token', (req, res) => {
  const token = String(req.params.token || '');
  const linkId = upiLinkTokenMap.get(token);
  const link = linkId ? upiLinks.find(l => l.linkId === linkId) : null;
  if (!link) return res.status(404).json({ error: 'This payment link could not be found.' });

  if (link.status === 'PAID') {
    return res.json({
      ok: true,
      checkout: {
        businessName: 'Bharat Financial Services',
        reference: link.linkId.slice(-8),
        purpose: link.purpose,
        amount: link.amount,
        payableAmount: link.amountPaid || link.amount,
        status: 'PAID_VERIFIED',
        utrMasked: link.utr ? `••••${link.utr.slice(-4)}` : '••••4712',
        mode: link.mode,
      },
    });
  }
  if (link.status === 'CANCELLED' || link.expiresAtMs <= Date.now()) {
    return res.json({
      ok: true,
      checkout: {
        businessName: 'Bharat Financial Services',
        reference: link.linkId.slice(-8),
        purpose: link.purpose,
        amount: link.amount,
        payableAmount: link.amount,
        status: link.status === 'CANCELLED' ? 'CANCELLED' : 'EXPIRED',
        mode: link.mode,
      },
    });
  }
  const paiseOffset = 1;
  const payableAmountPaise = Math.round(link.amount * 100) + paiseOffset;
  const payableAmount = payableAmountPaise / 100;
  return res.json({
    ok: true,
    checkout: {
      businessName: 'Bharat Financial Services',
      reference: link.linkId.slice(-8),
      purpose: link.purpose,
      amount: link.amount,
      payableAmount,
      payableAmountPaise,
      paiseOffset,
      upiUri: buildPreviewUpiUri(payableAmount, link.linkId, link.purpose),
      status: 'PENDING',
      expiresAtMs: Date.now() + 14 * 60_000,
      utrSubmitted: Boolean(link.payerSubmittedUtr),
      mode: link.mode,
    },
  });
});

app.post('/api/public/checkout/:token/utr', (req, res) => {
  const token = String(req.params.token || '');
  const linkId = upiLinkTokenMap.get(token);
  const idx = linkId ? upiLinks.findIndex(l => l.linkId === linkId) : -1;
  if (idx === -1) return res.status(404).json({ error: 'This payment link could not be found.' });
  const utr = String(req.body?.utr || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{10,22}$/.test(utr)) {
    return res.status(400).json({ error: 'Enter a valid 12-digit UPI UTR / reference number.' });
  }
  upiLinks[idx] = { ...upiLinks[idx], payerSubmittedUtr: utr };
  return res.json({ ok: true, submittedUtr: `••••${utr.slice(-4)}` });
});

app.post('/api/public/applications/:applicationId/pay', (req, res) => {
  const applicationId = String(req.params.applicationId || '');
  const appRec = applications.find(a => a.applicationId === applicationId);
  if (!appRec) return res.status(404).json({ error: 'Application not found.' });
  if (!appRec.paymentRequired || appRec.registrationFee <= 0) {
    return res.status(409).json({ error: 'No registration fee is payable for this application.' });
  }
  const orderId = `BFS-UPI-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const baseAmountPaise = Math.round(appRec.registrationFee * 100);
  const payableAmountPaise = baseAmountPaise + 1;
  const upiUri = buildPreviewUpiUri(payableAmountPaise / 100, orderId, 'Partner Registration Fee');
  res.status(201).json({
    ok: true,
    order: {
      orderId,
      mode: 'test',
      payableAmount: payableAmountPaise / 100,
      payableAmountPaise,
      baseAmountPaise,
      upiUri,
      status: 'PENDING',
      expiresAtMs: Date.now() + 15 * 60_000,
    },
  });
});

app.get('/api/public/applications/:applicationId/pay', (req, res) => {
  const applicationId = String(req.params.applicationId || '');
  const appRec = applications.find(a => a.applicationId === applicationId);
  if (!appRec) return res.status(404).json({ error: 'Application not found.' });
  res.json({
    ok: true,
    status: appRec.paymentStatus === 'paid' ? 'PAID_VERIFIED' : 'PENDING',
    amountPaid: appRec.paymentStatus === 'paid' ? appRec.registrationFee : undefined,
  });
});

// Staff & Roles
app.get('/api/staff', requireAuth(['admin', 'staff']), (_req, res) => {
  res.json({ ok: true, roles: staffRoles, members: staffMembers });
});

app.post('/api/staff/roles', requireAuth(['admin']), (req, res) => {
  const { name, description, agentTypeScope, permissions } = req.body || {};
  if (!name) {
    res.status(400).json({ error: 'Role name is required.' });
    return;
  }
  const role: StaffRoleTemplate = {
    id: String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32) + '_' + Math.floor(Math.random() * 99),
    name: String(name).trim(),
    description: String(description || 'Custom BFS staff role.').trim(),
    agentTypeScope: agentTypeScope === 'csc' || agentTypeScope === 'sales' ? agentTypeScope : 'all',
    builtIn: false,
    active: true,
    permissions: typeof permissions === 'object' && permissions ? permissions : {},
  };
  staffRoles = [...staffRoles, role];
  res.status(201).json({ ok: true, role });
});

app.post('/api/staff/members', requireAuth(['admin']), (req, res) => {
  const { displayName, email, roleId } = req.body || {};
  const role = staffRoles.find(r => r.id === roleId);
  if (!displayName || !email || !role) {
    res.status(400).json({ error: 'Provide name, email, and a valid role.' });
    return;
  }
  const member: StaffMember = {
    uid: `uid-staff-${crypto.randomUUID().slice(0, 6)}`,
    displayName: String(displayName).trim(),
    email: String(email).trim().toLowerCase(),
    roleId: role.id,
    roleName: role.name,
    agentTypeScope: role.agentTypeScope,
    active: true,
    emailVerified: false,
    invitationStatus: 'pending',
  };
  staffMembers = [member, ...staffMembers];
  res.status(201).json({ ok: true, member });
});

app.patch('/api/staff/members/:uid/toggle', requireAuth(['admin']), (req, res) => {
  const idx = staffMembers.findIndex(m => m.uid === req.params.uid);
  if (idx === -1) {
    res.status(404).json({ error: 'Staff member not found.' });
    return;
  }
  staffMembers[idx] = { ...staffMembers[idx], active: !staffMembers[idx].active };
  res.json({ ok: true, member: staffMembers[idx] });
});

// Verification Questions
app.get('/api/verification-questions', requireAuth(['admin', 'staff']), (_req, res) => {
  res.json({ ok: true, questions: [...questions].sort((a, b) => a.order - b.order) });
});

app.post('/api/verification-questions', requireAuth(['admin']), (req, res) => {
  const { prompt, options } = req.body || {};
  if (!prompt || !Array.isArray(options) || options.length < 2) {
    res.status(400).json({ error: 'Enter a question prompt and at least 2 options.' });
    return;
  }
  const q: VerificationQuestion = {
    id: `q-${crypto.randomUUID().slice(0, 6)}`,
    prompt: String(prompt).trim(),
    options: options.map(o => String(o).trim()).filter(Boolean),
    required: true,
    active: true,
    order: questions.length + 1,
  };
  questions = [...questions, q];
  res.status(201).json({ ok: true, question: q });
});

app.patch('/api/verification-questions/:id/toggle', requireAuth(['admin']), (req, res) => {
  const idx = questions.findIndex(q => q.id === req.params.id);
  if (idx === -1) {
    res.status(404).json({ error: 'Question not found.' });
    return;
  }
  questions[idx] = { ...questions[idx], active: !questions[idx].active };
  res.json({ ok: true, question: questions[idx] });
});

// Notifications & Security Audit Center
app.get('/api/notifications', requireAuth(['admin', 'staff', 'agent']), (_req, res) => {
  res.json({ ok: true, notifications });
});

app.post('/api/notifications/mark-read', requireAuth(['admin', 'staff', 'agent']), (_req, res) => {
  notifications = notifications.map(n => ({ ...n, read: true }));
  res.json({ ok: true });
});

app.get('/api/audit', requireAuth(['admin', 'staff']), (_req, res) => {
  res.json({
    ok: true,
    items: SECURITY_AUDIT_ITEMS,
    envStatus: buildEnvStatus(),
  });
});
} // End preview-only demo routes guard

async function start() {
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`BFS server listening on http://localhost:${PORT}`);
  });
}

start().catch(err => {
  console.error('Failed to start BFS server:', err);
  process.exit(1);
});
