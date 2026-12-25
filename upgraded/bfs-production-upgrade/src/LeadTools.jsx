import React, { useEffect, useRef, useState } from 'react';
import { apiRequest } from './firebase';
import LoanTeleverificationForm from './LoanTeleverificationForm';
import { Share2, Copy, MessageCircle, Download, Upload, Trash2, FileText, Image as ImageIcon, ShieldCheck, RefreshCw, FileDown, Eye, Replace } from 'lucide-react';

const CATEGORIES=['PAN Card','Aadhaar Card','Photograph','Bank Statement','Salary Slip','ITR','Address Proof','Identity Proof','Property Documents','Business Documents','Loan Application Form','Other'];
const VERIFY_STATUS=['Verified','Partially Verified','Rejected','Pending','Call Back Required'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

function VisitImageCard({ file, leadId, canManage, onPreview, onDelete, onReplace }) {
  const [thumbnail, setThumbnail] = useState('');
  useEffect(() => {
    let active = true;
    apiRequest('create-download-url', { query: { leadId, fileId: file.fileId, kind: 'visit-image', preview: '1' } })
      .then(result => { if (active) setThumbnail(result.downloadUrl); })
      .catch(() => {});
    return () => { active = false; };
  }, [leadId, file.fileId]);
  return <article className="bfs-visit-card">
    <button type="button" className="bfs-visit-thumb" onClick={() => onPreview(file)} title="Preview photograph">
      {thumbnail ? <img src={thumbnail} alt={file.description || file.fileName} loading="lazy"/> : <ImageIcon size={28}/>}
    </button>
    <div className="bfs-visit-caption"><b>{file.description || file.fileName}</b><small>{file.uploadedAt ? new Date(file.uploadedAt).toLocaleString('en-IN') : 'Upload date unavailable'} · {Math.ceil((file.size || 0)/1024)} KB</small>
      <div className="bfs-visit-actions"><button type="button" onClick={() => onPreview(file)}><Eye size={14}/> Preview</button>{canManage && <><label className="bfs-visit-replace"><Replace size={14}/> Replace<input type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" onChange={e => { const f=e.target.files?.[0]; if(f) onReplace(file, 'visit-image', f); e.target.value=''; }}/></label><button type="button" className="danger" onClick={() => onDelete(file, 'visit-image')}><Trash2 size={14}/> Delete</button></>}</div>
    </div>
  </article>;
}

export default function LeadTools({lead,user,onToast}) {
  const [files,setFiles]=useState({documents:[],visitImages:[],generatedFiles:[]});
  const [activeTab,setActiveTab]=useState('application');
  const [includeLoanTeleverification,setIncludeLoanTeleverification]=useState(false);
  const [category,setCategory]=useState(CATEGORIES[0]);
  const [description,setDescription]=useState('');
  const [uploading,setUploading]=useState(false);
  const [uploadText,setUploadText]=useState('');
  const [questions,setQuestions]=useState([]);
  const [answers,setAnswers]=useState({});
  const [verificationStatus,setVerificationStatus]=useState('Pending');
  const [verificationRemarks,setVerificationRemarks]=useState('');
  const [history,setHistory]=useState([]);
  const [working,setWorking]=useState(false);
  const verificationSubmissionRef=useRef({fingerprint:'',key:''});
  const canReadVerification = user.role === 'admin' || user.permissions?.includes('verification.read');
  const canManageVerificationQuestions = user.role === 'admin' || user.permissions?.includes('verification.manage_questions');
  const canCreateVerification = user.role === 'admin' || user.permissions?.includes('verification.create');
  const canLoadVerificationQuestions = canReadVerification || canManageVerificationQuestions || canCreateVerification;
  const canUseLoanForm = user.role === 'admin' || user.rawRole === 'agent'
    || ['televerification.read','televerification.create','televerification.update','televerification.export'].some(permission=>user.permissions?.includes(permission));
  const canReadDocuments = user.role === 'admin' || user.rawRole === 'agent' || user.permissions?.includes('files.read');
  const canViewVisitImages = user.role === 'admin';

  const canUploadDocuments = user.role === 'admin' || user.rawRole === 'agent' || (user.rawRole === 'staff' && user.permissions?.includes('files.read') && user.permissions?.includes('files.upload'));
  const canDeleteDocuments = user.role === 'admin' || (user.rawRole === 'staff' && user.permissions?.includes('files.read') && user.permissions?.includes('files.delete'));
  const canReplaceDocuments = user.role === 'admin' || (user.rawRole === 'staff' && canUploadDocuments && canDeleteDocuments);
  const isBuiltInLeadAssignmentRole = ['operations_manager', 'business_admin'].includes(user.staffRoleId || user.staffRole?.id);
  const canAssignLead = user.role === 'admin'
    || user.permissions?.includes('leads.assign_staff')
    || (isBuiltInLeadAssignmentRole
      && user.permissions?.includes('leads.read_all')
      && user.permissions?.includes('leads.update_all'));
  const [assignmentData,setAssignmentData] = useState(null);
  const [assignmentSelection,setAssignmentSelection] = useState([]);
  const [assignmentLoading,setAssignmentLoading] = useState(false);
  const [assignmentSaving,setAssignmentSaving] = useState(false);
  const [assignmentError,setAssignmentError] = useState('');

  useEffect(()=>{
    if(!canAssignLead){
      setAssignmentData(null);
      setAssignmentSelection([]);
      setAssignmentError('');
      setAssignmentLoading(false);
      return;
    }
    let active=true;
    setAssignmentData(null);
    setAssignmentSelection([]);
    setAssignmentLoading(true);
    setAssignmentError('');
    apiRequest('manage-lead-assignment',{query:{leadId:lead.id}})
      .then(result=>{
        if(!active)return;
        const assigned=Array.isArray(result.assignedStaffUids)?result.assignedStaffUids:[];
        const eligible=Array.isArray(result.eligibleStaff)?result.eligibleStaff:[];
        const eligibleIds=new Set(eligible.map(item=>item.uid));
        setAssignmentData({...result,assignedStaffUids:assigned,eligibleStaff:eligible});
        // Keep only currently eligible employees selected. Stale/inactive or
        // out-of-scope assignments are shown separately and cleared on save.
        setAssignmentSelection(assigned.filter(uid=>eligibleIds.has(uid)));
      })
      .catch(error=>{
        if(active)setAssignmentError(error.message||'Could not load employee assignments.');
      })
      .finally(()=>{if(active)setAssignmentLoading(false);});
    return ()=>{active=false;};
  },[lead.id,user.uid,canAssignLead]);

  useEffect(()=>{
    if(activeTab==='application'&&!canUseLoanForm){
      setActiveTab(canLoadVerificationQuestions?'questionnaire':canReadDocuments?'documents':canViewVisitImages?'visits':'documents');
    }
  },[activeTab,canUseLoanForm,canLoadVerificationQuestions,canReadDocuments,canViewVisitImages]);

  const assignmentEligibleIds=new Set((assignmentData?.eligibleStaff||[]).map(item=>item.uid));
  const staleAssignmentCount=(assignmentData?.assignedStaffUids||[]).filter(uid=>!assignmentEligibleIds.has(uid)).length;
  const assignmentChanged=!!assignmentData
    && (assignmentSelection.length!==(assignmentData.assignedStaffUids||[]).length
      || assignmentSelection.some((uid,index)=>uid!==(assignmentData.assignedStaffUids||[])[index]));

  async function saveLeadAssignments(){
    if(!assignmentData)return;
    setAssignmentSaving(true);
    setAssignmentError('');
    try{
      const result=await apiRequest('manage-lead-assignment',{method:'POST',body:{
        leadId:lead.id,
        expectedAssignedStaffUids:assignmentData.assignedStaffUids,
        assignedStaffUids:assignmentSelection,
      }});
      setAssignmentData(previous=>({...previous,assignedStaffUids:result.assignedStaffUids}));
      setAssignmentSelection(result.assignedStaffUids);
      onToast(result.message||'Lead assignments saved.');
    }catch(error){
      setAssignmentError(error.message||'Could not save lead assignments.');
    }finally{
      setAssignmentSaving(false);
    }
  }

  async function refreshFiles(){
    try { setFiles(await apiRequest('list-lead-files',{query:{leadId:lead.id}})); }
    catch(e){ onToast(e.message); }
  }
  async function refreshVerification(){
    try {
      const [q,h]=await Promise.all([
        canLoadVerificationQuestions
          ? apiRequest('list-verification-questions')
          : Promise.resolve({items:[]}),
        canReadVerification
          ? apiRequest('list-telephone-verifications',{query:{leadId:lead.id}})
          : Promise.resolve({items:[]}),
      ]);
      setQuestions(q.items||[]); setHistory(h.items||[]);
    } catch(e){ onToast(e.message); }
  }
  useEffect(()=>{
    refreshFiles();
    if(canLoadVerificationQuestions) refreshVerification();
    else { setQuestions([]); setHistory([]); }
  },[lead.id,user.role,canLoadVerificationQuestions,canReadVerification]);

  async function share(channel){
    const link=`${window.location.origin}${window.location.pathname}#lead=${encodeURIComponent(lead.id)}`;
    const message=`Bharat Financial Services — secure lead access\nLead ID: ${lead.id}\nOpen after signing in: ${link}`;
    try {
      if(channel==='copy-link') { await navigator.clipboard.writeText(link); onToast('Secure lead link copied.'); }
      if(channel==='whatsapp') window.open(`https://wa.me/?text=${encodeURIComponent(message)}`,'_blank','noopener,noreferrer');
      if(channel==='native-share') {
        if(navigator.share) await navigator.share({title:'Bharat Financial Services lead',text:`Lead ID: ${lead.id}. Sign in to view the record.`,url:link});
        else { await navigator.clipboard.writeText(link); onToast('Native sharing is unavailable; link copied instead.'); }
      }
      await apiRequest('log-lead-share',{method:'POST',body:{leadId:lead.id,channel}});
    } catch(e){ if(e.name!=='AbortError') onToast(e.message||'Sharing could not be completed.'); }
  }

  async function uploadOne(file, kind, options={}) {
    const fileCategory = options.category || category;
    const prepared = await apiRequest('create-upload-url', { method:'POST', body:{
      leadId:lead.id, fileName:file.name, contentType:file.type, size:file.size,
      category:fileCategory, kind, description:options.description ?? description,
    }});
    const result = await fetch(prepared.uploadUrl, { method:'PUT', headers:prepared.headers, body:file });
    if (!result.ok) throw new Error(`Storage rejected ${file.name} (${result.status}). Check the R2 bucket CORS setup.`);
    await apiRequest('confirm-upload', { method:'POST', body:{fileId:prepared.fileId} });
    return prepared.fileId;
  }

  async function uploadFiles(event,kind){
    const selected=Array.from(event.target.files||[]); if(!selected.length)return;
    setUploading(true);
    try {
      for(let i=0;i<selected.length;i++){
        setUploadText(`Uploading ${i+1} of ${selected.length}: ${selected[i].name}`);
        await uploadOne(selected[i],kind);
      }
      onToast('All selected files were uploaded and linked to this lead.');
      setDescription(''); await refreshFiles();
    }catch(e){onToast(e.message||'Upload failed.');}
    finally{setUploading(false);setUploadText('');event.target.value='';}
  }

  async function replaceFile(oldFile,kind,file){
    if(!file)return;
    if(!window.confirm(`Replace ${oldFile.fileName} with ${file.name}? The old file is deleted only after the new file is safely uploaded.`))return;
    setUploading(true);
    try{
      setUploadText(`Uploading replacement: ${file.name}`);
      await uploadOne(file,kind,{category:oldFile.category || (kind==='visit-image'?'Other':category),description:oldFile.description||''});
      await apiRequest('delete-lead-file',{method:'DELETE',body:{leadId:lead.id,fileId:oldFile.fileId,kind}});
      onToast('File replaced successfully.'); await refreshFiles();
    }catch(e){onToast(e.message||'File replacement failed. The previous file was retained unless deletion already completed.');await refreshFiles();}
    finally{setUploading(false);setUploadText('');}
  }

  async function openFile(file,kind,preview=false){
    try{
      const result=await apiRequest('create-download-url',{query:{leadId:lead.id,fileId:file.fileId,kind,preview:preview?'1':'0'}});
      const a=document.createElement('a'); a.href=result.downloadUrl; a.target='_blank'; a.rel='noopener noreferrer'; a.click();
    }catch(e){onToast(e.message);}
  }
  async function removeFile(file,kind){
    if(!window.confirm(`Permanently delete ${file.fileName}?`))return;
    try{await apiRequest('delete-lead-file',{method:'DELETE',body:{leadId:lead.id,fileId:file.fileId,kind}});onToast('File deleted.');await refreshFiles();}
    catch(e){onToast(e.message);}
  }
  async function saveVerification(event){
    event.preventDefault();
    const missing=questions.filter(q=>!answers[q.id]?.answer);
    if(missing.length){onToast(`Answer all questions. Missing: ${missing[0].label}`);return;}
    const payload={
      leadId:lead.id,
      status:verificationStatus,
      remarks:verificationRemarks,
      answers:questions.map(q=>({questionId:q.id,answer:answers[q.id].answer,remarks:answers[q.id].remarks||''})),
    };
    const fingerprint=JSON.stringify(payload);
    if(verificationSubmissionRef.current.fingerprint!==fingerprint){
      const randomId=window.crypto?.randomUUID?.()||('verification-'+Date.now()+'-'+Math.random().toString(36).slice(2));
      verificationSubmissionRef.current={fingerprint,key:randomId};
    }
    setWorking(true);
    try{
      await apiRequest('save-telephone-verification',{method:'POST',body:{...payload,submissionId:verificationSubmissionRef.current.key}});
      verificationSubmissionRef.current={fingerprint:'',key:''};
      onToast('Telephone verification saved as a new history record.');
      setAnswers({});setVerificationRemarks('');await refreshVerification();
    }catch(e){onToast(e.message);}
    finally{setWorking(false);}
  }
  async function generateFinalFile(){
    setWorking(true);
    try{
      const jobId=crypto.randomUUID();
      await apiRequest('build-final-customer-file-background',{method:'POST',body:{leadId:lead.id,jobId,includeLoanTeleverification,includeQuestionnaire:true}});
      onToast('PDF generation started. You can keep this lead open.');
      for(let i=0;i<150;i++){
        await wait(2000);
        const state=await apiRequest('file-job-status',{query:{leadId:lead.id,jobId}});
        if(state.status==='completed'){await refreshFiles();onToast('Final customer PDF is ready to download.');return;}
        if(state.status==='failed') throw new Error(state.errorMessage||'PDF generation failed.');
      }
      throw new Error('PDF generation is still running. Refresh the files list shortly.');
    }catch(e){onToast(e.message);}
    finally{setWorking(false);}
  }
  const FileRow=({file,kind})=>{
    const canPreview=['application/pdf','image/jpeg','image/png'].includes(file.contentType);
    return <div className="bfs-file-row" key={file.fileId}>
      <FileText size={16}/>
      <div className="bfs-file-meta"><b>{file.fileName}</b><small>{file.category||'Generated PDF'} · {file.size?`${Math.ceil(file.size/1024)} KB`:''} {file.uploadedAt?`· ${new Date(file.uploadedAt).toLocaleDateString('en-IN')}`:''}</small></div>
      {canPreview&&<button type="button" className="bfs-tool-icon" title="Preview" onClick={()=>openFile(file,kind,true)}><Eye size={16}/></button>}
      <button type="button" className="bfs-tool-icon" title="Download" onClick={()=>openFile(file,kind)}><Download size={16}/></button>
      {kind!=='generated'&&(user.role==='admin'||(kind==='document'&&canReplaceDocuments))&&<label className="bfs-tool-icon bfs-replace-file" title="Replace"><Replace size={16}/><input type="file" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" onChange={e=>{const f=e.target.files?.[0];if(f)replaceFile(file,kind,f);e.target.value='';}}/></label>}
      {(user.role==='admin'||(kind==='document'&&canDeleteDocuments))&&<button type="button" className="bfs-tool-icon danger" title="Delete" onClick={()=>removeFile(file,kind)}><Trash2 size={16}/></button>}
    </div>;
  };

  return <section className="bfs-lead-tools">
    <div className="bfs-tools-title"><div><h4>Share this lead</h4><p>Recipients must sign in and have permission to view it.</p></div><Share2 size={18}/></div>
    <div className="bfs-share-actions">
      <button type="button" onClick={()=>share('whatsapp')}><MessageCircle size={16}/> WhatsApp</button>
      <button type="button" onClick={()=>share('copy-link')}><Copy size={16}/> Copy lead link</button>
      <button type="button" onClick={()=>share('native-share')}><Share2 size={16}/> Device share</button>
    </div>

    {canAssignLead && <div className="bfs-assignment-panel">
      <div className="bfs-tools-title"><div><h4>Assign employees</h4><p>Choose active employees with assigned-lead access for this programme.</p></div><ShieldCheck size={18}/></div>
      {assignmentLoading && <p className="bfs-empty">Loading eligible employees…</p>}
      {assignmentError && <p className="bfs-assignment-error" role="alert">{assignmentError}</p>}
      {!assignmentLoading && assignmentData && <>
        {assignmentData.eligibleStaff.length===0
          ? <p className="bfs-empty">No active, verified employees with assigned-lead access are eligible for this programme.</p>
          : <div className="bfs-assignee-list">
            {assignmentData.eligibleStaff.map(employee=><label className="bfs-assignee-option" key={employee.uid}>
              <input
                type="checkbox"
                checked={assignmentSelection.includes(employee.uid)}
                disabled={assignmentSaving}
                onChange={event=>{
                  if(event.target.checked){
                    if(assignmentSelection.length>=10){onToast('A lead can be assigned to at most 10 employees.');return;}
                    setAssignmentSelection(current=>[...current,employee.uid].sort());
                  }else{
                    setAssignmentSelection(current=>current.filter(uid=>uid!==employee.uid));
                  }
                }}
              />
              <span><b>{employee.displayName}</b><small>{employee.email} · {employee.roleName}</small></span>
            </label>)}
          </div>}
        {staleAssignmentCount>0 && <p className="bfs-assignment-warning">{staleAssignmentCount} existing assignment(s) are no longer active or eligible for this lead. They will be removed when you save.</p>}
        <p className="bfs-assignment-note">Selected: {assignmentSelection.length} of 10. The lead creator retains access as record owner; this list controls additional employee assignments.</p>
        <button type="button" className="bfs-action-primary" disabled={assignmentSaving||!assignmentChanged} onClick={saveLeadAssignments}>
          {assignmentSaving?'Saving assignments…':'Save employee assignments'}
        </button>
      </>}
    </div>}

    <div className="bfs-tool-tabs" role="tablist" aria-label="Lead tools">
      {canUseLoanForm&&<button type="button" role="tab" aria-selected={activeTab==='application'} className={activeTab==='application'?'active':''} onClick={()=>setActiveTab('application')}>Application Form</button>}
      {canLoadVerificationQuestions&&<button type="button" role="tab" aria-selected={activeTab==='questionnaire'} className={activeTab==='questionnaire'?'active':''} onClick={()=>setActiveTab('questionnaire')}>Questionnaire</button>}
      {canReadDocuments&&<button type="button" role="tab" aria-selected={activeTab==='documents'} className={activeTab==='documents'?'active':''} onClick={()=>setActiveTab('documents')}>Supporting Documents</button>}
      {canViewVisitImages&&<button type="button" role="tab" aria-selected={activeTab==='visits'} className={activeTab==='visits'?'active':''} onClick={()=>setActiveTab('visits')}>Visit Photos</button>}
    </div>
    {activeTab==='application'&&canUseLoanForm&&<LoanTeleverificationForm lead={lead} user={user} onToast={onToast}/>}
    {activeTab==='documents'&&canReadDocuments&&<>
    <div className="bfs-tools-title"><div><h4>Customer documents</h4><p>Files are stored privately and linked to {lead.id}.</p></div><FileText size={18}/></div>
    {canUploadDocuments && <div className="bfs-upload-controls">
          <label className="bfs-select-label">Document category<select value={category} onChange={e=>setCategory(e.target.value)}>{CATEGORIES.map(x=><option key={x}>{x}</option>)}</select></label>
          <label className="bfs-select-label">Upload documents<input type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" disabled={uploading} onChange={e=>uploadFiles(e,'document')}/></label>
        </div>}
    {files.documents.length?files.documents.map(f=><FileRow file={f} kind="document" key={f.fileId}/>):<p className="bfs-empty">No customer documents uploaded yet.</p>}

    </>}
    {activeTab==='visits'&&canViewVisitImages&&<>
    <div className="bfs-tools-title"><div><h4>Admin visit images</h4><p>JPG/PNG photographs associated only with this lead.</p></div><ImageIcon size={18}/></div>
    {user.role==='admin'&&<><label className="bfs-select-label">Optional image description<input value={description} onChange={e=>setDescription(e.target.value)} placeholder="Customer residence, business premises…"/></label>
    <label className="bfs-upload-button"><Upload size={16}/> Upload visit photographs<input type="file" multiple accept="image/jpeg,image/png,.jpg,.jpeg,.png" disabled={uploading} onChange={e=>uploadFiles(e,'visit-image')}/></label></>}
    {files.visitImages.length?<div className="bfs-visit-gallery">{files.visitImages.map(f=><VisitImageCard key={f.fileId} file={f} leadId={lead.id} canManage={user.role==='admin'} onPreview={file=>openFile(file,'visit-image',true)} onDelete={removeFile} onReplace={replaceFile}/>)}</div>:<p className="bfs-empty">No visit photographs uploaded yet.</p>}
    {uploading&&<div className="bfs-upload-progress"><span/>{uploadText}</div>}

    </>}
    {activeTab==='questionnaire'&&(canLoadVerificationQuestions || canCreateVerification) && <>
      <div className="bfs-tools-title"><div><h4>Telephone verification</h4><p>{canCreateVerification ? 'Complete telephone verification for this lead. Previous records are retained.' : 'View telephone verification history for this lead.'}</p></div><ShieldCheck size={18}/></div>
      {canCreateVerification && canLoadVerificationQuestions && (questions.length===0
        ? <p className="bfs-empty">No active verification questions are configured yet.</p>
        : <form className="bfs-verification-form" onSubmit={saveVerification}>
        {questions.map((q,i)=><div className="bfs-question" key={q.id}><label>{i+1}. {q.label}<select required value={answers[q.id]?.answer||''} onChange={e=>setAnswers(a=>({...a,[q.id]:{...a[q.id],answer:e.target.value}}))}><option value="">Choose an answer</option>{(q.options||[]).map(o=><option key={o}>{typeof o==='string'?o:o.value}</option>)}</select></label><input value={answers[q.id]?.remarks||''} onChange={e=>setAnswers(a=>({...a,[q.id]:{...a[q.id],remarks:e.target.value}}))} placeholder="Optional remarks"/></div>)}
        <label className="bfs-select-label">Verification status<select value={verificationStatus} onChange={e=>setVerificationStatus(e.target.value)}>{VERIFY_STATUS.map(x=><option key={x}>{x}</option>)}</select></label>
        <label className="bfs-select-label">Overall remarks<textarea value={verificationRemarks} onChange={e=>setVerificationRemarks(e.target.value)} rows="2" placeholder="Optional admin remarks"/></label>
        <button className="bfs-action-primary" disabled={working}>{working?'Saving…':'Save verification record'}</button>
      </form>)}
      {canCreateVerification && !canLoadVerificationQuestions && <p className="bfs-empty">Your role can submit verifications, but it also needs permission to view the verification questionnaire.</p>}
      {canReadVerification && history.length>0&&<div className="bfs-history"><b>Previous verification records</b>{history.map(item=><details key={item.id}><summary><span>{item.status}</span><small>{item.createdAt?new Date(item.createdAt).toLocaleString('en-IN'):'Date unavailable'} · {item.callerEmail||'Admin'}</small></summary><div className="bfs-history-answers">{(item.answers||[]).map((a,i)=><p key={i}><b>{a.questionLabel||a.questionId}:</b> {a.answer}{a.remarks?` — ${a.remarks}`:''}</p>)}{item.remarks&&<p><b>Remarks:</b> {item.remarks}</p>}</div></details>)}</div>}
    </>}
    {activeTab==='documents'&&user.role==='admin'&&<>
      <div className="bfs-tools-title"><div><h4>Final customer file</h4><p>Combines the lead summary, supporting files and selected verification records.</p></div><FileDown size={18}/></div>
      <label className="bfs-final-form-option"><input type="checkbox" checked={includeLoanTeleverification} onChange={e=>setIncludeLoanTeleverification(e.target.checked)}/> Include the structured loan application / tele-verification form in this PDF</label>
      <button className="bfs-action-primary" type="button" disabled={working} onClick={generateFinalFile}>{working?'Working…':'Generate Final Customer File (PDF)'}</button>
      {files.generatedFiles.length?files.generatedFiles.map(f=><FileRow file={f} kind="generated" key={f.fileId}/>):<p className="bfs-empty">No final PDF generated yet.</p>}
    </>}
    {activeTab==='documents'&&<button className="bfs-refresh" type="button" onClick={refreshFiles}><RefreshCw size={14}/> Refresh file list</button>}
    {activeTab==='visits'&&<button className="bfs-refresh" type="button" onClick={refreshFiles}><RefreshCw size={14}/> Refresh visit photos</button>}
  </section>;
}

.bfs-tool-tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid #e3e9ef;padding:2px 0 10px;margin:6px 0 14px}
.bfs-tool-tabs button{border:1px solid #dfe6ed;border-radius:8px;background:#fff;color:#52677d;padding:9px 12px;font-size:12px;font-weight:700;cursor:pointer}
.bfs-tool-tabs button.active,.bfs-tool-tabs button[aria-selected="true"]{background:#eaf2f9;border-color:#8baecb;color:#174d78}
.bfs-final-form-option{display:flex;align-items:flex-start;gap:9px;padding:10px 12px;border:1px solid #dfe7ee;border-radius:8px;background:#f8fafc;color:#455d74;font-size:12px;line-height:1.4}
.bfs-final-form-option input{accent-color:#1b5c8c;margin-top:1px}
@media(max-width:560px){.bfs-tool-tabs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.bfs-tool-tabs button{padding:9px 7px}}
