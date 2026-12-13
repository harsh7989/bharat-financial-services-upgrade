import React,{useEffect,useState} from 'react';
import {apiRequest} from './firebase';
import {Check,RefreshCw,ShieldCheck,UserRound,Phone,MapPin,Clock3,XCircle,MessageSquare,FileText,Download,Eye,Trash2,Replace,Plus,Copy,KeyRound} from 'lucide-react';

const blankCandidate={
 agentType:'csc',fullName:'',fatherName:'',email:'',mobile:'',address:'',state:'Uttar Pradesh',
 district:'',city:'',pinCode:'',shopName:'',businessAddress:'',cscId:'',
 bankName:'',preferredTerritory:'',salesExperience:'',
};

export default function AdminApplications({onToast,canCreate=true,canReview=true,canInvite=true,canReadFiles=true,canUploadFiles=true,canDeleteFiles=true}){
 const [items,setItems]=useState([]);
 const [loading,setLoading]=useState(false);
 const [filter,setFilter]=useState('all');
 const [typeFilter,setTypeFilter]=useState('all');
 const [showCreate,setShowCreate]=useState(false);
 const [creating,setCreating]=useState(false);
 const [candidate,setCandidate]=useState({...blankCandidate});
 const [invitation,setInvitation]=useState(null);

 async function load(){
  setLoading(true);
  try{const result=await apiRequest('admin-agent-applications');setItems(result.items||[]);}
  catch(e){onToast(e.message);}
  finally{setLoading(false);}
 }
 useEffect(()=>{load();},[]);

 async function createCandidate(event){
  event.preventDefault();setCreating(true);setInvitation(null);
  try{
   const result=await apiRequest('admin-create-agent-application',{method:'POST',body:candidate});
   setInvitation(result);setCandidate({...blankCandidate});
   onToast('Candidate record created. Share the one-time invitation code securely with the candidate.');
   await load();
  }catch(e){
   onToast((e.message||'Could not create candidate record.')+(e.applicationId?' Existing application ID: '+e.applicationId:''));
  }finally{setCreating(false);}
 }

 async function copyInvitation(){
  if(!invitation?.claimCode)return;
  try{await navigator.clipboard.writeText(invitation.claimCode);onToast('Invitation code copied.');}
  catch{onToast('Copy is unavailable here. Select and copy the invitation code shown on screen.');}
 }

 async function reissueInvitation(item){
  if(!window.confirm('Issue a new invitation code for '+item.fullName+'? The previous code will stop working.'))return;
  try{
   const result=await apiRequest('admin-reset-agent-claim-code',{method:'POST',body:{applicationId:item.id}});
   setInvitation(result);setShowCreate(true);
   onToast('A new one-time invitation code has been issued. Share it securely with the candidate.');
   window.scrollTo({top:0,behavior:'smooth'});
  }catch(e){onToast(e.message);}
 }

 async function downloadDocument(item,file,preview=false){
  try{
   const result=await apiRequest('create-download-url',{query:{applicationId:item.id,fileId:file.fileId,preview:preview?'1':'0'}});
   const a=document.createElement('a');a.href=result.downloadUrl;a.target='_blank';a.rel='noopener noreferrer';a.click();
  }catch(e){onToast(e.message);}
 }
 async function removeDocument(item,file){
  if(!window.confirm('Delete '+file.fileName+' from this application?'))return;
  try{
   await apiRequest('delete-lead-file',{method:'DELETE',body:{applicationId:item.id,fileId:file.fileId,kind:'document'}});
   onToast('Application document deleted.');await load();
  }catch(e){onToast(e.message);}
 }
 async function replaceDocument(item,oldFile){
  const picker=document.createElement('input');picker.type='file';picker.accept='.pdf,.jpg,.jpeg,.png,.doc,.docx';
  picker.onchange=async()=>{
   const file=picker.files?.[0];if(!file)return;
   if(!window.confirm('Upload '+file.name+' and replace '+oldFile.fileName+'?'))return;
   try{
    const prepared=await apiRequest('create-upload-url',{method:'POST',body:{applicationId:item.id,fileName:file.name,contentType:file.type,size:file.size,category:oldFile.category||'Other',kind:'document'}});
    const result=await fetch(prepared.uploadUrl,{method:'PUT',headers:prepared.headers,body:file});
    if(!result.ok)throw new Error('Storage rejected the file ('+result.status+').');
    await apiRequest('confirm-upload',{method:'POST',body:{fileId:prepared.fileId}});
    await apiRequest('delete-lead-file',{method:'DELETE',body:{applicationId:item.id,fileId:oldFile.fileId,kind:'document'}});
    onToast('Application document replaced.');await load();
   }catch(e){onToast(e.message||'Replacement failed.');}
  };
  picker.click();
 }

 async function review(item,action){
  let body={applicationId:item.id,action};
  if(action==='reject'){
   const reason=window.prompt('Enter the rejection reason:');
   if(!reason?.trim())return;
   body.reason=reason.trim();
  }
  if(action==='request_info'){
   const message=window.prompt('What additional information is required?');
   if(!message?.trim())return;
   body.message=message.trim();
  }
  if(action==='approve'&&!window.confirm('Approve '+item.fullName+' as '+item.agentTypeLabel+' and activate the agent account?'))return;
  try{
   await apiRequest('review-agent-application',{method:'POST',body});
   onToast('Application '+action.replace('_',' ')+' completed.');await load();
  }catch(e){onToast(e.message);}
 }

 const filtered=items.filter(item=>(filter==='all'||item.status===filter)&&(typeFilter==='all'||item.agentType===typeFilter));
 const feeText=value=>Number(value||0)>0?'₹'+Number(value).toLocaleString('en-IN'):'No fee';

 return <div className="bfs-admin-applications">
  <div className="page-heading">
   <div><div className="eyebrow dark">AGENT MANAGEMENT</div><h1>Agent applications & onboarding</h1><p>Review online applications or create a candidate record on the applicant’s behalf.</p></div>
   <div className="bfs-app-page-actions">
    {canCreate&&<button className="secondary-btn" onClick={()=>setShowCreate(v=>!v)}><Plus size={15}/>{showCreate?'Close form':'Add candidate manually'}</button>}
    <button className="secondary-btn" onClick={load} disabled={loading}><RefreshCw size={15}/> Refresh</button>
   </div>
  </div>

  {showCreate&&canCreate&&<section className="bfs-manual-candidate-panel">
   <div className="bfs-external-link-heading"><div><b><UserRound size={16}/> Create a candidate record</b><p>The candidate does not need to submit the website form first. This creates an invitation record only; it does not create an account or grant access.</p></div></div>
   {invitation&&<div className="bfs-invitation-result">
    <div><b>Candidate record created</b><p>{invitation.fullName} · {invitation.agentTypeLabel} · {invitation.email} · {invitation.mobile}</p></div>
    <label>One-time invitation code
     <div className="bfs-invitation-code"><code>{invitation.claimCode}</code><button type="button" className="secondary-btn" onClick={copyInvitation}><Copy size={14}/> Copy</button></div>
    </label>
    <p>Send this code to the candidate privately. It expires on {new Date(invitation.claimCodeExpiresAt).toLocaleDateString('en-IN')}. The code is shown only once; it is not stored in readable form by the website.</p>
    <small>Application ID: {invitation.applicationId} · Fee: {feeText(invitation.registrationFee)} · Status: Waiting for candidate to claim the account.</small>
   </div>}
   <form className="bfs-manual-candidate-form" onSubmit={createCandidate}>
    <label>Agent programme<select value={candidate.agentType} onChange={e=>setCandidate(v=>({...v,agentType:e.target.value}))}><option value="csc">Digital Seva Partner (CSC VLE)</option><option value="sales">Banking Sales Representative</option></select></label>
    <label>Full name<input required minLength="2" maxLength="100" value={candidate.fullName} onChange={e=>setCandidate(v=>({...v,fullName:e.target.value}))}/></label>
    <label>Email address<input required type="email" value={candidate.email} onChange={e=>setCandidate(v=>({...v,email:e.target.value}))}/></label>
    <label>Mobile number<input required inputMode="numeric" maxLength="10" pattern="[6-9][0-9]{9}" value={candidate.mobile} onChange={e=>setCandidate(v=>({...v,mobile:e.target.value.replace(/\D/g,'').slice(0,10)}))}/></label>
    {candidate.agentType==='csc'&&<label>Father's name<input required minLength="2" value={candidate.fatherName} onChange={e=>setCandidate(v=>({...v,fatherName:e.target.value}))}/></label>}
    <label>Residential address<input required value={candidate.address} onChange={e=>setCandidate(v=>({...v,address:e.target.value}))}/></label>
    <label>State<input required value={candidate.state} onChange={e=>setCandidate(v=>({...v,state:e.target.value}))}/></label>
    <label>District<input required value={candidate.district} onChange={e=>setCandidate(v=>({...v,district:e.target.value}))}/></label>
    <label>City / Town<input required value={candidate.city} onChange={e=>setCandidate(v=>({...v,city:e.target.value}))}/></label>
    <label>PIN code<input required inputMode="numeric" maxLength="6" pattern="[0-9]{6}" value={candidate.pinCode} onChange={e=>setCandidate(v=>({...v,pinCode:e.target.value.replace(/\D/g,'').slice(0,6)}))}/></label>
    {candidate.agentType==='csc'&&<>
     <label>Shop / business name (optional)<input value={candidate.shopName} onChange={e=>setCandidate(v=>({...v,shopName:e.target.value}))}/></label>
     <label>Business address (optional)<input value={candidate.businessAddress} onChange={e=>setCandidate(v=>({...v,businessAddress:e.target.value}))}/></label>
     <label>Existing CSC ID (optional)<input value={candidate.cscId} onChange={e=>setCandidate(v=>({...v,cscId:e.target.value}))}/></label>
    </>}
    {candidate.agentType==='sales'&&<>
     <label>Bank / institution (optional)<input value={candidate.bankName} onChange={e=>setCandidate(v=>({...v,bankName:e.target.value}))} placeholder="Only if already assigned"/></label>
     <label>Preferred sales territory (optional)<input value={candidate.preferredTerritory} onChange={e=>setCandidate(v=>({...v,preferredTerritory:e.target.value}))}/></label>
     <label>Relevant sales experience (optional)<input value={candidate.salesExperience} onChange={e=>setCandidate(v=>({...v,salesExperience:e.target.value}))}/></label>
    </>}
    <p className="bfs-manual-candidate-note">The system applies the programme’s current fee setting. The candidate must register using this exact email and mobile number, verify the email and enter the invitation code before they can sign in or upload documents. A Banking Sales Representative has no fee by default; an admin can configure one separately.</p>
    <button className="primary-btn" disabled={creating}>{creating?'Creating candidate…':'Create candidate & generate invitation'}</button>
   </form>
  </section>}

  <div className="bfs-application-filters">
   <select value={filter} onChange={e=>setFilter(e.target.value)}>
    <option value="all">All application statuses</option><option value="account_claim_pending">Waiting for candidate claim</option>
    <option value="payment_pending">Payment pending</option><option value="manual_verification_pending">Pending review</option>
    <option value="additional_information_requested">Additional info requested</option><option value="approved">Approved</option><option value="rejected">Rejected</option>
   </select>
   <select value={typeFilter} onChange={e=>setTypeFilter(e.target.value)}>
    <option value="all">All agent programmes</option><option value="csc">Digital Seva Partners</option><option value="sales">Banking Sales Representatives</option>
   </select>
   <span>{filtered.length} records</span>
  </div>

  {loading&&!items.length?<div className="empty-state">Loading applications…</div>:
   filtered.length===0?<div className="empty-state"><UserRound size={26}/><b>No applications found</b><span>Online applications and administrator-created candidate records will appear here.</span></div>:
   filtered.map(item=><article className="bfs-applicant-row" key={item.id}>
    <div className="bfs-applicant-head">
     <div><h3>{item.fullName}</h3><small>{item.agentTypeLabel||'Digital Seva Partner (CSC VLE)'} · Application ID: {item.id}</small></div>
     <span className={'bfs-app-status '+item.status}>{item.status.replaceAll('_',' ')}</span>
    </div>
    <div className="bfs-applicant-details">
     <span><Phone size={14}/>{item.mobile}</span><span><MapPin size={14}/>{item.city}, {item.district}, {item.state}</span>
     <span><UserRound size={14}/>{item.email}</span><span><Clock3 size={14}/>{item.createdAt?new Date(item.createdAt).toLocaleString('en-IN'):'Date unavailable'}</span>
     <span><KeyRound size={14}/>{item.source==='admin_manual'?'Created by admin':'Applied online'}</span>
     <span><ShieldCheck size={14}/>{item.accountClaimed?'Account claimed':'Account not claimed'}</span>
     <span><ShieldCheck size={14}/>Application fee: {feeText(item.registrationFee)}</span>
     {item.payment&&<span><ShieldCheck size={14}/>Payment {item.payment.status} · ₹{Number(item.payment.amount||0).toLocaleString('en-IN')} · {item.payment.orderId}{item.payment.amountComparison?' · '+item.payment.amountComparison:''}</span>}
    </div>

    {!item.accountClaimed&&<div className="bfs-app-note">Waiting for the candidate to create an account using the invited email, verify it and claim this record with the one-time invitation code. They cannot access the portal or upload documents until this step is complete.</div>}
    {!item.accountClaimed&&item.source==='admin_manual'&&canInvite&&<button className="secondary-btn bfs-reissue-invite" onClick={()=>reissueInvitation(item)}><KeyRound size={14}/> Issue new invitation code</button>}

    <details className="bfs-app-review-history bfs-applicant-full-details">
     <summary>Full application details</summary>
     <div className="bfs-applicant-details">
      <span>Father: {item.fatherName||'Not provided'}</span><span>Residential address: {item.address||'Not provided'}</span><span>PIN code: {item.pinCode||'Not provided'}</span>
      {item.agentType==='csc'?<>
       <span>Shop / business: {item.shopName||'Not provided'}</span><span>Business address: {item.businessAddress||'Not provided'}</span><span>Existing CSC ID: {item.cscId||'Not provided'}</span>
      </>:<>
       <span>Bank / institution: {item.bankName||'Not provided'}</span><span>Preferred territory: {item.preferredTerritory||'Not provided'}</span><span>Sales experience: {item.salesExperience||'Not provided'}</span>
      </>}
     </div>
    </details>

    <div className="bfs-auto-checks">
     <b><ShieldCheck size={15}/> Automatic verification</b>
     <span>Fields: {item.automaticVerification?.requiredFields?'Pass':'Fail'}</span><span>Email: {item.automaticVerification?.emailVerified?'Verified':'Pending'}</span>
     <span>Mobile format: {item.automaticVerification?.mobileFormatValid?'Pass':'Fail'}</span><span>Duplicate: {item.automaticVerification?.duplicateCheck?'Clear':'Check'}</span>
     <span>Payment: {item.paymentAccessRestricted?'Restricted':item.paymentRequired===false?'Not required':item.automaticVerification?.paymentVerified?'PAID':'PENDING'}</span>
     <span>Supporting files: {Number(item.documentCount ?? item.documents?.length ?? 0)>0?'Uploaded':'Required before approval'}{!canReadFiles?' · details restricted':''}</span>
    </div>

    <div className="bfs-app-documents admin">
     <div className="bfs-app-doc-head"><div><h4>Applicant documents</h4><p>{Number(item.documentCount ?? item.documents?.length ?? 0)} files linked to this application</p></div><FileText size={18}/></div>
     {item.documents?.length?item.documents.map(file=><div className="bfs-file-row" key={file.fileId}>
      <FileText size={16}/><div className="bfs-file-meta"><b>{file.fileName}</b><small>{file.category} · {file.uploadedAt?new Date(file.uploadedAt).toLocaleDateString('en-IN'):'Date unavailable'}</small></div>
      {canReadFiles&&['application/pdf','image/jpeg','image/png'].includes(file.contentType)&&<button type="button" className="bfs-tool-icon" title="Preview" onClick={()=>downloadDocument(item,file,true)}><Eye size={16}/></button>}
      {canReadFiles&&<button type="button" className="bfs-tool-icon" title="Download" onClick={()=>downloadDocument(item,file)}><Download size={16}/></button>}
      {canReadFiles&&canUploadFiles&&canDeleteFiles&&<button type="button" className="bfs-tool-icon" title="Replace" onClick={()=>replaceDocument(item,file)}><Replace size={16}/></button>}
      {canDeleteFiles&&<button type="button" className="bfs-tool-icon danger" title="Delete" onClick={()=>removeDocument(item,file)}><Trash2 size={16}/></button>}
     </div>):<p className="bfs-empty">No supporting documents uploaded.</p>}
    </div>

    {item.accountClaimed&&['manual_verification_pending','additional_information_requested'].includes(item.status)&&<div className="bfs-review-actions">
     {canReview&&canReadFiles&&<button className="bfs-approve" disabled={item.status!=='manual_verification_pending'||!Number(item.documentCount ?? item.documents?.length ?? 0)} title={item.status!=='manual_verification_pending'?'Applicant must submit the requested details first':!Number(item.documentCount ?? item.documents?.length ?? 0)?'Upload at least one supporting document first':''} onClick={()=>review(item,'approve')}><Check size={15}/> Approve</button>}
     {canReview&&<button onClick={()=>review(item,'request_info')}><MessageSquare size={15}/> Request info</button>}
     {canReview&&<button className="bfs-reject" onClick={()=>review(item,'reject')}><XCircle size={15}/> Reject</button>}
    </div>}
    {item.reviewHistory?.length>0&&<details className="bfs-app-review-history"><summary>Review history ({item.reviewHistory.length})</summary>{item.reviewHistory.map((entry,index)=><p key={index}><b>{entry.action?.replaceAll('_',' ')}</b> · {entry.createdAt?new Date(entry.createdAt).toLocaleString('en-IN'):'Date unavailable'} · {entry.reviewedByEmail||'Admin'}{entry.message?' — '+entry.message:''}{entry.reason?' — '+entry.reason:''}</p>)}</details>}
    {item.status==='approved'&&<div className="bfs-info"><Check size={15}/> Agent activated: <b>{item.agentId}</b></div>}
    {item.status==='rejected'&&<p className="bfs-app-note">Rejection reason: {item.rejectionReason||'Not specified'}</p>}
    {item.status==='additional_information_requested'&&<p className="bfs-app-note">Requested: {item.additionalInformationRequest}</p>}
   </article>)
  }
 </div>;
}
