import { useState } from 'react';
import { Paperclip } from 'lucide-react';
import { bfsApi } from '../api/client';
import { formatDate, formatINR, formatINRCompact } from '../utils/format';
import { ApplicationDetailDrawer } from './ApplicationDetailDrawer';
import { StatusText } from './StatusText';
import type { AgentApplication, AgentProfile, SessionUser } from '../types/bfs';

export function ApplicationsPanel({
  applications,
  user,
  onUpdated,
  onToast,
}: {
  applications: AgentApplication[];
  user: SessionUser;
  onUpdated: (app: AgentApplication) => void;
  onToast: (msg: string) => void;
}) {
  const [filter, setFilter] = useState<'all' | 'csc' | 'sales'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const visible = applications.filter(a => filter === 'all' || a.agentType === filter);
  const selectedApp = selectedId ? applications.find(a => a.applicationId === selectedId) || null : null;

  async function decide(id: string, decision: 'approve' | 'reject' | 'request_info') {
    setBusyId(id);
    try {
      const reason =
        decision === 'reject'
          ? 'KYC / programme verification did not meet onboarding criteria.'
          : decision === 'request_info'
            ? 'Please upload clear copy of identity proof and business/experience proof, or share them via WhatsApp.'
            : undefined;
      const res = await bfsApi.reviewApplication(id, decision, reason);
      if (res.application) onUpdated(res.application);
      onToast(
        decision === 'approve'
          ? `Approved${res.application?.agentId ? ` — assigned Agent ID ${res.application.agentId}` : ''}`
          : decision === 'reject'
            ? 'Application rejected.'
            : 'Requested additional documents from applicant.',
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Review failed.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-bold tracking-[-0.02em] text-[#0F172A]">Partner applications</h1>
          <p className="mt-1 text-[14px] text-[#64748B]">
            Review Freelance Agent and Freelance Sales Representative onboarding requests, attach WhatsApp KYC PDFs, or approve directly as admin.
          </p>
        </div>
        <div className="flex items-center gap-1 p-1 bg-[#E2E8F0]/70 rounded-lg w-fit">
          {(['all', 'csc', 'sales'] as const).map(item => (
            <button
              key={item}
              type="button"
              onClick={() => setFilter(item)}
              className={`px-3 py-1.5 text-[12px] font-semibold rounded-md cursor-pointer ${
                filter === item ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#475569]'
              }`}
            >
              {item === 'all' ? 'All' : item === 'csc' ? 'Freelance Agent' : 'Freelance Sales Rep'}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] font-medium text-[#64748B]">
                <th className="py-3 px-5">Applicant</th>
                <th className="py-3 px-4">Programme & Docs</th>
                <th className="py-3 px-4 text-right">Fee</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-5 text-right">Review Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-[13px]">
              {visible.map(app => (
                <tr
                  key={app.applicationId}
                  onClick={() => setSelectedId(app.applicationId)}
                  className="hover:bg-[#F8FAFC] cursor-pointer"
                >
                  <td className="py-4 px-5 align-top">
                    <p className="font-semibold text-[#0F172A]">{app.fullName}</p>
                    <p className="font-mono text-[12px] text-[#64748B]">{app.applicationId} · {app.mobile}</p>
                    <p className="text-[12px] text-[#64748B]">{app.city}, {app.state}</p>
                  </td>
                  <td className="py-4 px-4 align-top">
                    <p className="font-medium text-[#334155]">
                      {app.agentType === 'csc' ? 'Freelance Agent' : 'Freelance Sales Rep'}
                    </p>
                    <p className="text-[12px] text-[#64748B] flex items-center gap-1.5 mt-0.5">
                      <Paperclip size={12} aria-hidden="true" />
                      <span className="font-mono tabular-nums">
                        {app.documentsCount} {app.documentsCount === 1 ? 'doc' : 'docs'}
                      </span>
                      <span>· {app.shopName || app.bankName || formatDate(app.createdAt)}</span>
                    </p>
                    {app.approvedWithoutDocuments && (
                      <p className="text-[11.5px] text-[#92400E] mt-0.5">Approved without docs</p>
                    )}
                    {app.agentId && <p className="font-mono text-[12px] text-[#15803D] mt-0.5">ID: {app.agentId}</p>}
                  </td>
                  <td className="py-4 px-4 align-top text-right whitespace-nowrap">
                    <p className="font-mono tabular-nums font-semibold text-[#0F172A]">{formatINR(app.registrationFee)}</p>
                    <div className="mt-0.5"><StatusText value={app.paymentStatus} /></div>
                  </td>
                  <td className="py-4 px-4 align-top">
                    <StatusText value={app.status} />
                  </td>
                  <td
                    className="py-4 px-5 align-top text-right whitespace-nowrap"
                    onClick={e => e.stopPropagation()}
                  >
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedId(app.applicationId)}
                        className="px-3 py-1.5 text-[12px] font-semibold text-[#1D4ED8] border border-[#BFDBFE] hover:bg-[#EFF6FF] rounded-md cursor-pointer"
                      >
                        Docs & Review
                      </button>
                      {app.status !== 'approved' && app.status !== 'rejected' && (
                        <>
                          <button
                            type="button"
                            disabled={busyId === app.applicationId}
                            onClick={() => decide(app.applicationId, 'approve')}
                            className="px-3 py-1.5 text-[12px] font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-md cursor-pointer disabled:opacity-60"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busyId === app.applicationId}
                            onClick={() => decide(app.applicationId, 'request_info')}
                            className="px-3 py-1.5 text-[12px] font-semibold text-[#334155] border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md cursor-pointer disabled:opacity-60"
                          >
                            Request Info
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {selectedApp && (
        <ApplicationDetailDrawer
          application={selectedApp}
          user={user}
          onClose={() => setSelectedId(null)}
          onUpdated={onUpdated}
          onToast={onToast}
        />
      )}
    </div>
  );
}


export function AgentsPanel({
  agents,
  isAdmin,
  onUpdated,
  onSearchAgentLeads,
  onToast,
}: {
  agents: AgentProfile[];
  isAdmin: boolean;
  onUpdated: (agent: AgentProfile) => void;
  onSearchAgentLeads: (agentId: string) => void;
  onToast: (msg: string) => void;
}) {
  const [pendingAction, setPendingAction] = useState<{ agent: AgentProfile; next: 'active' | 'suspended' } | null>(null);
  const [reason, setReason] = useState('');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);

  function openStatusAction(agent: AgentProfile) {
    const next = agent.status === 'active' ? 'suspended' : 'active';
    setPendingAction({ agent, next });
    setReason('');
    setActionError('');
  }

  async function confirmStatusChange(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingAction) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setActionError('Enter a reason for the audit log.');
      return;
    }
    setSaving(true);
    setActionError('');
    try {
      const res = await bfsApi.setAgentStatus(pendingAction.agent.uid, pendingAction.next, trimmed);
      onUpdated(res.agent);
      onToast(`${pendingAction.agent.displayName} is now ${pendingAction.next}.`);
      setPendingAction(null);
      setReason('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Status update failed.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[26px] font-bold tracking-[-0.02em] text-[#0F172A]">Agents directory</h1>
        <p className="mt-1 text-[14px] text-[#64748B]">Active sourcing partners with unique Agent IDs and quick lead filtering.</p>
      </div>

      {pendingAction && (
        <form
          onSubmit={confirmStatusChange}
          className="bg-white border border-[#CBD5E1] rounded-xl p-4 space-y-3"
          aria-label={`${pendingAction.next === 'suspended' ? 'Suspend' : 'Reactivate'} ${pendingAction.agent.displayName}`}
        >
          <div>
            <h2 className="text-[14px] font-bold text-[#0F172A]">
              {pendingAction.next === 'suspended' ? 'Suspend agent account' : 'Reactivate agent account'}
            </h2>
            <p className="text-[12.5px] text-[#64748B]">
              {pendingAction.agent.displayName} ({pendingAction.agent.agentId}) — a reason is required for the audit log.
            </p>
          </div>
          <label className="block">
            <span className="block text-[12px] font-medium text-[#334155] mb-1">Reason</span>
            <input
              type="text"
              value={reason}
              onChange={e => setReason(e.target.value)}
              maxLength={1000}
              placeholder={pendingAction.next === 'suspended' ? 'e.g., Compliance review requested' : 'e.g., Compliance review cleared'}
              className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              autoFocus
            />
          </label>
          {actionError && <p className="text-[12px] font-medium text-[#B91C1C]">{actionError}</p>}
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={saving}
              className="px-3.5 py-1.5 text-[12.5px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60"
            >
              {saving ? 'Updating…' : pendingAction.next === 'suspended' ? 'Confirm suspend' : 'Confirm reactivate'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setPendingAction(null);
                setReason('');
                setActionError('');
              }}
              className="px-3.5 py-1.5 text-[12.5px] font-semibold text-[#475569] border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] font-medium text-[#64748B]">
                <th className="py-3 px-5">Partner & Agent ID</th>
                <th className="py-3 px-4">Programme</th>
                <th className="py-3 px-4 text-right">Leads</th>
                <th className="py-3 px-4 text-right">Approved Vol.</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-[13px]">
              {agents.map(agent => (
                <tr key={agent.uid} className="hover:bg-[#F8FAFC]">
                  <td className="py-4 px-5">
                    <p className="font-semibold text-[#0F172A]">{agent.displayName}</p>
                    <p className="font-mono text-[12px] text-[#1D4ED8]">{agent.agentId}</p>
                    <p className="text-[12px] text-[#64748B]">{agent.email} · {agent.city}</p>
                  </td>
                  <td className="py-4 px-4 text-[#334155]">
                    {agent.agentType === 'csc' ? 'Freelance Agent' : 'Freelance Sales Rep'}
                  </td>
                  <td className="py-4 px-4 text-right font-mono tabular-nums text-[#0F172A]">
                    {agent.leadsCount} <span className="text-[11px] text-[#64748B]">({agent.approvedLeadsCount} ok)</span>
                  </td>
                  <td className="py-4 px-4 text-right font-mono tabular-nums font-medium text-[#0F172A]">
                    {formatINRCompact(agent.disbursedVolume)}
                  </td>
                  <td className="py-4 px-4"><StatusText value={agent.status} /></td>
                  <td className="py-4 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSearchAgentLeads(agent.agentId)}
                        className="px-3 py-1.5 text-[12px] font-semibold text-[#1D4ED8] border border-[#BFDBFE] hover:bg-[#EFF6FF] rounded-md cursor-pointer"
                      >
                        View leads
                      </button>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => openStatusAction(agent)}
                          className="px-3 py-1.5 text-[12px] font-semibold text-[#475569] border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md cursor-pointer"
                        >
                          {agent.status === 'active' ? 'Suspend' : 'Reactivate'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
