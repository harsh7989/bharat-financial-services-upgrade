import { ArrowRight } from 'lucide-react';
import { formatDate, formatINRCompact } from '../utils/format';
import { StatusText } from './StatusText';
import type { DashboardNotification, Lead, SessionUser } from '../types/bfs';

interface OverviewPanelProps {
  user: SessionUser;
  summary: {
    totalLeads: number;
    statusCounts: Record<string, number>;
    totalPipeline: number;
    approvedVolume: number;
    cscCount: number;
    salesCount: number;
    totalAgents: number;
    pendingApplications: number;
    totalCollected: number;
    paymentIssuesCount: number;
    storageUsedMb: number;
    storageQuotaMb: number;
    environment: string;
  };
  recentLeads: Lead[];
  notifications: DashboardNotification[];
  onOpenLeads: (presetStatus?: string) => void;
  onSelectLead: (lead: Lead) => void;
  onMarkNotificationsRead: () => void;
}

const PIPELINE_ORDER = ['New', 'Contacted', 'Processing', 'Approved', 'Rejected'];
const PIPELINE_COLORS: Record<string, string> = {
  New: '#1D4ED8',
  Contacted: '#0F766E',
  Processing: '#D97706',
  Approved: '#15803D',
  Rejected: '#DC2626',
};

