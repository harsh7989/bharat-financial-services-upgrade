import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, LockKeyhole, LogOut, MailCheck, RefreshCw, ShieldCheck, UserRound } from 'lucide-react';
import { apiRequest, refreshCurrentUser, resendVerificationEmail } from './firebase';
import './account-access.css';

export default function AccountAccessGate({ user, onLogout, applicantFallback = null }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function refreshStatus() {
    setLoading(true);
    setError('');
    try {
      const result = await apiRequest('bootstrap-admin');
      setStatus(result);
    } catch (requestError) {
      setError(requestError.message || 'Could not check this account’s access.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshStatus();
  }, [user.uid]);

  async function sendVerification() {
    setBusy(true);
    setError('');
    try {
      await resendVerificationEmail();
      setError('A new verification email was sent. Open the link from your mailbox, then refresh the status here.');
    } catch (requestError) {
      setError(requestError.message || 'Could not send the verification email.');
    } finally {
      setBusy(false);
    }
  }

  async function activateAdmin() {
    const confirmed = window.confirm(
      'Activate full administrator access for ' + user.email + '? This grants access to all BFS administrator features. Continue only for the approved primary administrator account.'
    );
    if (!confirmed) return;

    setBusy(true);
    setError('');
    try {
      await apiRequest('bootstrap-admin', { method: 'POST', body: {} });
      await refreshCurrentUser();
      await refreshStatus();
    } catch (requestError) {
      setError(requestError.message || 'Administrator access could not be activated.');
    } finally {
      setBusy(false);
    }
  }

  async function refreshSession() {
    setBusy(true);
    setError('');
    try {
      await refreshCurrentUser();
      await refreshStatus();
    } catch (requestError) {
      setError(requestError.message || 'Could not refresh your secure session.');
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return <div className="bfs-access-page"><div className="bfs-access-card"><div className="bfs-access-spinner"/><h1>Checking account access</h1><p>Verifying your signed-in Firebase account and assigned permissions.</p></div></div>;
  }

  if (!status && error) {
    return <div className="bfs-access-page"><div className="bfs-access-card">
      <span className="bfs-access-icon warning"><AlertCircle size={22}/></span>
      <h1>We couldn’t verify account access</h1>
      <p>{error}</p>
      <div className="bfs-access-actions">
        <button className="secondary-btn" type="button" onClick={refreshStatus} disabled={busy}><RefreshCw size={15}/> Try again</button>
        <button className="secondary-btn" type="button" onClick={onLogout}><LogOut size={15}/> Sign out</button>
      </div>
    </div></div>;
  }

  if (status?.isBootstrapEmail) {
    if (status.alreadyAdmin && status.ownerMarkerReady) {
      return <div className="bfs-access-page"><div className="bfs-access-card">
        <span className="bfs-access-icon success"><CheckCircle2 size={22}/></span>
        <h1>Administrator permissions found</h1>
        <p>Your Firebase account already has the administrator role. Refresh the secure session to load the dashboard.</p>
        {error && <p className="bfs-access-inline-error">{error}</p>}
        <div className="bfs-access-actions">
          <button className="primary-btn" type="button" onClick={refreshSession} disabled={busy}><RefreshCw size={15}/> Refresh permissions</button>
          <button className="secondary-btn" type="button" onClick={onLogout}><LogOut size={15}/> Sign out</button>
        </div>
      </div></div>;
    }

    return <div className="bfs-access-page"><div className="bfs-access-card">
      <span className="bfs-access-icon"><ShieldCheck size={22}/></span>
      <div className="bfs-access-eyebrow">BHARAT FINANCIAL SERVICES</div>
      <h1>{status.needsMarkerRepair ? 'Restore administrator access' : 'Administrator account setup'}</h1>
      <p>{status.needsMarkerRepair
        ? 'This account has the legacy administrator role, but its System Owner ownership marker is missing. Restore access here using the verified primary-owner account.'
        : 'This login is recognized as the primary administrator account. It will not be treated as an agent or CSC applicant.'}</p>
      <div className="bfs-access-account"><UserRound size={16}/><span>{user.email}</span></div>
      {!status.emailVerified && <div className="bfs-access-warning"><AlertCircle size={16}/><span>Verify this email address before administrator access can be activated.</span></div>}
      {status.disabled && <div className="bfs-access-warning"><AlertCircle size={16}/><span>This Firebase account is disabled. Ask the project owner to enable it.</span></div>}
      {status.locked && <div className="bfs-access-warning"><LockKeyhole size={16}/><span>Initial administrator setup has already been claimed by a different Firebase account.</span></div>}
      {status.emailVerified && status.canBootstrap && <div className="bfs-access-success"><CheckCircle2 size={16}/><span>{status.needsMarkerRepair ? 'Email verified. The existing owner claim can safely restore its missing System Owner marker.' : 'Email verified. This account is eligible for administrator activation.'}</span></div>}
      {error && <p className="bfs-access-inline-error">{error}</p>}
      <div className="bfs-access-actions">
        {!status.emailVerified && !status.disabled && <button className="secondary-btn" type="button" onClick={sendVerification} disabled={busy}><MailCheck size={15}/> Resend verification email</button>}
        {status.canBootstrap && <button className="primary-btn" type="button" onClick={activateAdmin} disabled={busy}><ShieldCheck size={15}/> {busy ? 'Activating…' : status.needsMarkerRepair ? 'Restore administrator access' : 'Activate administrator access'}</button>}
        <button className="secondary-btn" type="button" onClick={refreshStatus} disabled={busy||loading}><RefreshCw size={15}/> Refresh status</button>
        <button className="secondary-btn" type="button" onClick={onLogout}><LogOut size={15}/> Sign out</button>
      </div>
      <small className="bfs-access-footnote">Your password will not be changed. Administrator access is granted server-side only after Firebase confirms this exact email address is verified.</small>
    </div></div>;
  }

  if (user.rawRole === 'applicant' && applicantFallback) return applicantFallback;

  return <div className="bfs-access-page"><div className="bfs-access-card">
    <span className="bfs-access-icon warning"><LockKeyhole size={22}/></span>
    <h1>{user.accessIssue === 'sign_in_again' ? 'Your permissions were updated' : user.accessIssue === 'suspended' ? 'Staff access is inactive' : user.accessIssue === 'agent_suspended' ? 'Agent access is suspended' : 'Account access has not been assigned'}</h1>
    <p>{user.accessIssue === 'sign_in_again'
      ? 'Your role was changed securely. Sign out and sign back in to receive the new permissions.'
      : user.accessIssue === 'suspended'
        ? 'This employee account is suspended or its staff role is no longer active. Contact the Business Administrator.'
        : user.accessIssue === 'agent_suspended'
          ? 'This agent account has been suspended and cannot access customer records or protected services. Contact the System Owner.'
          : 'You are signed in successfully, but this Firebase account does not have an administrator or agent role. This is not an agent application, and no CSC application has been started.'}</p>
    {error && <p className="bfs-access-inline-error">{error}</p>}
    <div className="bfs-access-actions">
      <button className="secondary-btn" type="button" onClick={refreshStatus} disabled={busy||loading}><RefreshCw size={15}/> Check again</button>
      <button className="secondary-btn" type="button" onClick={onLogout}><LogOut size={15}/> Sign out</button>
    </div>
  </div></div>;
}
