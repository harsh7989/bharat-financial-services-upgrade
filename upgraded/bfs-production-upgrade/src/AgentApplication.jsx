import React, { useEffect, useState } from 'react';
import { ArrowUpRight, CheckCircle2, ShieldCheck, Building2, Mail, FileText, Download, Upload, Eye } from 'lucide-react';
import { apiRequest, publicApiRequest, registerEmailAccount, refreshCurrentUser, resendVerificationEmail } from './firebase';

const blank={
  fullName:'',fatherName:'',mobile:'',address:'',state:'Uttar Pradesh',district:'',city:'',pinCode:'',
  shopName:'',businessAddress:'',cscId:'',bankName:'',preferredTerritory:'',salesExperience:'',
};
const agentLabels={
  csc:'Digital Seva Partner (CSC VLE)',
  sales:'Banking Sales Representative',
};
async function openCashfree(session){
  if(!window.Cashfree){
    await new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src='https://sdk.cashfree.com/js/v3/cashfree.js';
      script.onload=resolve;
      script.onerror=()=>reject(new Error('Cashfree checkout could not be loaded.'));
      document.head.appendChild(script);
    });
  }
  const cashfree=window.Cashfree({mode:session.mode==='production'?'production':'sandbox'});
  await cashfree.checkout({paymentSessionId:session.paymentSessionId,redirectTarget:'_self'});
}

