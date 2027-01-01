import { useState } from 'react';
import { X } from 'lucide-react';
import { bfsApi } from '../api/client';
import type { Lead, LoanType, SessionUser } from '../types/bfs';

interface NewLeadModalProps {
  user: SessionUser;
  onClose: () => void;
  onCreated: (lead: Lead) => void;
}

const LOAN_TYPES: LoanType[] = [
  'Home Loan',
  'Personal Loan',
  'Loan Against Property',
  'New Car Loan',
  'Used Car Loan',
  'Business Loan',
];

export function NewLeadModal({ user, onClose, onCreated }: NewLeadModalProps) {
  const [form, setForm] = useState({
    name: '',
    mobile: '',
    alt: '',
    city: '',
    state: 'Uttar Pradesh',
    loan: 'Home Loan' as LoanType,
    amount: '',
    employment: 'Salaried' as 'Salaried' | 'Self-employed' | 'Business',
    income: '',
    remarks: '',
    agentType: (user.agentType || 'csc') as 'csc' | 'sales',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const res = await bfsApi.createLead({
        ...form,
        amount: Number(form.amount),
        income: Number(form.income || 0),
      });
      onCreated(res.lead);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create lead.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-[#0F172A]/45 flex items-center justify-center p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-lead-title"
        className="w-full max-w-2xl bg-white border border-[#E2E8F0] rounded-xl shadow-2xl max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <div>
            <h2 id="new-lead-title" className="text-[19px] font-bold text-[#0F172A]">Submit customer lead</h2>
            <p className="text-[12px] text-[#64748B]">
              Attributed to {user.displayName}{user.agentId ? ` (${user.agentId})` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close new lead modal"
            className="p-2 text-[#64748B] hover:text-[#0F172A] rounded-lg cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block">
              <span className="block text-[12px] font-medium text-[#334155] mb-1">Customer full name *</span>
              <input
                required
                value={form.name}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                placeholder="e.g. Ankit Sharma"
                className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg"
              />
            </label>
            <label className="block">
              <span className="block text-[12px] font-medium text-[#334155] mb-1">Mobile number *</span>
              <input
                required
                inputMode="numeric"
                pattern="[6-9][0-9]{9}"
                value={form.mobile}
                onChange={e => setForm(f => ({ ...f, mobile: e.target.value.replace(/\D/g, '').slice(0, 10) }))}
                placeholder="10-digit Indian mobile"
                className="w-full px-3 py-2 text-[14px] font-mono border border-[#CBD5E1] rounded-lg"
              />
            </label>
            <label className="block">
              <span className="block text-[12px] font-medium text-[#334155] mb-1">City *</span>
              <input
                required
                value={form.city}
                onChange={e => setForm(f => ({ ...f, city: e.target.value }))}
                className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg"
              />
            </label>
            <label className="block">
              <span className="block text-[12px] font-medium text-[#334155] mb-1">State *</span>
              <input
                required
                value={form.state}
                onChange={e => setForm(f => ({ ...f, state: e.target.value }))}
                className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg"
              />
            </label>
            <label className="block">
              <span className="block text-[12px] font-medium text-[#334155] mb-1">Loan type *</span>
              <select
                value={form.loan}
                onChange={e => setForm(f => ({ ...f, loan: e.target.value as LoanType }))}
                className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg bg-white"
              >
                {LOAN_TYPES.map(l => (
                  <option key={l} value={l}>{l}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="block text-[12px] font-medium text-[#334155] mb-1">Required loan amount (₹) *</span>
              <input
                required
                type="number"
                min={10000}
                value={form.amount}
                onChange={e => setForm(f => ({ ...f, amount: e.target.value }))}
                placeholder="e.g. 500000"
                className="w-full px-3 py-2 text-[14px] font-mono border border-[#CBD5E1] rounded-lg"
              />
            </label>
            <label className="block">
              <span className="block text-[12px] font-medium text-[#334155] mb-1">Employment type</span>
              <select
                value={form.employment}
                onChange={e => setForm(f => ({ ...f, employment: e.target.value as typeof form.employment }))}
                className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg bg-white"
              >
                <option value="Salaried">Salaried</option>
                <option value="Self-employed">Self-employed</option>
                <option value="Business">Business</option>
              </select>
            </label>
            <label className="block">
              <span className="block text-[12px] font-medium text-[#334155] mb-1">Monthly income (₹)</span>
              <input
                type="number"
                min={0}
                value={form.income}
                onChange={e => setForm(f => ({ ...f, income: e.target.value }))}
                placeholder="Optional"
                className="w-full px-3 py-2 text-[14px] font-mono border border-[#CBD5E1] rounded-lg"
              />
            </label>
          </div>

          <label className="block">
            <span className="block text-[12px] font-medium text-[#334155] mb-1">Customer remarks</span>
            <textarea
              rows={2}
              value={form.remarks}
              onChange={e => setForm(f => ({ ...f, remarks: e.target.value }))}
              placeholder="Preferred call time, property details, or notes..."
              className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg"
            />
          </label>

          {error && <p className="text-[13px] font-medium text-[#B91C1C]">{error}</p>}

          <div className="flex justify-end gap-3 pt-3 border-t border-[#E2E8F0]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-[13px] font-semibold text-[#475569] border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg disabled:opacity-60 cursor-pointer"
            >
              {saving ? 'Submitting...' : 'Submit Lead'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
