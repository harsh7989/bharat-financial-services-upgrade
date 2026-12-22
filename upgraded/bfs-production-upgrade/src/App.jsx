import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Activity, ArrowDownLeft, ArrowUpRight, Bell, BriefcaseBusiness, CarFront, Check, ChevronDown, CircleHelp, Clock3, FileText, Filter, Home, IndianRupee, LayoutDashboard, LogOut, Menu, Plus, Search, ShieldCheck, SlidersHorizontal, UserRound, Users, X, Building2, Phone, MapPin, CalendarDays, MessageSquare, Wallet, TrendingUp} from 'lucide-react';
import {firebaseEnabled, watchAuth, loginWithEmail, logoutUser, subscribeLeads, subscribeNotifications, markNotificationRead, writeLead, patchLead, apiRequest} from './firebase';
import LeadTools from './LeadTools';
import AgentApplication, {ApplicantPortal} from './AgentApplication';
import AdminApplications from './AdminApplications';
import AdminAgents from './AdminAgents';
import AdminPayments from './AdminPayments';
import AdminStats from './AdminStats';
import VerificationQuestionManager from './VerificationQuestionManager';
import AccountAccessGate from './AccountAccessGate';
import StaffAccess from './StaffAccess';

const LOANS=['Home Loan','Personal Loan','Loan Against Property','New Car Loan','Used Car Loan'];
const STATUSES=['New','Contacted','Processing','Approved','Rejected'];
const money=n=>'₹'+Number(n||0).toLocaleString('en-IN');
const date=n=>new Date(n).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});
const time=n=>new Date(n).toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});

