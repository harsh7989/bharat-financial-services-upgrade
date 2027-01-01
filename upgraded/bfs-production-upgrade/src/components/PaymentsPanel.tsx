import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Link2,
  MessageCircle,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { bfsApi } from '../api/client';
import { formatDateTime, formatINR } from '../utils/format';
import { StatusText } from './StatusText';
import type {
  DirectUpiGatewayStatus,
  FeeSettings,
  PaymentRecord,
  UnmatchedCredit,
  UpiPaymentLink,
} from '../types/bfs';

interface PaymentsPanelProps {
  payments: PaymentRecord[];
  links: UpiPaymentLink[];
  unmatchedCredits: UnmatchedCredit[];
  gateway: DirectUpiGatewayStatus;
  fees: FeeSettings;
  isAdmin: boolean;
  onRefresh: () => Promise<void>;
  onFeesSaved: (fees: FeeSettings) => void;
  onToast: (msg: string) => void;
}

function buildWhatsAppShareUrl(link: UpiPaymentLink): string {
  const fullUrl = link.paymentUrl.startsWith('http')
    ? link.paymentUrl
    : `${window.location.origin}${link.paymentUrl}`;
  const text = `Hello ${link.targetName}, please complete your ${formatINR(link.amount)} payment for "${link.purpose}" to Bharat Financial Services using this secure Direct UPI link:\n${fullUrl}`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function PaymentsPanel({
  payments,
  links,
  unmatchedCredits,
  gateway,
  fees,
  isAdmin,
  onRefresh,
  onFeesSaved,
  onToast,
}: PaymentsPanelProps) {
  const [activeTab, setActiveTab] = useState<'ledger' | 'links' | 'health'>('ledger');
  const [statusFilter, setStatusFilter] = useState<'all' | 'paid' | 'pending' | 'issue'>('all');
  const [refreshing, setRefreshing] = useState(false);

  // Fee settings (inside Tab 1 for admin)
  const [feeDraft, setFeeDraft] = useState(fees);

  // Create custom payment link form (Tab 2)
  const [linkForm, setLinkForm] = useState({
    targetType: 'lead' as 'lead' | 'application' | 'standalone',
    targetId: '',
    customerName: '',
    amount: '1500',
    purpose: 'Loan Processing Fee',
    expiresInHours: '72',
  });
  const [creatingLink, setCreatingLink] = useState(false);
  const [copiedId, setCopiedId] = useState<string>('');

  // Manual mark-paid form (admin only)
  const [overrideOrderId, setOverrideOrderId] = useState('');
  const [overrideUtr, setOverrideUtr] = useState('');
  const [overrideAmount, setOverrideAmount] = useState('');
  const [overrideBusy, setOverrideBusy] = useState(false);

  // Match credit selection map
  const [matchTargets, setMatchTargets] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState('');

  const openOrders = useMemo(
    () => payments.filter(p => p.status === 'PENDING' || p.status === 'UNDERPAID' || p.status === 'PARTIAL'),
    [payments],
  );

  const filteredPayments = useMemo(() => {
    return payments.filter(p => {
      if (statusFilter === 'paid') return p.status === 'PAID_VERIFIED' || p.status === 'PAID';
      if (statusFilter === 'pending') return p.status === 'PENDING';
      if (statusFilter === 'issue') {
        return ['UNDERPAID', 'PARTIAL', 'DUPLICATE_PAID', 'AMOUNT_MISMATCH_REVIEW'].includes(p.status);
      }
      return true;
    });
  }, [payments, statusFilter]);

  const totalVerified = useMemo(
    () =>
      payments
        .filter(p => p.status === 'PAID_VERIFIED' || p.status === 'PAID')
        .reduce((sum, p) => sum + Number(p.amountPaid || 0), 0),
    [payments],
  );

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreateLink(e: React.FormEvent) {
    e.preventDefault();
    setCreatingLink(true);
    try {
      const res = await bfsApi.createUpiPaymentLink({
        targetType: linkForm.targetType,
        targetId: linkForm.targetType === 'standalone' ? '' : linkForm.targetId.trim(),
        customerName: linkForm.customerName.trim(),
        amount: Number(linkForm.amount),
        purpose: linkForm.purpose.trim(),
        expiresInHours: Number(linkForm.expiresInHours),
      });
      await onRefresh();
      setLinkForm(f => ({ ...f, targetId: '', customerName: '' }));
      onToast(`Created Direct UPI link ${res.link.linkId}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not create payment link.');
    } finally {
      setCreatingLink(false);
    }
  }

  async function handleCancelLink(linkId: string) {
    setBusyKey(`cancel:${linkId}`);
    try {
      await bfsApi.runUpiAction({ action: 'cancel_link', linkId });
      await onRefresh();
      onToast(`Cancelled payment link ${linkId}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not cancel link.');
    } finally {
      setBusyKey('');
    }
  }

  async function handleMatchCredit(eventId: string) {
    const orderId = matchTargets[eventId] || openOrders[0]?.orderId || openOrders[0]?.id || '';
    if (!orderId) {
      onToast('Select a pending order to match this bank credit.');
      return;
    }
    setBusyKey(`match:${eventId}`);
    try {
      await bfsApi.runUpiAction({ action: 'match_credit', eventId, orderId });
      await onRefresh();
      onToast(`Matched credit alert to ${orderId}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not match credit.');
    } finally {
      setBusyKey('');
    }
  }

  async function handleDismissCredit(eventId: string) {
    setBusyKey(`dismiss:${eventId}`);
    try {
      await bfsApi.runUpiAction({ action: 'dismiss_credit', eventId });
      await onRefresh();
      onToast('Unmatched credit dismissed.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not dismiss credit.');
    } finally {
      setBusyKey('');
    }
  }

  async function handleManualMarkPaid(e: React.FormEvent) {
    e.preventDefault();
    setOverrideBusy(true);
    try {
      await bfsApi.runUpiAction({
        action: 'manual_mark_paid',
        orderId: overrideOrderId.trim(),
        utr: overrideUtr.trim(),
        amount: overrideAmount ? Number(overrideAmount) : undefined,
      });
      setOverrideOrderId('');
      setOverrideUtr('');
      setOverrideAmount('');
      await onRefresh();
      onToast('Order marked paid & verified.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Manual verification failed.');
    } finally {
      setOverrideBusy(false);
    }
  }

  async function handleSaveFees(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await bfsApi.updateFees({
        cscFee: Number(feeDraft.cscFee),
        salesFee: Number(feeDraft.salesFee),
      });
      onFeesSaved(res.fees);
      onToast('Registration fee settings saved.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fee update failed.');
    }
  }

  function copyLink(link: UpiPaymentLink) {
    const fullUrl = link.paymentUrl.startsWith('http')
      ? link.paymentUrl
      : `${window.location.origin}${link.paymentUrl}`;
    navigator.clipboard?.writeText(fullUrl).catch(() => {});
    setCopiedId(link.linkId);
    onToast('Payment link copied to clipboard.');
    setTimeout(() => setCopiedId(cur => (cur === link.linkId ? '' : cur)), 2000);
  }

  const openUnmatchedCount = unmatchedCredits.filter(c => c.status === 'OPEN').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-[26px] font-bold tracking-[-0.02em] text-[#0F172A]">Payments & Direct UPI</h1>
          <p className="mt-1 text-[14px] text-[#64748B]">
            Self-hosted direct-to-bank UPI orders, custom customer links, and automated multi-bank alert reconciliation.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 p-1 bg-[#E2E8F0]/70 rounded-lg">
            {([
              { id: 'ledger', label: 'Ledger & Fees' },
              { id: 'links', label: `Payment Links (${links.length})` },
              {
                id: 'health',
                label: openUnmatchedCount > 0 ? `Credits & Health (${openUnmatchedCount})` : 'Credits & Health',
              },
            ] as const).map(t => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`px-3 py-1.5 text-[12px] font-semibold rounded-md whitespace-nowrap cursor-pointer ${
                  activeTab === t.id ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-[12px] font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] cursor-pointer disabled:opacity-60"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-[#E2E8F0] rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
        <div className="p-4 sm:p-5">
          <p className="text-[12px] font-medium text-[#64748B]">Verified Collected</p>
          <p className="mt-1.5 font-mono tabular-nums text-[22px] font-semibold text-[#15803D]">{formatINR(totalVerified)}</p>
        </div>
        <div className="p-4 sm:p-5">
          <p className="text-[12px] font-medium text-[#64748B]">Active Payment Links</p>
          <p className="mt-1.5 font-mono tabular-nums text-[22px] font-semibold text-[#0F172A]">
            {links.filter(l => l.status === 'ACTIVE').length}
          </p>
        </div>
        <div className="p-4 sm:p-5">
          <p className="text-[12px] font-medium text-[#64748B]">Unmatched Bank Credits</p>
          <p className={`mt-1.5 font-mono tabular-nums text-[22px] font-semibold ${openUnmatchedCount > 0 ? 'text-[#B45309]' : 'text-[#0F172A]'}`}>
            {openUnmatchedCount}
          </p>
        </div>
        <div className="p-4 sm:p-5">
          <p className="text-[12px] font-medium text-[#64748B]">Gateway Mode & Bank</p>
          <p className="mt-1.5 font-mono text-[15px] font-semibold text-[#0F172A] uppercase">
            {gateway.mode} · {gateway.bankFilterMode || 'all'}
          </p>
        </div>
      </div>

      {activeTab === 'ledger' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              {([
                { id: 'all', label: `All (${payments.length})` },
                { id: 'paid', label: 'Verified' },
                { id: 'pending', label: 'Pending' },
                { id: 'issue', label: 'Needs review' },
              ] as const).map(f => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`px-3 py-1.5 text-[12px] font-medium rounded-lg border cursor-pointer ${
                    statusFilter === f.id
                      ? 'bg-[#0F172A] text-white border-[#0F172A]'
                      : 'bg-white text-[#475569] border-[#CBD5E1] hover:bg-[#F8FAFC]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] font-medium text-[#64748B]">
                    <th className="py-3 px-5">Order & Bank Ref</th>
                    <th className="py-3 px-4">Customer / Target</th>
                    <th className="py-3 px-4 text-right">Received / Expected</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-5">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] text-[13px]">
                  {filteredPayments.map(p => (
                    <tr key={p.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3.5 px-5">
                        <p className="font-mono font-semibold text-[#0F172A]">{p.orderId || p.referenceId}</p>
                        <p className="text-[12px] text-[#64748B]">
                          Direct UPI{p.bankCode ? ` (${p.bankCode.toUpperCase()})` : ''}
                          {p.utr ? ` · UTR ${p.utr}` : ''}
                        </p>
                        {p.payerSubmittedUtr && !p.utr && (
                          <p className="text-[11.5px] font-mono text-[#B45309]">
                            Customer UTR: {p.payerSubmittedUtr}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-medium text-[#0F172A]">{p.targetName}</p>
                        <p className="font-mono text-[11px] text-[#64748B]">
                          {p.targetType}{p.targetId ? ` · ${p.targetId}` : ''}{p.linkId ? ` · ${p.linkId}` : ''}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <span className="font-semibold text-[#0F172A]">{formatINR(p.amountPaid)}</span>
                        <span className="text-[#94A3B8]"> / {formatINR(p.expectedAmount)}</span>
                      </td>
                      <td className="py-3.5 px-4"><StatusText value={p.status} /></td>
                      <td className="py-3.5 px-5 font-mono text-[12px] text-[#64748B] whitespace-nowrap">
                        {formatDateTime(p.syncedAt)}
                      </td>
                    </tr>
                  ))}
                  {filteredPayments.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-[#64748B]">
                        No Direct UPI orders match this filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {isAdmin && (
            <form onSubmit={handleSaveFees} className="max-w-xl bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4">
              <div>
                <h2 className="text-[17px] font-bold text-[#0F172A]">Partner registration fees</h2>
                <p className="mt-1 text-[13px] text-[#64748B]">
                  Applied server-side whenever an applicant creates a Direct UPI registration fee order.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block">
                  <span className="block text-[12px] font-medium text-[#334155] mb-1">Freelance Agent fee (₹)</span>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={feeDraft.cscFee}
                    onChange={e => setFeeDraft(f => ({ ...f, cscFee: Number(e.target.value) }))}
                    className="w-full px-3 py-2 text-[14px] font-mono border border-[#CBD5E1] rounded-lg"
                  />
                </label>
                <label className="block">
                  <span className="block text-[12px] font-medium text-[#334155] mb-1">Freelance Sales Rep fee (₹)</span>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={feeDraft.salesFee}
                    onChange={e => setFeeDraft(f => ({ ...f, salesFee: Number(e.target.value) }))}
                    className="w-full px-3 py-2 text-[14px] font-mono border border-[#CBD5E1] rounded-lg"
                  />
                </label>
              </div>
              <button
                type="submit"
                className="px-5 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer"
              >
                Save fee settings
              </button>
            </form>
          )}
        </div>
      )}

      {activeTab === 'links' && (
        <div className="space-y-6">
          <form onSubmit={handleCreateLink} className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Link2 size={17} className="text-[#1D4ED8]" aria-hidden="true" />
              <h2 className="text-[16px] font-semibold text-[#0F172A]">Create custom Direct UPI payment link</h2>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
              <label className="block">
                <span className="block text-[11px] font-medium text-[#64748B] mb-1">Link target</span>
                <select
                  value={linkForm.targetType}
                  onChange={e => setLinkForm(f => ({ ...f, targetType: e.target.value as 'lead' | 'application' | 'standalone' }))}
                  className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
                >
                  <option value="lead">Customer Lead</option>
                  <option value="application">Agent Application</option>
                  <option value="standalone">Standalone</option>
                </select>
              </label>
              {linkForm.targetType !== 'standalone' ? (
                <label className="block">
                  <span className="block text-[11px] font-medium text-[#64748B] mb-1">
                    {linkForm.targetType === 'lead' ? 'Lead ID' : 'Application ID'}
                  </span>
                  <input
                    required
                    value={linkForm.targetId}
                    onChange={e => setLinkForm(f => ({ ...f, targetId: e.target.value }))}
                    placeholder={linkForm.targetType === 'lead' ? 'BFS-L...' : 'APP-CSC-...'}
                    className="w-full px-3 py-2 text-[13px] font-mono border border-[#CBD5E1] rounded-lg"
                  />
                </label>
              ) : (
                <label className="block">
                  <span className="block text-[11px] font-medium text-[#64748B] mb-1">Customer name</span>
                  <input
                    required
                    value={linkForm.customerName}
                    onChange={e => setLinkForm(f => ({ ...f, customerName: e.target.value }))}
                    placeholder="Full name"
                    className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg"
                  />
                </label>
              )}
              <label className="block">
                <span className="block text-[11px] font-medium text-[#64748B] mb-1">Amount (₹)</span>
                <input
                  required
                  type="number"
                  min={1}
                  max={100000}
                  value={linkForm.amount}
                  onChange={e => setLinkForm(f => ({ ...f, amount: e.target.value }))}
                  className="w-full px-3 py-2 text-[13px] font-mono border border-[#CBD5E1] rounded-lg"
                />
              </label>
              <label className="block">
                <span className="block text-[11px] font-medium text-[#64748B] mb-1">Purpose</span>
                <input
                  required
                  value={linkForm.purpose}
                  onChange={e => setLinkForm(f => ({ ...f, purpose: e.target.value }))}
                  className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg"
                />
              </label>
              <label className="block">
                <span className="block text-[11px] font-medium text-[#64748B] mb-1">Expiry (hrs)</span>
                <input
                  type="number"
                  min={1}
                  max={720}
                  value={linkForm.expiresInHours}
                  onChange={e => setLinkForm(f => ({ ...f, expiresInHours: e.target.value }))}
                  className="w-full px-3 py-2 text-[13px] font-mono border border-[#CBD5E1] rounded-lg"
                />
              </label>
              <button
                type="submit"
                disabled={creatingLink}
                className="px-4 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60"
              >
                {creatingLink ? 'Creating…' : 'Create Link'}
              </button>
            </div>
          </form>

          <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] font-medium text-[#64748B]">
                    <th className="py-3 px-5">Link ID & Purpose</th>
                    <th className="py-3 px-4">Target</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0] text-[13px]">
                  {links.map(l => (
                    <tr key={l.linkId} className="hover:bg-[#F8FAFC]">
                      <td className="py-3.5 px-5">
                        <p className="font-mono font-semibold text-[#0F172A]">{l.linkId}</p>
                        <p className="text-[12px] text-[#64748B]">{l.purpose}</p>
                        {l.payerSubmittedUtr && l.status === 'ACTIVE' && (
                          <p className="text-[11.5px] font-mono text-[#B45309]">Customer UTR: {l.payerSubmittedUtr}</p>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="font-medium text-[#0F172A]">{l.targetName}</p>
                        <p className="font-mono text-[11px] text-[#64748B]">{l.targetType}{l.targetId ? ` · ${l.targetId}` : ''}</p>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap font-semibold text-[#0F172A]">
                        {formatINR(l.amount)}
                      </td>
                      <td className="py-3.5 px-4"><StatusText value={l.status} /></td>
                      <td className="py-3.5 px-5">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => copyLink(l)}
                            title="Copy checkout URL"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] cursor-pointer"
                          >
                            {copiedId === l.linkId ? <Check size={13} className="text-[#15803D]" /> : <Copy size={13} />}
                            <span>{copiedId === l.linkId ? 'Copied' : 'Copy'}</span>
                          </button>
                          <a
                            href={buildWhatsAppShareUrl(l)}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Share via WhatsApp"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-medium text-[#15803D] border border-[#BBF7D0] bg-[#F0FDF4] rounded-md hover:bg-[#DCFCE7]"
                          >
                            <MessageCircle size={13} />
                            <span>WhatsApp</span>
                          </a>
                          <a
                            href={l.paymentUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Open public checkout"
                            className="p-1.5 border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] text-[#334155]"
                          >
                            <ExternalLink size={14} />
                          </a>
                          {l.status === 'ACTIVE' && (
                            <button
                              type="button"
                              disabled={busyKey === `cancel:${l.linkId}`}
                              onClick={() => handleCancelLink(l.linkId)}
                              title="Cancel unpaid link"
                              className="p-1.5 border border-[#FECACA] text-[#B91C1C] rounded-md hover:bg-[#FEF2F2] cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {links.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-[#64748B]">
                        No custom payment links created yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'health' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 space-y-6">
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <ShieldCheck size={18} className="text-[#1D4ED8]" aria-hidden="true" />
                <h2 className="text-[17px] font-bold text-[#0F172A]">Unmatched Bank Credit Alerts</h2>
              </div>
              <p className="text-[13px] text-[#64748B]">
                Incoming bank credit emails/SMS that did not match an active paise-offset order automatically appear here for one-click reconciliation.
              </p>

              <div className="divide-y divide-[#E2E8F0] border-t border-[#E2E8F0]">
                {unmatchedCredits.map(c => (
                  <div key={c.eventId} className="py-4 space-y-3">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="font-mono font-semibold text-[15px] text-[#0F172A]">
                          ₹{c.amount.toFixed(2)}{' '}
                          <span className="text-[12px] font-normal text-[#64748B]">
                            · {c.bankCode.toUpperCase()} ({c.channel})
                          </span>
                        </p>
                        <p className="mt-0.5 text-[12px] font-mono text-[#475569]">
                          UTR: {c.utr || 'missing'} {c.senderVpa ? `· From ${c.senderVpa}` : ''}
                        </p>
                        <p className="mt-1 text-[12px] text-[#64748B]">{c.snippet}</p>
                      </div>
                      <StatusText value={c.status} />
                    </div>
                    {isAdmin && c.status === 'OPEN' && (
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={matchTargets[c.eventId] || openOrders[0]?.orderId || openOrders[0]?.id || ''}
                          onChange={e => setMatchTargets(m => ({ ...m, [c.eventId]: e.target.value }))}
                          className="px-3 py-1.5 text-[12.5px] font-mono border border-[#CBD5E1] rounded-lg bg-white"
                        >
                          {openOrders.length === 0 && <option value="">No pending orders</option>}
                          {openOrders.map(o => (
                            <option key={o.id} value={o.orderId || o.id}>
                              {o.orderId || o.id} · {o.targetName} (₹{o.expectedAmount})
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={busyKey === `match:${c.eventId}` || openOrders.length === 0}
                          onClick={() => handleMatchCredit(c.eventId)}
                          className="px-3 py-1.5 text-[12px] font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-lg cursor-pointer disabled:opacity-50"
                        >
                          Match to Order
                        </button>
                        <button
                          type="button"
                          disabled={busyKey === `dismiss:${c.eventId}`}
                          onClick={() => handleDismissCredit(c.eventId)}
                          className="px-3 py-1.5 text-[12px] font-semibold text-[#475569] border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] cursor-pointer disabled:opacity-50"
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {unmatchedCredits.length === 0 && (
                  <p className="py-8 text-center text-[13px] text-[#64748B]">No unmatched bank credits waiting for review.</p>
                )}
              </div>
            </div>

            {isAdmin && (
              <form onSubmit={handleManualMarkPaid} className="bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4">
                <div>
                  <h2 className="text-[16px] font-bold text-[#0F172A]">Manual UTR Override (System Owner only)</h2>
                  <p className="mt-0.5 text-[12.5px] text-[#64748B]">
                    Verify against your bank statement before marking paid. Protected by the global UTR anti-duplicate lock.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    required
                    value={overrideOrderId}
                    onChange={e => setOverrideOrderId(e.target.value)}
                    placeholder="Order ID (BFS-UPI-...)"
                    className="px-3 py-2 text-[13px] font-mono border border-[#CBD5E1] rounded-lg"
                  />
                  <input
                    required
                    value={overrideUtr}
                    onChange={e => setOverrideUtr(e.target.value)}
                    placeholder="12-digit Bank UTR"
                    className="px-3 py-2 text-[13px] font-mono border border-[#CBD5E1] rounded-lg"
                  />
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    value={overrideAmount}
                    onChange={e => setOverrideAmount(e.target.value)}
                    placeholder="Amount (optional)"
                    className="px-3 py-2 text-[13px] font-mono border border-[#CBD5E1] rounded-lg"
                  />
                </div>
                <button
                  type="submit"
                  disabled={overrideBusy}
                  className="px-4 py-2 text-[13px] font-semibold text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg cursor-pointer disabled:opacity-60"
                >
                  {overrideBusy ? 'Verifying…' : 'Mark Order Paid'}
                </button>
              </form>
            )}
          </div>

          <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4 h-fit">
            <div className="flex items-center gap-2">
              <Server size={18} className="text-[#0F172A]" aria-hidden="true" />
              <h2 className="text-[17px] font-bold text-[#0F172A]">Gateway Service Health</h2>
            </div>
            <div className="divide-y divide-[#E2E8F0] border-t border-b border-[#E2E8F0] text-[13px]">
              {[
                ['Gateway configured', gateway.configured ? 'Yes' : 'Pending VPS keys'],
                ['Live API reachable', gateway.reachable ? 'Healthy' : 'Offline / Preview mode'],
                ['Active mode', gateway.mode === 'live' ? 'LIVE (Production)' : 'TEST (Sandbox)'],
                ['Receiving VPA', gateway.merchantVpa || 'Not set'],
                ['Allowed bank parsers', gateway.bankFilterMode || 'all'],
                ['IMAP email watcher', gateway.imapEnabled ? (gateway.imapConnected ? 'Connected' : 'Standby') : 'Disabled'],
                ['Active order slots', String(gateway.activeOrders)],
                ['Pending webhooks', String(gateway.pendingWebhooks)],
                ['Last IMAP sync', gateway.lastImapSyncAtMs ? formatDateTime(gateway.lastImapSyncAtMs) : '—'],
              ].map(([label, val]) => (
                <div key={label} className="py-2.5 flex items-center justify-between gap-4">
                  <span className="text-[#475569]">{label}</span>
                  <span className="font-mono text-[12px] font-medium text-[#0F172A] text-right">{val}</span>
                </div>
              ))}
            </div>
            <p className="text-[12px] text-[#64748B] leading-relaxed">
              Test with your <strong>FamApp</strong> account first, then swap <span className="font-mono">UPI_MERCHANT_VPA</span> and <span className="font-mono">UPI_BANK_FILTER=pnb</span> when moving to your Punjab National Bank savings account.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
