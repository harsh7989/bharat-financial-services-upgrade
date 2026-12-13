import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Copy, MailCheck, RefreshCw, ShieldCheck, UserRound } from 'lucide-react';
import { apiRequest } from './firebase';
import './admin-accounts.css';

function accountStatus(account) {
  if (!account.exists) return { label: 'Firebase account not found', tone: 'neutral' };
  if (account.disabled) return { label: 'Firebase account disabled', tone: 'danger' };
  if (account.role === 'admin' && account.emailVerified) return { label: 'Administrator active', tone: 'success' };
  if (account.role === 'admin') return { label: 'Admin role set · verify email', tone: 'warning' };
  if (!account.emailVerified) return { label: 'Email verification needed', tone: 'warning' };
  return { label: 'Ready for admin access', tone: 'info' };
}

function accountDescription(account) {
  if (!account.exists) {
    return 'Create this exact email address in Firebase Authentication first. This page does not create accounts or set passwords.';
  }
  if (account.disabled) {
    return 'This Firebase account is disabled. Enable it in Firebase Authentication before continuing.';
  }
  if (account.role === 'admin' && account.emailVerified) {
    return 'Full administrator access is already active. This account uses the same role and permissions as the primary administrator.';
  }
  if (account.role === 'admin') {
    return 'The administrator role is already present, but the email still needs verification. Generate a verification link and have the user open it.';
  }
  if (!account.emailVerified) {
    return 'Generate a verification link, then send it to this person’s matching Zoho Mail inbox. Refresh after they open the link.';
  }
  return 'The email is verified. You can now grant this account the shared administrator role.';
}

export default function AdminAdministrators({ onToast }) {
  const [accounts, setAccounts] = useState([]);
  const [verificationLinks, setVerificationLinks] = useState({});
  const [loading, setLoading] = useState(false);
  const [busyEmail, setBusyEmail] = useState('');
  const [loadError, setLoadError] = useState('');

  async function load() {
    setLoading(true);
    setLoadError('');
    try {
      const result = await apiRequest('admin-provision-administrators');
      setAccounts(Array.isArray(result.accounts) ? result.accounts : []);
    } catch (error) {
      setLoadError(error.message || 'Could not load administrator accounts.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function runAction(account, action) {
    if (action === 'grant-admin') {
      const confirmed = window.confirm(
        'Grant full administrator access to ' + account.displayName + ' (' + account.email + ')? They will be able to access all administrator features. Their password will not be changed.'
      );
      if (!confirmed) return;
    }

    setBusyEmail(account.email);
    try {
      const result = await apiRequest('admin-provision-administrators', {
        method: 'POST',
        body: { email: account.email, action },
      });

      if (action === 'generate-verification-link') {
        setVerificationLinks(previous => ({ ...previous, [account.email]: result.verificationLink }));
        onToast('Verification link generated. Copy it and send it to the matching Zoho Mail inbox.');
      } else {
        setVerificationLinks(previous => {
          const next = { ...previous };
          delete next[account.email];
          return next;
        });
        onToast(result.message || 'Administrator access granted.');
      }
      await load();
    } catch (error) {
      onToast(error.message || 'Could not complete this administrator action.');
      await load();
    } finally {
      setBusyEmail('');
    }
  }

  async function copyVerificationLink(email) {
    const link = verificationLinks[email];
    if (!link) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.');
      await navigator.clipboard.writeText(link);
      onToast('Verification link copied. Send it only to the matching person.');
    } catch {
      onToast('Select and copy the verification link from the field below.');
    }
  }

  return (
    <div className="bfs-admin-accounts">
      <div className="page-heading">
        <div>
          <div className="eyebrow dark">ADMIN ACCESS</div>
          <h1>Administrator accounts</h1>
          <p>Verify and activate the approved additional Bharat Financial Services administrator.</p>
        </div>
        <button className="secondary-btn" type="button" onClick={load} disabled={loading || Boolean(busyEmail)}>
          <RefreshCw size={15}/> {loading ? 'Refreshing…' : 'Refresh status'}
        </button>
      </div>

      <div className="bfs-admin-accounts-notice">
        <ShieldCheck size={20}/>
        <div>
          <b>Restricted administrator provisioning</b>
          <p>Only Neeraj Saxena’s exact email address is accepted here. The account must verify its email before receiving the same full admin role. Passwords are neither displayed nor changed.</p>
        </div>
      </div>

      {loadError && <div className="bfs-admin-accounts-error"><AlertCircle size={16}/>{loadError}</div>}
      {loading && accounts.length === 0 && <div className="bfs-admin-accounts-loading">Checking Firebase Authentication…</div>}

      <div className="bfs-admin-accounts-grid">
        {accounts.map(account => {
          const status = accountStatus(account);
          const canGenerateLink = account.exists && !account.emailVerified && !account.disabled;
          const canGrantAdmin = account.exists && account.emailVerified && !account.disabled && account.role !== 'admin';
          const verificationLink = verificationLinks[account.email];

          return (
            <article className="bfs-admin-account-card" key={account.email}>
              <div className="bfs-admin-account-head">
                <div className="bfs-admin-account-identity">
                  <span className="bfs-admin-account-avatar"><UserRound size={18}/></span>
                  <div>
                    <h3>{account.displayName}</h3>
                    <span>{account.email}</span>
                  </div>
                </div>
                <span className={'bfs-admin-account-status ' + status.tone}>{status.label}</span>
              </div>

              <p className="bfs-admin-account-description">{accountDescription(account)}</p>

              {verificationLink && (
                <div className="bfs-admin-verification-link">
                  <label htmlFor={'verification-' + account.email}>Verification link · send only to this person</label>
                  <div>
                    <input
                      id={'verification-' + account.email}
                      type="url"
                      value={verificationLink}
                      readOnly
                      onFocus={event => event.target.select()}
                    />
                    <button type="button" className="secondary-btn" onClick={() => copyVerificationLink(account.email)} aria-label="Copy verification link">
                      <Copy size={14}/> Copy
                    </button>
                  </div>
                  <small>After they open the link, refresh this page. The link is sensitive and should not be posted publicly.</small>
                </div>
              )}

              <div className="bfs-admin-account-actions">
                {canGenerateLink && (
                  <button type="button" className="secondary-btn" disabled={Boolean(busyEmail) || loading} onClick={() => runAction(account, 'generate-verification-link')}>
                    <MailCheck size={15}/> {busyEmail === account.email ? 'Generating…' : 'Generate verification link'}
                  </button>
                )}
                {canGrantAdmin && (
                  <button type="button" className="primary-btn" disabled={Boolean(busyEmail) || loading} onClick={() => runAction(account, 'grant-admin')}>
                    <ShieldCheck size={15}/> {busyEmail === account.email ? 'Granting access…' : 'Grant admin access'}
                  </button>
                )}
                {account.role === 'admin' && account.emailVerified && (
                  <span className="bfs-admin-account-complete"><CheckCircle2 size={16}/> Admin role verified and active</span>
                )}
                {account.role === 'admin' && !account.emailVerified && canGenerateLink && (
                  <span className="bfs-admin-account-pending"><AlertCircle size={15}/> Verify the email before the account is used.</span>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <div className="bfs-admin-accounts-footnote">
        After access is granted, each person must sign out and sign back in so Firebase refreshes their administrator permissions. Existing passwords remain unchanged.
      </div>
    </div>
  );
}
