import type { AgentType, Lead, LeadStatus, LoanType, UserRole } from '../types/bfs';

export interface LeadFacetFilters {
  status: LeadStatus | 'all';
  agentType: AgentType | 'all';
  loan: LoanType | 'all';
  creatorRole: UserRole | 'all';
  paymentStatus: 'all' | 'paid' | 'pending' | 'issue' | 'none';
  minAmount: string;
  maxAmount: string;
  dateRange: 'all' | '7d' | '30d' | '90d';
  sortBy: 'newest' | 'oldest' | 'amount_desc' | 'amount_asc' | 'name_asc';
}

export const DEFAULT_LEAD_FILTERS: LeadFacetFilters = {
  status: 'all',
  agentType: 'all',
  loan: 'all',
  creatorRole: 'all',
  paymentStatus: 'all',
  minAmount: '',
  maxAmount: '',
  dateRange: 'all',
  sortBy: 'newest',
};

export const SEARCH_PREFIXES = [
  { prefix: 'agent:', label: 'Agent ID', example: 'agent:BFS-CSC-1042' },
  { prefix: 'by:', label: 'Uploaded by', example: 'by:Rahul' },
  { prefix: 'city:', label: 'City', example: 'city:Bareilly' },
  { prefix: 'loan:', label: 'Loan type', example: 'loan:Home' },
  { prefix: 'status:', label: 'Status', example: 'status:Processing' },
  { prefix: 'assigned:', label: 'Assigned staff', example: 'assigned:Kavita' },
  { prefix: 'mobile:', label: 'Mobile', example: 'mobile:98765' },
  { prefix: 'link:', label: 'Payment link', example: 'link:BFS-LNK' },
  { prefix: 'role:', label: 'Creator role', example: 'role:sales' },
  { prefix: 'id:', label: 'Lead ID', example: 'id:BFS-L' },
] as const;

function fieldValueForPrefix(lead: Lead, key: string): string {
  switch (key) {
    case 'id':
    case 'lead':
      return lead.id;
    case 'name':
    case 'customer':
      return lead.name;
    case 'mobile':
    case 'phone':
      return [lead.mobile, lead.alt].filter(Boolean).join(' ');
    case 'city':
      return lead.city;
    case 'state':
      return lead.state;
    case 'loan':
    case 'product':
      return lead.loan;
    case 'status':
      return lead.status;
    case 'agent':
    case 'agentid':
      return [lead.agentId, lead.agent, lead.agentTypeLabel, lead.agentType].filter(Boolean).join(' ');
    case 'by':
    case 'uploader':
    case 'submittedby':
    case 'email':
      return [lead.submittedBy, lead.ownerEmail, lead.ownerUid].filter(Boolean).join(' ');
    case 'role':
      return [lead.submittedByRole, lead.agentTypeLabel, lead.agentType].filter(Boolean).join(' ');
    case 'assigned':
    case 'staff':
      return [...(lead.assignedStaffNames || []), ...(lead.assignedStaffUids || [])].join(' ');
    case 'link':
    case 'payment':
      return [
        lead.upiPayment?.linkId,
        lead.upiPayment?.orderId,
        lead.upiPayment?.status,
        lead.upiPayment?.amountComparison,
        lead.upiPayment?.utr,
        lead.externalPayment?.linkId,
        lead.externalPayment?.status,
        lead.externalPayment?.amountComparison,
        lead.externalPayment?.utr,
      ]
        .filter(Boolean)
        .join(' ');
    case 'amount':
      return String(lead.amount);
    case 'remarks':
      return lead.remarks || '';
    default:
      return '';
  }
}

const KNOWN_PREFIXES = new Set([
  'id',
  'lead',
  'name',
  'customer',
  'mobile',
  'phone',
  'city',
  'state',
  'loan',
  'product',
  'status',
  'agent',
  'agentid',
  'by',
  'uploader',
  'submittedby',
  'email',
  'role',
  'assigned',
  'staff',
  'link',
  'payment',
  'amount',
  'remarks',
]);

