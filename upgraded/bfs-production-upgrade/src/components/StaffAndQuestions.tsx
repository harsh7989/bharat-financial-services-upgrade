import { useState } from 'react';
import { bfsApi } from '../api/client';
import { StatusText } from './StatusText';
import type { StaffMember, StaffRoleTemplate, VerificationQuestion } from '../types/bfs';

export function StaffPanel({
  roles,
  members,
  isAdmin,
  onMemberAdded,
  onMemberToggled,
  onToast,
}: {
  roles: StaffRoleTemplate[];
  members: StaffMember[];
  isAdmin: boolean;
  onMemberAdded: (member: StaffMember) => void;
  onMemberToggled: (member: StaffMember) => void;
  onToast: (msg: string) => void;
}) {
  const [invite, setInvite] = useState({ displayName: '', email: '', roleId: roles[0]?.id || 'operations_manager' });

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

  async function toggle(uid: string) {
    try {
      const res = await bfsApi.toggleStaffMember(uid);
      onMemberToggled(res.member);
      onToast(`${res.member.displayName} is now ${res.member.active ? 'active' : 'suspended'}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update staff access.');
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
                <option key={r.id} value={r.id}>{r.name} ({r.agentTypeScope})</option>
              ))}
            </select>
          </label>
          <button type="submit" className="px-4 py-2 text-[13px] font-semibold text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg cursor-pointer">
            Invite employee
          </button>
        </form>
      )}

      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-[12px] font-medium text-[#64748B]">
              <th className="py-3 px-5">Employee</th>
              <th className="py-3 px-4">Role & Scope</th>
              <th className="py-3 px-4">Invitation</th>
              <th className="py-3 px-4">Status</th>
              {isAdmin && <th className="py-3 px-5 text-right">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E2E8F0] text-[13px]">
            {members.map(m => (
              <tr key={m.uid}>
                <td className="py-3.5 px-5">
                  <p className="font-semibold text-[#0F172A]">{m.displayName}</p>
                  <p className="text-[12px] text-[#64748B]">{m.email}</p>
                </td>
                <td className="py-3.5 px-4">
                  <p className="font-medium text-[#334155]">{m.roleName}</p>
                  <p className="text-[12px] text-[#64748B]">Scope: {m.agentTypeScope}</p>
                </td>
                <td className="py-3.5 px-4 text-[#475569] capitalize">{m.invitationStatus}</td>
                <td className="py-3.5 px-4"><StatusText value={m.active ? 'active' : 'suspended'} /></td>
                {isAdmin && (
                  <td className="py-3.5 px-5 text-right">
                    <button
                      type="button"
                      onClick={() => toggle(m.uid)}
                      className="px-3 py-1.5 text-[12px] font-semibold text-[#475569] border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-md cursor-pointer"
                    >
                      {m.active ? 'Revoke access' : 'Restore'}
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="bg-white border border-[#E2E8F0] rounded-xl p-6">
        <h2 className="text-[16px] font-semibold text-[#0F172A] mb-4">Built-in role permission matrix</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {roles.map(role => (
            <div key={role.id} className="p-4 border border-[#E2E8F0] rounded-lg">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-[#0F172A]">{role.name}</h3>
                <span className="font-mono text-[11px] text-[#64748B]">scope: {role.agentTypeScope}</span>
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
