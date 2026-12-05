import React, { useEffect, useState } from 'react';
import { apiRequest } from './firebase';
import { RefreshCw, UserRound, ShieldCheck, Ban, RotateCcw } from 'lucide-react';

export default function AdminAgents({ onToast }) {
  const [items, setItems] = useState([]);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [busyUid, setBusyUid] = useState('');

  async function load() {
    setLoading(true);
    try {
      const result = await apiRequest('admin-list-agents');
      setItems(result.items || []);
    } catch (error) {
      onToast(error.message || 'Could not load agents.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function changeStatus(item) {
    const action = item.status === 'active' ? 'suspend' : 'reactivate';
    const label = action === 'suspend' ? 'suspend' : 'reactivate';
    const reason = window.prompt(
      action === 'suspend' ? 'Enter the reason for suspending this agent:' : 'Enter the reason for reactivating this agent:'
    );
    if (!reason?.trim()) return;
    if (!window.confirm(
      action === 'suspend'
        ? `Suspend ${item.name}? Their account will be disabled and access revoked.`
        : `Reactivate ${item.name}? They will be able to sign in again.`
    )) return;

    setBusyUid(item.uid);
    try {
      const result = await apiRequest('admin-manage-agent', {
        method: 'POST',
        body: { uid: item.uid, action, reason: reason.trim() },
      });
      onToast(`${item.name} has been ${result.status}.`);
      await load();
    } catch (error) {
      onToast(error.message || `Could not ${label} this agent.`);
    } finally {
      setBusyUid('');
    }
  }

  const filtered = items.filter(item => filter === 'all' || item.status === filter);

  return <div className="bfs-admin-applications">
    <div className="page-heading">
      <div>
        <div className="eyebrow dark">AGENT MANAGEMENT</div>
        <h1>Agents</h1>
        <p>Manage CSC and sales agent access. Suspended agents cannot use the workspace.</p>
      </div>
      <button className="secondary-btn" onClick={load} disabled={loading}>
        <RefreshCw size={15}/> Refresh
      </button>
    </div>

    <div className="bfs-application-filters">
      <select value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="all">All agents</option>
        <option value="active">Active</option>
        <option value="suspended">Suspended</option>
      </select>
      <span>{filtered.length} of {items.length} agents · Maximum 200 listed</span>
    </div>

    {loading && !items.length
      ? <div className="empty-state">Loading agents…</div>
      : filtered.length === 0
        ? <div className="empty-state">
            <UserRound size={26}/><b>No agents found</b>
            <span>CSC and sales agents assigned an agent role will appear here.</span>
          </div>
        : filtered.map(item => <article className="bfs-applicant-row" key={item.uid}>
            <div className="bfs-applicant-head">
              <div>
                <h3>{item.name}</h3>
                <small className="bfs-agent-uid">{item.email || 'No email'} · UID: {item.uid}</small>
              </div>
              <span className={`bfs-app-status ${item.status}`}>{item.status}</span>
            </div>
            <div className="bfs-applicant-details">
              <span><UserRound size={14}/>{(item.agentType || 'unknown').toUpperCase()} agent</span>
              <span><ShieldCheck size={14}/>{item.agentId || 'No Agent ID assigned'}</span>
              {item.authAccountMissing && <span>Firebase Auth account not found</span>}
            </div>
            <div className="bfs-agent-actions">
              {item.status === 'active'
                ? <button
                    type="button"
                    className="bfs-agent-suspend"
                    disabled={busyUid === item.uid || item.authAccountMissing}
                    onClick={() => changeStatus(item)}
                  >
                    <Ban size={15}/>{busyUid === item.uid ? 'Updating…' : 'Suspend agent'}
                  </button>
                : <button
                    type="button"
                    className="bfs-agent-reactivate"
                    disabled={busyUid === item.uid || item.authAccountMissing}
                    onClick={() => changeStatus(item)}
                  >
                    <RotateCcw size={15}/>{busyUid === item.uid ? 'Updating…' : 'Reactivate agent'}
                  </button>}
            </div>
          </article>)}
  </div>;
}