export function buildSearchCorpus(lead: Lead, includeInternalNotes: boolean): string {
  const isoDate = lead.date ? new Date(lead.date).toISOString().slice(0, 10) : '';
  const monthYear = lead.date
    ? new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(
        new Date(lead.date),
      )
    : '';
  const lakhsAlias = lead.amount >= 100000 ? `${(lead.amount / 100000).toFixed(1).replace(/\.0$/, '')}l` : '';

  return [
    lead.id,
    lead.name,
    lead.mobile,
    lead.alt,
    lead.city,
    lead.state,
    lead.loan,
    String(lead.amount),
    lakhsAlias,
    lead.employment,
    String(lead.income || ''),
    lead.status,
    lead.remarks,
    lead.agentId,
    lead.agent,
    lead.agentTypeLabel,
    lead.agentType,
    lead.submittedBy,
    lead.submittedByRole,
    lead.ownerUid,
    lead.ownerEmail,
    ...(lead.assignedStaffNames || []),
    ...(lead.assignedStaffUids || []),
    lead.upiPayment?.linkId,
    lead.upiPayment?.orderId,
    lead.upiPayment?.status,
    lead.upiPayment?.amountComparison,
    lead.upiPayment?.utr,
    lead.externalPayment?.linkId,
    lead.externalPayment?.status,
    lead.externalPayment?.amountComparison,
    lead.externalPayment?.utr,
    lead.televerificationStatus,
    lead.televerificationOutcome,
    isoDate,
    monthYear,
    includeInternalNotes ? lead.internalNotes || '' : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export function getMatchedFields(lead: Lead, rawQuery: string, includeInternalNotes = false): string[] {
  const query = rawQuery.trim();
  if (!query) return [];
  const tokens = query.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
  const matched = new Set<string>();

  for (const rawToken of tokens) {
    const token = rawToken.replace(/^"|"$/g, '');
    const colon = token.indexOf(':');
    if (colon > 0) {
      const key = token.slice(0, colon).toLowerCase();
      if (KNOWN_PREFIXES.has(key)) {
        matched.add(key === 'agentid' ? 'Agent ID' : key === 'by' || key === 'uploader' ? 'Uploaded by' : key.charAt(0).toUpperCase() + key.slice(1));
        continue;
      }
    }
    const lower = token.toLowerCase();
    if (lead.agentId?.toLowerCase().includes(lower)) matched.add('Agent ID');
    if (lead.submittedBy?.toLowerCase().includes(lower) || lead.ownerEmail?.toLowerCase().includes(lower)) {
      matched.add('Uploaded by');
    }
    if (lead.assignedStaffNames?.some(n => n.toLowerCase().includes(lower))) matched.add('Assigned staff');
    if (
      lead.upiPayment?.linkId?.toLowerCase().includes(lower) ||
      lead.upiPayment?.orderId?.toLowerCase().includes(lower) ||
      lead.upiPayment?.utr?.toLowerCase().includes(lower) ||
      lead.externalPayment?.linkId?.toLowerCase().includes(lower) ||
      lead.externalPayment?.utr?.toLowerCase().includes(lower)
    ) {
      matched.add('Payment link');
    }
    if (lead.remarks?.toLowerCase().includes(lower)) matched.add('Remarks');
    if (includeInternalNotes && lead.internalNotes?.toLowerCase().includes(lower)) matched.add('Internal notes');
    if (lead.mobile?.includes(lower) || lead.alt?.includes(lower)) matched.add('Mobile');
    if (lead.id?.toLowerCase().includes(lower)) matched.add('Lead ID');
    if (lead.city?.toLowerCase().includes(lower) || lead.state?.toLowerCase().includes(lower)) matched.add('Location');
    if (lead.loan?.toLowerCase().includes(lower)) matched.add('Loan type');
    if (lead.name?.toLowerCase().includes(lower)) matched.add('Customer');
  }
  return [...matched];
}

export function filterAndSortLeads(
  leads: Lead[],
  rawQuery: string,
  filters: LeadFacetFilters,
  options: { includeInternalNotes?: boolean; nowMs?: number } = {},
): Lead[] {
  const includeInternalNotes = Boolean(options.includeInternalNotes);
  const nowMs = options.nowMs ?? Date.now();
  const query = rawQuery.trim();
  const tokens = query ? query.match(/(?:[^\s"]+|"[^"]*")+/g) || [] : [];
  const minAmt = filters.minAmount.trim() ? Number(filters.minAmount) : null;
  const maxAmt = filters.maxAmount.trim() ? Number(filters.maxAmount) : null;

  const filtered = leads.filter(lead => {
    if (filters.status !== 'all' && lead.status !== filters.status) return false;
    if (filters.agentType !== 'all' && lead.agentType !== filters.agentType) return false;
    if (filters.loan !== 'all' && lead.loan !== filters.loan) return false;
    if (filters.creatorRole !== 'all' && lead.submittedByRole !== filters.creatorRole) return false;

    if (filters.paymentStatus !== 'all') {
      const p = lead.upiPayment || lead.externalPayment;
      if (filters.paymentStatus === 'none' && p) return false;
      if (filters.paymentStatus === 'paid' && !['PAID', 'PAID_VERIFIED'].includes(p?.status || '')) return false;
      if (filters.paymentStatus === 'pending' && p?.status !== 'PENDING') return false;
      if (
        filters.paymentStatus === 'issue' &&
        !['PARTIAL', 'UNDERPAID', 'DUPLICATE_PAID', 'EXPIRED'].includes(p?.status || '')
      ) {
        return false;
      }
    }

    if (minAmt !== null && Number.isFinite(minAmt) && lead.amount < minAmt) return false;
    if (maxAmt !== null && Number.isFinite(maxAmt) && lead.amount > maxAmt) return false;

    if (filters.dateRange !== 'all') {
      const days = filters.dateRange === '7d' ? 7 : filters.dateRange === '30d' ? 30 : 90;
      if (nowMs - lead.date > days * 86400000) return false;
    }

    if (tokens.length > 0) {
      const corpus = buildSearchCorpus(lead, includeInternalNotes);
      const matchesAll = tokens.every(rawToken => {
        const cleaned = rawToken.replace(/^"|"$/g, '');
        const colon = cleaned.indexOf(':');
        if (colon > 0) {
          const key = cleaned.slice(0, colon).toLowerCase();
          const val = cleaned.slice(colon + 1).toLowerCase();
          if (KNOWN_PREFIXES.has(key)) {
            return val ? fieldValueForPrefix(lead, key).toLowerCase().includes(val) : true;
          }
        }
        return corpus.includes(cleaned.toLowerCase());
      });
      if (!matchesAll) return false;
    }

    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (filters.sortBy) {
      case 'oldest':
        return a.date - b.date;
      case 'amount_desc':
        return b.amount - a.amount;
      case 'amount_asc':
        return a.amount - b.amount;
      case 'name_asc':
        return a.name.localeCompare(b.name);
      case 'newest':
      default:
        return b.date - a.date;
    }
  });
  return sorted;
}
