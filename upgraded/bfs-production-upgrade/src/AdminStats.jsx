import React,{useEffect,useState} from 'react';
import {apiRequest} from './firebase';

export default function AdminStats() {
  const [data,setData]=useState(null);
  useEffect(()=>{apiRequest('admin-dashboard-summary').then(setData).catch(e=>console.error('Admin stats',e));},[]);
  if(!data)return <div className="bfs-admin-stats-loading">Loading agent and payment statistics…</div>;

  const rows=[
    ['Digital Seva Partners',data.totalCscAgents??0],
    ['Banking Sales Representatives',data.totalSalesAgents??0],
    ['All agent profiles',data.totalAgents],
    ['Pending Applications',data.pendingApplications],
    ['Approved Applications',data.approvedApplications],
    ['Rejected Applications',data.rejectedApplications],
    ['Successful Website Payments',data.paidPayments],
    ['External Payment Links',data.externalLinkCount??0],
  ];
  const environmentLabel=data.environment==='production'?'Live':'Sandbox';

  return <div className="bfs-admin-stats">
    {rows.map(([label,value])=><div key={label}><small>{label}</small><b>{value}</b></div>)}
    <div>
      <small>Collected application payments <span className={'bfs-app-status '+(data.environment==='production'?'approved':'')}>{environmentLabel}</span></small>
      <b>₹{Number(data.totalRegistrationRevenue||0).toLocaleString('en-IN')}</b>
      <small>Website: ₹{Number(data.internalRegistrationRevenue||0).toLocaleString('en-IN')} · External links: ₹{Number(data.externalRegistrationRevenue||0).toLocaleString('en-IN')}</small>
    </div>
  </div>;
}