export default function AgentApplication({user,onBack,onLogout,initialAgentType='csc'}){
  const requestedType=new URLSearchParams(window.location.search).get('agentType');
  const startingType=initialAgentType==='sales'||requestedType==='sales'?'sales':'csc';
  const [stage,setStage]=useState(user?(user.emailVerified?'details':'verify'):'account');
  const [agentType,setAgentType]=useState(startingType);
  const [account,setAccount]=useState({fullName:'',email:'',password:'',confirmPassword:'',claimCode:''});
  const [registrationFee,setRegistrationFee]=useState(agentType==='sales'?0:499);
  const [paymentRequired,setPaymentRequired]=useState(agentType==='csc');
  const [form,setForm]=useState({...blank});
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [info,setInfo]=useState('');
  const [createdApplication,setCreatedApplication]=useState(null);
  const [paymentOptions,setPaymentOptions]=useState({cashfree:false,youpi:false});
  const [paymentBusy,setPaymentBusy]=useState(false);

  useEffect(()=>{
    publicApiRequest('registration-fee',{query:{agentType}})
      .then(result=>{
        setRegistrationFee(Number(result.fee)||0);
        setPaymentRequired(Boolean(result.paymentRequired));
      })
      .catch(()=>{});
  },[agentType]);
  useEffect(()=>{if(user?.emailVerified&&stage==='verify')setStage('details');},[user?.emailVerified,stage]);

  const change=(key,value)=>setForm(current=>({...current,[key]:value}));
  const typeName=agentLabels[agentType];

  async function startPayment(provider,applicationId=createdApplication?.applicationId){
    if(!applicationId)throw new Error('Application ID is missing.');
    setPaymentBusy(true);setError('');setInfo('');
    try{
      if(provider==='cashfree'){
        const result=await apiRequest('cashfree-create-order',{method:'POST',body:{applicationId}});
        await openCashfree(result);
      }else if(provider==='youpi'){
        const result=await apiRequest('youpi-create-order',{method:'POST',body:{applicationId}});
        if(!result.checkoutUrl)throw new Error('YouPI PG did not return a hosted checkout URL.');
        window.location.assign(result.checkoutUrl);
      }
    }catch(e){setError(e.message||'Could not start the selected payment method.');}
    finally{setPaymentBusy(false);}
  }

  async function createAccount(event){
    event.preventDefault();
    setBusy(true);setError('');setInfo('');
    try{
      if(account.password!==account.confirmPassword)throw new Error('Passwords do not match.');
      const created=await registerEmailAccount(account.email,account.password,account.fullName);
      setForm(current=>({...current,fullName:account.fullName}));
      setStage('verify');
      setInfo('Verification email sent to '+created.email+'. Verify this exact email address, then return here.');
    }catch(e){setError(e.message||'Could not create your account.');}
    finally{setBusy(false);}
  }

  async function checkEmail(){
    setBusy(true);setError('');setInfo('');
    try{
      const current=await refreshCurrentUser();
      if(!current?.emailVerified)throw new Error('Email is not verified yet. Open the verification email and try again.');
      setStage('details');
      setInfo('Email verified. Complete the '+typeName+' details below.');
    }catch(e){setError(e.message);}
    finally{setBusy(false);}
  }

  async function submitApplication(event){
    event.preventDefault();
    setBusy(true);setError('');setInfo('');
    try{
      const result=await apiRequest('create-agent-application',{
        method:'POST',
        body:{...form,agentType,claimCode:account.claimCode.trim()},
      });
      await refreshCurrentUser();
      setCreatedApplication(result);
      if(result.paymentRequired&&Number(result.registrationFee)>0&&!result.paymentHandledExternally){
        const options=await publicApiRequest('payment-options').catch(()=>({methods:{}}));
        setPaymentOptions(options.methods||{});
        setStage('payment');
        setInfo('Your application is saved. Choose one available payment method below. Your application will remain pending until payment is verified.');
      }else{
        setStage('complete');
        setInfo(result.paymentHandledExternally
          ? 'Your application has a payment link created by the BFS team. Sign in to the applicant portal to view the payment status and continue.'
          : result.claimedManualRecord
            ? 'Your invitation has been verified and your account is now linked to the existing candidate record.'
            : 'Your application has been submitted. No registration payment is required for this programme.');
      }
    }catch(e){setError(e.message||'Application submission failed.');}
    finally{setBusy(false);}
  }

  return <div className="bfs-public-page">
    <div className="bfs-public-top">
      <div className="brand-mark"><div className="brand-icon"><Building2 size={21}/></div><div><b>Bharat Financial</b><small>SERVICES · AGENT PARTNER PROGRAMME</small></div></div>
      <button className="secondary-btn" onClick={user?onLogout:onBack}>{user?'Sign out':'Back to login'}</button>
    </div>
    <div className="bfs-application-card">
      <div className="eyebrow dark">AGENT PARTNER PROGRAMME</div>
      <h1>{stage==='complete'?'Application received':stage==='payment'?'Choose payment method':('Apply as a '+typeName)}</h1>
      <p className="bfs-application-intro">Apply online yourself, or claim a candidate invitation created by the Bharat Financial Services team. Every application is subject to manual review.</p>
      {stage!=='complete'&&<div className="bfs-form-grid">
        <label>Programme type
          <select value={agentType} onChange={e=>setAgentType(e.target.value)} disabled={stage==='verify'}>
            <option value="csc">Digital Seva Partner (CSC VLE)</option>
            <option value="sales">Banking Sales Representative</option>
          </select>
        </label>
      </div>}
      {stage!=='complete'&&stage!=='payment'&&<div className="bfs-application-steps">
        <span className={stage==='account'?'current':''}><i>1</i> Account</span>
        <span className={stage==='verify'?'current':''}><i>2</i> Email verification</span>
        <span className={stage==='details'?'current':''}><i>3</i> Application</span>
      </div>}
      {error&&<div className="bfs-error">{error}</div>}
      {info&&<div className="bfs-info"><CheckCircle2 size={16}/>{info}</div>}

      {stage==='account'&&<form className="bfs-apply-form" onSubmit={createAccount}>
        <label>Full name<input required value={account.fullName} onChange={e=>setAccount({...account,fullName:e.target.value})} autoComplete="name"/></label>
        <label>Email address<input required type="email" value={account.email} onChange={e=>setAccount({...account,email:e.target.value})} autoComplete="email"/></label>
        <label>Invitation code (only for candidates already added by our team)<input value={account.claimCode} onChange={e=>setAccount({...account,claimCode:e.target.value.toUpperCase().replace(/[^A-F0-9]/g,'').slice(0,16)})} autoCapitalize="characters" placeholder="Enter the one-time code provided to you"/></label>
        <p className="bfs-muted-note">If the BFS team created your candidate record, use the invitation code they supplied and the same email/mobile number. Otherwise leave it blank to submit a new application.</p>
        <label>Create password<input required type="password" minLength="8" value={account.password} onChange={e=>setAccount({...account,password:e.target.value})} autoComplete="new-password"/></label>
        <label>Confirm password<input required type="password" minLength="8" value={account.confirmPassword} onChange={e=>setAccount({...account,confirmPassword:e.target.value})} autoComplete="new-password"/></label>
        <button className="primary-btn full" disabled={busy}>{busy?'Creating account…':'Create applicant account'} <ArrowUpRight size={16}/></button>
      </form>}

      {stage==='verify'&&<div className="bfs-verify-box">
        <Mail size={32}/><h3>Verify your email address</h3>
        <p>We require a verified email before linking an invitation, collecting an application or accepting payment. Check your inbox and spam folder.</p>
        <button className="primary-btn full" disabled={busy} onClick={checkEmail}>{busy?'Checking…':'I have verified my email'}</button>
        <button className="secondary-btn full" onClick={async()=>{try{await resendVerificationEmail();alert('Verification email sent. Check your inbox and spam folder.');}catch(e){alert(e.message);}}}>Resend verification email</button>
      </div>}

      {stage==='details'&&<form className="bfs-apply-form" onSubmit={submitApplication}>
        <div className="bfs-account-summary"><ShieldCheck size={17}/> Verified account: <b>{user?.email || 'Email verified'}</b></div>
        <label>Invitation code (only if the BFS team already created your candidate record)
          <input value={account.claimCode} onChange={e=>setAccount(v=>({...v,claimCode:e.target.value.toUpperCase().replace(/[^A-F0-9]/g,'').slice(0,16)}))} autoComplete="off" autoCapitalize="characters" placeholder="Enter the one-time code provided to you"/>
        </label>
        <p className="bfs-muted-note">Use the same verified email and mobile number recorded by the BFS team. Leave this blank when submitting a new application yourself.</p>
        <div className="bfs-form-grid">
          <label>Full name<input required value={form.fullName} onChange={e=>change('fullName',e.target.value)}/></label>
          {agentType==='csc'&&<label>Father's name<input required value={form.fatherName} onChange={e=>change('fatherName',e.target.value)}/></label>}
          <label>Mobile number<input required inputMode="numeric" maxLength="10" pattern="[6-9][0-9]{9}" value={form.mobile} onChange={e=>change('mobile',e.target.value.replace(/\D/g,'').slice(0,10))}/></label>
          <label>Residential address<input required value={form.address} onChange={e=>change('address',e.target.value)}/></label>
          <label>State<input required value={form.state} onChange={e=>change('state',e.target.value)}/></label>
          <label>District<input required value={form.district} onChange={e=>change('district',e.target.value)}/></label>
          <label>City / Town<input required value={form.city} onChange={e=>change('city',e.target.value)}/></label>
          <label>PIN code<input required inputMode="numeric" maxLength="6" pattern="[0-9]{6}" value={form.pinCode} onChange={e=>change('pinCode',e.target.value.replace(/\D/g,'').slice(0,6))}/></label>
          {agentType==='csc'&&<>
            <label>Shop / business name (optional)<input value={form.shopName} onChange={e=>change('shopName',e.target.value)}/></label>
            <label>Business address (optional)<input value={form.businessAddress} onChange={e=>change('businessAddress',e.target.value)}/></label>
            <label>Existing CSC ID (optional)<input value={form.cscId} onChange={e=>change('cscId',e.target.value)}/></label>
          </>}
          {agentType==='sales'&&<>
            <label>Bank / institution (optional)<input value={form.bankName} onChange={e=>change('bankName',e.target.value)} placeholder="Only if already assigned"/></label>
            <label>Preferred sales territory (optional)<input value={form.preferredTerritory} onChange={e=>change('preferredTerritory',e.target.value)}/></label>
            <label>Relevant sales experience (optional)<input value={form.salesExperience} onChange={e=>change('salesExperience',e.target.value)}/></label>
          </>}
        </div>
        <div className="bfs-privacy-note">We do not ask for Aadhaar or PAN at this stage. Do not submit sensitive identity numbers in remarks or addresses. Any additional identity checks must be configured and legally reviewed before production use.</div>
        <div className="bfs-fee-row">
          <span>{paymentRequired?'One-time application fee':'Application fee'}</span>
          <b>{registrationFee>0?'₹'+registrationFee.toLocaleString('en-IN'):'No fee'}</b>
        </div>
        <button className="primary-btn full" disabled={busy}>{busy?'Submitting…':paymentRequired?'Submit application & choose payment':'Submit application'} <ArrowUpRight size={16}/></button>
      </form>}

      {stage==='payment'&&<div className="bfs-verify-box">
        <ShieldCheck size={30}/><h3>Choose a payment method</h3>
        <p>Application ID: <b>{createdApplication?.applicationId}</b></p>
        <p>Registration fee: <b>₹{Number(createdApplication?.registrationFee||registrationFee).toLocaleString('en-IN')}</b></p>
        {paymentOptions.cashfree&&<button className="primary-btn full" disabled={paymentBusy} onClick={()=>startPayment('cashfree')}>{paymentBusy?'Opening secure checkout…':'Pay with Cashfree'} <ArrowUpRight size={16}/></button>}
        {paymentOptions.youpi&&<button className="primary-btn full" disabled={paymentBusy} onClick={()=>startPayment('youpi')}>{paymentBusy?'Preparing YouPI checkout…':'Pay with YouPI PG'} <ArrowUpRight size={16}/></button>}
        {!paymentOptions.cashfree&&!paymentOptions.youpi&&<div className="bfs-info">No payment method is configured at the moment. Your application is saved, but payment cannot be completed yet. Contact the BFS team; do not transfer money to an unverified UPI ID.</div>}
        <p className="bfs-muted-note">Cashfree confirms payment through its server-side API. YouPI UPI payments are confirmed only after the gateway reports a matching bank-statement reconciliation. Payment does not guarantee application approval.</p>
        <button type="button" className="secondary-btn full" disabled={paymentBusy} onClick={()=>{setStage('complete');setInfo('Your application is saved and payment is pending. Sign in to the applicant portal to continue when a payment method is available.');}}>Pay later</button>
      </div>}

      {stage==='complete'&&<div className="bfs-verify-box">
        <CheckCircle2 size={32}/><h3>Next step: application review</h3>
        <p>Programme: <b>{typeName}</b></p>
        <p>Application ID: <b>{createdApplication?.applicationId}</b></p>
        <p>Your application is linked to your verified account. Sign in again to open the applicant portal, upload supporting documents and follow its review status.</p>
        <button className="primary-btn full" onClick={()=>window.location.reload()}>Continue to applicant portal</button>
        <button className="secondary-btn full" onClick={onLogout}>Sign out</button>
      </div>}
      <p className="bfs-application-foot">Payment, when applicable, is verified by the server. Paying an application fee does not guarantee approval; agent access is enabled only after manual review and approval.</p>
    </div>
  </div>;
}

export function ApplicantPortal({user,onLogout,onStartApplication}){
  const [application,setApplication]=useState(null);const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [info,setInfo]=useState('');
  const [paymentOptions,setPaymentOptions]=useState({cashfree:false,youpi:false});
  const [noApplication,setNoApplication]=useState(false);
  const [edit,setEdit]=useState({...blank});
  const [files,setFiles]=useState([]);const [docCategory,setDocCategory]=useState('Business Documents');const [docBusy,setDocBusy]=useState(false);const [notifications,setNotifications]=useState([]);
  async function refresh(){
    setBusy(true);setError('');
    try{
      const params = new URLSearchParams(window.location.search);
      const returnedOrderId = params.get('order_id');
      const returnedProvider = params.get('provider') || 'cashfree';
      if(returnedOrderId && returnedProvider==='youpi'){
        await apiRequest('verify-youpi-order',{method:'POST',body:{orderId:returnedOrderId}}).catch(e=>setInfo(e.message||'YouPI payment is awaiting bank-statement reconciliation.'));
      }else if(returnedOrderId && returnedProvider==='cashfree'){
        await apiRequest('verify-cashfree-order',{method:'POST',body:{orderId:returnedOrderId}}).catch(e=>setInfo(e.message||'Cashfree payment status is still being checked.'));
      }
      let result;
      try {
        result=await apiRequest('applicant-status');
      } catch(statusError) {
        if(statusError.message==='No application was found for this account.') {
          setNoApplication(true);
          setApplication(null);
          setFiles([]);
          setNotifications([]);
          return;
        }
        throw statusError;
      }
      setNoApplication(false);
      setApplication(result);
      const options=await publicApiRequest('payment-options').catch(()=>({methods:{}}));
      setPaymentOptions(options.methods||{});
      const uploaded=await apiRequest('list-application-files',{query:{applicationId:result.applicationId}}).catch(()=>({items:[]}));setFiles(uploaded.items||[]);
      const notices=await apiRequest('list-applicant-notifications').catch(()=>({items:[]}));setNotifications(notices.items||[]);
      setEdit({fullName:result.fullName||'',fatherName:result.fatherName||'',mobile:result.mobile||'',address:result.address||'',state:result.state||'Uttar Pradesh',district:result.district||'',city:result.city||'',pinCode:result.pinCode||'',shopName:result.shopName||'',businessAddress:result.businessAddress||'',cscId:result.cscId||'',bankName:result.bankName||'',preferredTerritory:result.preferredTerritory||'',salesExperience:result.salesExperience||''});
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  useEffect(()=>{refresh();},[]);
  async function resumePayment(provider){
    setBusy(true);setError('');setInfo('');
    try{
      if(provider==='cashfree'){
        const result=await apiRequest('cashfree-create-order',{method:'POST',body:{applicationId:application.applicationId}});
        await openCashfree(result);
      }else if(provider==='youpi'){
        const result=await apiRequest('youpi-create-order',{method:'POST',body:{applicationId:application.applicationId}});
        if(!result.checkoutUrl)throw new Error('YouPI PG did not return a hosted checkout URL.');
        window.location.assign(result.checkoutUrl);
      }
    }catch(e){setError(e.message||'Could not start payment.');}
    finally{setBusy(false);}
  }
  async function updateApplication(event){event.preventDefault();setBusy(true);setError('');try{await apiRequest('update-agent-application',{method:'PATCH',body:edit});setInfo('Your additional information has been submitted for another admin review.');await refresh();}catch(e){setError(e.message);}finally{setBusy(false);}}
  async function uploadApplicationFiles(event){const selected=Array.from(event.target.files||[]);if(!selected.length)return;setDocBusy(true);setError('');try{for(let i=0;i<selected.length;i++){const file=selected[i];const prepared=await apiRequest('create-upload-url',{method:'POST',body:{applicationId:application.applicationId,fileName:file.name,contentType:file.type,size:file.size,category:docCategory,kind:'document'}});const uploaded=await fetch(prepared.uploadUrl,{method:'PUT',headers:prepared.headers,body:file});if(!uploaded.ok)throw new Error(`Storage rejected ${file.name} (${uploaded.status}). Check R2 CORS configuration.`);await apiRequest('confirm-upload',{method:'POST',body:{fileId:prepared.fileId}});}setInfo('Supporting documents uploaded securely.');const result=await apiRequest('list-application-files',{query:{applicationId:application.applicationId}});setFiles(result.items||[]);}catch(e){setError(e.message||'Document upload failed.');}finally{setDocBusy(false);event.target.value='';}}
  async function downloadApplicationFile(file,preview=false){try{const result=await apiRequest('create-download-url',{query:{applicationId:application.applicationId,fileId:file.fileId,preview:preview?'1':'0'}});const a=document.createElement('a');a.href=result.downloadUrl;a.target='_blank';a.rel='noopener noreferrer';a.click();}catch(e){setError(e.message);}}
  const states={account_claim_pending:'Waiting for candidate account claim',payment_pending:'Payment pending',manual_verification_pending:'Manual verification pending',additional_information_requested:'Additional information requested',approved:'Approved',rejected:'Rejected'};
  const paymentReady=application?.paymentRequired===false||application?.automaticVerification?.paymentVerified;
  return <div className="bfs-public-page"><div className="bfs-public-top"><div className="brand-mark"><div className="brand-icon"><Building2 size={21}/></div><div><b>Bharat Financial</b><small>SERVICES · AGENT PORTAL</small></div></div><button className="secondary-btn" onClick={onLogout}>Sign out</button></div><div className="bfs-application-card"><div className="eyebrow dark">APPLICANT PORTAL</div><h1>Application status</h1><p>Welcome, {user.name}.</p><p><b>{application?.agentTypeLabel||'Agent Partner Programme'}</b></p>{error&&<div className="bfs-error">{error}</div>}{info&&<div className="bfs-info">{info}</div>}{noApplication?<div className="bfs-verify-box"><CheckCircle2 size={32}/><h3>No application is linked to this account yet</h3><p>The BFS team may have created a candidate record for you. You can enter its invitation code after choosing the correct agent programme, or start a new application.</p><button className="primary-btn full" onClick={onStartApplication}>Continue to agent application / invitation claim</button><button className="secondary-btn full" onClick={refresh} disabled={busy}>Check again</button></div>:busy&&!application?<p>Loading application…</p>:application&&<>
      <div className="bfs-status-card"><small>Current status</small><strong>{states[application.status]||application.status}</strong><span>Application ID: {application.applicationId}</span></div>
      <div className="bfs-status-grid"><div><small>Registration payment</small><b>{application.paymentRequired===false?'NOT REQUIRED':application.automaticVerification?.paymentVerified?'PAID':application.youpiPayment?.status==='OBSERVED_SUCCESS'?'BANK RECONCILIATION PENDING':application.youpiPayment?.status==='MANUAL_REVIEW'?'MANUAL REVIEW':'PENDING'}</b></div><div><small>Automatic checks</small><b>{application.automaticVerification?.requiredFields&&application.automaticVerification?.emailVerified&&application.automaticVerification?.mobileFormatValid&&application.automaticVerification?.duplicateCheck&&application.automaticVerification?.documentsUploaded&&paymentReady?'COMPLETED':'PENDING'}</b></div><div><small>Manual review</small><b>{application.status==='approved'?'APPROVED':application.status==='rejected'?'REJECTED':'PENDING'}</b></div></div>
      {application.externalPayment?.paymentUrl&&application.paymentRequired&&['PENDING','PARTIAL','OBSERVED_SUCCESS','MANUAL_REVIEW'].includes(String(application.externalPayment.status||''))&&<div className="bfs-info">A {application.externalPayment.provider==='youpi'?'YouPI PG':'Cashfree'} payment link is attached to this application. Amount received: ₹{Number(application.externalPayment.amountPaid||0).toLocaleString('en-IN')} of ₹{Number(application.externalPayment.expectedAmount||0).toLocaleString('en-IN')}. <a href={application.externalPayment.paymentUrl} target="_blank" rel="noopener noreferrer">Open hosted payment page</a>. Refresh this page for status updates.</div>}
      <section className="bfs-app-documents"><div className="bfs-app-doc-head"><div><h3>Supporting documents</h3><p>Upload documents requested for your application. Each file is private and linked to this application.</p></div><FileText size={19}/></div><label className="bfs-select-label">Document category<select value={docCategory} onChange={e=>setDocCategory(e.target.value)}><option>Business Documents</option><option>Identity Proof</option><option>Address Proof</option><option>Photograph</option><option>Other</option></select></label><label className="bfs-upload-button"><Upload size={16}/> {docBusy?'Uploading…':'Upload supporting files (PDF, JPG, PNG, DOC, DOCX)'}<input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" disabled={docBusy} onChange={uploadApplicationFiles}/></label>{files.length?files.map(file=><div className="bfs-file-row" key={file.fileId}><FileText size={16}/><div className="bfs-file-meta"><b>{file.fileName}</b><small>{file.category||'Document'} · {file.uploadedAt?new Date(file.uploadedAt).toLocaleDateString('en-IN'):'Uploaded'}</small></div>{['application/pdf','image/jpeg','image/png'].includes(file.contentType)&&<button type="button" className="bfs-tool-icon" onClick={()=>downloadApplicationFile(file,true)} title="Preview"><Eye size={16}/></button>}<button type="button" className="bfs-tool-icon" onClick={()=>downloadApplicationFile(file)} title="Download"><Download size={16}/></button></div>):<p className="bfs-empty">No supporting documents uploaded yet.</p>}<small className="bfs-muted-note">Maximum 15 MB per file. Do not upload Aadhaar unless the administrator has a lawful, necessary reason and an approved process.</small></section>
      {application.agentId&&<div className="bfs-info"><CheckCircle2 size={16}/> Approved. Your Agent ID is <b>{application.agentId}</b>. Sign out and sign in again to refresh your agent access.</div>}
      {application.rejectionReason&&<div className="bfs-error">Rejection reason: {application.rejectionReason}</div>}
      {application.additionalInformationRequest&&<div className="bfs-info">Additional information requested: {application.additionalInformationRequest}</div>}
      {application.reviewHistory?.length>0&&<details className="bfs-app-review-history"><summary>Application review history ({application.reviewHistory.length})</summary>{application.reviewHistory.map((entry,index)=><p key={index}><b>{entry.action?.replaceAll('_',' ')}</b> · {entry.createdAt?new Date(entry.createdAt).toLocaleString('en-IN'):'Date unavailable'}{entry.message?` — ${entry.message}`:''}{entry.reason?` — ${entry.reason}`:''}</p>)}</details>}
      {notifications.length>0&&<section className="bfs-app-notifications"><h3>Notifications</h3>{notifications.map(note=><div key={note.id}><b>{note.title}</b><p>{note.message}</p><small>{note.createdAt?new Date(note.createdAt).toLocaleString('en-IN'):'Date unavailable'}</small></div>)}</section>}
      {application.status==='payment_pending'&&application.paymentRequired!==false&&<>
        {['CREATING','CREATE_UNKNOWN','PENDING','OBSERVED_SUCCESS','MANUAL_REVIEW'].includes(String(application.youpiPayment?.status||''))
          ? <div className="bfs-verify-box">
              <h3>{application.youpiPayment.status==='OBSERVED_SUCCESS'?'Payment alert received':application.youpiPayment.status==='MANUAL_REVIEW'?'YouPI payment needs review':'YouPI payment already started'}</h3>
              <p>{application.youpiPayment.status==='OBSERVED_SUCCESS'?'YouPI has observed a payment notification. Final confirmation is pending bank-statement reconciliation.':application.youpiPayment.status==='MANUAL_REVIEW'?'The gateway flagged the payment for review. Do not pay again.':application.youpiPayment.status==='CREATE_UNKNOWN'?'BFS could not confirm whether the gateway created the checkout. Do not start another payment; contact BFS support to resolve this order.':application.youpiPayment.status==='CREATING'?'BFS is creating your hosted checkout. Refresh this page before trying again.':'A hosted YouPI checkout was already created for this application.'}</p>
              {application.youpiPayment.status==='PENDING'&&application.youpiPayment.checkoutUrl&&<a className="primary-btn full" href={application.youpiPayment.checkoutUrl} target="_blank" rel="noopener noreferrer">Continue existing YouPI checkout <ArrowUpRight size={16}/></a>}
              {application.youpiPayment.status==='MANUAL_REVIEW'&&<p>The YouPI gateway flagged this payment for manual review. Do not pay again; contact BFS support.</p>}
              <p className="bfs-muted-note">Do not start another payment while this YouPI order is active, observed or under review. YouPI UPI payments are confirmed only after statement reconciliation.</p>
            </div>
          : <div className="bfs-verify-box">
              <h3>Continue ₹{Number(application.registrationFee||0).toLocaleString('en-IN')} payment</h3>
              {paymentOptions.cashfree&&<button className="primary-btn full" disabled={busy} onClick={()=>resumePayment('cashfree')}>Pay with Cashfree <ArrowUpRight size={16}/></button>}
              {paymentOptions.youpi&&<button className="primary-btn full" disabled={busy} onClick={()=>resumePayment('youpi')}>Pay with YouPI PG <ArrowUpRight size={16}/></button>}
              {!paymentOptions.cashfree&&!paymentOptions.youpi&&<p className="bfs-muted-note">No payment provider is currently configured. Your application is saved; contact BFS before making any transfer.</p>}
            </div>}
      </>}
      {application.status==='additional_information_requested'&&<form className="bfs-apply-form" onSubmit={updateApplication}><h3>Update requested information</h3><div className="bfs-form-grid">{['fullName','fatherName','mobile','address','state','district','city','pinCode',...(application.agentType==='sales'?['bankName','preferredTerritory','salesExperience']:['shopName','businessAddress','cscId'])].map(key=><label key={key}>{({fullName:'Full name',fatherName:"Father's name",mobile:'Mobile number',address:'Residential address',state:'State',district:'District',city:'City',pinCode:'PIN code',shopName:'Shop / business name',businessAddress:'Business address',cscId:'CSC ID',bankName:'Bank / institution',preferredTerritory:'Preferred sales territory',salesExperience:'Relevant sales experience'})[key]}<input required={!['fatherName','shopName','businessAddress','cscId','bankName','preferredTerritory','salesExperience'].includes(key)} value={edit[key]||''} onChange={e=>setEdit(x=>({...x,[key]:e.target.value}))}/></label>)}</div><button className="primary-btn full" disabled={busy}>Submit updated information</button></form>}
      <button className="secondary-btn" onClick={refresh} disabled={busy}>Refresh status</button>
    </>}</div></div>;
}
