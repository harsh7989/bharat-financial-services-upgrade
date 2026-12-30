import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ArrowLeft, CheckCircle2, FileText, RefreshCw, Smartphone } from 'lucide-react';
import { bfsApi } from '../api/client';
import { formatINR } from '../utils/format';
import type { AgentApplication } from '../types/bfs';

interface PartnerApplicationPageProps {
  defaultType: 'csc' | 'sales';
  fees: { cscFee: number; salesFee: number };
  onBack: () => void;
  onOpenLogin: () => void;
}

export function PartnerApplicationPage({ defaultType, fees, onBack, onOpenLogin }: PartnerApplicationPageProps) {
  const [agentType, setAgentType] = useState<'csc' | 'sales'>(defaultType);
  const [form, setForm] = useState({
    fullName: '',
    fatherName: '',
    email: '',
    mobile: '',
    city: '',
    district: '',
    state: 'Uttar Pradesh',
    pinCode: '',
    shopName: '',
    cscId: '',
    bankName: '',
    preferredTerritory: '',
    salesExperience: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<AgentApplication | null>(null);
  const [payOrder, setPayOrder] = useState<{
    orderId: string;
    payableAmount: number;
    upiUri: string;
    qrDataUrl: string;
    status: 'PENDING' | 'PAID_VERIFIED';
    utrMasked?: string;
    mode: 'test' | 'live';
  } | null>(null);
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState('');

  const fee = agentType === 'sales' ? fees.salesFee : fees.cscFee;

  useEffect(() => {
    if (!created || !payOrder || payOrder.status !== 'PENDING') return;
    const poll = setInterval(async () => {
      try {
        const res = await bfsApi.getPublicApplicationPaymentStatus(created.applicationId);
        if (res.status === 'PAID_VERIFIED') {
          setPayOrder(prev => (prev ? { ...prev, status: 'PAID_VERIFIED', utrMasked: res.utrMasked } : prev));
        }
      } catch {
        // ignore transient poll failures
      }
    }, 5000);
    return () => clearInterval(poll);
  }, [created, payOrder?.status]);

  async function handleStartUpiPayment() {
    if (!created) return;
    setPayBusy(true);
    setPayError('');
    try {
      const res = await bfsApi.createPublicApplicationPayment(created.applicationId);
      const qrDataUrl = await QRCode.toDataURL(res.order.upiUri, {
        margin: 2,
        width: 200,
        color: { dark: '#0F172A', light: '#FFFFFF' },
      });
      setPayOrder({
        orderId: res.order.orderId,
        payableAmount: res.order.payableAmount,
        upiUri: res.order.upiUri,
        qrDataUrl,
        status: 'PENDING',
        mode: res.order.mode,
      });
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'Could not generate UPI payment QR.');
    } finally {
      setPayBusy(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await bfsApi.submitApplication({ ...form, agentType });
      setCreated(res.application);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F6F8FA] text-[#0F172A]">
      <header className="bg-white border-b border-[#E2E8F0]">
        <div className="max-w-[920px] mx-auto px-6 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-2 text-[14px] font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            <span>Back to Home</span>
          </button>
          <span className="text-[15px] font-bold tracking-tight">Partner Onboarding</span>
        </div>
      </header>

      <main className="max-w-[920px] mx-auto px-6 py-10">
        {created ? (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-8 max-w-xl mx-auto">
            <CheckCircle2 size={32} className="text-[#15803D]" aria-hidden="true" />
            <h1 className="mt-4 text-[24px] font-bold text-[#0F172A]">Application received</h1>
            <p className="mt-2 text-[14px] text-[#475569] leading-relaxed">
              Your {created.agentType === 'csc' ? 'Digital Seva Partner (CSC VLE)' : 'Banking Sales Representative'} application has been queued for review.
            </p>
            <div className="mt-6 border-t border-b border-[#E2E8F0] py-4 space-y-2 text-[14px]">
              <div className="flex justify-between">
                <span className="text-[#64748B]">Application ID</span>
                <span className="font-mono font-semibold text-[#0F172A]">{created.applicationId}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Registration fee</span>
                <span className="font-mono tabular-nums font-semibold">{formatINR(created.registrationFee)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#64748B]">Next status</span>
                <span className="font-medium text-[#1D4ED8]">
                  {payOrder?.status === 'PAID_VERIFIED'
                    ? 'Payment verified · documents pending'
                    : created.paymentRequired
                      ? 'Payment & documents pending'
                      : 'Documents pending'}
                </span>
              </div>
            </div>

            {created.paymentRequired && created.registrationFee > 0 && (
              <div className="mt-5 border border-[#E2E8F0] rounded-xl p-5 space-y-4 bg-white">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[15px] font-bold text-[#0F172A]">Pay Registration Fee via Direct UPI</h2>
                    <p className="text-[12px] text-[#64748B]">Direct to bank · Instant verification once bank alert arrives</p>
                  </div>
                  {payOrder?.mode === 'test' && (
                    <span className="text-[10.5px] font-semibold text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] px-2 py-0.5 rounded">
                      TEST
                    </span>
                  )}
                </div>

                {payOrder?.status === 'PAID_VERIFIED' ? (
                  <div className="flex items-center gap-3 p-3.5 bg-[#F0FDF4] border border-[#BBF7D0] rounded-lg text-[13px] text-[#166534]">
                    <CheckCircle2 size={18} className="shrink-0" aria-hidden="true" />
                    <div>
                      <p className="font-semibold">Registration fee verified!</p>
                      <p className="text-[12px] font-mono">
                        Order {payOrder.orderId}{payOrder.utrMasked ? ` · UTR ${payOrder.utrMasked}` : ''}
                      </p>
                    </div>
                  </div>
                ) : payOrder ? (
                  <div className="flex flex-col items-center text-center gap-3">
                    <img
                      src={payOrder.qrDataUrl}
                      alt={`UPI QR for ${formatINR(payOrder.payableAmount)}`}
                      className="w-[184px] h-[184px] p-2 border border-[#E2E8F0] rounded-xl bg-white"
                    />
                    <div>
                      <p className="text-[12px] text-[#64748B]">Pay exact amount</p>
                      <p className="font-mono font-bold text-[20px] text-[#0F172A]">
                        ₹{payOrder.payableAmount.toFixed(payOrder.payableAmount % 1 === 0 ? 0 : 2)}
                      </p>
                      <p className="font-mono text-[11px] text-[#64748B] mt-0.5">{payOrder.orderId}</p>
                    </div>
                    <div className="flex flex-wrap justify-center gap-2 w-full">
                      <a
                        href={payOrder.upiUri}
                        className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                      >
                        <Smartphone size={15} aria-hidden="true" />
                        <span>Open UPI App</span>
                      </a>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const res = await bfsApi.getPublicApplicationPaymentStatus(created.applicationId);
                            if (res.status === 'PAID_VERIFIED') {
                              setPayOrder(prev => (prev ? { ...prev, status: 'PAID_VERIFIED', utrMasked: res.utrMasked } : prev));
                            }
                          } catch {
                            // keep pending
                          }
                        }}
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-[12.5px] font-semibold text-[#0F172A] border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] cursor-pointer"
                      >
                        <RefreshCw size={13} aria-hidden="true" />
                        <span>Check status</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={payBusy}
                    onClick={handleStartUpiPayment}
                    className="w-full py-2.5 text-[13.5px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {payBusy ? 'Generating UPI QR…' : `Generate UPI QR (${formatINR(created.registrationFee)})`}
                  </button>
                )}
                {payError && <p className="text-[12.5px] text-[#B91C1C]">{payError}</p>}
              </div>
            )}

            <div className="mt-5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-4 space-y-2">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#0F172A]">
                <FileText size={16} className="text-[#1D4ED8] shrink-0" aria-hidden="true" />
                <span>Next step: Upload your supporting documents</span>
              </div>
              <p className="text-[12.5px] text-[#475569] leading-relaxed">
                Please upload clear PDF or photo copies of your <strong>PAN Card</strong>, <strong>Aadhaar Card</strong>, <strong>Passport Photograph</strong>, <strong>Address Proof</strong>, and {created.agentType === 'csc' ? 'Kendra / Business Proof' : 'Experience / Bank Proof'} (up to 15 MB each).
              </p>
              <p className="text-[12px] text-[#64748B] leading-relaxed">
                Your application stays prompted for documents until you upload them — unless approved manually by a Bharat Financial Services administrator. You may also share copies via WhatsApp for the BFS team to attach.
              </p>
            </div>
            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={onOpenLogin}
                className="px-4 py-2.5 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer"
              >
                Review in Admin Portal
              </button>
              <button
                type="button"
                onClick={onBack}
                className="px-4 py-2.5 text-[13px] font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] rounded-lg cursor-pointer"
              >
                Return Home
              </button>
            </div>
          </div>
        ) : (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-[#E2E8F0]">
              <div>
                <h1 className="text-[24px] font-bold tracking-[-0.02em] text-[#0F172A]">Apply for Partner Access</h1>
                <p className="mt-1 text-[14px] text-[#475569]">Complete your profile to receive a verified Bharat Financial Services Agent ID.</p>
              </div>
              <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-lg shrink-0">
                <button
                  type="button"
                  onClick={() => setAgentType('csc')}
                  className={`px-3 py-1.5 text-[13px] font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    agentType === 'csc' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  CSC VLE ({formatINR(fees.cscFee)})
                </button>
                <button
                  type="button"
                  onClick={() => setAgentType('sales')}
                  className={`px-3 py-1.5 text-[13px] font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    agentType === 'sales' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Sales Rep ({formatINR(fees.salesFee)})
                </button>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="mt-6 space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block">
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">Full name *</span>
                  <input
                    required
                    value={form.fullName}
                    onChange={e => setForm(f => ({ ...f, fullName: e.target.value }))}
                    placeholder="e.g. Amit Kumar Singh"
                    className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
                <label className="block">
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">Father's name</span>
                  <input
                    value={form.fatherName}
                    onChange={e => setForm(f => ({ ...f, fatherName: e.target.value }))}
                    className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
                <label className="block">
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">Mobile number *</span>
                  <input
                    required
                    inputMode="numeric"
                    pattern="[6-9][0-9]{9}"
                    value={form.mobile}
                    onChange={e => setForm(f => ({ ...f, mobile: e.target.value.replace(/\D/g, '').slice(0, 10) }))}
                    placeholder="10-digit Indian mobile"
                    className="w-full px-3 py-2 text-[14px] font-mono border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
                <label className="block">
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">Email address *</span>
                  <input
                    required
                    type="email"
                    value={form.email}
                    onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                    className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
                <label className="block">
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">City *</span>
                  <input
                    required
                    value={form.city}
                    onChange={e => setForm(f => ({ ...f, city: e.target.value }))}
                    className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
                <label className="block">
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">PIN code</span>
                  <input
                    inputMode="numeric"
                    value={form.pinCode}
                    onChange={e => setForm(f => ({ ...f, pinCode: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                    className="w-full px-3 py-2 text-[14px] font-mono border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
              </div>

              {agentType === 'csc' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[#E2E8F0]">
                  <label className="block">
                    <span className="block text-[13px] font-medium text-[#334155] mb-1">Kendra / Shop name</span>
                    <input
                      value={form.shopName}
                      onChange={e => setForm(f => ({ ...f, shopName: e.target.value }))}
                      placeholder="e.g. Tiwari Digital Seva Kendra"
                      className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[13px] font-medium text-[#334155] mb-1">CSC ID (12 digits)</span>
                    <input
                      value={form.cscId}
                      onChange={e => setForm(f => ({ ...f, cscId: e.target.value.replace(/\D/g, '').slice(0, 12) }))}
                      className="w-full px-3 py-2 text-[14px] font-mono border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                    />
                  </label>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-[#E2E8F0]">
                  <label className="block">
                    <span className="block text-[13px] font-medium text-[#334155] mb-1">Previous bank / DSA</span>
                    <input
                      value={form.bankName}
                      onChange={e => setForm(f => ({ ...f, bankName: e.target.value }))}
                      className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[13px] font-medium text-[#334155] mb-1">Preferred territory</span>
                    <input
                      value={form.preferredTerritory}
                      onChange={e => setForm(f => ({ ...f, preferredTerritory: e.target.value }))}
                      className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[13px] font-medium text-[#334155] mb-1">Experience</span>
                    <input
                      value={form.salesExperience}
                      onChange={e => setForm(f => ({ ...f, salesExperience: e.target.value }))}
                      placeholder="e.g. 3 years retail loans"
                      className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                    />
                  </label>
                </div>
              )}

              <p className="text-[12.5px] text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3.5 py-2.5">
                After submitting, you will be asked to upload your KYC documents (PAN, Aadhaar, photograph, and address/business proof). Documents remain requested until uploaded or manually waived by an administrator.
              </p>

              {error && <p className="text-[13px] font-medium text-[#B91C1C]">{error}</p>}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-4 border-t border-[#E2E8F0]">
                <p className="text-[13px] text-[#64748B]">
                  Applicable onboarding fee: <strong className="font-mono tabular-nums text-[#0F172A]">{formatINR(fee)}</strong>
                </p>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={onBack}
                    className="px-4 py-2 text-[13px] font-semibold text-[#475569] border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-5 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg disabled:opacity-60 cursor-pointer"
                  >
                    {submitting ? 'Submitting...' : 'Submit Application'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}
