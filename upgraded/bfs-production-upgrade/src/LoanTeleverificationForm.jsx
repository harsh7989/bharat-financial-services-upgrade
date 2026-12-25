import React, { useEffect, useRef, useState } from 'react';
import { apiRequest } from './firebase';
import { Download, RefreshCw, Save, ShieldCheck, FileText, Plus, Trash2 } from 'lucide-react';
import './loan-televerification.css';

const PRODUCTS = ['Home Loan','Personal Loan','Loan Against Property','New Car Loan','Used Car Loan'];
const EMPLOYMENT = [['salaried_private','Salaried — private sector'],['salaried_government','Salaried — government'],['self_employed','Self-employed / business']];
const CALL_OUTCOMES = [['connected','Customer connected'],['no_answer','No answer'],['callback_requested','Callback requested'],['wrong_number','Wrong number'],['customer_unavailable','Customer unavailable'],['declined','Customer declined to proceed']];
const DOC_TYPES = ['PAN','Aadhaar (masked)','Passport','Voter ID','Driving Licence','Address Proof','Salary Slip','Bank Statement','ITR','Property Documents','Business Documents','Other'];

const emptyForm = () => ({
  applicant:{name:'',fatherOrSpouseName:'',motherName:'',dateOfBirth:'',gender:'',dependents:'',maritalStatus:'',residenceType:''},
  contact:{primaryMobile:'',alternateMobile:'',email:'',landlineHome:'',landlineOffice:'',whatsapp:''},
  address:{line1:'',landmark:'',pinCode:'',city:'',district:'',state:'',yearsCurrentAddress:'',yearsCurrentCity:'',isPermanent:false},
  employment:{type:'',organisation:'',organisationType:'',officeAddress:'',officeLandmark:'',officePinCode:'',officeCity:'',officeDistrict:'',officeState:'',officialPhone:'',officialEmail:'',designation:'',natureOfWork:'',industryType:'',totalExperienceYears:'',currentTenureYears:'',netMonthlyIncome:'',lastYearItrAmount:''},
  loan:{product:'',schemeName:'',requestedAmount:'',offeredAmount:'',offeredTenureMonths:'',requestedTenureMonths:'',purpose:'',estimatedEmi:'',repaymentMode:'',productDetails:{propertyPurpose:'',propertyType:'',propertyAddress:'',propertyValue:'',ownContribution:'',sellerOrBuilder:'',existingPropertyLoan:'',vehicleMake:'',vehicleModel:'',vehicleVariant:'',vehicleYear:'',vehicleRegistrationLast4:'',dealerName:'',onRoadPrice:'',downPayment:'',usedVehicleValuation:'',sellerName:''}},
  bank:{bankName:'',branchName:'',ifsc:'',accountHolderName:'',accountLast4:''},
  kyc:{panLast4:'',identityProofType:'',identityNumberLast4:''},
  references:[],
  nominee:{name:'',relationship:'',gender:'',contactLast4:''},
  manager:{name:'',code:''},
  documentsProvided:[],
  call:{outcome:'',language:'',customerConsent:null,customerConfirmed:null,callbackAt:'',remarks:''},
  postSanction:{approvedAmount:'',approvedTenureMonths:'',processingFees:'',otherCharges:'',insuranceAmount:'',disbursedAmount:'',disbursementDate:'',lenderLoanAccountLast4:'',reportedBy:''},
});

function valueAt(source,path){ return path.split('.').reduce((value,key)=>value?.[key],source); }
function setAt(source,path,value){
  const parts=path.split('.');
  const result={...source}; let cursor=result, previous=source;
  for(let i=0;i<parts.length-1;i++){ const key=parts[i]; cursor[key]={...(previous?.[key]||{})}; cursor=cursor[key]; previous=previous?.[key]; }
  cursor[parts.at(-1)]=value; return result;
}
function mergeDeep(base,patch){
  const result={...base};
  for(const [key,value] of Object.entries(patch||{})){
    if(value&&typeof value==='object'&&!Array.isArray(value)) result[key]=mergeDeep(base[key]&&typeof base[key]==='object'?base[key]:{},value);
    else if(value!==undefined&&value!==null&&value!=='') result[key]=value;
  }
  return result;
}
const printable=value=>value===null||value===undefined?'':String(value);

