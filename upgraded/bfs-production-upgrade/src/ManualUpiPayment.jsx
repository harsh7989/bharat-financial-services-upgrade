import React,{useEffect,useState} from 'react';
import {ArrowUpRight,CheckCircle2,Copy,LoaderCircle,RefreshCw,ShieldCheck,Smartphone} from 'lucide-react';

const endpoint='/ .netlify'.replace(' ', '')+'/functions/';

export default function ManualUpiPayment(){
  const orderId=new URLSearchParams(window.location.search).get('order')||'';
  const [payment,setPayment]=useState(null);
  const [utr,setUtr]=useState('');
  const [loading,setLoading]=useState(true);
  const [submitting,setSubmitting]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [copied,setCopied]=useState(false);

  async function load(){
    setLoading(true);setError('');
    try{
      const response=await fetch(endpoint+'public-manual-upi-details?orderId='+encodeURIComponent(orderId),{headers:{accept:'application/json'},cache:'no-store'});
      const result=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(result.error||'Could not load this payment link.');
      setPayment(result);
    }catch(e){setError(e.message||'Could not load this payment link.');}
    finally{setLoading(false);}
  }
  useEffect(()=>{load();},[orderId]);

  async function copy(value,label){
    try{
      await navigator.clipboard.writeText(value);
      setCopied(true);setMessage(label+' copied.');
      window.setTimeout(()=>setCopied(false),1800);
    }catch{setError('Copy is unavailable in this browser. Select and copy the value manually.');}
  }

  async function submitUtr(event){
    event.preventDefault();setSubmitting(true);setError('');setMessage('');
    try{
      const response=await fetch(endpoint+'submit-manual-upi-utr',{
        method:'POST',headers:{'content-type':'application/json',accept:'application/json'},
        body:JSON.stringify({orderId,utr}),
      });
      const result=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(result.error||'Could not submit the UTR.');
      setPayment(current=>({...current,status:'PENDING_REVIEW',utrSubmitted:true}));
      setMessage(result.message||'Your payment reference has been submitted for verification.');
    }catch(e){setError(e.message||'Could not submit the UTR.');}
    finally{setSubmitting(false);}
  }

  return <main className="bfs-public-page">
    <header className="bfs-public-top">
      <div className="brand-mark"><div className="brand-icon"><ShieldCheck size={21}/></div><div><b>Bharat Financial</b><small>SERVICES · SECURE PAYMENT</small></div></div>
      <a className="secondary-btn" href="/">Back to website</a>
    </header>
    <section className="bfs-application-card" style={{maxWidth:620}}>
      <div className="eyebrow dark">DIRECT UPI PAYMENT</div>
      <h1>Complete your payment</h1>
      {loading&&<p><LoaderCircle size={16}/> Loading secure payment details…</p>}
      {!loading&&error&&!payment&&<div className="bfs-error">{error}</div>}
      {payment&&<>
        {payment.status==='PENDING_REVIEW'?<div className="bfs-info"><CheckCircle2 size={18}/> Your UPI reference has been submitted. The BFS team will verify the actual bank credit before confirming payment.</div>:null}
        {payment.status==='SUCCESS'?<div className="bfs-info"><CheckCircle2 size={18}/> This payment has been verified by Bharat Financial Services.</div>:null}
        {['REJECTED','EXPIRED','CANCELLED'].includes(payment.status)?<div className="bfs-error">{payment.message||'This payment link is no longer active.'}</div>:null}
        <div className="bfs-status-card" style={{marginTop:18}}>
          <small>Amount to pay</small>
          <strong style={{fontSize:32}}>₹{Number(payment.amount||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}</strong>
          <span>Payment reference: {payment.reference}</span>
        </div>
        <div style={{display:'grid',gap:12,marginTop:20}}>
          <div style={{display:'flex',justifyContent:'space-between',gap:12,alignItems:'center',flexWrap:'wrap'}}>
            <span><b>Payee</b><br/><small>{payment.payeeName}</small></span>
            <span style={{textAlign:'right'}}><b>UPI ID</b><br/><small>{payment.upiVpa}</small></span>
          </div>
          <button type="button" className="secondary-btn full" onClick={()=>copy(payment.upiVpa,'UPI ID')}><Copy size={15}/> Copy UPI ID</button>
          {payment.status==='PENDING'&&<a className="primary-btn full" href={payment.upiUri} style={{textAlign:'center',textDecoration:'none',display:'flex',justifyContent:'center',alignItems:'center',gap:8}}>
            <Smartphone size={17}/> Pay using any UPI app <ArrowUpRight size={16}/>
          </a>}
          {payment.status==='PENDING'&&<button type="button" className="secondary-btn full" onClick={()=>copy(payment.upiUri,'UPI payment link')}><Copy size={15}/> Copy UPI payment link</button>}
        </div>
        {payment.status==='PENDING'&&<>
          <div className="bfs-privacy-note" style={{marginTop:20}}>
            Pay the exact amount shown above to the UPI ID. After paying, return here and enter the UPI transaction reference (UTR) from your UPI app or bank transaction details. Do not submit a screenshot as proof.
          </div>
          <form className="bfs-apply-form" onSubmit={submitUtr} style={{marginTop:18}}>
            <label>UPI transaction reference / UTR
              <input required minLength={6} maxLength={35} value={utr} onChange={e=>setUtr(e.target.value.toUpperCase().replace(/\s/g,'').slice(0,35))} placeholder="Enter the bank / UPI reference number" autoComplete="off"/>
            </label>
            <button className="primary-btn full" disabled={submitting||utr.trim().length<6}>{submitting?'Submitting…':'Submit UTR for verification'}</button>
          </form>
        </>}
        {payment.status==='PENDING_REVIEW'&&<p className="bfs-muted-note" style={{marginTop:18}}>Do not pay again while this payment is under review. The payment is not confirmed until BFS checks the credit in its receiving bank account.</p>}
      </>}
      {message&&<div className="bfs-info" style={{marginTop:14}}>{message}</div>}
      {error&&payment&&<div className="bfs-error" style={{marginTop:14}}>{error}</div>}
      <p className="bfs-application-foot">Bharat Financial Services will confirm a direct UPI payment only after matching the amount and transaction reference against its bank records. A UPI screenshot, UTR submission or browser message alone is not confirmation.</p>
    </section>
  </main>;
}
