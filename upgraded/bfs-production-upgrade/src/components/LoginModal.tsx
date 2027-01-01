import { useEffect, useState } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, Mail, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { bfsApi, setAuthToken, type AuthConfigResponse } from '../api/client';
import {
  friendlyFirebaseError,
  refreshCurrentUserIdToken,
  sendCurrentUserVerificationEmail,
  sendFirebasePasswordReset,
  signInWithFirebaseEmail,
  signOutFirebase,
} from '../lib/firebaseAuth';
import type { SessionUser } from '../types/bfs';

interface LoginModalProps {
  authConfig?: AuthConfigResponse | null;
  onClose: () => void;
  onAuthenticated: (token: string, user: SessionUser, mode: 'live' | 'preview') => void;
}

export function LoginModal({ authConfig: initialConfig, onClose, onAuthenticated }: LoginModalProps) {
  const [config, setConfig] = useState<AuthConfigResponse | null>(initialConfig || null);
  const [accounts, setAccounts] = useState<Array<SessionUser & { label: string; description: string }>>([]);
  const [loading, setLoading] = useState(!initialConfig);
  const [signingInUid, setSigningInUid] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  // Live Firebase Email/Password form state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [bootstrapPrompt, setBootstrapPrompt] = useState<{
    message: string;
    canBootstrap: boolean;
    needsVerification: boolean;
    token: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function init() {
      try {
        const cfg = initialConfig || (await bfsApi.getAuthConfig());
        if (cancelled) return;
        setConfig(cfg);
        if (cfg.mode === 'preview') {
          const demoRes = await bfsApi.getDemoAccounts();
          if (!cancelled) setAccounts(demoRes.accounts);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load sign-in configuration.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    init();
    return () => {
      cancelled = true;
    };
  }, [initialConfig]);

  async function verifyAndEnter(idToken: string) {
    setAuthToken(idToken);
    const me = await bfsApi.getMe();
    if (me.needsBootstrap && me.bootstrapStatus) {
      setBootstrapPrompt({
        message: me.bootstrapStatus.message || me.error || 'Initial administrator setup is required.',
        canBootstrap: Boolean(me.bootstrapStatus.canBootstrap),
        needsVerification: me.bootstrapStatus.emailVerified === false,
        token: idToken,
      });
      return;
    }
    if (!me.ok || !me.user) {
      setAuthToken(null);
      throw new Error(me.error || 'Could not verify your account permissions.');
    }
    if (me.user.role === 'applicant') {
      setInfo('Signed in as Applicant. Partner workspace access activates after application approval.');
      await signOutFirebase().catch(() => {});
      setAuthToken(null);
      return;
    }
    setBootstrapPrompt(null);
    onAuthenticated(idToken, me.user, 'live');
  }

  async function handleLiveSignIn(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Enter both your email address and password.');
      return;
    }
    setSubmitting(true);
    setError('');
    setInfo('');
    try {
      const { idToken } = await signInWithFirebaseEmail(config?.firebaseConfig || null, email, password);
      await verifyAndEnter(idToken);
    } catch (err) {
      setError(friendlyFirebaseError(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePasswordReset() {
    if (!email.trim()) {
      setError('Enter your email address first to receive a password reset link.');
      return;
    }
    setError('');
    setInfo('');
    try {
      await sendFirebasePasswordReset(config?.firebaseConfig || null, email);
      setInfo(`Password reset link sent to ${email.trim()}. Check your inbox and spam folder.`);
    } catch (err) {
      setError(friendlyFirebaseError(err));
    }
  }

  async function handleActivateOwner() {
    if (!bootstrapPrompt) return;
    setSubmitting(true);
    setError('');
    setInfo('');
    try {
      setAuthToken(bootstrapPrompt.token);
      await bfsApi.bootstrapAdmin();
      const freshToken = await refreshCurrentUserIdToken();
      if (!freshToken) throw new Error('Session refresh failed. Please sign in again.');
      await verifyAndEnter(freshToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Activation failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResendVerification() {
    setError('');
    setInfo('');
    try {
      await sendCurrentUserVerificationEmail();
      setInfo('Verification email sent. Open the link in your inbox, then click "Check verification".');
    } catch (err) {
      setError(friendlyFirebaseError(err));
    }
  }

  async function handleRefreshVerification() {
    setSubmitting(true);
    setError('');
    try {
      const freshToken = await refreshCurrentUserIdToken();
      if (!freshToken) throw new Error('Please sign in again.');
      await verifyAndEnter(freshToken);
    } catch (err) {
      setError(friendlyFirebaseError(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function selectDemoRole(uid: string) {
    setSigningInUid(uid);
    setError('');
    try {
      const res = await bfsApi.createSession(uid);
      onAuthenticated(res.token, res.user, 'preview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSigningInUid(null);
    }
  }

  const isLive = config?.mode === 'live';
  const isUnconfigured = config?.mode === 'unconfigured';

  return (
    <div className="fixed inset-0 z-50 bg-[#0F172A]/45 flex items-center justify-center p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="signin-title"
        className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="signin-title" className="text-[22px] font-bold tracking-[-0.02em] text-[#0F172A]">
              {isLive ? 'Sign In to BFS Workspace' : isUnconfigured ? 'Sign-In Temporarily Unavailable' : 'Enter BFS Workspace'}
            </h2>
            <p className="mt-1 text-[13.5px] text-[#475569]">
              {isLive
                ? 'Authenticate with your verified Bharat Financial Services account.'
                : isUnconfigured
                  ? 'Authentication is not configured on this deployment yet. Please contact the system administrator.'
                  : 'Firebase credentials are not active yet — select a preview role profile to test workflows.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="p-2 text-[#64748B] hover:text-[#0F172A] rounded-lg hover:bg-[#F1F5F9] cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {loading ? (
          <p className="mt-6 text-[14px] text-[#64748B] py-4">Checking authentication service...</p>
        ) : isUnconfigured ? (
          <div className="mt-6 p-4 bg-[#FFFBEB] border border-[#FDE68A] rounded-lg text-[13.5px] text-[#92400E]">
            Live sign-in requires valid Firebase server and web configuration environment variables. Demo access is disabled in production.
          </div>
        ) : isLive ? (
          bootstrapPrompt ? (
            <div className="mt-6 space-y-4">
              <div className="p-4 bg-[#EFF6FF] border border-[#BFDBFE] rounded-lg text-[13px] text-[#1E3A8A]">
                {bootstrapPrompt.message}
              </div>
              {error && <p className="text-[13px] font-medium text-[#B91C1C]">{error}</p>}
              {info && <p className="text-[13px] font-medium text-[#15803D]">{info}</p>}
              {bootstrapPrompt.needsVerification && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleResendVerification}
                    className="flex-1 py-2 px-3 text-[13px] font-semibold text-[#0F172A] border border-[#CBD5E1] rounded-lg hover:bg-[#F8FAFC] cursor-pointer"
                  >
                    Resend verification
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleRefreshVerification}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer"
                  >
                    <RefreshCw size={14} /> Check verification
                  </button>
                </div>
              )}
              {bootstrapPrompt.canBootstrap && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleActivateOwner}
                  className="w-full py-2.5 text-[14px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg disabled:opacity-60 cursor-pointer"
                >
                  {submitting ? 'Activating...' : 'Activate System Owner Access'}
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  await signOutFirebase().catch(() => {});
                  setAuthToken(null);
                  setBootstrapPrompt(null);
                }}
                className="w-full py-2 text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                Sign out and use a different account
              </button>
            </div>
          ) : (
            <form onSubmit={handleLiveSignIn} className="mt-6 space-y-4">
              <label className="block">
                <span className="block text-[12px] font-semibold text-[#334155] mb-1">Email address</span>
                <div className="relative">
                  <Mail size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" aria-hidden="true" />
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="you@bharatfinance.capital"
                    className="w-full pl-9 pr-3 py-2.5 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
              </label>

              <label className="block">
                <span className="block text-[12px] font-semibold text-[#334155] mb-1">Password</span>
                <div className="relative">
                  <Lock size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" aria-hidden="true" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full pl-9 pr-10 py-2.5 text-[14px] border border-[#CBD5E1] rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(v => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </label>

              {error && <p className="text-[13px] font-medium text-[#B91C1C]">{error}</p>}
              {info && <p className="text-[13px] font-medium text-[#15803D]">{info}</p>}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 text-[14px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg disabled:opacity-60 inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>{submitting ? 'Signing in...' : 'Sign In'}</span>
                {!submitting && <ArrowRight size={16} aria-hidden="true" />}
              </button>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handlePasswordReset}
                  className="text-[12.5px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>
            </form>
          )
        ) : (
          <div className="mt-6 space-y-2.5">
            {error && <p className="text-[13px] font-medium text-[#B91C1C]">{error}</p>}
            {accounts.map(acc => (
              <button
                key={acc.uid}
                type="button"
                disabled={signingInUid !== null}
                onClick={() => selectDemoRole(acc.uid)}
                className="w-full text-left p-4 border border-[#E2E8F0] hover:border-[#1D4ED8] hover:bg-[#F8FAFC] rounded-xl transition-colors flex items-center justify-between gap-4 disabled:opacity-60 cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-[15px] font-semibold text-[#0F172A]">{acc.label}</p>
                  <p className="mt-0.5 text-[13px] text-[#64748B] truncate">{acc.displayName} · {acc.email}</p>
                  <p className="mt-1 text-[12px] text-[#475569]">{acc.description}</p>
                </div>
                <ArrowRight size={18} className="text-[#1D4ED8] shrink-0" aria-hidden="true" />
              </button>
            ))}
          </div>
        )}

        <p className="mt-6 flex items-center gap-2 text-[12px] text-[#64748B]">
          <ShieldCheck size={15} className="shrink-0 text-[#15803D]" aria-hidden="true" />
          <span>
            {isLive
              ? 'Connected to live Firebase Authentication & Firestore.'
              : 'Add Firebase secrets in Settings to switch from preview to live sign-in.'}
          </span>
        </p>
      </div>
    </div>
  );
}
