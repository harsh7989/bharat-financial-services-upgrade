import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Copy, LockKeyhole, Plus, RefreshCw, Save, ShieldCheck, UserPlus, UserRound, XCircle } from 'lucide-react';
import { apiRequest } from './firebase';
import './staff-access.css';

const emptyRole = {
  id: '', name: '', description: '', leadScope: 'assigned', agentTypeScope: 'all', permissions: [],
};
const statusLabel = account => {
  if (account.isSystemOwner) return 'System Owner';
  if (account.role === 'admin') return 'Legacy administrator — assign a staff role';
  if (account.staffStatus === 'needs_reactivation') return 'Access needs reactivation';
  if (account.disabled || account.staffStatus === 'suspended') return 'Suspended';
  if (account.role === 'staff_pending') return account.emailVerified ? 'Ready to activate' : 'Email verification pending';
  if (account.role === 'staff') return 'Active';
  return account.staffStatus || 'Unassigned';
};

export default function StaffAccess({ onToast }) {
  const [data, setData] = useState({ users: [], roles: [], permissionCatalog: [], canManageStaff: false, canManageRoles: false });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [invite, setInvite] = useState({ displayName: '', email: '', roleId: 'loan_officer' });
  const [roleSelections, setRoleSelections] = useState({});
  const [actionLinks, setActionLinks] = useState(null);
  const [roleDraft, setRoleDraft] = useState(null);
  const [roleEditing, setRoleEditing] = useState(false);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const result = await apiRequest('admin-staff-access');
      setData({
        users: Array.isArray(result.users) ? result.users : [],
        roles: Array.isArray(result.roles) ? result.roles : [],
        permissionCatalog: Array.isArray(result.permissionCatalog) ? result.permissionCatalog : [],
        canManageStaff: Boolean(result.canManageStaff),
        canManageRoles: Boolean(result.canManageRoles),
      });
      setRoleSelections(previous => {
        const next = { ...previous };
        for (const account of (result.users || [])) {
          if (!next[account.email]) next[account.email] = account.staffRoleId || '';
        }
        return next;
      });
    } catch (requestError) {
      setError(requestError.message || 'Could not load staff and role information.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  const rolesById = useMemo(() => Object.fromEntries(data.roles.map(role => [role.id, role])), [data.roles]);
  const groups = useMemo(() => {
    const result = {};
    for (const permission of data.permissionCatalog) {
      (result[permission.group] ||= []).push(permission);
    }
    return result;
  }, [data.permissionCatalog]);

  async function submitEmployee(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setActionLinks(null);
    try {
      const result = await apiRequest('admin-staff-access', {
        method: 'POST',
        body: { action: 'create-or-assign', ...invite },
      });
      if (result.pendingVerification) {
        setActionLinks({
          email: result.email,
          roleName: result.roleName,
          verificationLink: result.verificationLink,
          passwordSetupLink: result.passwordSetupLink,
          message: result.message,
        });
        onToast('Employee is pending email verification. Send the supplied links privately.');
      } else {
        onToast(result.message || 'Employee role assigned.');
      }
      setInvite({ displayName: '', email: '', roleId: invite.roleId });
      await load();
    } catch (requestError) {
      setError(requestError.message || 'Could not create or assign this employee.');
    } finally {
      setSaving(false);
    }
  }

  async function accountAction(account, action) {
    const roleId = roleSelections[account.email] || account.staffRoleId || '';
    const prompts = {
      suspend: 'Suspend ' + account.email + '? They will be unable to sign in until re-enabled.',
      revoke: 'Revoke all BFS staff permissions for ' + account.email + '? This cannot be undone automatically.',
      resume: 'Re-enable ' + account.email + ' with their existing role?',
    };
    if (prompts[action] && !window.confirm(prompts[action])) return;
    if (['create-or-assign', 'activate-role', 'resend-verification'].includes(action) && !roleId) {
      onToast('Select a role first.');
      return;
    }
    setSaving(true);
    setError('');
    setActionLinks(null);
    try {
      const result = await apiRequest('admin-staff-access', {
        method: 'POST',
        body: { action, email: account.email, roleId },
      });
      if (result.pendingVerification) {
        setActionLinks({
          email: result.email,
          roleName: result.roleName,
          verificationLink: result.verificationLink,
          passwordSetupLink: result.passwordSetupLink,
          message: result.message,
        });
        onToast('Verification is still required before access can be activated.');
      } else {
        onToast(result.message || 'Staff access updated.');
      }
      await load();
    } catch (requestError) {
      setError(requestError.message || 'Could not update this staff account.');
    } finally {
      setSaving(false);
    }
  }

  async function copyLink(value) {
    try {
      await navigator.clipboard.writeText(value);
      onToast('Link copied. Share it only with the matching employee.');
    } catch {
      onToast('Clipboard is unavailable. Select and copy the link manually.');
    }
  }

  function openNewRole() {
    setRoleDraft({ ...emptyRole });
    setRoleEditing(false);
  }
  function openEditRole(role) {
    setRoleDraft({
      id: role.id,
      name: role.name || '',
      description: role.description || '',
      leadScope: role.leadScope || 'assigned',
      agentTypeScope: role.agentTypeScope || 'all',
      permissions: Object.keys(role.permissions || {}).filter(key => role.permissions[key] === true),
    });
    setRoleEditing(true);
  }
  function togglePermission(id, checked) {
    setRoleDraft(previous => ({
      ...previous,
      permissions: checked
        ? [...new Set([...previous.permissions, id])]
        : previous.permissions.filter(item => item !== id),
    }));
  }
  async function saveRole(event) {
    event.preventDefault();
    if (!roleDraft) return;
    setSaving(true);
    setError('');
    try {
      await apiRequest('admin-staff-access', {
        method: 'POST',
        body: { action: roleEditing ? 'update-role' : 'create-role', role: roleDraft },
      });
      onToast(roleEditing ? 'Custom role updated.' : 'Custom role created.');
      setRoleDraft(null);
      await load();
    } catch (requestError) {
      setError(requestError.message || 'Could not save this role.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="bfs-staff-access">
      <div className="page-heading">
        <div>
          <div className="eyebrow dark">TEAM & SECURITY</div>
          <h1>Staff & permissions</h1>
          <p>Add employees, assign job-based access and review who can see or change each part of the workspace.</p>
        </div>
        <button className="secondary-btn" type="button" onClick={load} disabled={loading || saving}>
          <RefreshCw size={15}/> {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      <div className="bfs-staff-owner-note">
        <ShieldCheck size={20}/>
        <div>
          <b>Separate System Owner protection</b>
          <p>The System Owner account is reserved for initial setup and security recovery. Business Administrators can manage employees and business permissions without taking over the System Owner account.</p>
        </div>
      </div>

      {error && <div className="bfs-staff-error"><AlertCircle size={16}/>{error}</div>}

      {actionLinks && (
        <section className="bfs-staff-link-result">
          <div><CheckCircle2 size={19}/><div><b>Employee setup links</b><p>{actionLinks.email} · {actionLinks.roleName}</p><small>{actionLinks.message}</small></div></div>
          {actionLinks.passwordSetupLink && <div className="bfs-staff-copy-row"><label>Password setup link</label><input readOnly value={actionLinks.passwordSetupLink} onFocus={event => event.target.select()}/><button type="button" className="secondary-btn" onClick={() => copyLink(actionLinks.passwordSetupLink)}><Copy size={14}/> Copy</button></div>}
          {actionLinks.verificationLink && <div className="bfs-staff-copy-row"><label>Email verification link</label><input readOnly value={actionLinks.verificationLink} onFocus={event => event.target.select()}/><button type="button" className="secondary-btn" onClick={() => copyLink(actionLinks.verificationLink)}><Copy size={14}/> Copy</button></div>}
          <p className="bfs-staff-link-warning">These links are private, one-time account links. Send them only to this employee. The role remains inactive until the email is verified and the role is activated.</p>
          <button type="button" className="text-btn" onClick={() => setActionLinks(null)}>Close</button>
        </section>
      )}

      {data.canManageStaff && (
        <section className="bfs-staff-panel">
          <div className="bfs-staff-panel-head"><div><b><UserPlus size={17}/> Add an employee</b><p>Use the employee’s work email. Existing Firebase users keep their current password.</p></div></div>
          <form className="bfs-staff-invite-form" onSubmit={submitEmployee}>
            <label>Employee name<input value={invite.displayName} onChange={event => setInvite(previous => ({ ...previous, displayName: event.target.value }))} placeholder="Full name" maxLength={100}/></label>
            <label>Work email<input type="email" required value={invite.email} onChange={event => setInvite(previous => ({ ...previous, email: event.target.value }))} placeholder="employee@bharatfinance.capital"/></label>
            <label>Access role<select required value={invite.roleId} onChange={event => setInvite(previous => ({ ...previous, roleId: event.target.value }))}>{data.roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}</select></label>
            <button className="primary-btn" disabled={saving || !invite.email || !invite.roleId}><Plus size={15}/> {saving ? 'Saving…' : 'Create / assign access'}</button>
          </form>
          <p className="bfs-staff-footnote">If the employee does not have a Firebase account, one is created with a random unknown password and a one-time setup link. No administrator chooses or sees the employee’s password.</p>
        </section>
      )}

      <section className="bfs-staff-panel">
        <div className="bfs-staff-panel-head"><div><b><UserRound size={17}/> Employee accounts</b><p>{data.users.length} managed accounts · changes are recorded in the audit log</p></div></div>
        {loading && data.users.length === 0 ? <div className="bfs-staff-empty">Loading employee accounts…</div> :
          data.users.length === 0 ? <div className="bfs-staff-empty">No employee accounts have been assigned yet.</div> :
          <div className="bfs-staff-user-list">
            {data.users.map(account => {
              const roleId = roleSelections[account.email] || account.staffRoleId || '';
              const selectedRole = rolesById[roleId];
              return (
                <article className="bfs-staff-user" key={account.uid}>
                  <div className="bfs-staff-user-main">
                    <span className="bfs-staff-avatar"><UserRound size={17}/></span>
                    <div><b>{account.displayName}</b><small>{account.email}</small><small>{statusLabel(account)}{account.isSystemOwner ? '' : ' · ' + (selectedRole?.name || account.staffRoleId || 'Role pending')}</small></div>
                  </div>
                  {!account.isSystemOwner && data.canManageStaff && (
                    <div className="bfs-staff-user-actions">
                      <select disabled={saving} value={roleId} onChange={event => setRoleSelections(previous => ({ ...previous, [account.email]: event.target.value }))}>
                        <option value="">Choose role</option>
                        {data.roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
                      </select>
                      {account.role === 'staff_pending' && account.emailVerified
                        ? <button type="button" className="primary-btn" disabled={saving} onClick={() => accountAction(account, 'activate-role')}><ShieldCheck size={14}/> Activate role</button>
                        : account.role === 'staff_pending'
                          ? <button type="button" className="secondary-btn" disabled={saving} onClick={() => accountAction(account, 'resend-verification')}><RefreshCw size={14}/> Resend verification</button>
                          : account.disabled
                            ? <button type="button" className="secondary-btn" disabled={saving} onClick={() => accountAction(account, 'resume')}><RefreshCw size={14}/> Resume</button>
                            : account.staffStatus === 'needs_reactivation'
                              ? <button type="button" className="primary-btn" disabled={saving || !roleId} onClick={() => accountAction(account, 'activate-role')}><ShieldCheck size={14}/> Reactivate access</button>
                              : <button type="button" className="secondary-btn" disabled={saving || !roleId || roleId === account.staffRoleId} onClick={() => accountAction(account, 'create-or-assign')}><Save size={14}/> Save role</button>}
                      {account.role === 'staff' && !account.disabled && <button type="button" className="secondary-btn" disabled={saving} onClick={() => accountAction(account, 'suspend')}>Suspend</button>}
                      {['staff','staff_pending'].includes(account.role) && <button type="button" className="bfs-staff-revoke" disabled={saving} onClick={() => accountAction(account, 'revoke')}>Revoke</button>}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        }
      </section>

      <section className="bfs-staff-panel">
        <div className="bfs-staff-panel-head"><div><b><LockKeyhole size={17}/> Job roles and permissions</b><p>Start with these templates. Create a custom role when a new job or department needs a different combination.</p></div>
          {data.canManageRoles && <button type="button" className="primary-btn" onClick={openNewRole}><Plus size={15}/> Create custom role</button>}
        </div>
        <div className="bfs-staff-role-grid">
          {data.roles.map(role => (
            <article className="bfs-staff-role-card" key={role.id}>
              <div className="bfs-staff-role-title"><b>{role.name}</b>{role.builtIn && <span>Standard</span>}</div>
              <p>{role.description}</p>
              <small>Lead scope: <b>{role.leadScope === 'all' ? 'All company leads' : 'Assigned leads only'}</b> · Programme: <b>{role.agentTypeScope === 'all' ? 'CSC + Sales' : role.agentTypeScope === 'csc' ? 'Digital Seva / CSC' : 'Banking Sales'}</b></small>
              <div className="bfs-staff-permission-tags">{Object.keys(role.permissions || {}).filter(key => role.permissions[key]).map(key => {
                const item = data.permissionCatalog.find(permission => permission.id === key);
                return <span key={key}>{item?.label || key}</span>;
              })}</div>
              {!role.builtIn && data.canManageRoles && <button type="button" className="text-btn" onClick={() => openEditRole(role)}>Edit custom role</button>}
            </article>
          ))}
        </div>
      </section>

      {roleDraft && (
        <div className="bfs-staff-modal-backdrop" onClick={() => setRoleDraft(null)}>
          <form className="bfs-staff-role-editor" onClick={event => event.stopPropagation()} onSubmit={saveRole}>
            <div className="bfs-staff-role-editor-head"><div><span className="eyebrow dark">CUSTOM PERMISSION SET</span><h2>{roleEditing ? 'Edit custom role' : 'Create custom role'}</h2></div><button type="button" className="icon-btn" onClick={() => setRoleDraft(null)}><XCircle size={18}/></button></div>
            <div className="bfs-staff-role-fields">
              <label>Role ID<input required disabled={roleEditing} value={roleDraft.id} onChange={event => setRoleDraft(previous => ({ ...previous, id: event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '_') }))} placeholder="branch_coordinator"/></label>
              <label>Role name<input required value={roleDraft.name} onChange={event => setRoleDraft(previous => ({ ...previous, name: event.target.value }))} placeholder="Branch Coordinator"/></label>
              <label className="wide">Description<input required value={roleDraft.description} onChange={event => setRoleDraft(previous => ({ ...previous, description: event.target.value }))} placeholder="Describe this role's responsibilities"/></label>
              <label>Lead visibility<select value={roleDraft.leadScope} onChange={event => setRoleDraft(previous => ({ ...previous, leadScope: event.target.value }))}><option value="assigned">Assigned records only</option><option value="all">All company records</option></select></label>
              <label>Agent programme scope<select value={roleDraft.agentTypeScope} onChange={event => setRoleDraft(previous => ({ ...previous, agentTypeScope: event.target.value }))}><option value="all">Both programmes</option><option value="csc">Digital Seva / CSC only</option><option value="sales">Banking Sales only</option></select></label>
            </div>
            <div className="bfs-staff-permission-editor">
              {Object.entries(groups).map(([group, permissions]) => (
                <section key={group}><b>{group}</b>{permissions.map(permission => (
                  <label key={permission.id}><input type="checkbox" checked={roleDraft.permissions.includes(permission.id)} onChange={event => togglePermission(permission.id, event.target.checked)}/><span><strong>{permission.label}</strong><small>{permission.description}</small></span></label>
                ))}</section>
              ))}
            </div>
            <div className="bfs-staff-role-editor-actions"><button type="button" className="secondary-btn" onClick={() => setRoleDraft(null)}>Cancel</button><button className="primary-btn" disabled={saving}><Save size={15}/> {saving ? 'Saving…' : 'Save role'}</button></div>
          </form>
        </div>
      )}
    </div>
  );
}