export function OverviewPanel({
  user,
  summary,
  recentLeads,
  notifications,
  onOpenLeads,
  onSelectLead,
  onMarkNotificationsRead,
}: OverviewPanelProps) {
  const isAgent = user.role === 'agent';
  const maxStatusCount = Math.max(1, ...PIPELINE_ORDER.map(s => summary.statusCounts[s] || 0));
  const totalProg = Math.max(1, summary.cscCount + summary.salesCount);
  const cscPct = Math.round((summary.cscCount / totalProg) * 100);
  const salesPct = 100 - cscPct;
  const storagePct = Math.min(100, (summary.storageUsedMb / Math.max(1, summary.storageQuotaMb)) * 100);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-bold tracking-[-0.02em] text-[#0F172A]">
            {isAgent ? 'Partner overview' : 'Operations overview'}
          </h1>
          <p className="mt-1 text-[14px] text-[#64748B]">
            {isAgent
              ? `Signed in as ${user.displayName} · Agent ID ${user.agentId || 'Assigned'}`
              : `Live portfolio metrics · Direct UPI ${summary.environment === 'production' ? 'Live' : 'Test'} mode`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenLeads()}
          className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap cursor-pointer"
        >
          <span>Open Leads Desk</span>
          <ArrowRight size={15} aria-hidden="true" />
        </button>
      </div>

      {/* KPI Strip — single hairline grid, zero nested cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-[#E2E8F0] rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
        <div className="p-5">
          <p className="text-[12px] font-medium text-[#64748B]">{isAgent ? 'My Submitted Leads' : 'Active Lead Volume'}</p>
          <p className="mt-2 font-mono tabular-nums text-[26px] font-semibold text-[#0F172A]">{summary.totalLeads}</p>
          <p className="mt-1 text-[12px] text-[#475569] font-mono tabular-nums">{formatINRCompact(summary.totalPipeline)} pipeline</p>
        </div>
        <div className="p-5">
          <p className="text-[12px] font-medium text-[#64748B]">Approved Volume</p>
          <p className="mt-2 font-mono tabular-nums text-[26px] font-semibold text-[#15803D]">{formatINRCompact(summary.approvedVolume)}</p>
          <p className="mt-1 text-[12px] text-[#475569] font-mono tabular-nums">{summary.statusCounts.Approved || 0} sanctioned leads</p>
        </div>
        {isAgent ? (
          <>
            <div className="p-5">
              <p className="text-[12px] font-medium text-[#64748B]">In Processing</p>
              <p className="mt-2 font-mono tabular-nums text-[26px] font-semibold text-[#B45309]">{summary.statusCounts.Processing || 0}</p>
              <p className="mt-1 text-[12px] text-[#475569]">Under lender review</p>
            </div>
            <div className="p-5">
              <p className="text-[12px] font-medium text-[#64748B]">New Enquiries</p>
              <p className="mt-2 font-mono tabular-nums text-[26px] font-semibold text-[#1D4ED8]">{summary.statusCounts.New || 0}</p>
              <p className="mt-1 text-[12px] text-[#475569]">Awaiting first contact</p>
            </div>
          </>
        ) : (
          <>
            <div className="p-5">
              <p className="text-[12px] font-medium text-[#64748B]">Fees Reconciled</p>
              <p className="mt-2 font-mono tabular-nums text-[26px] font-semibold text-[#0F172A]">{formatINRCompact(summary.totalCollected)}</p>
              <p className="mt-1 text-[12px] text-[#B91C1C]">
                {summary.paymentIssuesCount > 0 ? `${summary.paymentIssuesCount} discrepancy alert` : 'No discrepancies'}
              </p>
            </div>
            <div className="p-5">
              <p className="text-[12px] font-medium text-[#64748B]">Partner Network</p>
              <p className="mt-2 font-mono tabular-nums text-[26px] font-semibold text-[#0F172A]">{summary.totalAgents}</p>
              <p className="mt-1 text-[12px] text-[#475569]">{summary.pendingApplications} applications awaiting review</p>
            </div>
          </>
        )}
      </div>

      {/* Pipeline Funnel + Programme Mix */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-xl p-6">
          <div className="flex items-center justify-between mb-5">
            <h2 className="text-[16px] font-semibold text-[#0F172A]">Lead pipeline by stage</h2>
            <span className="text-[12px] text-[#64748B]">Click a stage to filter</span>
          </div>
          <div className="space-y-3.5">
            {PIPELINE_ORDER.map(stage => {
              const count = summary.statusCounts[stage] || 0;
              const widthPct = Math.round((count / maxStatusCount) * 100);
              return (
                <button
                  key={stage}
                  type="button"
                  onClick={() => onOpenLeads(stage)}
                  className="w-full text-left group cursor-pointer"
                >
                  <div className="flex items-center justify-between text-[13px] mb-1.5">
                    <span className="font-medium text-[#334155] group-hover:text-[#0F172A]">{stage}</span>
                    <span className="font-mono tabular-nums text-[#475569]">{count}</span>
                  </div>
                  <div className="h-2.5 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{ width: `${Math.max(count > 0 ? 6 : 0, widthPct)}%`, backgroundColor: PIPELINE_COLORS[stage] }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-6 flex flex-col justify-between gap-6">
          <div>
            <h2 className="text-[16px] font-semibold text-[#0F172A]">Programme attribution</h2>
            <p className="mt-1 text-[13px] text-[#64748B]">Source share across Freelance Agent and Freelance Sales Representative tracks.</p>

            <div className="mt-5 h-3 w-full rounded-full overflow-hidden flex bg-[#F1F5F9]">
              <div style={{ width: `${cscPct}%` }} className="bg-[#0F172A]" />
              <div style={{ width: `${salesPct}%` }} className="bg-[#1D4ED8]" />
            </div>

            <div className="mt-4 grid grid-cols-2 gap-4 text-[13px]">
              <div>
                <p className="text-[#64748B]">Freelance Agents</p>
                <p className="mt-0.5 font-mono tabular-nums text-[18px] font-semibold text-[#0F172A]">
                  {summary.cscCount} <span className="text-[12px] font-normal text-[#64748B]">({cscPct}%)</span>
                </p>
              </div>
              <div>
                <p className="text-[#64748B]">Freelance Sales Reps</p>
                <p className="mt-0.5 font-mono tabular-nums text-[18px] font-semibold text-[#1D4ED8]">
                  {summary.salesCount} <span className="text-[12px] font-normal text-[#64748B]">({salesPct}%)</span>
                </p>
              </div>
            </div>
          </div>

          <div className="pt-5 border-t border-[#E2E8F0]">
            <div className="flex items-center justify-between text-[13px]">
              <span className="font-medium text-[#334155]">Document vault usage</span>
              <span className="font-mono tabular-nums text-[#64748B]">
                {summary.storageUsedMb.toFixed(1)} MB / {(summary.storageQuotaMb / 1024).toFixed(0)} GB
              </span>
            </div>
            <div className="mt-2 h-2 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
              <div className="h-full bg-[#475569] rounded-full" style={{ width: `${Math.max(2, storagePct)}%` }} />
            </div>
            <p className="mt-1.5 text-[12px] text-[#64748B]">Free-tier Filebase S3 private bucket headroom</p>
          </div>
        </div>
      </div>

      {/* Recent Leads + Notifications */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
            <h2 className="text-[16px] font-semibold text-[#0F172A]">Recent enquiries</h2>
            <button
              type="button"
              onClick={() => onOpenLeads()}
              className="text-[13px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
            >
              View all ({summary.totalLeads})
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-[12px] font-medium text-[#64748B] bg-[#F8FAFC]">
                  <th className="py-2.5 px-6">Customer</th>
                  <th className="py-2.5 px-4">Loan</th>
                  <th className="py-2.5 px-4 text-right">Amount</th>
                  <th className="py-2.5 px-4">Agent / Uploader</th>
                  <th className="py-2.5 px-6">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-[13px]">
                {recentLeads.slice(0, 5).map(lead => (
                  <tr
                    key={lead.id}
                    onClick={() => onSelectLead(lead)}
                    className="hover:bg-[#F8FAFC] cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-6">
                      <p className="font-semibold text-[#0F172A]">{lead.name}</p>
                      <p className="font-mono tabular-nums text-[12px] text-[#64748B]">{lead.city} · {lead.mobile}</p>
                    </td>
                    <td className="py-3 px-4 text-[#334155] whitespace-nowrap">{lead.loan}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-[#0F172A] whitespace-nowrap">
                      {formatINRCompact(lead.amount)}
                    </td>
                    <td className="py-3 px-4 text-[#475569]">
                      <p className="whitespace-nowrap">{lead.submittedBy}</p>
                      <p className="font-mono text-[11px] text-[#64748B]">{lead.agentId || lead.submittedByRole}</p>
                    </td>
                    <td className="py-3 px-6"><StatusText value={lead.status} /></td>
                  </tr>
                ))}
                {recentLeads.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-[#64748B]">No enquiries visible for this role yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-4 bg-white border border-[#E2E8F0] rounded-xl flex flex-col">
          <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
            <h2 className="text-[16px] font-semibold text-[#0F172A]">Activity alerts</h2>
            {notifications.some(n => !n.read) && (
              <button
                type="button"
                onClick={onMarkNotificationsRead}
                className="text-[12px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
              >
                Mark read
              </button>
            )}
          </div>
          <div className="divide-y divide-[#E2E8F0] flex-1">
            {notifications.slice(0, 5).map(n => (
              <div key={n.id} className="px-6 py-3.5">
                <p className={`text-[13px] font-semibold ${n.read ? 'text-[#475569]' : 'text-[#0F172A]'}`}>{n.title}</p>
                <p className="mt-0.5 text-[12px] text-[#64748B] leading-relaxed">{n.message}</p>
                <p className="mt-1 font-mono text-[11px] text-[#94A3B8]">{formatDate(n.createdAt)}</p>
              </div>
            ))}
            {notifications.length === 0 && (
              <p className="p-6 text-[13px] text-[#64748B]">All caught up.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
