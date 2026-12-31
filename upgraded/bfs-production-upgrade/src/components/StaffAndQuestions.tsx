import { useState } from 'react';
import { bfsApi } from '../api/client';
import { StatusText } from './StatusText';
import type { PermissionCatalogItem, StaffMember, StaffRoleTemplate, VerificationQuestion } from '../types/bfs';

function scopeLabel(scope: string): string {
  if (scope === 'csc') return 'Freelance Agent';
  if (scope === 'sales') return 'Freelance Sales Rep';
  return 'All programmes';
}

function slugifyRoleId(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);
}

export function StaffPanel({
  roles,
  members,
  currentUserUid,
  permissionCatalog = [],
  isAdmin,
  canManageRoles = false,
  onMemberAdded,
  onMemberToggled,
  onMemberRemoved,
  onRoleSaved,
  onToast,
}: {
  roles: StaffRoleTemplate[];
  members: StaffMember[];
  currentUserUid?: string;
  permissionCatalog?: PermissionCatalogItem[];
  isAdmin: boolean;
  canManageRoles?: boolean;
  onMemberAdded: (member: StaffMember) => void;
  onMemberToggled: (member: Partial<StaffMember> & { uid: string; active: boolean }) => void;
  onMemberRemoved?: (uid: string) => void;
  onRoleSaved?: (role: StaffRoleTemplate) => void;
  onToast: (msg: string) => void;
}) {
  const [invite, setInvite] = useState({ displayName: '', email: '', roleId: roles[0]?.id || 'operations_manager' });
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [confirmRevokeUid, setConfirmRevokeUid] = useState<string | null>(null);
  const [showRoleEditor, setShowRoleEditor] = useState(false);
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [roleIdTouched, setRoleIdTouched] = useState(false);
  const [savingRole, setSavingRole] = useState(false);
  const [roleForm, setRoleForm] = useState<{
    id: string;
    name: string;
    description: string;
    agentTypeScope: 'all' | 'csc' | 'sales';
    leadScope: 'all' | 'assigned';
    permissions: Record<string, boolean>;
  }>({
    id: '',
    name: '',
    description: '',
    agentTypeScope: 'all',
    leadScope: 'assigned',
    permissions: {},
  });

  const canEditRoles = isAdmin || canManageRoles;
  const groupedCatalog = permissionCatalog.reduce<Array<{ group: string; items: PermissionCatalogItem[] }>>((acc, item) => {
    const existing = acc.find(g => g.group === item.group);
    if (existing) existing.items.push(item);
    else acc.push({ group: item.group, items: [item] });
    return acc;
  }, []);

  function openCreateRole() {
    setEditingRoleId(null);
    setRoleIdTouched(false);
    setRoleForm({
      id: '',
      name: '',
      description: '',
      agentTypeScope: 'all',
      leadScope: 'assigned',
      permissions: {},
    });
    setShowRoleEditor(true);
  }

  function openEditRole(role: StaffRoleTemplate) {
    setEditingRoleId(role.id);
    setRoleIdTouched(true);
    setRoleForm({
      id: role.id,
      name: role.name,
      description: role.description,
      agentTypeScope: role.agentTypeScope,
      leadScope: role.leadScope === 'assigned' ? 'assigned' : 'all',
      permissions: { ...(role.permissions || {}) },
    });
    setShowRoleEditor(true);
  }

  function togglePermission(permId: string) {
    setRoleForm(prev => {
      const next = { ...prev.permissions };
      const enabling = !next[permId];
      if (enabling) {
        next[permId] = true;
        if (permId === 'leads.update_all') next['leads.read_all'] = true;
        if (permId === 'leads.update_assigned') next['leads.read_assigned'] = true;
      } else {
        delete next[permId];
        if (permId === 'leads.read_all') delete next['leads.update_all'];
        if (permId === 'leads.read_assigned') delete next['leads.update_assigned'];
      }
      return { ...prev, permissions: next };
    });
  }

  async function handleSaveRole(e: React.FormEvent) {
    e.preventDefault();
    const id = (editingRoleId || roleForm.id || slugifyRoleId(roleForm.name)).trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{1,49}$/.test(id)) {
      onToast('Role ID must start with a letter and use 2–50 lowercase letters, numbers, underscores, or hyphens.');
      return;
    }
    const selectedPerms = Object.fromEntries(
      Object.entries(roleForm.permissions).filter(([, enabled]) => enabled),
    );
    if (Object.keys(selectedPerms).length === 0) {
      onToast('Select at least one permission for this role.');
      return;
    }
    setSavingRole(true);
    try {
      const payload = {
        name: roleForm.name.trim(),
        description: roleForm.description.trim(),
        agentTypeScope: roleForm.agentTypeScope,
        leadScope: roleForm.leadScope,
        permissions: selectedPerms,
      };
      const res = editingRoleId
        ? await bfsApi.updateRole(editingRoleId, payload)
        : await bfsApi.createRole({ id, ...payload });
      onRoleSaved?.(res.role);
      setShowRoleEditor(false);
      setEditingRoleId(null);
      onToast(editingRoleId ? `Updated custom role "${res.role.name}".` : `Created custom role "${res.role.name}".`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save custom role.');
    } finally {
      setSavingRole(false);
    }
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await bfsApi.inviteStaff(invite);
      onMemberAdded(res.member);
      setInvite({ displayName: '', email: '', roleId: roles[0]?.id || 'operations_manager' });
      onToast(`Invitation queued for ${res.member.email}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Invitation failed.');
    }
  }

  async function runMemberAction(member: StaffMember, action: 'suspend' | 'resume' | 'revoke') {
    setBusyUid(member.uid);
    try {
      const res = await bfsApi.toggleStaffMember(member.uid, action);
      setConfirmRevokeUid(null);
      if (action === 'revoke') {
        onMemberRemoved?.(member.uid);
        onToast(res.message || `Removed staff access for ${member.displayName}.`);
      } else {
        onMemberToggled({
          uid: res.member.uid || member.uid,
          email: res.member.email || member.email,
          active: res.member.active,
          staffStatus: res.status || res.member.staffStatus,
        });
        onToast(res.message || `${member.displayName} is now ${res.member.active ? 'active' : 'suspended'}.`);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update staff access.');
    } finally {
      setBusyUid(null);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[26px] font-bold tracking-[-0.02em] text-[#0F172A]">Staff access & RBAC roles</h1>
        <p className="mt-1 text-[14px] text-[#64748B]">Programme-scoped roles and permission templates enforced on every backend route and Firestore rule.</p>
      </div>

      {isAdmin && (
        <form onSubmit={handleInvite} className="bg-white border border-[#E2E8F0] rounded-xl p-5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <label className="block">
            <span className="block text-[11px] font-medium text-[#64748B] mb-1">Employee name</span>
            <input
              required
              value={invite.displayName}
              onChange={e => setInvite(f => ({ ...f, displayName: e.target.value }))}
              placeholder="e.g. Amit Verma"
              className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg"
            />
          </label>
          <label className="block">
            <span className="block text-[11px] font-medium text-[#64748B] mb-1">Work email</span>
            <input
              required
              type="email"
              value={invite.email}
              onChange={e => setInvite(f => ({ ...f, email: e.target.value }))}
              placeholder="amit@bharatfinance.capital"
              className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg"
            />
          </label>
          <label className="block">
            <span className="block text-[11px] font-medium text-[#64748B] mb-1">Role template</span>
            <select
              value={invite.roleId}
              onChange={e => setInvite(f => ({ ...f, roleId: e.target.value }))}
              className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
            >
              {roles.map(r => (
                <option key={r.id} value={r.id}>{r.name} ({scopeLabel(r.agentTypeScope)})</option>
              ))}
            </select>
          </label>
          <button type="submit" className="px-4 py-2 text-[13px] font-semibold text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg cursor-pointer">
            Invite employee
          </button>
        </form>
      )}

      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        {/* Mobile card layout so buttons are never clipped on narrow screens */}
        <div className="md:hidden divide-y divide-[#E2E8F0]">
          {members.map(m => {
            const isSelf = Boolean(currentUserUid && m.uid === currentUserUid);
            const isProtectedOwner = Boolean(
              m.isSystemOwner ||
              m.role === 'admin' ||
              m.roleId === 'admin' ||
              m.role === 'system_owner',
            );
            const isPendingStaff = m.role === 'staff_pending' || m.invitationStatus === 'pending';
            const isConfirmingRevoke = confirmRevokeUid === m.uid;
            const isBusy = busyUid === m.uid;
            return (
              <div key={m.uid} className="p-4 space-y-3 text-[13px]">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-[#0F172A] break-words">
                      {m.displayName}
                      {isSelf && <span className="ml-1.5 text-[11px] font-medium text-[#1D4ED8]">(You)</span>}
                    </p>
                    <p className="text-[12px] text-[#64748B] break-all">{m.email}</p>
                  </div>
                  <StatusText value={m.active ? 'active' : 'suspended'} />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#475569]">
                  <span>
                    <strong className="font-medium text-[#334155]">{m.roleName}</strong> · {scopeLabel(m.agentTypeScope)}
                  </span>
                  <span className="capitalize text-[#64748B]">{m.invitationStatus}</span>
                </div>
                {isAdmin && (
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    {isProtectedOwner ? (
                      <span className="text-[12px] font-medium text-[#64748B]">
                        {isSelf ? 'System Owner (You)' : 'System Owner'}
                      </span>
                    ) : isSelf ? (
                      <span className="text-[12px] font-medium text-[#64748B]">Current account</span>
                    ) : isConfirmingRevoke ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => runMemberAction(m, 'revoke')}
                          className="px-3 py-1.5 text-[12px] font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-60 rounded-md cursor-pointer"
                        >
                          {isBusy ? 'Removing…' : 'Confirm remove'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmRevokeUid(null)}
                          className="px-3 py-1.5 text-[12px] font-semibold text-[#475569] border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md cursor-pointer"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        {!isPendingStaff && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => runMemberAction(m, m.active ? 'suspend' : 'resume')}
                            className="px-3 py-1.5 text-[12px] font-semibold text-[#475569] border border-[#CBD5E1] hover:bg-[#F8FAFC] disabled:opacity-60 rounded-md cursor-pointer"
                          >
                            {isBusy ? 'Saving…' : m.active ? 'Suspend' : 'Restore'}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmRevokeUid(m.uid)}
                          className="px-3 py-1.5 text-[12px] font-semibold text-[#B91C1C] border border-[#FECACA] hover:bg-[#FEF2F2] disabled:opacity-60 rounded-md cursor-pointer"
                        >
                          {isPendingStaff ? 'Revoke invite' : 'Revoke access'}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Desktop table layout with horizontal scroll fallback */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] font-medium text-[#64748B]">
                <th className="py-3 px-4">Employee</th>
                <th className="py-3 px-4">Role & Scope</th>
                <th className="py-3 px-3">Invitation</th>
                <th className="py-3 px-3">Status</th>
                {isAdmin && <th className="py-3 px-4 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-[13px]">
              {members.map(m => {
                const isSelf = Boolean(currentUserUid && m.uid === currentUserUid);
                const isProtectedOwner = Boolean(
                  m.isSystemOwner ||
                  m.role === 'admin' ||
                  m.roleId === 'admin' ||
                  m.role === 'system_owner',
                );
                const isPendingStaff = m.role === 'staff_pending' || m.invitationStatus === 'pending';
                const isConfirmingRevoke = confirmRevokeUid === m.uid;
                const isBusy = busyUid === m.uid;
                return (
                  <tr key={m.uid}>
                    <td className="py-3.5 px-4">
                      <p className="font-semibold text-[#0F172A]">
                        {m.displayName}
                        {isSelf && <span className="ml-2 text-[11px] font-medium text-[#1D4ED8]">(You)</span>}
                      </p>
                      <p className="text-[12px] text-[#64748B] break-all">{m.email}</p>
                    </td>
                    <td className="py-3.5 px-4">
                      <p className="font-medium text-[#334155]">{m.roleName}</p>
                      <p className="text-[12px] text-[#64748B]">Scope: {scopeLabel(m.agentTypeScope)}</p>
                    </td>
                    <td className="py-3.5 px-3 text-[#475569] capitalize">{m.invitationStatus}</td>
                    <td className="py-3.5 px-3"><StatusText value={m.active ? 'active' : 'suspended'} /></td>
                    {isAdmin && (
                      <td className="py-3.5 px-4 text-right">
                        {isProtectedOwner ? (
                          <span className="text-[12px] font-medium text-[#64748B]">
                            {isSelf ? 'System Owner (You)' : 'System Owner'}
                          </span>
                        ) : isSelf ? (
                          <span className="text-[12px] font-medium text-[#64748B]">Current account</span>
                        ) : isConfirmingRevoke ? (
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => runMemberAction(m, 'revoke')}
                              className="px-2.5 py-1.5 text-[12px] font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] disabled:opacity-60 rounded-md cursor-pointer"
                            >
                              {isBusy ? 'Removing…' : 'Confirm remove'}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmRevokeUid(null)}
                              className="px-2.5 py-1.5 text-[12px] font-semibold text-[#475569] border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {!isPendingStaff && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => runMemberAction(m, m.active ? 'suspend' : 'resume')}
                                className="px-2.5 py-1.5 text-[12px] font-semibold text-[#475569] border border-[#CBD5E1] hover:bg-[#F8FAFC] disabled:opacity-60 rounded-md cursor-pointer"
                              >
                                {isBusy ? 'Saving…' : m.active ? 'Suspend' : 'Restore'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmRevokeUid(m.uid)}
                              className="px-2.5 py-1.5 text-[12px] font-semibold text-[#B91C1C] border border-[#FECACA] hover:bg-[#FEF2F2] disabled:opacity-60 rounded-md cursor-pointer"
                            >
                              {isPendingStaff ? 'Revoke invite' : 'Revoke access'}
                            </button>
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold text-[#0F172A]">Role permission templates</h2>
            <p className="text-[12.5px] text-[#64748B]">Built-in roles are read-only; create custom templates for specific teams and scopes.</p>
          </div>
          {canEditRoles && !showRoleEditor && (
            <button
              type="button"
              onClick={openCreateRole}
              className="px-4 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg whitespace-nowrap cursor-pointer"
            >
              Create custom role
            </button>
          )}
        </div>

        {canEditRoles && showRoleEditor && (
          <form onSubmit={handleSaveRole} className="p-5 bg-[#F8FAFC] border border-[#CBD5E1] rounded-xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14px] font-semibold text-[#0F172A]">
                {editingRoleId ? `Edit custom role: ${editingRoleId}` : 'New custom role template'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowRoleEditor(false);
                  setEditingRoleId(null);
                }}
                className="text-[12.5px] font-medium text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                Cancel
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="block">
                <span className="block text-[11px] font-medium text-[#64748B] mb-1">Role name</span>
                <input
                  required
                  minLength={2}
                  maxLength={80}
                  value={roleForm.name}
                  onChange={e => {
                    const name = e.target.value;
                    setRoleForm(prev => ({
                      ...prev,
                      name,
                      id: editingRoleId || roleIdTouched ? prev.id : slugifyRoleId(name),
                    }));
                  }}
                  placeholder="e.g. Regional Reviewer"
                  className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
                />
              </label>
              <label className="block">
                <span className="block text-[11px] font-medium text-[#64748B] mb-1">Role ID</span>
                <input
                  required
                  disabled={Boolean(editingRoleId)}
                  value={roleForm.id}
                  onChange={e => {
                    setRoleIdTouched(true);
                    setRoleForm(prev => ({ ...prev, id: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '_') }));
                  }}
                  placeholder="regional_reviewer"
                  className="w-full px-3 py-2 text-[13px] font-mono border border-[#CBD5E1] rounded-lg bg-white disabled:bg-[#E2E8F0] disabled:text-[#64748B]"
                />
              </label>
              <label className="block">
                <span className="block text-[11px] font-medium text-[#64748B] mb-1">Programme scope</span>
                <select
                  value={roleForm.agentTypeScope}
                  onChange={e => setRoleForm(prev => ({ ...prev, agentTypeScope: e.target.value as 'all' | 'csc' | 'sales' }))}
                  className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
                >
                  <option value="all">All programmes</option>
                  <option value="csc">Freelance Agent only</option>
                  <option value="sales">Freelance Sales Rep only</option>
                </select>
              </label>
              <label className="block">
                <span className="block text-[11px] font-medium text-[#64748B] mb-1">Lead visibility</span>
                <select
                  value={roleForm.leadScope}
                  onChange={e => setRoleForm(prev => ({ ...prev, leadScope: e.target.value as 'all' | 'assigned' }))}
                  className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
                >
                  <option value="assigned">Assigned leads only</option>
                  <option value="all">All leads in scope</option>
                </select>
              </label>
            </div>

            <label className="block">
              <span className="block text-[11px] font-medium text-[#64748B] mb-1">Description</span>
              <input
                required
                maxLength={300}
                value={roleForm.description}
                onChange={e => setRoleForm(prev => ({ ...prev, description: e.target.value }))}
                placeholder="Describe what employees with this role should access."
                className="w-full px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg bg-white"
              />
            </label>

            <div className="space-y-3">
              <p className="text-[12px] font-semibold text-[#0F172A]">Permissions</p>
              {groupedCatalog.length === 0 ? (
                <p className="text-[12.5px] text-[#64748B]">Permission catalog is unavailable right now. Refresh the page and try again.</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {groupedCatalog.map(group => (
                    <div key={group.group} className="bg-white border border-[#E2E8F0] rounded-lg p-3.5 space-y-2">
                      <p className="text-[11.5px] font-semibold uppercase tracking-wide text-[#475569]">{group.group}</p>
                      <div className="space-y-2">
                        {group.items.map(item => (
                          <label key={item.id} className="flex items-start gap-2.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(roleForm.permissions[item.id])}
                              onChange={() => togglePermission(item.id)}
                              className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8] cursor-pointer"
                            />
                            <span className="block leading-tight">
                              <span className="block text-[12.5px] font-medium text-[#0F172A]">{item.label}</span>
                              <span className="block text-[11px] text-[#64748B]">{item.description}</span>
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowRoleEditor(false);
                  setEditingRoleId(null);
                }}
                className="px-4 py-2 text-[13px] font-semibold text-[#475569] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingRole || groupedCatalog.length === 0}
                className="px-4 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {savingRole ? 'Saving…' : editingRoleId ? 'Save role changes' : 'Create role'}
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {roles.map(role => (
            <div key={role.id} className="p-4 border border-[#E2E8F0] rounded-lg">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-[#0F172A]">{role.name}</h3>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-[#64748B]">
                    {role.builtIn ? 'built-in' : 'custom'} · {scopeLabel(role.agentTypeScope)}
                    {role.leadScope ? ` · leads: ${role.leadScope}` : ''}
                  </span>
                  {canEditRoles && !role.builtIn && (
                    <button
                      type="button"
                      onClick={() => openEditRole(role)}
                      className="px-2.5 py-1 text-[11.5px] font-semibold text-[#1D4ED8] border border-[#BFDBFE] hover:bg-[#EFF6FF] rounded-md cursor-pointer"
                    >
                      Edit
                    </button>
                  )}
                </div>
              </div>
              <p className="mt-1 text-[12px] text-[#64748B]">{role.description}</p>
              <p className="mt-2.5 text-[11.5px] font-mono text-[#334155]">
                {Object.entries(role.permissions)
                  .filter(([, v]) => v)
                  .map(([k]) => k)
                  .join(' · ')}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function QuestionsPanel({
  questions,
  isAdmin,
  onAdded,
  onToggled,
  onToast,
}: {
  questions: VerificationQuestion[];
  isAdmin: boolean;
  onAdded: (q: VerificationQuestion) => void;
  onToggled: (q: VerificationQuestion) => void;
  onToast: (msg: string) => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [optionsText, setOptionsText] = useState('');

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const options = optionsText.split(',').map(s => s.trim()).filter(Boolean);
    if (options.length < 2) {
      onToast('Enter at least 2 comma-separated answer options.');
      return;
    }
    try {
      const res = await bfsApi.addQuestion({ prompt, options });
      onAdded(res.question);
      setPrompt('');
      setOptionsText('');
      onToast('Added telephone verification question.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not add question.');
    }
  }

  async function toggle(id: string) {
    try {
      const res = await bfsApi.toggleQuestion(id);
      onToggled(res.question);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Toggle failed.');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[26px] font-bold tracking-[-0.02em] text-[#0F172A]">Call verification questions</h1>
        <p className="mt-1 text-[14px] text-[#64748B]">Configure structured questions and answer choices shown during quick customer verification calls.</p>
      </div>

      {isAdmin && (
        <form onSubmit={handleAdd} className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-3">
          <input
            required
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            placeholder="Question prompt (e.g. Is applicant salaried with bank credit?)"
            className="w-full px-3 py-2 text-[14px] border border-[#CBD5E1] rounded-lg"
          />
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              required
              value={optionsText}
              onChange={e => setOptionsText(e.target.value)}
              placeholder="Comma-separated options (e.g. Bank credit, Cash salary, Self-employed)"
              className="flex-1 px-3 py-2 text-[13px] border border-[#CBD5E1] rounded-lg"
            />
            <button type="submit" className="px-4 py-2 text-[13px] font-semibold text-white bg-[#1D4ED8] rounded-lg cursor-pointer">
              Add question
            </button>
          </div>
        </form>
      )}

      <div className="bg-white border border-[#E2E8F0] rounded-xl divide-y divide-[#E2E8F0]">
        {questions.map(q => (
          <div key={q.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-[14px] font-semibold text-[#0F172A]">
                <span className="font-mono text-[#94A3B8] mr-2">0{q.order}.</span>
                {q.prompt}
              </p>
              <p className="mt-1 text-[12px] text-[#64748B]">Options: {q.options.join(' · ')}</p>
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={() => toggle(q.id)}
                className="px-3 py-1.5 text-[12px] font-semibold text-[#475569] border border-[#CBD5E1] rounded-md whitespace-nowrap cursor-pointer"
              >
                {q.active ? 'Disable' : 'Enable'}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
