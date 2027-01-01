import { useMemo, useState } from 'react';
import { Download, Plus, RotateCcw, Search, SlidersHorizontal } from 'lucide-react';
import {
  DEFAULT_LEAD_FILTERS,
  SEARCH_PREFIXES,
  filterAndSortLeads,
  getMatchedFields,
  type LeadFacetFilters,
} from '../utils/leadSearch';
import { buildLeadsCsv, downloadCsvFile } from '../utils/csvExport';
import { formatAgeDays, formatDate, formatINR, formatINRCompact } from '../utils/format';
import { StatusText } from './StatusText';
import type { Lead, LeadStatus, SessionUser } from '../types/bfs';

interface LeadsDeskProps {
  user: SessionUser;
  leads: Lead[];
  initialStatusFilter?: string;
  initialQuery?: string;
  onSelectLead: (lead: Lead) => void;
  onOpenNewLead: () => void;
  onToast: (msg: string) => void;
}

const LOAN_OPTIONS = [
  'Home Loan',
  'Personal Loan',
  'Loan Against Property',
  'New Car Loan',
  'Used Car Loan',
  'Business Loan',
];

const STATUS_OPTIONS: LeadStatus[] = ['New', 'Contacted', 'Processing', 'Approved', 'Rejected'];

export function LeadsDesk({
  user,
  leads,
  initialStatusFilter = 'all',
  initialQuery = '',
  onSelectLead,
  onOpenNewLead,
  onToast,
}: LeadsDeskProps) {
  const [query, setQuery] = useState(initialQuery);
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState<LeadFacetFilters>({
    ...DEFAULT_LEAD_FILTERS,
    status: (initialStatusFilter as LeadFacetFilters['status']) || 'all',
  });

  const isAdmin = user.role === 'admin';
  const filteredLeads = useMemo(
    () => filterAndSortLeads(leads, query, filters, { includeInternalNotes: isAdmin }),
    [leads, query, filters, isAdmin],
  );

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (filters.status !== 'all') count++;
    if (filters.agentType !== 'all') count++;
    if (filters.loan !== 'all') count++;
    if (filters.creatorRole !== 'all') count++;
    if (filters.paymentStatus !== 'all') count++;
    if (filters.dateRange !== 'all') count++;
    if (filters.minAmount.trim()) count++;
    if (filters.maxAmount.trim()) count++;
    return count;
  }, [filters]);

  const totalValue = useMemo(() => filteredLeads.reduce((sum, l) => sum + l.amount, 0), [filteredLeads]);

  function insertPrefix(prefix: string) {
    setQuery(prev => {
      const trimmed = prev.trim();
      return trimmed ? `${trimmed} ${prefix}` : prefix;
    });
  }

  function resetAll() {
    setQuery('');
    setFilters(DEFAULT_LEAD_FILTERS);
  }

  function handleExportCsv() {
    const csv = buildLeadsCsv(filteredLeads, isAdmin);
    downloadCsvFile(`BFS_Leads_${new Date().toISOString().slice(0, 10)}.csv`, csv);
    onToast(`Exported ${filteredLeads.length} leads to CSV (formula-injection protected).`);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-bold tracking-[-0.02em] text-[#0F172A]">Leads Desk</h1>
          <p className="mt-1 text-[14px] text-[#64748B]">
            <span className="font-mono tabular-nums font-medium text-[#0F172A]">{filteredLeads.length}</span> of{' '}
            <span className="font-mono tabular-nums">{leads.length}</span> enquiries ·{' '}
            <span className="font-mono tabular-nums font-medium text-[#0F172A]">{formatINRCompact(totalValue)}</span> total volume
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredLeads.length === 0}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-[13px] font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg disabled:opacity-50 whitespace-nowrap cursor-pointer"
          >
            <Download size={15} aria-hidden="true" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={onOpenNewLead}
            className="inline-flex items-center gap-2 px-4 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg whitespace-nowrap cursor-pointer"
          >
            <Plus size={15} aria-hidden="true" />
            <span>New Lead</span>
          </button>
        </div>
      </div>

      {/* Comprehensive Omni-Search Panel */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-3">
        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search
              size={17}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#64748B]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              aria-label="Search leads across all fields"
              placeholder="Search lead ID, customer, mobile, Agent ID (BFS-CSC-1042), uploader, email, assigned staff, payment link, remarks..."
              className="w-full pl-10 pr-4 py-2.5 text-[14px] text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowFilters(v => !v)}
              aria-expanded={showFilters}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-[13px] font-semibold border rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                showFilters || activeFilterCount > 0
                  ? 'bg-[#0F172A] text-white border-[#0F172A]'
                  : 'bg-white text-[#334155] border-[#CBD5E1] hover:bg-[#F8FAFC]'
              }`}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
            </button>
            <select
              aria-label="Sort leads"
              value={filters.sortBy}
              onChange={e => setFilters(f => ({ ...f, sortBy: e.target.value as LeadFacetFilters['sortBy'] }))}
              className="px-3 py-2.5 text-[13px] font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="amount_desc">Amount: high to low</option>
              <option value="amount_asc">Amount: low to high</option>
              <option value="name_asc">Customer A–Z</option>
            </select>
            {(query || activeFilterCount > 0) && (
              <button
                type="button"
                onClick={resetAll}
                title="Clear search and filters"
                aria-label="Clear search and filters"
                className="p-2.5 text-[#64748B] hover:text-[#0F172A] border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] cursor-pointer"
              >
                <RotateCcw size={15} />
              </button>
            )}
          </div>
        </div>

        {/* Field-scoped search quick buttons */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px]">
          <span className="text-[#64748B] font-medium">Search by field:</span>
          {SEARCH_PREFIXES.map(item => (
            <button
              key={item.prefix}
              type="button"
              onClick={() => insertPrefix(item.prefix)}
              title={`Example: ${item.example}`}
              className="text-[#475569] hover:text-[#1D4ED8] font-medium hover:underline cursor-pointer"
            >
              {item.label} <span className="font-mono text-[11px] text-[#94A3B8]">({item.prefix})</span>
            </button>
          ))}
          {isAdmin && (
            <span className="text-[#15803D] font-medium">· Includes private notes</span>
          )}
        </div>

        {/* Quick Status Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#F1F5F9] rounded-lg w-fit">
          {(['all', ...STATUS_OPTIONS] as const).map(status => (
            <button
              key={status}
              type="button"
              onClick={() => setFilters(f => ({ ...f, status }))}
              className={`px-3 py-1.5 text-[12px] font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                filters.status === status
                  ? 'bg-white text-[#0F172A] shadow-sm'
                  : 'text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              {status === 'all' ? 'All statuses' : status}
            </button>
          ))}
        </div>

        {/* Expanded Multi-Facet Filters */}
        {showFilters && (
          <div className="pt-4 border-t border-[#E2E8F0] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <label className="block">
              <span className="block text-[11px] font-medium text-[#64748B] mb-1">Programme</span>
              <select
                value={filters.agentType}
                onChange={e => setFilters(f => ({ ...f, agentType: e.target.value as LeadFacetFilters['agentType'] }))}
                className="w-full px-2.5 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
              >
                <option value="all">All programmes</option>
                <option value="csc">Freelance Agent</option>
                <option value="sales">Freelance Sales Rep</option>
              </select>
            </label>
            <label className="block">
              <span className="block text-[11px] font-medium text-[#64748B] mb-1">Loan type</span>
              <select
                value={filters.loan}
                onChange={e => setFilters(f => ({ ...f, loan: e.target.value as LeadFacetFilters['loan'] }))}
                className="w-full px-2.5 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
              >
                <option value="all">All products</option>
                {LOAN_OPTIONS.map(l => (
                  <option key={l} value={l}>{l}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="block text-[11px] font-medium text-[#64748B] mb-1">Uploaded by role</span>
              <select
                value={filters.creatorRole}
                onChange={e => setFilters(f => ({ ...f, creatorRole: e.target.value as LeadFacetFilters['creatorRole'] }))}
                className="w-full px-2.5 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
              >
                <option value="all">All roles</option>
                <option value="agent">Agent Partner</option>
                <option value="staff">BFS Staff</option>
                <option value="admin">Administrator</option>
              </select>
            </label>
            <label className="block">
              <span className="block text-[11px] font-medium text-[#64748B] mb-1">Payment status</span>
              <select
                value={filters.paymentStatus}
                onChange={e => setFilters(f => ({ ...f, paymentStatus: e.target.value as LeadFacetFilters['paymentStatus'] }))}
                className="w-full px-2.5 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
              >
                <option value="all">Any</option>
                <option value="paid">Paid / Verified</option>
                <option value="pending">Pending link</option>
                <option value="issue">Underpaid / Issue</option>
                <option value="none">No link attached</option>
              </select>
            </label>
            <label className="block">
              <span className="block text-[11px] font-medium text-[#64748B] mb-1">Min amount (₹)</span>
              <input
                type="number"
                value={filters.minAmount}
                onChange={e => setFilters(f => ({ ...f, minAmount: e.target.value }))}
                placeholder="e.g. 500000"
                className="w-full px-2.5 py-2 text-[13px] font-mono border border-[#CBD5E1] rounded-lg"
              />
            </label>
            <label className="block">
              <span className="block text-[11px] font-medium text-[#64748B] mb-1">Date range</span>
              <select
                value={filters.dateRange}
                onChange={e => setFilters(f => ({ ...f, dateRange: e.target.value as LeadFacetFilters['dateRange'] }))}
                className="w-full px-2.5 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
              >
                <option value="all">All time</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
                <option value="90d">Last 90 days</option>
              </select>
            </label>
          </div>
        )}
      </div>

      {/* High-Density Data Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] font-medium text-[#64748B]">
                <th className="py-3 px-5">Customer & Lead ID</th>
                <th className="py-3 px-4">Loan & Location</th>
                <th className="py-3 px-4 text-right">Amount</th>
                <th className="py-3 px-4">Uploaded By & Agent ID</th>
                <th className="py-3 px-4">Assigned Staff</th>
                <th className="py-3 px-4">Submitted</th>
                <th className="py-3 px-5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-[13px]">
              {filteredLeads.map(lead => {
                const matchedFields = query ? getMatchedFields(lead, query, isAdmin) : [];
                return (
                  <tr
                    key={lead.id}
                    onClick={() => onSelectLead(lead)}
                    className="hover:bg-[#F8FAFC] cursor-pointer transition-colors"
                  >
                    <td className="py-3.5 px-5 align-top">
                      <p className="font-semibold text-[#0F172A]">{lead.name}</p>
                      <p className="font-mono tabular-nums text-[12px] text-[#64748B]">
                        {lead.id} · {lead.mobile}
                      </p>
                      {matchedFields.length > 0 && (
                        <p className="mt-1 text-[11px] font-medium text-[#1D4ED8]">
                          Matched: {matchedFields.slice(0, 3).join(', ')}
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 align-top">
                      <p className="font-medium text-[#334155] whitespace-nowrap">{lead.loan}</p>
                      <p className="text-[12px] text-[#64748B]">{lead.city}, {lead.state}</p>
                    </td>
                    <td className="py-3.5 px-4 align-top text-right whitespace-nowrap">
                      <p className="font-mono tabular-nums font-semibold text-[#0F172A]">{formatINR(lead.amount)}</p>
                      <p className="text-[11px] text-[#64748B]">
                        {lead.externalPayment ? `${lead.externalPayment.linkId} · ${lead.externalPayment.status}` : 'No fee link'}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 align-top">
                      <p className="font-medium text-[#0F172A] whitespace-nowrap">{lead.submittedBy}</p>
                      <p className="text-[12px] text-[#64748B] font-mono">
                        {lead.agentId || (lead.submittedByRole === 'admin' ? 'Admin Direct' : 'BFS Staff')}
                        {' · '}
                        <span className="font-sans">{lead.agentType === 'sales' ? 'Sales Rep' : 'Freelance'}</span>
                      </p>
                    </td>
                    <td className="py-3.5 px-4 align-top text-[#475569]">
                      {lead.assignedStaffNames.length > 0 ? lead.assignedStaffNames.join(', ') : <span className="text-[#94A3B8]">Unassigned</span>}
                    </td>
                    <td className="py-3.5 px-4 align-top whitespace-nowrap">
                      <p className="font-mono tabular-nums text-[12px] text-[#334155]">{formatDate(lead.date)}</p>
                      <p className="text-[11px] text-[#64748B]">{formatAgeDays(lead.date)}</p>
                    </td>
                    <td className="py-3.5 px-5 align-top">
                      <StatusText value={lead.status} />
                      {lead.televerificationStatus && lead.televerificationStatus !== 'none' && (
                        <p className="mt-1 text-[11px] text-[#64748B]">
                          TV: {lead.televerificationStatus}
                        </p>
                      )}
                    </td>
                  </tr>
                );
              })}
              {filteredLeads.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-14 text-center px-6">
                    <p className="text-[15px] font-semibold text-[#0F172A]">No matching leads found</p>
                    <p className="mt-1 text-[13px] text-[#64748B]">
                      Try searching by Agent ID (e.g. <span className="font-mono">BFS-CSC-1042</span>), uploader name, city, or clear your active filters.
                    </p>
                    <button
                      type="button"
                      onClick={resetAll}
                      className="mt-4 px-4 py-2 text-[13px] font-semibold text-[#1D4ED8] bg-[#EFF6FF] hover:bg-[#DBEAFE] rounded-lg cursor-pointer"
                    >
                      Clear search & filters
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
