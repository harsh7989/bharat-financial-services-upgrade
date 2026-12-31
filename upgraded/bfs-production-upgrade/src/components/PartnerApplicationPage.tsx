import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ArrowLeft, CheckCircle2, FileText, Lock, Mail, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import { bfsApi, setAuthToken, type AuthConfigResponse } from '../api/client';
import {
  friendlyFirebaseError,
  getCurrentFirebaseUser,
  refreshCurrentUserIdToken,
  sendCurrentUserVerificationEmail,
  signInWithFirebaseEmail,
  signOutFirebase,
  signUpWithFirebaseEmail,
} from '../lib/firebaseAuth';
import { formatINR } from '../utils/format';
import type { AgentApplication } from '../types/bfs';

interface PartnerApplicationPageProps {
  defaultType: 'csc' | 'sales';
  fees: { cscFee: number; salesFee: number };
  authConfig?: AuthConfigResponse | null;
  authMode?: 'live' | 'preview' | 'unconfigured';
  onBack: () => void;
  onOpenLogin: () => void;
}

export function PartnerApplicationPage({
  defaultType,
  fees,
  authConfig,
  authMode = 'preview',
  onBack,
  onOpenLogin,
}: PartnerApplicationPageProps) {
  const isLiveAuth = authMode === 'live' || authConfig?.mode === 'live';
  const [agentType, setAgentType] = useState<'csc' | 'sales'>(defaultType);
  const [form, setForm] = useState({
    fullName: '',
    fatherName: '',
    email: '',
    mobile: '',
    address: '',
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

  // Applicant account verification state (required in live Firebase mode)
  const [authStepMode, setAuthStepMode] = useState<'signup' | 'signin'>('signup');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authInfo, setAuthInfo] = useState('');
  const [verifiedEmail, setVerifiedEmail] = useState('');
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState('');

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
    if (!isLiveAuth) return;
    const fbUser = getCurrentFirebaseUser(authConfig?.firebaseConfig || null);
    if (!fbUser || !fbUser.email) return;
    if (fbUser.emailVerified) {
      setVerifiedEmail(fbUser.email);
      setForm(f => ({ ...f, email: fbUser.email || f.email }));
      fbUser
        .getIdToken()
        .then(token => setAuthToken(token))
        .catch(() => {});
    } else {
      setPendingVerifyEmail(fbUser.email);
    }
  }, [isLiveAuth, authConfig?.firebaseConfig]);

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
    }, 2500);
    return () => clearInterval(poll);
  }, [created, payOrder?.status]);

  async function handleApplicantAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    setAuthInfo('');
    if (!authEmail.trim() || authPassword.length < 6) {
      setAuthError('Enter a valid email and a password of at least 6 characters.');
      return;
    }
    setAuthBusy(true);
    try {
      const fbCfg = authConfig?.firebaseConfig || null;
      const result =
        authStepMode === 'signup'
          ? await signUpWithFirebaseEmail(fbCfg, authEmail, authPassword)
          : await signInWithFirebaseEmail(fbCfg, authEmail, authPassword);

      setAuthToken(result.idToken);
      const userEmail = result.user.email || authEmail.trim();
      if (result.user.emailVerified) {
        setPendingVerifyEmail('');
        setVerifiedEmail(userEmail);
        setForm(f => ({ ...f, email: userEmail }));
        setAuthPassword('');
      } else {
        setPendingVerifyEmail(userEmail);
        setAuthInfo(
          authStepMode === 'signup'
            ? `Verification link sent to ${userEmail}. Open it in your inbox (check spam too), then tap "I've verified — Continue".`
            : `Please verify ${userEmail} before submitting your application.`,
        );
      }
    } catch (err) {
      setAuthError(friendlyFirebaseError(err));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleResendVerification() {
    setAuthError('');
    setAuthInfo('');
    setAuthBusy(true);
    try {
      await sendCurrentUserVerificationEmail();
      setAuthInfo(`Verification email resent to ${pendingVerifyEmail}. Check your inbox and spam folder.`);
    } catch (err) {
      setAuthError(friendlyFirebaseError(err));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleCheckVerification() {
    setAuthError('');
    setAuthInfo('');
    setAuthBusy(true);
    try {
      const freshToken = await refreshCurrentUserIdToken();
      const fbUser = getCurrentFirebaseUser(authConfig?.firebaseConfig || null);
      if (!freshToken || !fbUser) {
        setAuthError('Session expired. Please sign in again.');
        setPendingVerifyEmail('');
        return;
      }
      setAuthToken(freshToken);
      if (fbUser.emailVerified && fbUser.email) {
        setPendingVerifyEmail('');
        setVerifiedEmail(fbUser.email);
        setForm(f => ({ ...f, email: fbUser.email || f.email }));
        setAuthPassword('');
      } else {
        setAuthError('Email is not verified yet. Open the link from your inbox and try again.');
      }
    } catch (err) {
      setAuthError(friendlyFirebaseError(err));
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSwitchApplicantAccount() {
    await signOutFirebase().catch(() => {});
    setAuthToken(null);
    setVerifiedEmail('');
    setPendingVerifyEmail('');
    setAuthPassword('');
    setAuthError('');
    setAuthInfo('');
  }

  async function handleStartUpiPayment() {
    if (!created) return;
    setPayBusy(true);
    setPayError('');
    try {
      if (isLiveAuth) {
        const freshToken = await refreshCurrentUserIdToken().catch(() => null);
        if (freshToken) setAuthToken(freshToken);
      }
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
    if (isLiveAuth && !verifiedEmail) {
      setError('Verify your email account first before submitting your application.');
      return;
    }
    if (!/^\d{6}$/.test(form.pinCode.trim())) {
      setError('Enter a valid 6-digit PIN code.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await bfsApi.submitApplication({
        ...form,
        email: isLiveAuth ? verifiedEmail : form.email,
        agentType,
      });
      if (isLiveAuth) {
        const freshToken = await refreshCurrentUserIdToken().catch(() => null);
        if (freshToken) setAuthToken(freshToken);
      }
      setCreated(res.application);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  }

  const needsAccountGate = isLiveAuth && !verifiedEmail && !created;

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
              Your {created.agentType === 'csc' ? 'Freelance Agent' : 'Freelance Sales Representative'} application has been queued for review.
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
                <span>Next step: Share your supporting documents</span>
              </div>
              <p className="text-[12.5px] text-[#475569] leading-relaxed">
                Keep clear PDF or photo copies of your <strong>PAN Card</strong>, <strong>Aadhaar Card</strong>, <strong>Passport Photograph</strong>, <strong>Address Proof</strong>, and {created.agentType === 'csc' ? 'Kendra / Business Proof' : 'Experience / Bank Proof'} ready (up to 4 MB each). You may share copies via WhatsApp for the BFS team to attach.
              </p>
              <p className="text-[12px] text-[#64748B] leading-relaxed">
                Once approved by Bharat Financial Services, sign in with <strong>{verifiedEmail || created.email}</strong> to access your Agent Workspace.
              </p>
            </div>
            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={onBack}
                className="px-4 py-2.5 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer"
              >
                Return Home
              </button>
              <button
                type="button"
                onClick={onOpenLogin}
                className="px-4 py-2.5 text-[13px] font-semibold text-[#0F172A] bg-white border border-[#CBD5E1] rounded-lg cursor-pointer"
              >
                Portal Sign In
              </button>
            </div>
          </div>
        ) : needsAccountGate ? (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8 max-w-lg mx-auto space-y-5">
            <div>
              <p className="text-[12px] font-semibold text-[#1D4ED8] uppercase tracking-wide">Step 1 of 2</p>
              <h1 className="mt-1 text-[23px] font-bold tracking-[-0.02em] text-[#0F172A]">
                Verify your email account
              </h1>
              <p className="mt-1.5 text-[13.5px] text-[#475569] leading-relaxed">
                Create a partner applicant account (or sign in) first so your application, registration fee payment, and approved Agent ID stay securely linked to your email.
              </p>
            </div>

            {pendingVerifyEmail ? (
              <div className="space-y-4">
                <div className="p-4 bg-[#EFF6FF] border border-[#BFDBFE] rounded-lg text-[13px] text-[#1E3A8A] leading-relaxed">
                  We sent a verification link to <strong>{pendingVerifyEmail}</strong>. Open the email (also check your spam folder), click the verification link, and then tap continue below.
                </div>
                {authError && <p className="text-[13px] font-medium text-[#B91C1C]">{authError}</p>}
                {authInfo && <p className="text-[13px] font-medium text-[#15803D]">{authInfo}</p>}
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={handleCheckVerification}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-4 text-[13.5px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg disabled:opacity-60 cursor-pointer"
                  >
                    <RefreshCw size={15} className={authBusy ? 'animate-spin' : ''} aria-hidden="true" />
                    <span>I've verified — Continue</span>
                  </button>
                  <button
                    type="button"
                    disabled={authBusy}
                    onClick={handleResendVerification}
                    className="py-2.5 px-4 text-[13px] font-semibold text-[#0F172A] border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] disabled:opacity-60 cursor-pointer"
                  >
                    Resend email
                  </button>
                </div>
                <button
                  type="button"
                  onClick={handleSwitchApplicantAccount}
                  className="text-[12.5px] font-medium text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                >
                  Use a different email address
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthStepMode('signup');
                      setAuthError('');
                      setAuthInfo('');
                    }}
                    className={`flex-1 py-2 text-[13px] font-semibold rounded-md cursor-pointer ${
                      authStepMode === 'signup' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#475569]'
                    }`}
                  >
                    Create Account
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthStepMode('signin');
                      setAuthError('');
                      setAuthInfo('');
                    }}
                    className={`flex-1 py-2 text-[13px] font-semibold rounded-md cursor-pointer ${
                      authStepMode === 'signin' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#475569]'
                    }`}
                  >
                    Already have an account?
                  </button>
                </div>

                <form onSubmit={handleApplicantAuth} className="space-y-4">
                  <label className="block">
                    <span className="block text-[12.5px] font-medium text-[#334155] mb-1">Email address *</span>
                    <div className="relative">
                      <Mail size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" aria-hidden="true" />
                      <input
                        required
                        type="email"
                        value={authEmail}
                        onChange={e => setAuthEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="w-full pl-9 pr-3 py-2.5 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                  </label>
                  <label className="block">
                    <span className="block text-[12.5px] font-medium text-[#334155] mb-1">
                      {authStepMode === 'signup' ? 'Create password (min 6 characters) *' : 'Password *'}
                    </span>
                    <div className="relative">
                      <Lock size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" aria-hidden="true" />
                      <input
                        required
                        type="password"
                        minLength={6}
                        value={authPassword}
                        onChange={e => setAuthPassword(e.target.value)}
                        placeholder="Enter password"
                        className="w-full pl-9 pr-3 py-2.5 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                  </label>

                  {authError && <p className="text-[13px] font-medium text-[#B91C1C]">{authError}</p>}
                  {authInfo && <p className="text-[13px] font-medium text-[#15803D]">{authInfo}</p>}

                  <button
                    type="submit"
                    disabled={authBusy}
                    className="w-full py-2.5 text-[14px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg disabled:opacity-60 cursor-pointer"
                  >
                    {authBusy
                      ? 'Please wait…'
                      : authStepMode === 'signup'
                        ? 'Create Account & Send Verification'
                        : 'Sign In & Continue'}
                  </button>
                </form>

                <p className="flex items-center gap-2 text-[12px] text-[#64748B]">
                  <ShieldCheck size={14} className="text-[#15803D] shrink-0" aria-hidden="true" />
                  <span>Already an approved staff member or agent? Use Portal Sign In on the home page.</span>
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-[#E2E8F0]">
              <div>
                {isLiveAuth && (
                  <p className="text-[12px] font-semibold text-[#15803D] mb-1">
                    Verified email: {verifiedEmail}{' '}
                    <button
                      type="button"
                      onClick={handleSwitchApplicantAccount}
                      className="ml-2 underline text-[#475569] hover:text-[#0F172A] font-normal cursor-pointer"
                    >
                      Change
                    </button>
                  </p>
                )}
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
                  Freelance Agent ({formatINR(fees.cscFee)})
                </button>
                <button
                  type="button"
                  onClick={() => setAgentType('sales')}
                  className={`px-3 py-1.5 text-[13px] font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    agentType === 'sales' ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Freelance Sales Rep ({formatINR(fees.salesFee)})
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
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">
                    Father's name{agentType === 'csc' ? ' *' : ''}
                  </span>
                  <input
                    required={agentType === 'csc'}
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
                    readOnly={isLiveAuth && Boolean(verifiedEmail)}
                    value={isLiveAuth && verifiedEmail ? verifiedEmail : form.email}
                    onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                    className={`w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8] ${
                      isLiveAuth && verifiedEmail ? 'bg-[#F1F5F9] text-[#475569]' : ''
                    }`}
                  />
                </label>
                <label className="block sm:col-span-2">
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">Full address *</span>
                  <input
                    required
                    value={form.address}
                    onChange={e => setForm(f => ({ ...f, address: e.target.value }))}
                    placeholder="House / Shop no., street, locality"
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
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">District *</span>
                  <input
                    required
                    value={form.district}
                    onChange={e => setForm(f => ({ ...f, district: e.target.value }))}
                    className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
                <label className="block">
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">State *</span>
                  <input
                    required
                    value={form.state}
                    onChange={e => setForm(f => ({ ...f, state: e.target.value }))}
                    className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
                <label className="block">
                  <span className="block text-[13px] font-medium text-[#334155] mb-1">PIN code *</span>
                  <input
                    required
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    value={form.pinCode}
                    onChange={e => setForm(f => ({ ...f, pinCode: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                    placeholder="6-digit PIN"
                    className="w-full px-3 py-2 text-[14px] font-mono border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                  />
                </label>
              </div>

              {agentType === 'csc' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[#E2E8F0]">
                  <label className="block">
                    <span className="block text-[13px] font-medium text-[#334155] mb-1">Office / Business name</span>
                    <input
                      value={form.shopName}
                      onChange={e => setForm(f => ({ ...f, shopName: e.target.value }))}
                      placeholder="e.g. Sharma Financial Services"
                      className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/30 focus:border-[#1D4ED8]"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[13px] font-medium text-[#334155] mb-1">Reference ID (12 digits, optional)</span>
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
                After submitting, you will be asked to pay any applicable registration fee and share KYC documents (PAN, Aadhaar, photograph, and address/business proof). Documents remain requested until uploaded or manually waived by an administrator.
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
