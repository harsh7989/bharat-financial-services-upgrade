import React,{useEffect,useState} from 'react';
import {apiRequest} from './firebase';

export default function AdminStats() {
  const [data,setData] = useState(null);

  useEffect(() => {
    apiRequest('admin-dashboard-summary')
      .then(setData)
      .catch(e => console.error('Admin stats',e));
  }, []);

  if (!data) return <div className="bfs-admin-stats-loading">Loading agent and payment statistics…</div>;

  const rows = [
    ['CSC Agents',data.totalAgents],
    ['Pending Applications',data.pendingApplications],
    ['Approved Applications',data.approvedApplications],
    ['Rejected Applications',data.rejectedApplications],
    ['Successful Payments',data.paidPayments],
  ];
  const environmentLabel = data.environment === 'production' ? 'Live' : 'Sandbox';

  return <div className="bfs-admin-stats">
    {rows.map(([label,value]) => <div key={label}><small>{label}</small><b>{value}</b></div>)}
    <div>
      <small>
        Registration Revenue
        <span className={`bfs-app-status ${data.environment==='production'?'approved':''}`}>{environmentLabel}</span>
      </small>
      <b>₹{Number(data.totalRegistrationRevenue||0).toLocaleString('en-IN')}</b>
    </div>
  </div>;
}