export default function LoanTeleverificationForm({lead,user,onToast}){
  const [loading,setLoading]=useState(true),[error,setError]=useState('');
  const [source,setSource]=useState(null),[form,setForm]=useState(emptyForm),[current,setCurrent]=useState(null);
  const [history,setHistory]=useState([]),[pdfs,setPdfs]=useState([]),[permissions,setPermissions]=useState({});
  const [saving,setSaving]=useState(false),[exporting,setExporting]=useState(false);
  const [revisionConflict,setRevisionConflict]=useState(false);
  const submissionRef=useRef({fingerprint:'',key:''});
  const canEdit=current?permissions.canUpdate===true:permissions.canCreate===true;
  const readOnly=!canEdit, hasOutcome=permissions.canUpdateOutcome===true;
  const revision=Number(current?.revision||0);
  const product=form.loan?.product||lead.loan||'';

  async function load({silent=false,clearError=true}={}){
    if(!silent)setLoading(true);
    if(clearError)setError('');
    try{
      const result=await apiRequest('get-loan-televerification',{query:{leadId:lead.id}});
      setSource(result.current?.sourceSnapshot||result.source||null);
      setCurrent(result.current||null);setHistory(result.history||[]);setPdfs(result.pdfs||[]);
      setPermissions(result.permissions||{});
      const next=result.current?.form?mergeDeep(emptyForm(),result.current.form):mergeDeep(emptyForm(),result.prefill||{});
      if(!next.loan.product)next.loan.product=lead.loan||'';
      setForm(next);
      setRevisionConflict(false);
      return true;
    }catch(err){
      setError(err.message||'Could not load the application form.');
      return false;
    }finally{
      if(!silent)setLoading(false);
    }
  }
  useEffect(()=>{load();},[lead.id,user.uid]);

  function update(path,value){setForm(previous=>setAt(previous,path,value));}
  function updateRef(index,key,value){
    setForm(previous=>{const refs=[...(previous.references||[])];refs[index]={...(refs[index]||{}),[key]:value};return {...previous,references:refs};});
  }
  function renderField(label,path,type='text',options={}){
    const currentValue=valueAt(form,path),disabled=readOnly||saving||options.disabled===true;
    return <label className="ltv-field" key={path}><span>{label}{options.required?<i> *</i>:null}</span>
      {options.choices?<select disabled={disabled} required={options.required} value={printable(currentValue)} onChange={e=>update(path,(path==='call.customerConsent'||path==='call.customerConfirmed')?(e.target.value===''?null:e.target.value==='true'):e.target.value)}><option value="">Select…</option>{options.choices.map(pair=><option value={pair[0]} key={pair[0]}>{pair[1]}</option>)}</select>
      :options.textarea?<textarea disabled={disabled} rows={options.rows||2} maxLength={1500} value={printable(currentValue)} onChange={e=>update(path,e.target.value)}/>
      :<input disabled={disabled} type={type} min={options.min} max={options.max} step={options.step} maxLength={options.maxLength} inputMode={options.inputMode} required={options.required} value={printable(currentValue)} onChange={e=>update(path,type==='number'?(e.target.value===''?'':Number(e.target.value)):e.target.value)}/>}
    </label>;
  }
  function toggleDoc(name,checked){
    setForm(previous=>{const next=new Set(previous.documentsProvided||[]);checked?next.add(name):next.delete(name);return {...previous,documentsProvided:[...next]};});
  }
  function addReference(){setForm(previous=>({...previous,references:[...(previous.references||[]),{name:'',contactLast4:'',relationship:''}].slice(0,2)}));}
  function removeReference(index){setForm(previous=>({...previous,references:previous.references.filter((_,i)=>i!==index)}));}

  async function save(status){
    if(readOnly||saving||revisionConflict)return;
    setSaving(true);setError('');
    const payload={...form};if(!hasOutcome)delete payload.postSanction;
    const requestBody={leadId:lead.id,form:payload,formStatus:status,expectedRevision:revision};
    const fingerprint=JSON.stringify(requestBody);
    if(submissionRef.current.fingerprint!==fingerprint){
      const key=globalThis.crypto?.randomUUID?.()||('tv-'+Date.now()+'-'+Math.random().toString(36).slice(2));
      submissionRef.current={fingerprint,key};
    }
    try{
      const result=await apiRequest('save-loan-televerification',{
        method:'POST',body:{...requestBody,submissionId:submissionRef.current.key},
      });
      submissionRef.current={fingerprint:'',key:''};
      setCurrent(previous=>({
        ...(previous||{}),
        revision:Number(result.revision||revision+1),
        formStatus:result.formStatus||status,
        form:payload,
        sourceSnapshot:previous?.sourceSnapshot||source||{},
      }));
      setRevisionConflict(false);
      onToast(result.message||'Application form saved.');
      // Refresh metadata without replacing the form with a full-screen loader.
      // If refresh fails, the confirmed save result remains visible in local state.
      await load({silent:true});
    }catch(err){
      setError(err.message||'Could not save the form.');
      setRevisionConflict(err.code==='REVISION_CONFLICT');
    }finally{setSaving(false);}
  }
  async function downloadPdf(fileId,{notify=true}={}){
    try{
      const signed=await apiRequest('create-download-url',{query:{leadId:lead.id,fileId,kind:'televerification-pdf'}});
      const a=document.createElement('a');
      a.href=signed.downloadUrl;
      a.target='_blank';
      a.rel='noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return true;
    }catch(err){
      if(notify)onToast(err.message||'Could not download the form PDF.');
      return false;
    }
  }
  async function generatePdf(){
    if(exporting)return;setExporting(true);
    try{
      const result=await apiRequest('generate-loan-televerification-pdf',{method:'POST',body:{leadId:lead.id}});
      await load({silent:true});
      const downloaded=await downloadPdf(result.fileId,{notify:false});
      onToast(downloaded
        ? 'Standalone telephone verification PDF is ready.'
        : 'PDF generated and saved. Use the Download action in the saved PDF list if automatic opening was blocked.');
    }catch(err){onToast(err.message||'Could not generate the telephone verification PDF.');}
    finally{setExporting(false);}
  }

  const employmentType=form.employment?.type||'';
  const salaried=employmentType==='salaried_private'||employmentType==='salaried_government';
  const business=employmentType==='self_employed';
  const isHome=product==='Home Loan',isLap=product==='Loan Against Property';
  const isNewCar=product==='New Car Loan',isUsedCar=product==='Used Car Loan';

  if(loading)return <section className="ltv-panel"><p className="ltv-empty">Loading loan application form…</p></section>;
  if(error&&!source&&!current)return <section className="ltv-panel"><div className="ltv-error">{error}</div><button className="ltv-secondary" onClick={load}><RefreshCw size={14}/> Retry</button></section>;

  return <section className="ltv-panel">
    <header className="ltv-head"><div><span className="ltv-kicker">STRUCTURED LOAN TELE-VERIFICATION</span><h3>Customer application form</h3><p>Prefilled lead details are automatic. Confirm information with the customer before completing the form.</p></div><span className={'ltv-status '+(current?.formStatus||'new')}>{current?.formStatus||'Not started'}{revision?' · v'+revision:''}</span></header>
    {error&&<div className="ltv-error" role="alert">{error}{revisionConflict&&<button type="button" className="ltv-secondary" onClick={()=>load({silent:true})}>Reload latest saved version</button>}</div>}
    <div className="ltv-source">
      <div><span>Source type · automatic</span><b>{source?.sourceType||'Bharat Financial Services'}</b></div>
      <div><span>Programme / sub-source · automatic</span><b>{[source?.programme,source?.subSourceType].filter(Boolean).join(' · ')||'Not available'}</b></div>
      <div><span>Sourcing representative · automatic</span><b>{source?.submitterName||'Not available'}</b></div>
      <div><span>Agent code · automatic</span><b>{source?.agentCode||'Not applicable for BFS-created lead'}</b></div>
      <div><span>Login date · automatic</span><b>{source?.loginDate||'Not available'}</b></div>
      <div><span>Form reference · automatic</span><b>{source?.formReference||'Not available'}</b></div>
    </div>
    <div className="ltv-section"><h4>1. Applicant details <small>Prefilled from the lead when available</small></h4><div className="ltv-grid">
      {renderField('Applicant full name','applicant.name','text',{required:true})}
      {renderField("Father's / spouse's name",'applicant.fatherOrSpouseName')}
      {renderField("Mother's name",'applicant.motherName')}
      {renderField('Date of birth','applicant.dateOfBirth','date')}
      {renderField('Gender','applicant.gender','text',{choices:[['male','Male'],['female','Female'],['third_gender','Third gender'],['prefer_not_to_say','Prefer not to say']]})}
      {renderField('Number of dependants','applicant.dependents','number',{min:0,max:30})}
      {renderField('Marital status','applicant.maritalStatus','text',{choices:[['married','Married'],['single','Single'],['divorced','Divorced'],['widowed','Widowed'],['other','Other']]})}
      {renderField('Residence type','applicant.residenceType','text',{choices:[['self_owned','Self-owned'],['rented','Rented'],['family_owned','Family-owned'],['hostel','Hostel'],['company_provided','Company provided'],['paying_guest','Paying guest'],['other','Other']]})}
    </div></div>

    <div className="ltv-section"><h4>2. Contact and address</h4><div className="ltv-grid">
      {renderField('Primary mobile · prefilled','contact.primaryMobile','tel',{required:true,maxLength:10,inputMode:'numeric'})}
      {renderField('Alternate mobile','contact.alternateMobile','tel',{maxLength:10,inputMode:'numeric'})}
      {renderField('Email address','contact.email','email')}
      {renderField('Home landline','contact.landlineHome','tel')}
      {renderField('Office landline','contact.landlineOffice','tel')}
      {renderField('WhatsApp number','contact.whatsapp','tel',{maxLength:10,inputMode:'numeric'})}
      {renderField('Residential address','address.line1')}
      {renderField('Nearest landmark','address.landmark')}
      {renderField('PIN code','address.pinCode','text',{maxLength:6,inputMode:'numeric'})}
      {renderField('City / village · prefilled','address.city')}
      {renderField('District','address.district')}
      {renderField('State · prefilled','address.state')}
      {renderField('Years at current address','address.yearsCurrentAddress','number',{min:0,max:80,step:0.5})}
      {renderField('Years in current city','address.yearsCurrentCity','number',{min:0,max:80,step:0.5})}
      <label className="ltv-check"><input type="checkbox" checked={form.address.isPermanent===true} disabled={readOnly} onChange={e=>update('address.isPermanent',e.target.checked)}/> This is the permanent address</label>
    </div></div>

    <div className="ltv-section"><h4>3. Employment and income <small>Conditional on the customer's employment type</small></h4><div className="ltv-grid">
      {renderField('Occupation type','employment.type','text',{choices:EMPLOYMENT})}
      {renderField(business?'Business / trade name':'Organisation / employer','employment.organisation')}
      {renderField('Organisation / business type','employment.organisationType','text',{choices:[['government','Government'],['private','Private'],['limited','Limited company'],['public','Public company'],['proprietorship','Proprietorship'],['partnership','Partnership'],['society','Society'],['other','Other']]})}
      {renderField('Office / business address','employment.officeAddress')}
      {renderField('Office landmark','employment.officeLandmark')}
      {renderField('Office PIN code','employment.officePinCode','text',{maxLength:6,inputMode:'numeric'})}
      {renderField('Office city','employment.officeCity')}
      {renderField('Office district','employment.officeDistrict')}
      {renderField('Office state','employment.officeState')}
      {renderField('Official phone','employment.officialPhone','tel',{maxLength:10,inputMode:'numeric'})}
      {renderField('Official email','employment.officialEmail','email')}
      {salaried?renderField('Designation','employment.designation'):null}
      {renderField(business?'Nature of business':'Nature of work','employment.natureOfWork')}
      {business?renderField('Industry type','employment.industryType'):null}
      {renderField('Total work / business experience (years)','employment.totalExperienceYears','number',{min:0,max:80,step:0.5})}
      {renderField('Years in current job / business','employment.currentTenureYears','number',{min:0,max:80,step:0.5})}
      {renderField(business?'Net monthly business income':'Net monthly salary','employment.netMonthlyIncome','number',{min:0,max:100000000})}
      {renderField('Last financial year ITR amount','employment.lastYearItrAmount','number',{min:0,max:100000000})}
    </div></div>

    <div className="ltv-section"><h4>4. Loan requirement <small>Customer request, indicative offer, lender sanction and actual disbursal remain separate</small></h4><div className="ltv-grid">
      {renderField('Loan product · from lead','loan.product','text',{choices:PRODUCTS.map(x=>[x,x]),disabled:true})}
      {renderField('Scheme / programme','loan.schemeName')}
      {renderField('Requested loan amount · customer stated','loan.requestedAmount','number',{min:0,max:100000000})}
      {renderField('Offered / discussed amount · indicative only','loan.offeredAmount','number',{min:0,max:100000000})}
      {renderField('Offered / discussed tenure (months)','loan.offeredTenureMonths','number',{min:1,max:600})}
      {renderField('Requested tenure (months)','loan.requestedTenureMonths','number',{min:1,max:600})}
      {renderField('Purpose of loan','loan.purpose')}
      {renderField('Estimated EMI · indicative','loan.estimatedEmi','number',{min:0,max:100000000})}
      {renderField('Repayment mode','loan.repaymentMode','text',{choices:[['NACH','NACH'],['ECS','ECS'],['UPI','UPI'],['Standing Instruction','Standing Instruction'],['Other','Other']]})}
    </div>
    {(isHome||isLap)&&<div className="ltv-subsection"><h5>{isHome?'Home loan':'Loan against property'} details</h5><div className="ltv-grid">
      {renderField('Property purpose','loan.productDetails.propertyPurpose')}
      {renderField('Property type','loan.productDetails.propertyType')}
      {renderField('Property address / location','loan.productDetails.propertyAddress')}
      {renderField('Estimated property value','loan.productDetails.propertyValue','number',{min:0,max:100000000})}
      {renderField('Own contribution','loan.productDetails.ownContribution','number',{min:0,max:100000000})}
      {renderField('Seller / builder','loan.productDetails.sellerOrBuilder')}
      {renderField('Existing property loan / encumbrance','loan.productDetails.existingPropertyLoan')}
    </div></div>}
    {(isNewCar||isUsedCar)&&<div className="ltv-subsection"><h5>{isNewCar?'New vehicle':'Used vehicle'} details</h5><div className="ltv-grid">
      {renderField('Vehicle make','loan.productDetails.vehicleMake')}
      {renderField('Model','loan.productDetails.vehicleModel')}
      {renderField('Variant','loan.productDetails.vehicleVariant')}
      {renderField('Vehicle year','loan.productDetails.vehicleYear','number',{min:1900,max:new Date().getFullYear()+1})}
      {renderField('Registration number · last four only','loan.productDetails.vehicleRegistrationLast4','text',{maxLength:4})}
      {renderField('Dealer name','loan.productDetails.dealerName')}
      {isNewCar?renderField('On-road price','loan.productDetails.onRoadPrice','number',{min:0,max:100000000}):null}
      {renderField('Down payment','loan.productDetails.downPayment','number',{min:0,max:100000000})}
      {isUsedCar?renderField('Used vehicle valuation','loan.productDetails.usedVehicleValuation','number',{min:0,max:100000000}):null}
      {isUsedCar?renderField('Seller name','loan.productDetails.sellerName'):null}
    </div></div>}
    </div>

    <div className="ltv-section"><h4>5. Bank and KYC cross-check <small>Only last four digits are recorded for account and identity numbers</small></h4><div className="ltv-grid">
      {renderField('Bank name','bank.bankName')}
      {renderField('Bank branch','bank.branchName')}
      {renderField('IFSC code','bank.ifsc','text',{maxLength:11})}
      {renderField('Account holder name','bank.accountHolderName')}
      {renderField('Bank account · last four only','bank.accountLast4','text',{maxLength:4})}
      {renderField('PAN · last four only','kyc.panLast4','text',{maxLength:4})}
      {renderField('Identity proof type','kyc.identityProofType')}
      {renderField('Identity document · last four only','kyc.identityNumberLast4','text',{maxLength:4})}
    </div><div className="ltv-checklist"><b>Documents stated as received from customer</b><div>{DOC_TYPES.map(name=><label key={name}><input type="checkbox" disabled={readOnly} checked={(form.documentsProvided||[]).includes(name)} onChange={e=>toggleDoc(name,e.target.checked)}/>{name}</label>)}</div></div></div>

    <div className="ltv-section"><h4>6. References and nominee <small>Optional; collect only where required</small></h4>
      {(form.references||[]).map((item,index)=><div className="ltv-reference" key={index}><b>Reference {index+1}</b><div className="ltv-grid">
        <label className="ltv-field"><span>Name</span><input disabled={readOnly} value={item.name||''} onChange={e=>updateRef(index,'name',e.target.value)}/></label>
        <label className="ltv-field"><span>Contact · last four</span><input disabled={readOnly} maxLength={4} value={item.contactLast4||''} onChange={e=>updateRef(index,'contactLast4',e.target.value)}/></label>
        <label className="ltv-field"><span>Relationship</span><input disabled={readOnly} value={item.relationship||''} onChange={e=>updateRef(index,'relationship',e.target.value)}/></label>
      </div>{!readOnly&&<button type="button" className="ltv-link danger" onClick={()=>removeReference(index)}><Trash2 size={13}/> Remove reference</button>}</div>)}
      {!readOnly&&(form.references||[]).length<2&&<button type="button" className="ltv-secondary" onClick={addReference}><Plus size={14}/> Add reference</button>}
      <div className="ltv-grid">
        {renderField('Nominee name','nominee.name')}
        {renderField('Nominee relationship','nominee.relationship')}
        {renderField('Nominee gender','nominee.gender','text',{choices:[['male','Male'],['female','Female'],['third_gender','Third gender'],['prefer_not_to_say','Prefer not to say']]})}
        {renderField('Nominee contact · last four','nominee.contactLast4','text',{maxLength:4})}
        {renderField('Manager name · manual','manager.name')}
        {renderField('Manager code · manual','manager.code')}
      </div>
    </div>

    <div className="ltv-section"><h4>7. Call outcome and customer confirmation</h4><div className="ltv-grid">
      {renderField('Call outcome','call.outcome','text',{choices:CALL_OUTCOMES,required:true})}
      {renderField('Language used','call.language')}
      {renderField('Callback date','call.callbackAt','date')}
      {renderField('Customer consented to continue this verification','call.customerConsent','text',{choices:[['true','Yes'],['false','No'],['','Not recorded']]})}
      {renderField('Customer confirmed details read back','call.customerConfirmed','text',{choices:[['true','Yes'],['false','No'],['','Not recorded']]})}
      {renderField('Call remarks','call.remarks','text',{textarea:true,rows:3})}
    </div></div>

    {hasOutcome&&<div className="ltv-section"><h4>8. Lender-reported sanction and disbursement <small>Separate later-stage information; not BFS loan approval</small></h4><div className="ltv-grid">
      {renderField('Approved / sanctioned amount','postSanction.approvedAmount','number',{min:0,max:100000000})}
      {renderField('Approved tenure (months)','postSanction.approvedTenureMonths','number',{min:1,max:600})}
      {renderField('Processing fees','postSanction.processingFees','number',{min:0,max:10000000})}
      {renderField('Other charges','postSanction.otherCharges','number',{min:0,max:10000000})}
      {renderField('Insurance amount','postSanction.insuranceAmount','number',{min:0,max:10000000})}
      {renderField('Actually disbursed amount','postSanction.disbursedAmount','number',{min:0,max:100000000})}
      {renderField('Disbursement date','postSanction.disbursementDate','date')}
      {renderField('Lender loan account · last four','postSanction.lenderLoanAccountLast4','text',{maxLength:4})}
      {renderField('Outcome reported by','postSanction.reportedBy')}
    </div></div>}

    <div className="ltv-notice"><ShieldCheck size={16}/><span>Internal BFS record only. An indicative offer is not a lender commitment. This is not a lender sanction letter, lender-issued KFS, agreement or guarantee of approval. Do not enter full Aadhaar, full PAN or full bank account numbers.</span></div>
    <div className="ltv-actions">
      {!readOnly&&<><button type="button" className="ltv-secondary" disabled={saving||revisionConflict} onClick={()=>save('draft')}><Save size={14}/>{saving?'Saving…':'Save draft'}</button><button type="button" className="ltv-primary" disabled={saving||revisionConflict} onClick={()=>save('completed')}><ShieldCheck size={14}/>{saving?'Saving…':'Mark form complete'}</button></>}
      {permissions.canExport&&current&&<button type="button" className="ltv-secondary" disabled={exporting||saving||revisionConflict} onClick={generatePdf}><Download size={14}/>{exporting?'Preparing PDF…':current.formStatus==='completed'?'Generate standalone form PDF':'Generate draft form PDF'}</button>}
      <button type="button" className="ltv-icon" disabled={loading||saving} onClick={load} title="Refresh"><RefreshCw size={15}/></button>
    </div>
    {pdfs.length>0&&<div className="ltv-history"><h4>Standalone form PDFs</h4>{pdfs.map(item=><div key={item.id}><span><FileText size={14}/>{item.fileName} · Revision {item.revision||'—'}</span><button type="button" onClick={()=>downloadPdf(item.id)}><Download size={13}/> Download</button></div>)}</div>}
    {history.length>0&&<div className="ltv-history"><h4>Form revision history</h4>{history.map(item=><div key={item.id}><span>Revision {item.revision} · {item.formStatus} · {item.actorName||'BFS user'}</span><small>{item.createdAt?new Date(item.createdAt).toLocaleString('en-IN'):'Date unavailable'}{item.changedFields?.length?' · Updated: '+item.changedFields.join(', '):''}</small></div>)}</div>}
    <p className="ltv-footnote">The existing short telephone questionnaire remains separate under Questionnaire. Supporting documents and admin visit photographs are not included in this standalone PDF.</p>
  </section>;
}
