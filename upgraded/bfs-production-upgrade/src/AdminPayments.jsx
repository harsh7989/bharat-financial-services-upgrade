import React,{useEffect,useRef,useState} from 'react';
import {apiRequest} from './firebase';
import {RefreshCw,IndianRupee,Receipt,Link2,AlertTriangle} from 'lucide-react';

export default function AdminPayments({onToast,canManageFees=false,canAttachExternal=false,isSystemOwner=false}) {
  const [items,setItems] = useState([]);
  const [externalLinks,setExternalLinks] = useState([]);
  const [totalRevenue,setTotalRevenue] = useState(0);
  const [environment,setEnvironment] = useState('sandbox');
  const [cscFee,setCscFee] = useState('499');
  const [salesFee,setSalesFee] = useState('0');
  const [loading,setLoading] = useState(false);
  const [saving,setSaving] = useState(false);
  const lastAutoSyncAt = useRef(0);
  const [linkForm,setLinkForm] = useState({
    targetType:'application', targetId:'', linkId:'', expectedAmount:'499', confirmUniqueLink:false,
  });
  const [manualLinkForm,setManualLinkForm] = useState({targetType:'lead',targetId:'',expectedAmount:''});
  const [manualLinkCreated,setManualLinkCreated] = useState(null);
  const [phonepeLinkForm,setPhonepeLinkForm] = useState({leadId:'',expectedAmount:''});
  const [phonepeLinkCreated,setPhonepeLinkCreated] = useState(null);
  const [manualReview,setManualReview] = useState({});

  function applyRecords(result) {
    setItems(result.items || []);
    setExternalLinks(result.externalLinks || []);
    setTotalRevenue(Number(result.totalRevenue || 0));
    setEnvironment(result.environment === 'production' ? 'production' : 'sandbox');
  }

  async function syncExternal(link) {
    return apiRequest('admin-sync-payment-link',{
      method:'POST',
      body:{
        targetType:link.targetType,
        targetId:link.targetId,
        linkId:link.linkId,
        expectedAmount:link.expectedAmount,
        confirmUniqueLink:true,
      },
    });
  }

  async function load({autoSync=true}={}) {
    setLoading(true);
    try {
      const result = await apiRequest('admin-payment-records');
      applyRecords(result);
      if (canAttachExternal && autoSync && Date.now()-lastAutoSyncAt.current >= 60_000) {
        const pending = (result.externalLinks || [])
          .filter(x=>['PENDING','PARTIAL'].includes(String(x.status||'')))
          .sort((a,b)=>Number(a.lastSyncedAt||0)-Number(b.lastSyncedAt||0))
          .slice(0,5);
        if (pending.length) {
          lastAutoSyncAt.current = Date.now();
          await Promise.allSettled(pending.map(syncExternal));
          const refreshed = await apiRequest('admin-payment-records');
          applyRecords(refreshed);
        }
      }
    } catch(e) {
      onToast(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    apiRequest('admin-dashboard-summary')
      .then(x => {
        setCscFee(String(x.cscRegistrationFee ?? x.registrationFee ?? 499));
        setSalesFee(String(x.salesRegistrationFee ?? 0));
      })
      .catch(() => {});
  }, []);

  async function saveFee(e,agentType,fee) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('update-registration-fee', {method:'PUT',body:{agentType,fee:Number(fee)}});
      onToast((agentType==='sales'?'Banking Sales Representative':'Digital Seva Partner')+' application fee updated.');
    } catch(e) {
      onToast(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function addPaymentLink(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const result = await apiRequest('admin-sync-payment-link',{
        method:'POST',
        body:{
          targetType:linkForm.targetType,
          targetId:linkForm.targetId.trim(),
          linkId:linkForm.linkId.trim(),
          expectedAmount:linkForm.targetType==='lead'?Number(linkForm.expectedAmount):undefined,
          confirmUniqueLink:linkForm.confirmUniqueLink,
        },
      });
      const statusText = result.status==='DUPLICATE_PAID'
        ? 'Duplicate payment detected — review/refund required.'
        : result.status==='PAID'
          ? 'Cashfree confirms payment received.'
          : result.status==='PARTIAL'
            ? 'Partial payment received; record remains pending.'
            : 'Link added; no payment received yet.';
      onToast(statusText+' Received ₹'+Number(result.amountPaid||0).toLocaleString('en-IN')+'.');
      setLinkForm(x=>({...x,targetId:'',linkId:'',confirmUniqueLink:false}));
      await load({autoSync:false});
    } catch(e) {
      onToast(e.message||'Could not sync the Cashfree payment link.');
    } finally {
      setSaving(false);
    }
  }

  async function createManualUpiLink(e) {
    e.preventDefault();
    setSaving(true);
    setManualLinkCreated(null);
    try {
      const result = await apiRequest('admin-create-manual-upi-link',{
        method:'POST',
        body:{
          targetType:manualLinkForm.targetType,
          targetId:manualLinkForm.targetId.trim(),
          expectedAmount:manualLinkForm.targetType==='lead'?Number(manualLinkForm.expectedAmount):undefined,
        },
      });
      setManualLinkCreated(result);
      setManualLinkForm(x=>({...x,targetId:'',expectedAmount:''}));
      onToast('Direct UPI payment link created for '+fmt(result.expectedAmount)+'. Share the HTTPS link with the customer.');
      await load({autoSync:false});
    } catch(e) {
      onToast(e.message||'Could not create a direct UPI payment link.');
    } finally {
      setSaving(false);
    }
  }

  async function createPhonePeLeadLink(e) {
    e.preventDefault();
    setSaving(true);
    setPhonepeLinkCreated(null);
    try {
      const result = await apiRequest('admin-create-phonepe-link',{
        method:'POST',
        body:{
          leadId:phonepeLinkForm.leadId.trim(),
          expectedAmount:phonepeLinkForm.expectedAmount,
        },
      });
      setPhonepeLinkCreated(result);
      setPhonepeLinkForm({leadId:'',expectedAmount:''});
      onToast('PhonePe checkout link created for '+fmt(result.expectedAmount)+'. Share the hosted checkout URL with the customer.');
      await load({autoSync:false});
    } catch(e) {
      onToast(e.message||'Could not create a PhonePe checkout link.');
    } finally {
      setSaving(false);
    }
  }

  function changeManualReview(orderId,key,value) {
    setManualReview(current=>({
      ...current,
      [orderId]:{...(current[orderId]||{}),[key]:value},
    }));
  }

  async function reviewManualUpi(item,decision) {
    const form=manualReview[item.orderId]||{};
    if(decision==='confirm'&&!form.bankMatched){
      onToast('Confirm that you checked the receiving bank statement before marking this payment paid.');
      return;
    }
    setSaving(true);
    try {
      const result=await apiRequest('admin-review-manual-upi',{
        method:'POST',
        body:{
          orderId:item.orderId,
          decision,
          utr:form.utr||item.upiUtr||'',
          receivedAmount:form.receivedAmount===undefined?item.amount:Number(form.receivedAmount),
          confirmBankCredit:decision==='confirm'&&form.bankMatched===true,
          reason:form.reason||'',
        },
      });
      onToast(result.duplicate
        ? 'Duplicate payment detected. The application was not marked paid; review/refund required.'
        : decision==='confirm'?'Bank credit verified. Payment marked successful.':'Payment marked rejected.');
      await load({autoSync:false});
    } catch(e) {
      onToast(e.message||'Could not update this manual UPI payment.');
    } finally {
      setSaving(false);
    }
  }

  async function syncOne(link) {
    setSaving(true);
    try {
      const result = await syncExternal(link);
      onToast('Updated '+link.linkId+': '+result.status+' · received ₹'+Number(result.amountPaid||0).toLocaleString('en-IN')+'.');
      await load({autoSync:false});
    } catch(e) {
      onToast(e.message||'Could not sync this payment link.');
    } finally {
      setSaving(false);
    }
  }

  const environmentLabel = environment === 'production' ? 'Live' : 'Sandbox';
  const fmt = value => '₹'+Number(value||0).toLocaleString('en-IN');
  const comparisonLabel = value => ({
    OVERPAID:'Overpaid', UNDERPAID:'Underpaid', MATCHED:'Matches expected amount',
  }[value] || value || 'Not compared');

  return <div className="bfs-admin-applications">
    <div className="page-heading">
      <div>
        <div className="eyebrow dark">PAYMENT MANAGEMENT</div>
        <h1>Payment records</h1>
        <p>Cashfree, PhonePe and direct UPI payments. Direct UPI stays pending until a System Owner verifies the bank credit.</p>
      </div>
      <button className="secondary-btn" onClick={()=>load()} disabled={loading}>
        <RefreshCw size={15}/> {loading?'Checking…':'Refresh'}
      </button>
    </div>

    {canManageFees && <div className="bfs-programme-fee-settings">
      <form className="bfs-fee-settings" onSubmit={e=>saveFee(e,'csc',cscFee)}>
        <label>Digital Seva Partner (CSC VLE) fee (₹)
          <input type="number" min="0" max="10000" required value={cscFee} onChange={e=>setCscFee(e.target.value)}/>
        </label>
        <button className="primary-btn" disabled={saving}>{saving?'Saving…':'Save Digital Seva fee'}</button>
      </form>
      <form className="bfs-fee-settings" onSubmit={e=>saveFee(e,'sales',salesFee)}>
        <label>Banking Sales Representative fee (₹)
          <input type="number" min="0" max="10000" required value={salesFee} onChange={e=>setSalesFee(e.target.value)}/>
        </label>
        <button className="primary-btn" disabled={saving}>{saving?'Saving…':'Save Banking Sales fee'}</button>
      </form>
      <p className="bfs-fee-zero-note">Set a fee to ₹0 when no application payment is required. Banking Sales Representative applications default to no fee.</p>
    </div>}

    {canAttachExternal && <section className="bfs-external-link-panel">
      <div className="bfs-external-link-heading">
        <div><b><Link2 size={16}/> Add an external Cashfree payment link</b><p>Attach a unique Cashfree dashboard link to an existing agent application or customer loan lead. Customers can pay using methods enabled on that Cashfree link, including UPI where enabled. An agent application must have a configured fee.</p></div>
      </div>
      <form className="bfs-external-link-form" onSubmit={addPaymentLink}>
        <label>Record type
          <select value={linkForm.targetType} onChange={e=>setLinkForm(x=>({...x,targetType:e.target.value}))}>
            <option value="application">Agent Application (Digital Seva or Banking Sales)</option>
            <option value="lead">Customer Lead</option>
          </select>
        </label>
        <label>{linkForm.targetType==='application'?'Application ID':'Lead ID'}
          <input required value={linkForm.targetId} onChange={e=>setLinkForm(x=>({...x,targetId:e.target.value}))} placeholder={linkForm.targetType==='application'?'Paste application ID':'Paste lead ID'}/>
        </label>
        <label>Cashfree Link ID
          <input required maxLength="50" value={linkForm.linkId} onChange={e=>setLinkForm(x=>({...x,linkId:e.target.value}))} placeholder="Cashfree merchant Link ID"/>
        </label>
        {linkForm.targetType==='lead'&&<label>Expected amount (₹)
          <input type="number" min="1" max="10000" required value={linkForm.expectedAmount} onChange={e=>setLinkForm(x=>({...x,expectedAmount:e.target.value}))}/>
        </label>}
        {linkForm.targetType==='application'&&<p className="bfs-external-fee-note">Expected fee is read from the selected application. Use a one-time link with partial payments disabled and an amount at least this high.</p>}
        <label className="bfs-link-confirm">
          <input type="checkbox" checked={linkForm.confirmUniqueLink} onChange={e=>setLinkForm(x=>({...x,confirmUniqueLink:e.target.checked}))}/>
          I confirm this is a unique payment link used only for this person, not a shared/reusable link.
        </label>
        <button className="primary-btn" disabled={saving||!linkForm.confirmUniqueLink}>{saving?'Verifying…':'Verify & attach link'}</button>
      </form>
      <small className="bfs-link-security-note"><AlertTriangle size={13}/> Enter the Cashfree merchant Link ID shown in link details, not just the public payments URL. Customer email/mobile returned by Cashfree must match the selected record when provided. Amount and status are fetched server-side; never mark payment paid manually.</small>
    </section>}

    {isSystemOwner && <section className="bfs-external-link-panel">
      <div className="bfs-external-link-heading">
        <div><b><Link2 size={16}/> Create a direct UPI payment link</b><p>Create a fixed-amount BFS payment page for an agent application or customer lead. The customer submits a UTR; you must check the receiving bank account before confirming payment.</p></div>
      </div>
      <form className="bfs-external-link-form" onSubmit={createManualUpiLink}>
        <label>Record type
          <select value={manualLinkForm.targetType} onChange={e=>setManualLinkForm(x=>({...x,targetType:e.target.value}))}>
            <option value="lead">Customer Lead</option>
            <option value="application">Agent Application</option>
          </select>
        </label>
        <label>{manualLinkForm.targetType==='application'?'Application ID':'Lead ID'}
          <input required value={manualLinkForm.targetId} onChange={e=>setManualLinkForm(x=>({...x,targetId:e.target.value}))} placeholder="Paste record ID"/>
        </label>
        {manualLinkForm.targetType==='lead'&&<label>Expected amount (₹)
          <input type="number" min="1" max="100000" step="0.01" required value={manualLinkForm.expectedAmount} onChange={e=>setManualLinkForm(x=>({...x,expectedAmount:e.target.value}))}/>
        </label>}
        {manualLinkForm.targetType==='application'&&<p className="bfs-external-fee-note">The amount is read from the selected application; it cannot be changed here.</p>}
        <button className="primary-btn" disabled={saving}>{saving?'Creating…':'Create direct UPI link'}</button>
      </form>
      {manualLinkCreated?.shareUrl&&<div className="bfs-info" style={{marginTop:12}}>
        <b>Payment link created · {fmt(manualLinkCreated.expectedAmount)}</b>
        <p><a href={manualLinkCreated.shareUrl} target="_blank" rel="noopener noreferrer">{manualLinkCreated.shareUrl}</a></p>
        <button type="button" className="secondary-btn" onClick={async()=>{try{await navigator.clipboard.writeText(manualLinkCreated.shareUrl);onToast('Payment link copied.');}catch{onToast('Select and copy the payment link manually.');}}}>Copy payment link</button>
      </div>}
    </section>}

    {isSystemOwner && <section className="bfs-external-link-panel">
      <div className="bfs-external-link-heading">
        <div><b><Link2 size={16}/> Create a PhonePe payment link</b><p>Create a hosted PhonePe PG checkout for a customer lead. PhonePe must be activated and configured in Netlify. This link is not created through a manual UPI transfer.</p></div>
      </div>
      <form className="bfs-external-link-form" onSubmit={createPhonePeLeadLink}>
        <label>Customer lead ID
          <input required value={phonepeLinkForm.leadId} onChange={e=>setPhonepeLinkForm(x=>({...x,leadId:e.target.value.trim()}))} placeholder="BFS-..."/>
        </label>
        <label>Expected amount (₹)
          <input type="number" min="1" max="100000" step="0.01" required value={phonepeLinkForm.expectedAmount} onChange={e=>setPhonepeLinkForm(x=>({...x,expectedAmount:e.target.value}))}/>
        </label>
        <button className="primary-btn" disabled={saving}>{saving?'Creating PhonePe checkout…':'Create PhonePe payment link'}</button>
      </form>
      {phonepeLinkCreated?.redirectUrl&&<div className="bfs-info" style={{marginTop:12}}>
        <b>PhonePe checkout created · {fmt(phonepeLinkCreated.expectedAmount)}</b>
        <p><a href={phonepeLinkCreated.redirectUrl} target="_blank" rel="noopener noreferrer">{phonepeLinkCreated.redirectUrl}</a></p>
        <button type="button" className="secondary-btn" onClick={async()=>{try{await navigator.clipboard.writeText(phonepeLinkCreated.redirectUrl);onToast('PhonePe checkout URL copied.');}catch{onToast('Select and copy the PhonePe checkout URL manually.');}}}>Copy PhonePe checkout URL</button>
      </div>}
    </section>}

    <div className="bfs-payment-total">
      <span>
        <IndianRupee size={18}/> Successful and externally received amounts
        <span className={'bfs-app-status '+(environment==='production'?'approved':'')}>{environmentLabel}</span>
      </span>
      <b>{fmt(totalRevenue)}</b>
    </div>

    <section className="bfs-external-payments">
      <div className="bfs-external-link-heading"><div><b>External Cashfree links</b><p>Cashfree webhooks update attached links when their status changes. Opening or refreshing this page also checks up to 5 oldest pending/partial links, at most once per minute, as a fallback.</p></div></div>
      {!externalLinks.length
        ? <div className="empty-state"><Link2 size={24}/><b>No external links attached</b><span>Attach a Cashfree Link ID above to start tracking it.</span></div>
        : externalLinks.map(link=><article className="bfs-payment-row" key={link.id}>
          <div>
            <b>{link.targetName||link.targetId}</b>
            <small>{link.targetType==='application'?'Agent application':'Customer lead'} · {link.targetId}</small>
            <small>Cashfree Link ID: {link.linkId}</small>
            <small>Expected: {fmt(link.expectedAmount)} · Link amount: {fmt(link.linkAmount)}</small>
            <small>{link.lastSyncedAt?'Last checked '+new Date(link.lastSyncedAt).toLocaleString('en-IN'):'Not synced yet'}</small>
            {link.lastWebhookError&&<small className="bfs-payment-link-error">Webhook needs review: {link.lastWebhookError}</small>}
          </div>
          <div>
            <strong>{fmt(link.amountPaid)}</strong>
            <span className={'bfs-app-status '+(link.status==='PAID'?'approved':link.status==='DUPLICATE_PAID'?'rejected':'manual_verification_pending')}>{String(link.status||'PENDING').replaceAll('_',' ')}</span>
            <small>{comparisonLabel(link.amountComparison)}</small>
            {canAttachExternal && <button className="secondary-btn bfs-sync-one" onClick={()=>syncOne(link)} disabled={saving}><RefreshCw size={13}/> Sync now</button>}
          </div>
        </article>)
      }
    </section>

    <section className="bfs-internal-payments">
      <div className="bfs-external-link-heading"><div><b>Website Cashfree checkouts</b><p>Orders started from the applicant portal.</p></div></div>
      {items.length === 0
        ? <div className="empty-state"><Receipt size={26}/><b>No website payment orders yet</b><span>Cashfree checkout orders will appear here.</span></div>
        : items.map(item => <article className="bfs-payment-row" key={item.id}>
          <div>
            <b>{item.orderId}</b>
            <small>{item.targetType==='lead'?'Customer lead':'Agent application'}: {item.targetId||item.applicationId||'—'}</small>
            <small>Provider: {item.provider==='phonepe'?'PhonePe':item.provider==='manual_upi'?'Direct UPI':'Cashfree'}</small>
            <small>{item.createdAt ? new Date(item.createdAt).toLocaleString('en-IN') : 'Date unavailable'}</small>
          </div>
          <div>
            <strong>{fmt(item.amount)}</strong>
            <span className={'bfs-app-status '+(item.status==='SUCCESS'?'approved':'payment_pending')}>{item.status}</span>
            <small>{item.environment==='production'?'Live':item.environment==='manual'?'Manual bank verification':'Sandbox'}</small>
            {item.upiUtr&&<small>UTR: {item.upiUtr}</small>}
            {isSystemOwner&&item.provider==='phonepe'&&item.targetType==='lead'&&item.redirectUrl&&['PENDING','CREATING','CREATE_UNKNOWN'].includes(item.status)&&<button type="button" className="secondary-btn" onClick={async()=>{try{await navigator.clipboard.writeText(item.redirectUrl);onToast('PhonePe checkout URL copied.');}catch{onToast('Select and copy the checkout URL manually.');}}}>Copy checkout URL</button>}
            {item.reviewReason&&<small>{item.reviewReason}</small>}
            {item.lastPaymentAttemptStatus&&<small>Last attempt: {item.lastPaymentAttemptStatus}</small>}
            {isSystemOwner&&item.provider==='manual_upi'&&['PENDING','PENDING_REVIEW'].includes(item.status)&&<div className="bfs-manual-upi-review">
              <label>Bank UTR
                <input value={(manualReview[item.orderId]?.utr ?? item.upiUtr ?? '')} onChange={e=>changeManualReview(item.orderId,'utr',e.target.value.toUpperCase().replace(/\\s/g,'').slice(0,35))} placeholder="Enter bank transaction reference"/>
              </label>
              <label>Amount credited (₹)
                <input type="number" min="0.01" step="0.01" value={manualReview[item.orderId]?.receivedAmount ?? String(item.amount||'')} onChange={e=>changeManualReview(item.orderId,'receivedAmount',e.target.value)}/>
              </label>
              <label className="bfs-link-confirm">
                <input type="checkbox" checked={Boolean(manualReview[item.orderId]?.bankMatched)} onChange={e=>changeManualReview(item.orderId,'bankMatched',e.target.checked)}/>
                I matched this exact amount and UTR in the BFS receiving bank account.
              </label>
              <button type="button" className="primary-btn" disabled={saving||!manualReview[item.orderId]?.bankMatched} onClick={()=>reviewManualUpi(item,'confirm')}>Confirm bank credit</button>
              <label>Rejection reason (if not received / mismatched)
                <input value={manualReview[item.orderId]?.reason||''} onChange={e=>changeManualReview(item.orderId,'reason',e.target.value)} placeholder="Reason for rejection"/>
              </label>
              <button type="button" className="secondary-btn" disabled={saving||!(manualReview[item.orderId]?.reason||'').trim()} onClick={()=>reviewManualUpi(item,'reject')}>Reject UTR/payment</button>
            </div>}
          </div>
        </article>)
      }
    </section>
  </div>;
}
