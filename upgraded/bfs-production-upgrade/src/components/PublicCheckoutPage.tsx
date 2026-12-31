import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Copy,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  XCircle,
} from 'lucide-react';
import { bfsApi } from '../api/client';
import type { PublicCheckoutState } from '../types/bfs';

interface PublicCheckoutPageProps {
  token: string;
}

function formatInrPrecise(amount: number): string {
  const hasPaise = Math.abs(Math.round(amount * 100) % 100) > 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function buildAppUri(baseUri: string, scheme: string): string {
  if (!baseUri.startsWith('upi://pay?')) return baseUri;
  return `${scheme}${baseUri.slice('upi://pay?'.length)}`;
}

export function PublicCheckoutPage({ token }: PublicCheckoutPageProps) {
  const [checkout, setCheckout] = useState<PublicCheckoutState | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());
  const [utrInput, setUtrInput] = useState('');
  const [utrBusy, setUtrBusy] = useState(false);
  const [utrMsg, setUtrMsg] = useState('');
  const [utrError, setUtrError] = useState('');
  const [copiedUri, setCopiedUri] = useState(false);

  const loadCheckout = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      else setChecking(true);
      try {
        const res = await bfsApi.getPublicCheckout(token);
        setCheckout(res.checkout);
        setError('');
        if (res.checkout.status === 'PENDING' && res.checkout.upiUri) {
          const url = await QRCode.toDataURL(res.checkout.upiUri, {
            margin: 2,
            width: 240,
            errorCorrectionLevel: 'M',
            color: { dark: '#0F172A', light: '#FFFFFF' },
          });
          setQrDataUrl(url);
        }
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : 'Payment link could not be loaded.');
          setCheckout(null);
        }
      } finally {
        setLoading(false);
        setChecking(false);
      }
    },
    [token],
  );

  useEffect(() => {
    loadCheckout(false);
  }, [loadCheckout]);

  useEffect(() => {
    if (!checkout || checkout.status !== 'PENDING') return;
    const poll = setInterval(() => loadCheckout(true), 5000);
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [checkout?.status, loadCheckout]);

  async function handleSubmitUtr(e: React.FormEvent) {
    e.preventDefault();
    setUtrError('');
    setUtrMsg('');
    const cleaned = utrInput.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z0-9]{10,22}$/.test(cleaned)) {
      setUtrError('Enter the 12-digit UPI UTR / reference number from your bank app.');
      return;
    }
    setUtrBusy(true);
    try {
      const res = await bfsApi.submitCheckoutUtr(token, cleaned);
      setUtrMsg(`Reference ${res.submittedUtr} received. We are confirming it with the bank.`);
      setUtrInput('');
      setCheckout(prev => (prev ? { ...prev, utrSubmitted: true } : prev));
    } catch (err) {
      setUtrError(err instanceof Error ? err.message : 'Could not submit UTR.');
    } finally {
      setUtrBusy(false);
    }
  }

  function handleCopyUpi() {
    if (!checkout?.upiUri) return;
    navigator.clipboard?.writeText(checkout.upiUri).catch(() => {});
    setCopiedUri(true);
    setTimeout(() => setCopiedUri(false), 2000);
  }

  const remainingMs = checkout?.expiresAtMs ? Math.max(0, checkout.expiresAtMs - nowMs) : 0;
  const expiredLocally = checkout?.status === 'PENDING' && Boolean(checkout.expiresAtMs) && remainingMs === 0;

  return (
    <div className="min-h-screen bg-[#F6F8FA] text-[#0F172A] flex flex-col">
      <header className="bg-white border-b border-[#E2E8F0]">
        <div className="max-w-[480px] mx-auto px-5 h-14 flex items-center justify-between gap-3">
          <span className="text-[15px] font-bold tracking-[-0.02em] text-[#0F172A]">
            Bharat Financial Services
          </span>
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#15803D]">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>Direct Bank UPI</span>
          </span>
        </div>
      </header>

      <main className="flex-1 px-4 py-8 flex items-start justify-center">
        <div className="w-full max-w-[420px] bg-white border border-[#E2E8F0] rounded-2xl overflow-hidden shadow-sm">
          {loading ? (
            <div className="p-10 text-center space-y-3">
              <RefreshCw size={24} className="mx-auto text-[#1D4ED8] animate-spin" aria-hidden="true" />
              <p className="text-[14px] font-medium text-[#475569]">Preparing secure UPI checkout…</p>
            </div>
          ) : error || !checkout ? (
            <div className="p-8 text-center space-y-4">
              <AlertCircle size={32} className="mx-auto text-[#B91C1C]" aria-hidden="true" />
              <div>
                <h1 className="text-[19px] font-bold text-[#0F172A]">Payment link unavailable</h1>
                <p className="mt-1.5 text-[13.5px] text-[#64748B]">
                  {error || 'This payment link is invalid or has been removed.'}
                </p>
              </div>
              <p className="text-[12.5px] text-[#475569]">
                Please contact Bharat Financial Services if you need a new payment link.
              </p>
            </div>
          ) : (
            <>
              <div className="bg-[#0F172A] text-white px-6 py-5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11.5px] font-medium text-slate-300 truncate">{checkout.businessName}</p>
                  <span className="font-mono text-[11px] text-slate-300 bg-white/10 px-2 py-0.5 rounded shrink-0">
                    #{checkout.reference}
                  </span>
                </div>
                <h1 className="mt-1.5 text-[17px] font-semibold leading-snug">{checkout.purpose}</h1>
                {checkout.customerName && (
                  <p className="mt-1 text-[12.5px] text-slate-300">
                    For <span className="font-medium text-white">{checkout.customerName}</span>
                  </p>
                )}
                <div className="mt-4 flex items-baseline justify-between gap-2">
                  <div>
                    <p className="text-[11.5px] text-slate-300">Exact payable amount</p>
                    <p className="font-mono tabular-nums text-[30px] font-bold tracking-tight leading-none mt-1">
                      {formatInrPrecise(checkout.payableAmount)}
                    </p>
                  </div>
                  {checkout.mode === 'test' && (
                    <span className="text-[11px] font-semibold text-[#FDE68A] border border-[#FDE68A]/40 px-2 py-0.5 rounded">
                      TEST MODE
                    </span>
                  )}
                </div>
              </div>

              {checkout.status === 'PAID_VERIFIED' && (
                <div className="p-7 text-center space-y-4">
                  <CheckCircle2 size={44} className="mx-auto text-[#15803D]" aria-hidden="true" />
                  <div>
                    <h2 className="text-[20px] font-bold text-[#0F172A]">Payment verified</h2>
                    <p className="mt-1.5 text-[13.5px] text-[#475569]">
                      We have received and verified{' '}
                      <strong className="font-mono">{formatInrPrecise(checkout.payableAmount)}</strong> directly in our bank account.
                    </p>
                  </div>
                  <div className="border-t border-b border-[#E2E8F0] py-3.5 text-[13px] space-y-1.5">
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Reference</span>
                      <span className="font-mono font-semibold">{checkout.reference}</span>
                    </div>
                    {checkout.utrMasked && (
                      <div className="flex justify-between">
                        <span className="text-[#64748B]">Bank UTR</span>
                        <span className="font-mono font-semibold">{checkout.utrMasked}</span>
                      </div>
                    )}
                    {checkout.customerName && (
                      <div className="flex justify-between">
                        <span className="text-[#64748B]">Customer</span>
                        <span className="font-semibold text-[#0F172A]">{checkout.customerName}</span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="text-[#64748B]">Status</span>
                      <span className="font-semibold text-[#15803D]">Paid & Verified</span>
                    </div>
                  </div>
                  <p className="text-[12.5px] text-[#64748B] leading-relaxed">
                    Payment complete. You may close this page or keep a screenshot for your records.
                  </p>
                </div>
              )}

              {(checkout.status === 'CANCELLED' || checkout.status === 'EXPIRED' || expiredLocally) && (
                <div className="p-7 text-center space-y-4">
                  <XCircle size={40} className="mx-auto text-[#64748B]" aria-hidden="true" />
                  <div>
                    <h2 className="text-[19px] font-bold text-[#0F172A]">
                      {checkout.status === 'CANCELLED' ? 'Payment link cancelled' : 'Payment session expired'}
                    </h2>
                    <p className="mt-1.5 text-[13.5px] text-[#64748B]">
                      {checkout.status === 'CANCELLED'
                        ? 'This link is no longer accepting payments. Contact Bharat Financial Services if you need a new link.'
                        : 'Refresh to start a new 15-minute payment window before transferring funds.'}
                    </p>
                  </div>
                  {checkout.status !== 'CANCELLED' && (
                    <button
                      type="button"
                      onClick={() => loadCheckout(false)}
                      className="w-full py-2.5 text-[13.5px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer"
                    >
                      Start Fresh Payment Session
                    </button>
                  )}
                </div>
              )}

              {checkout.status === 'PENDING' && !expiredLocally && (
                <div className="p-5 sm:p-6 space-y-5">
                  {Number(checkout.paiseOffset || 0) > 0 && (
                    <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-xl px-4 py-3 text-[12.5px] text-[#92400E] leading-relaxed">
                      Please pay the <strong>exact amount {formatInrPrecise(checkout.payableAmount)}</strong> so our bank alert matches your payment automatically within seconds.
                    </div>
                  )}

                  <div className="flex flex-col items-center text-center">
                    {qrDataUrl ? (
                      <img
                        src={qrDataUrl}
                        alt={`UPI QR code for ${formatInrPrecise(checkout.payableAmount)}`}
                        className="w-[216px] h-[216px] p-2.5 border border-[#E2E8F0] rounded-xl bg-white"
                      />
                    ) : (
                      <div className="w-[216px] h-[216px] border border-[#E2E8F0] rounded-xl flex items-center justify-center text-[12px] text-[#64748B]">
                        Generating QR…
                      </div>
                    )}
                    <p className="mt-3 text-[12.5px] text-[#475569]">
                      Scan with GPay, PhonePe, Paytm, BHIM, or any UPI app
                    </p>
                    <div className="mt-2 inline-flex items-center gap-1.5 text-[12px] font-mono font-semibold text-[#B45309]">
                      <Clock size={13} aria-hidden="true" />
                      <span>Expires in {formatCountdown(remainingMs)}</span>
                    </div>
                  </div>

                  {checkout.upiUri && (
                    <div className="space-y-2.5">
                      <a
                        href={checkout.upiUri}
                        className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-[13.5px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg"
                      >
                        <Smartphone size={16} aria-hidden="true" />
                        <span>Pay via UPI App</span>
                      </a>
                      <div className="grid grid-cols-3 gap-2 text-[12px] font-semibold">
                        <a
                          href={buildAppUri(checkout.upiUri, 'tez://upi/pay?')}
                          className="py-2 text-center border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] text-[#0F172A]"
                        >
                          GPay
                        </a>
                        <a
                          href={buildAppUri(checkout.upiUri, 'phonepe://pay?')}
                          className="py-2 text-center border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] text-[#0F172A]"
                        >
                          PhonePe
                        </a>
                        <a
                          href={buildAppUri(checkout.upiUri, 'paytmmp://pay?')}
                          className="py-2 text-center border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] text-[#0F172A]"
                        >
                          Paytm
                        </a>
                      </div>
                      <button
                        type="button"
                        onClick={handleCopyUpi}
                        className="w-full inline-flex items-center justify-center gap-1.5 py-2 text-[12px] font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer"
                      >
                        <Copy size={13} aria-hidden="true" />
                        <span>{copiedUri ? 'UPI link copied' : 'Copy UPI payment link'}</span>
                      </button>
                    </div>
                  )}

                  <div className="pt-4 border-t border-[#E2E8F0] space-y-3">
                    <button
                      type="button"
                      disabled={checking}
                      onClick={() => loadCheckout(true)}
                      className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-[13px] font-semibold text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] hover:bg-[#F1F5F9] rounded-lg cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw size={14} className={checking ? 'animate-spin' : ''} aria-hidden="true" />
                      <span>{checking ? 'Checking bank confirmation…' : 'I have paid — check status'}</span>
                    </button>

                    <form onSubmit={handleSubmitUtr} className="space-y-2">
                      <label htmlFor="checkout-utr" className="block text-[12px] font-medium text-[#475569]">
                        Already paid? Share 12-digit UTR for faster manual check (optional)
                      </label>
                      <div className="flex gap-2">
                        <input
                          id="checkout-utr"
                          value={utrInput}
                          onChange={e => setUtrInput(e.target.value)}
                          placeholder="e.g. 636011442299"
                          className="flex-1 min-w-0 px-3 py-2 text-[13px] font-mono border border-[#CBD5E1] rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        />
                        <button
                          type="submit"
                          disabled={utrBusy}
                          className="px-3.5 py-2 text-[12.5px] font-semibold text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg cursor-pointer disabled:opacity-60 shrink-0"
                        >
                          {utrBusy ? 'Sending…' : 'Submit'}
                        </button>
                      </div>
                      {utrError && <p className="text-[12px] text-[#B91C1C]">{utrError}</p>}
                      {(utrMsg || (checkout.utrSubmitted && !utrError)) && (
                        <p className="text-[12px] text-[#15803D]">
                          {utrMsg || 'Your UTR has been logged for verification.'}
                        </p>
                      )}
                    </form>
                  </div>

                  <p className="text-[11.5px] text-center text-[#64748B] leading-relaxed">
                    <ShieldCheck size={12} className="inline-block mr-1 -mt-0.5 text-[#15803D]" aria-hidden="true" />
                    Money settles directly to Bharat Financial Services’ bank account.
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