function Status({value}){return <span className={'status '+value.toLowerCase()}><i/>{value}</span>}
function Logo(){return <div className="brand-mark"><div className="brand-icon"><Building2 size={21}/></div><div><b>Bharat Financial</b><small>SERVICES · LEAD DESK</small></div></div>}
function App(){
 const [user,setUser]=useState(null);
 const [authLoading,setAuthLoading]=useState(true);
 const [leads,setLeads]=useState([]);
 const [leadsReady,setLeadsReady]=useState(false);
 const [events,setEvents]=useState([]);
 const [login,setLogin]=useState({username:'',password:''}); const [error,setError]=useState('');
 const [view,setView]=useState('overview'); const [selected,setSelected]=useState(null);
 const [internalNotes,setInternalNotes]=useState('');
 const [internalNotesLoading,setInternalNotesLoading]=useState(false);
 const [internalNotesError,setInternalNotesError]=useState('');
 const [query,setQuery]=useState(''); const [statusFilter,setStatusFilter]=useState('All statuses'); const [agentFilter,setAgentFilter]=useState('All agents'); const [loanFilter,setLoanFilter]=useState('All loan types');
 const [showForm,setShowForm]=useState(false); const [noticeOpen,setNoticeOpen]=useState(false); const [unread,setUnread]=useState(0); const [mobileNav,setMobileNav]=useState(false); const [applyOpen,setApplyOpen]=useState(()=>{const p=new URLSearchParams(window.location.search);return p.get('apply')==='1'?(p.get('agentType')==='sales'?'sales':'csc'):'';}); const [startApplicantFlow,setStartApplicantFlow]=useState(false);
 const [form,setForm]=useState({name:'',mobile:'',alt:'',loan:LOANS[0],amount:'',city:'',state:'Uttar Pradesh',employment:'Salaried',income:'',remarks:''});
 const [saving,setSaving]=useState(false); const [toast,setToast]=useState('');
 const authIdentityRef=useRef(null);
 const leadCreateRequestRef=useRef({fingerprint:'',key:''});
 const setApplicationOpen=agentType=>{
  const nextUrl=new URL(window.location.href);
  if(agentType){nextUrl.searchParams.set('apply','1');nextUrl.searchParams.set('agentType',agentType);}
  else{nextUrl.searchParams.delete('apply');nextUrl.searchParams.delete('agentType');}
  window.history.replaceState({},'',`${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`);
  setApplyOpen(agentType||'');
 };
 const leaveApplication=async()=>{await logoutUser();setUser(null);setSelected(null);setView('overview');setStartApplicantFlow(false);setApplicationOpen('');};
 const can=permission=>user?.rawRole==='admin'||user?.permissions?.includes(permission);
 useEffect(()=>watchAuth(next=>{
  const nextIdentity=next?{uid:next.uid,rawRole:next.rawRole}:null;
  const previous=authIdentityRef.current;
  const identityChanged=previous?.uid!==nextIdentity?.uid||previous?.rawRole!==nextIdentity?.rawRole;
  authIdentityRef.current=nextIdentity;
  if(identityChanged){setLeads([]);setSelected(null);setLeadsReady(false);}
  setUser(next);
  setAuthLoading(false);
  if(!next){
   setSelected(null);setLeads([]);setEvents([]);setStartApplicantFlow(false);
   if(previous)setView('overview');
  }else if(identityChanged&&['admin','agent','staff'].includes(next.rawRole)){
   setView('overview');setStartApplicantFlow(false);setApplicationOpen('');
  }else if(identityChanged&&next.rawRole==='applicant'){
   setView('applicant');setStartApplicantFlow(false);setApplicationOpen('');
  }
 },e=>{console.error('Authentication error',e);setError(e.message);setAuthLoading(false);}),[]);
 useEffect(()=>{
  if(!selected?.id||!can('leads.internal_notes')){
   setInternalNotes('');
   setInternalNotesLoading(false);
   setInternalNotesError('');
   return;
  }

  let active=true;
  setInternalNotes('');
  setInternalNotesError('');
  setInternalNotesLoading(true);

  apiRequest('get-lead-internal-notes',{query:{leadId:selected.id}})
   .then(result=>{
    if(active)setInternalNotes(typeof result.internal==='string'?result.internal:'');
   })
   .catch(error=>{
    if(active){
     setInternalNotesError('Could not load admin-only notes. Close and reopen this lead to retry.');
     setToast(error.message||'Could not load internal notes.');
    }
   })
   .finally(()=>{
    if(active)setInternalNotesLoading(false);
   });

  return ()=>{active=false;};
 },[selected?.id,user?.uid,user?.permissions]);
 useEffect(()=>{if(!user||!['admin','agent','staff'].includes(user.rawRole))return;return subscribeLeads(user,data=>{setLeads(data);setLeadsReady(true);},e=>{console.error('Lead subscription error',e);setLeadsReady(true);const code=typeof e?.code==='string'?e.code:'unknown';if(user.rawRole==='staff')setLeads([]);if(code==='permission-denied'||e?.status===401||e?.status===403){if(user.rawRole==='admin')setToast('The lead list could not be refreshed. Please try again.');else if(user.rawRole==='staff')setToast('Your staff access changed. Please sign in again.');return;}const detail=code==='failed-precondition'?'The lead list could not be refreshed. Please try again later.':'The lead list is temporarily unavailable. Please try again later.';setToast(detail);});},[user?.uid,user?.rawRole,user?.permissions]);
 useEffect(()=>{if(!user||!['admin','agent','staff'].includes(user.rawRole))return;return subscribeNotifications(user,data=>{setEvents(data);setUnread(data.filter(x=>!x.read).length);},e=>console.error('Notification subscription error',e));},[user?.uid,user?.rawRole]);
 useEffect(()=>{if(!selected&&leads.length){const match=window.location.hash.match(/^#lead=(.+)$/);if(match){const lead=leads.find(x=>x.id===decodeURIComponent(match[1]));if(lead)setSelected(lead);}}},[leads,selected]);
 useEffect(()=>{
  // A server-confirmed workspace list is the authority for whether the
  // currently open lead is still accessible to this employee.
  if(!leadsReady||!selected?.id)return;
  if(!leads.some(lead=>lead.id===selected.id)){
   setSelected(null);
   setInternalNotes('');
   setInternalNotesLoading(false);
   setInternalNotesError('');
  }
 },[leads,leadsReady,selected?.id]);
 useEffect(()=>{
  if(!selected?.id)return;
  const latest=leads.find(x=>x.id===selected.id);
  if(!latest)return;
  const oldPayment=selected.externalPayment||null;
  const newPayment=latest.externalPayment||null;
  if(oldPayment?.linkId!==newPayment?.linkId||oldPayment?.status!==newPayment?.status||oldPayment?.amountPaid!==newPayment?.amountPaid){
   setSelected(prev=>prev?.id===latest.id?{...prev,...latest}:prev);
  }
 },[leads,selected?.id,selected?.externalPayment?.linkId,selected?.externalPayment?.status,selected?.externalPayment?.amountPaid]);
 useEffect(()=>{if(toast){const t=setTimeout(()=>setToast(''),3200);return()=>clearTimeout(t)}},[toast]);
 const logIn=async e=>{e.preventDefault();setError('');try{await loginWithEmail(login.username,login.password);setView('overview');}catch(e){setError(e.code==='auth/invalid-credential'?'Email or password is incorrect.':e.message||'Unable to sign in.');}};
 const logout=async()=>{try{await logoutUser();setUser(null);setSelected(null);setView('overview');setStartApplicantFlow(false);setApplicationOpen('');}catch(e){setToast(e.message);}};
 const addLead=async e=>{
  e.preventDefault();
  if(!/^[6-9]\d{9}$/.test(form.mobile)){setToast('Enter a valid 10-digit Indian mobile number.');return}
  if(form.alt&&!/^[6-9]\d{9}$/.test(form.alt)){setToast('Alternate mobile number must be 10 digits.');return}
  const payload={...form,name:form.name.trim(),amount:Number(form.amount),income:Number(form.income)||0};
  const fingerprint=JSON.stringify(payload);
  if(leadCreateRequestRef.current.fingerprint!==fingerprint){
   const randomId=window.crypto?.randomUUID?.()||('lead-'+Date.now()+'-'+Math.random().toString(36).slice(2));
   leadCreateRequestRef.current={fingerprint,key:randomId};
  }
  setSaving(true);
  try{
   await writeLead({...payload,idempotencyKey:leadCreateRequestRef.current.key});
   leadCreateRequestRef.current={fingerprint:'',key:''};
   setSaving(false);setShowForm(false);
   setForm({name:'',mobile:'',alt:'',loan:LOANS[0],amount:'',city:'',state:'Uttar Pradesh',employment:'Salaried',income:'',remarks:''});
   setToast('Lead submitted successfully.');setView('leads');
  }catch(err){setSaving(false);setToast(err.message||'Lead could not be submitted.');}
 };
 const updateLead=async(id,patch)=>{try{
  await patchLead(id,patch);
  const {internal,...visiblePatch}=patch;
  if(internal!==undefined)setInternalNotes(internal);
  setSelected(prev=>prev?.id===id?{...prev,...visiblePatch}:prev);
  setToast('Lead updated successfully.');
 }catch(e){setToast(e.message||'Lead update failed.');}};

 const myLeads=leads;
 const visible=leads;
 const filtered=visible.filter(l=>(!query||`${l.name} ${l.mobile} ${l.id}`.toLowerCase().includes(query.toLowerCase()))&&(statusFilter==='All statuses'||l.status===statusFilter)&&(agentFilter==='All agents'||(agentFilter==='Banking Sales Representative'?(l.agentType==='sales'||l.agent==='Sales'):(l.agentType!=='sales'&&l.agent!=='Sales')))&&(loanFilter==='All loan types'||l.loan===loanFilter));
 const count=s=>visible.filter(l=>l.status===s).length;
 const today=visible.filter(l=>new Date(l.date).toDateString()===new Date().toDateString()).length;
 const nav=[...(can('dashboard.read')?[{id:'overview',label:'Overview',icon:LayoutDashboard}]:[]),...(can('leads.read_all')||can('leads.read_assigned')?[{id:'leads',label:can('leads.read_all')?'All Leads':'Assigned Leads',icon:FileText}]:[]),...(can('leads.create')?[{id:'submit',label:'Submit a Lead',icon:Plus}]:[]),...(can('applications.read')?[{id:'applications',label:'Agent Applications',icon:Users}]:[]),...(can('payments.read')?[{id:'payments',label:'Payments',icon:Wallet}]:[]),...(can('verification.manage_questions')?[{id:'verification',label:'Verification Questions',icon:SlidersHorizontal}]:[]),...(can('staff.read')||can('staff.manage')||can('roles.manage')?[{id:'staff',label:'Staff & Permissions',icon:ShieldCheck}]:[]),...(user?.rawRole==='admin'?[{id:'agents',label:'Agents',icon:UserRound}]:[])];
 const openSubmit=()=>{setShowForm(false);setView('submit')};
 const markRead=async()=>{try{await Promise.all(events.filter(e=>!e.read&&e.id).map(e=>markNotificationRead(e.id)));setUnread(0);}catch(e){setToast(e.message);}};
 if(authLoading)return <div className="bfs-auth-loading">Loading secure workspace…</div>;
 if(!user){
  if(applyOpen)return <AgentApplication initialAgentType={applyOpen} onBack={()=>setApplicationOpen('')} onLogout={leaveApplication}/>;
  return <div className="login-page"><div className="login-left"><Logo/><div className="login-hero"><div className="eyebrow"><span/> FINANCIAL SERVICES · INDIA</div><h1>Every lead.<br/><em>One clear view.</em></h1><p>A smarter way to manage customer enquiries, agent submissions and your loan pipeline.</p><div className="hero-stats"><div><b>05</b><span>Loan products</span></div><div><b>24/7</b><span>Lead visibility</span></div><div><b>01</b><span>Unified workspace</span></div></div></div><div className="login-footer">© 2026 Bharat Financial Services <span>•</span> Built for better business</div></div><div className="login-right"><div className="login-card"><div className="mobile-logo"><Logo/></div><div className="login-heading"><span className="mini-icon"><ShieldCheck size={19}/></span><h2>Welcome back</h2><p>Sign in to your secure workspace.</p></div><form onSubmit={logIn} className="login-form"><label>Email address</label><div className="input-icon"><UserRound size={17}/><input type="email" autoComplete="username" value={login.username} onChange={e=>setLogin({...login,username:e.target.value})} placeholder="Enter your email" required/></div><label>Password</label><div className="input-icon"><ShieldCheck size={17}/><input type="password" autoComplete="current-password" value={login.password} onChange={e=>setLogin({...login,password:e.target.value})} placeholder="Enter your password" required/></div>{error&&<div className="error-text">{error}</div>}<button className="primary-btn full" type="submit">Sign in to dashboard <ArrowUpRight size={17}/></button></form><div className="bfs-apply-cta"><b>Join our agent partner programme</b><p>Apply as a Digital Seva Partner or Banking Sales Representative. Existing invited candidates can claim a record created by our team.</p><button className="secondary-btn" onClick={()=>setApplyOpen('csc')}>Apply as Digital Seva Partner <ArrowUpRight size={15}/></button><button className="secondary-btn" onClick={()=>setApplyOpen('sales')}>Apply as Banking Sales Representative <ArrowUpRight size={15}/></button></div><div className="secure-note"><ShieldCheck size={14}/> Secure sign-in · Firebase Authentication</div></div></div></div>;
 }
 if(user.rawRole==='applicant'&&startApplicantFlow)return <AgentApplication user={user} initialAgentType={user.role==='sales'?'sales':'csc'} onBack={()=>setStartApplicantFlow(false)} onLogout={logout}/>;
 if(user.rawRole==='applicant')return <ApplicantPortal user={user} onLogout={logout} onStartApplication={()=>setStartApplicantFlow(true)}/>;
 if(applyOpen&&user.rawRole==='unassigned')return <AgentApplication user={user} initialAgentType={applyOpen} onBack={()=>setApplicationOpen('')} onLogout={leaveApplication}/>;
 if(user.rawRole!=='admin'&&user.rawRole!=='agent'&&user.rawRole!=='staff')return <AccountAccessGate user={user} onLogout={logout}/>;;

 return <div className="app-shell">
 <aside className={'sidebar '+(mobileNav?'mobile-open':'')}><div className="side-top"><Logo/><button className="close-nav" onClick={()=>setMobileNav(false)}><X/></button></div><div className="workspace-label">WORKSPACE</div><nav>{nav.map(n=><button key={n.id} className={view===n.id?'active':''} onClick={()=>{n.id==='submit'?openSubmit():(setView(n.id),setSelected(null));setMobileNav(false)}}><n.icon size={18}/>{n.label}{n.id==='leads'&&<span className="nav-count">{visible.length}</span>}</button>)}</nav><div className="sidebar-bottom"><div className="help-card"><div className="help-icon"><CircleHelp size={18}/></div><b>Need a hand?</b><p>Lead access is controlled by your assigned account role.</p></div><div className="profile-mini"><div className="avatar">{user.name.split(' ').map(x=>x[0]).slice(0,2).join('')}</div><div><b>{user.name}</b><small>{user.label}</small></div><button onClick={logout} title="Logout"><LogOut size={17}/></button></div></div></aside>
 <main className="main-area"><header className="topbar"><button className="hamburger" onClick={()=>setMobileNav(true)}><Menu/></button><div className="breadcrumb">Workspace <span>/</span> <b>{view==='overview'?'Overview':view==='leads'?(user.role==='admin'?'All Leads':'My Leads'):view==='applications'?'Agent Applications':view==='payments'?'Payments':view==='verification'?'Verification Questions':view==='staff'?'Staff & Permissions':view==='agents'?'Agents':'Submit a Lead'}</b></div><div className="top-actions"><span className={'sync-pill '+(firebaseEnabled?'live':'local')}><i/>{firebaseEnabled?'Live Firestore':'Firebase unavailable'}</span><div className="notification-wrap"><button className="icon-btn" onClick={()=>setNoticeOpen(!noticeOpen)}><Bell size={19}/>{unread>0&&<i className="badge">{unread>9?'9+':unread}</i>}</button>{noticeOpen&&<div className="notification-panel"><div className="panel-head"><b>Notifications</b><button onClick={markRead}>Mark all read</button></div>{events.length?events.slice(0,7).map(ev=><div className={'notification-item '+(!ev.read?'unread':'')} key={ev.id}><span className="notif-dot"/><div><b>{ev.title}</b><p>{ev.message}</p><small>{time(ev.date)} · {ev.by}</small></div></div>):<div className="empty-small">No notifications yet.</div>}</div>}</div><div className="top-user"><div className="avatar">{user.name.split(' ').map(x=>x[0]).slice(0,2).join('')}</div><div><b>{user.name}</b><small>{user.label}</small></div><ChevronDown size={15}/></div></div></header>
 <div className="content">
 {view==='overview'&&<><div className="page-heading"><div><div className="eyebrow dark">YOUR BUSINESS AT A GLANCE</div><h1>{user.role==='admin'?'Good evening, '+user.name.split(' ')[0]:'Welcome back, '+user.name.split(' ')[0]} <span>✦</span></h1><p>{user.role==='admin'?'Here’s what’s happening across your loan lead pipeline today.':'Track your submitted leads and keep every customer enquiry moving.'}</p></div><button className="primary-btn" onClick={openSubmit}><Plus size={17}/> Submit new lead</button></div>
 <div className="metric-grid">{(user.role==='admin'?[['Total Leads',visible.length,'All enquiries received',Users,'blue'],['New Leads',count('New'),'Awaiting first contact',ArrowDownLeft,'purple'],['Pending Leads',count('Processing')+count('Contacted'),'In progress',Clock3,'orange'],['Approved Leads',count('Approved'),'Successfully approved',Check,'green'],['Rejected Leads',count('Rejected'),'Not proceeding',X,'red'],['Received Today',today,'Submitted today',TrendingUp,'teal']]:[['Total Leads',myLeads.length,'Your submitted enquiries',Users,'blue'],['New Leads',count('New'),'Awaiting first contact',ArrowDownLeft,'purple'],['Pending Leads',count('Processing')+count('Contacted'),'In progress',Clock3,'orange'],['Approved Leads',count('Approved'),'Successfully approved',Check,'green']]).map(([label,val,sub,Icon,color])=><div className="metric-card" key={label}><div className="metric-top"><span>{label}</span><i className={'metric-icon '+color}><Icon size={18}/></i></div><strong>{val}</strong><small>{sub}</small></div>)}</div>{user.role==='admin'&&<AdminStats/>}
 <div className="dashboard-grid"><section className="panel recent-panel"><div className="panel-title"><div><h3>{user.role==='admin'?'Recent leads':'Your recent leads'}</h3><p>Latest customer enquiries in your pipeline</p></div><button className="text-btn" onClick={()=>setView('leads')}>View all <ArrowUpRight size={15}/></button></div><LeadTable leads={[...visible].sort((a,b)=>b.date-a.date).slice(0,5)} onSelect={setSelected} compact/></section><section className="panel pipeline-panel"><div className="panel-title"><div><h3>Lead pipeline</h3><p>Current status distribution</p></div><SlidersHorizontal size={17} className="muted"/></div>{STATUSES.map((s,i)=>{const v=count(s),pct=visible.length?Math.round(v/visible.length*100):0;return <div className="pipeline-row" key={s}><div><span>{s}</span><b>{v}</b></div><div className="progress"><i className={'p'+i} style={{width:pct+'%'}}/></div></div>})}<div className="pipeline-foot"><span>Total active records</span><b>{visible.length}</b></div></section></div>
 <div className="bottom-banner"><div className="banner-icon"><Activity size={21}/></div><div><b>{firebaseEnabled?'Secure real-time Firestore connection':'Firebase configuration is missing'}</b><p>{firebaseEnabled?'Your visible leads are loaded from individually permissioned records.':'Set the Firebase web configuration before sign-in.'}</p></div><span className="banner-tag">{firebaseEnabled?'CONNECTED':'NOT CONFIGURED'}</span></div></>}
 {view==='leads'&&<><div className="page-heading"><div><div className="eyebrow dark">LEAD MANAGEMENT</div><h1>{user.role==='admin'?'All Leads':'My Leads'}</h1><p>{user.role==='admin'?'Review, track and manage every customer enquiry.':'A complete record of the enquiries you have submitted.'}</p></div><button className="primary-btn" onClick={openSubmit}><Plus size={17}/> Submit new lead</button></div><section className="panel table-panel"><div className="table-toolbar"><div className="search-box"><Search size={17}/><input placeholder="Search name, mobile or lead ID..." value={query} onChange={e=>setQuery(e.target.value)}/></div><div className="filters"><select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option>All statuses</option>{STATUSES.map(s=><option>{s}</option>)}</select>{can('leads.read_all')&&<select value={agentFilter} onChange={e=>setAgentFilter(e.target.value)}><option>All agents</option><option>Digital Seva Partner</option><option>Banking Sales Representative</option></select>}<select value={loanFilter} onChange={e=>setLoanFilter(e.target.value)}><option>All loan types</option>{LOANS.map(s=><option>{s}</option>)}</select></div></div><div className="table-caption"><span><b>{filtered.length}</b> leads found</span><span><Filter size={14}/> Filters update instantly</span></div><LeadTable leads={[...filtered].sort((a,b)=>b.date-a.date)} onSelect={setSelected}/>{filtered.length===0&&<div className="empty-state"><FileText size={26}/><b>No leads match your filters</b><span>Try changing your search or filters.</span></div>}</section></>}
 {view==='submit'&&<div className="form-page"><div className="page-heading"><div><div className="eyebrow dark">CUSTOMER ACQUISITION</div><h1>Submit a new lead</h1><p>Capture customer details and send the enquiry to the central team.</p></div></div><LeadForm form={form} setForm={setForm} onSubmit={addLead} saving={saving} onCancel={()=>setView('overview')}/></div>}
 {view==='applications'&&can('applications.read')&&<AdminApplications onToast={setToast} canCreate={can('applications.create')} canReview={can('applications.review')} canInvite={can('applications.invitations')} canReadFiles={can('files.read')} canUploadFiles={can('files.upload')} canDeleteFiles={can('files.delete')}/>}
 {view==='payments'&&can('payments.read')&&<AdminPayments onToast={setToast} canManageFees={can('payments.manage_fees')} canAttachExternal={can('payments.attach_external')} isSystemOwner={user?.rawRole==='admin'}/>}
 {view==='verification'&&can('verification.manage_questions')&&<><div className="page-heading"><div><div className="eyebrow dark">ADMIN SETTINGS</div><h1>Telephone verification</h1><p>Manage the questions and selectable answers used in customer calls.</p></div></div><VerificationQuestionManager onToast={setToast}/></>}
 {view==='staff'&&(can('staff.manage')||can('roles.manage'))&&<StaffAccess onToast={setToast}/>}{view==='agents'&&user.rawRole==='admin'&&<AdminAgents onToast={setToast}/>}
 </div></main>
 {selected&&<div className="drawer-backdrop" onClick={()=>setSelected(null)}><aside className="detail-drawer" onClick={e=>e.stopPropagation()}><div className="drawer-head"><div><span className="eyebrow dark">LEAD DETAILS</span><h2>{selected.name}</h2><small>{selected.id} · Submitted {date(selected.date)}</small></div><button className="icon-btn" onClick={()=>setSelected(null)}><X/></button></div><div className="drawer-body"><div className="detail-status"><span>Current status</span><Status value={selected.status}/></div><div className="detail-section"><h4>Customer information</h4><Detail label="Mobile number" value={selected.mobile} icon={Phone}/><Detail label="Alternate number" value={selected.alt||'Not provided'} icon={Phone}/><Detail label="Location" value={`${selected.city}, ${selected.state}`} icon={MapPin}/><Detail label="Employment" value={selected.employment}/><Detail label="Monthly income" value={selected.income?money(selected.income):'Not provided'} icon={Wallet}/></div><div className="detail-section"><h4>Loan requirement</h4><Detail label="Loan type" value={selected.loan} icon={BriefcaseBusiness}/><Detail label="Required amount" value={money(selected.amount)} icon={IndianRupee}/><Detail label="Customer remarks" value={selected.remarks||'No remarks'} icon={MessageSquare}/></div>{selected.externalPayment&&<div className="detail-section"><h4>Payment details</h4><Detail label="Provider" value={selected.externalPayment.provider==='youpi'?'YouPI PG':'Cashfree'} icon={Wallet}/><Detail label="Payment status" value={selected.externalPayment.status||'Pending'}/><Detail label="Amount received" value={money(selected.externalPayment.amountPaid)} icon={IndianRupee}/><Detail label="Expected amount" value={money(selected.externalPayment.expectedAmount)}/><Detail label="Amount comparison" value={selected.externalPayment.amountComparison||'Not compared'}/>{selected.externalPayment.linkId&&<Detail label="Cashfree Link ID" value={selected.externalPayment.linkId}/ >}{selected.externalPayment.paymentUrl&&<a href={selected.externalPayment.paymentUrl} target="_blank" rel="noopener noreferrer" className="text-btn">Open hosted payment link <ArrowUpRight size={15}/></a>}</div>}<div className="detail-section"><h4>Submission information</h4><Detail label="Submitted by" value={selected.submittedBy} icon={UserRound}/><Detail label="Creator role" value={selected.submittedByRole==='admin'||selected.agent==='Administrator'?'Administrator':selected.agentTypeLabel||(selected.agentType==='sales'||selected.agent==='Sales'?'Banking Sales Representative':'Digital Seva Partner (CSC VLE)')}/><Detail label="Submitted on" value={time(selected.date)} icon={CalendarDays}/></div>{(user.rawRole==='admin'||can('leads.update_all')||can('leads.update_assigned'))&&<div className="detail-section"><h4>Update lead status</h4><select className="full-select" value={selected.status} onChange={e=>updateLead(selected.id,{status:e.target.value})}>{STATUSES.map(s=><option key={s}>{s}</option>)}</select></div>}{(user.rawRole==='admin'||can('leads.internal_notes'))&&<div className="detail-section"><h4>Internal remarks</h4><textarea className="remarks-box" value={internalNotes} disabled={internalNotesLoading||!!internalNotesError} placeholder={internalNotesLoading?'Loading private notes...':'Add private notes...'} onChange={e=>setInternalNotes(e.target.value)} onBlur={e=>updateLead(selected.id,{internal:e.target.value})}/><small className="muted">{internalNotesError||(internalNotesLoading?'Loading private notes...':'Remarks are saved when you leave this field.')}</small></div>}<LeadTools lead={selected} user={user} onToast={setToast}/></div></aside></div>}
 {showForm&&<div className="modal-backdrop" onClick={()=>setShowForm(false)}><div className="modal-card" onClick={e=>e.stopPropagation()}><div className="modal-head"><div><span className="eyebrow dark">NEW ENQUIRY</span><h2>Submit customer lead</h2></div><button className="icon-btn" onClick={()=>setShowForm(false)}><X/></button></div><LeadForm form={form} setForm={setForm} onSubmit={addLead} saving={saving} onCancel={()=>setShowForm(false)}/></div></div>}
 {toast&&<div className="toast"><Check size={17}/>{toast}</div>}
 </div>
}
function Detail({label,value,icon:Icon}){return <div className="detail-line">{Icon&&<Icon size={16}/>}<div><small>{label}</small><b>{value}</b></div></div>}
function LeadTable({leads,onSelect,compact=false}){return <div className="table-scroll"><table><thead><tr><th>Customer</th><th>Loan type</th><th>Amount</th>{!compact&&<><th>Submitted by</th><th>Creator role</th><th>Date</th></>}<th>Status</th></tr></thead><tbody>{leads.map(l=><tr key={l.id} onClick={()=>onSelect(l)}><td><div className="customer-cell"><div className="customer-avatar">{l.name.split(' ').map(x=>x[0]).slice(0,2).join('')}</div><div><b>{l.name}</b><small>{l.mobile}</small></div></div></td><td>{l.loan}</td><td className="amount-cell">{money(l.amount)}</td>{!compact&&<><td>{l.submittedBy}</td><td><span className={'agent-tag '+l.agent.toLowerCase()}>{l.agent}</span></td><td>{date(l.date)}</td></>}<td><Status value={l.status}/></td></tr>)}</tbody></table></div>}
function LeadForm({form,setForm,onSubmit,saving,onCancel}){const change=(k,v)=>setForm(f=>({...f,[k]:v}));return <form className="lead-form" onSubmit={onSubmit}><div className="form-section-title"><span>01</span><div><b>Customer details</b><small>Basic contact and location information</small></div></div><div className="form-grid"><Field label="Customer full name" required><input value={form.name} onChange={e=>change('name',e.target.value)} placeholder="e.g. Ankit Sharma" required/></Field><Field label="Mobile number" required><input value={form.mobile} onChange={e=>change('mobile',e.target.value.replace(/\D/g,'').slice(0,10))} placeholder="10-digit mobile number" inputMode="numeric" pattern="[6-9][0-9]{9}" required/></Field><Field label="Alternate mobile number"><input value={form.alt} onChange={e=>change('alt',e.target.value.replace(/\D/g,'').slice(0,10))} placeholder="Optional 10-digit number" inputMode="numeric"/></Field><Field label="City" required><input value={form.city} onChange={e=>change('city',e.target.value)} placeholder="City" required/></Field><Field label="State" required><input value={form.state} onChange={e=>change('state',e.target.value)} required/></Field></div><div className="form-section-title"><span>02</span><div><b>Loan requirement</b><small>Understand the customer's financing needs</small></div></div><div className="form-grid"><Field label="Loan type" required><select value={form.loan} onChange={e=>change('loan',e.target.value)}>{LOANS.map(x=><option>{x}</option>)}</select></Field><Field label="Required loan amount (₹)" required><input type="number" min="10000" value={form.amount} onChange={e=>change('amount',e.target.value)} placeholder="e.g. 500000" required/></Field><Field label="Employment type" required><select value={form.employment} onChange={e=>change('employment',e.target.value)}>{['Salaried','Self-employed','Business'].map(x=><option>{x}</option>)}</select></Field><Field label="Monthly income (₹)"><input type="number" min="0" value={form.income} onChange={e=>change('income',e.target.value)} placeholder="Optional"/></Field></div><div className="form-section-title"><span>03</span><div><b>Additional information</b><small>Any useful context for the follow-up team</small></div></div><Field label="Customer remarks"><textarea value={form.remarks} onChange={e=>change('remarks',e.target.value)} placeholder="Add customer requirements, preferred call time, or other notes..." rows="3"/></Field><div className="form-actions"><span><ShieldCheck size={15}/> Customer information is protected by your assigned access role.</span><div><button type="button" className="secondary-btn" onClick={onCancel}>Cancel</button><button className="primary-btn" type="submit" disabled={saving}>{saving?'Submitting...':<><Plus size={16}/> Submit lead</>}</button></div></div></form>}
function Field({label,required,children}){return <label className="field"><span>{label}{required&&<i> *</i>}</span>{children}</label>}

export default App;
