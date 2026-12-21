import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeft,CheckCircle2,Clock3,LoaderCircle,RefreshCw,ShieldCheck,XCircle} from 'lucide-react';

const endpoint='/.netlify/functions/';

export default function PhonePePaymentResult(){
  const orderId=new URLSearchParams(window.location.search).get('order_id')||'';
  const [result,setResult]=useState(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [checks,setChecks]=useState(0);
  const stopPollingRef=useRef(false);

  async function checkStatus(){
    if(!/^bfspp_[a-f0-9]{32}$/.test(orderId)){
      setError('The payment reference is invalid. Return to Bharat Financial Services and contact the team.');
      setLoading(false);
      return;
    }
    setLoading(true);setError('');
    try{
      const response=await fetch(endpoint+'public-phonepe-status?orderId='+encodeURIComponent(orderId),{
        headers:{accept:'application/json'},cache:'no-store',
      });
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||'Could not check payment status.');
      setResult(data);setChecks(x=>x+1);
      if(data.paid||['FAILED','EXPIRED','CANCELLED','DUPLICATE_PAID'].includes(String(data.status||''))){stopPollingRef.current=true;}
    }catch(e){setError(e.message||'Payment status could not be checked.');}
    finally{setLoading(false);}
  }

  useEffect(()=>{
    let attempts=0;
    stopPollingRef.current=false;
    checkStatus();
    const timer=window.setInterval(()=>{
      if(stopPollingRef.current||attempts>=18){
        window.clearInterval(timer);
        return;
      }
      attempts+=1;
      setChecks(attempts);
      checkStatus();
    },5000);
    return ()=>window.clearInterval(timer);
  },[orderId]);

  const paid=Boolean(result?.paid)&&result?.status==='SUCCESS';
  const failed=['FAILED','EXPIRED','CANCELLED'].includes(String(result?.status||''));
  const duplicate=result?.status==='DUPLICATE_PAID'||result?.duplicatePaid;

  return <main className="bfs-public-page">
    <header className="bfs-public-top">
      <div className="brand-mark"><div className="brand-icon"><ShieldCheck size={21}/></div><div><b>Bharat Financial</b><small>SERVICES · PAYMENT STATUS</small></div></div>
      <a className="secondary-btn" href="/">Back to website</a>
    </header>
    <section className="bfs-application-card" style={{maxWidth:620}}>
      <div className="eyebrow dark">PHONEPE PAYMENT</div>
      {paid?<><CheckCircle2 size={42}/><h1>Payment received</h1><p>PhonePe has confirmed your payment. The BFS team can now continue processing the customer request.</p></>
      :duplicate?<><Clock3 size={42}/><h1>Payment needs review</h1><p>PhonePe confirms a payment, but this payment link is not the active request. The BFS team has been notified to reconcile it.</p></>
      :failed?<><XCircle size={42}/><h1>Payment not completed</h1><p>This PhonePe payment attempt ended with status {String(result.status).replaceAll('_',' ')}. Contact Bharat Financial Services before making another payment.</p></>
      :<><Clock3 size={42}/><h1>Checking your payment</h1><p>We are checking the payment status directly with PhonePe. Do not pay again while this page shows pending.</p></>}
      {result&&<div className="bfs-status-card" style={{marginTop:18}}>
        <small>Amount</small>
        <strong style={{fontSize:30}}>₹{Number(result.amount||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}</strong>
        <span>Reference: {orderId}</span>
        <span>Provider status: {result.providerStatus||result.status}</span>
      </div>}
      {loading&&<p><LoaderCircle size={16}/> Checking with PhonePe…</p>}
      {error&&<div className="bfs-error" style={{marginTop:14}}>{error}</div>}
      {paid&&<div className="bfs-info" style={{marginTop:16}}><CheckCircle2 size={17}/> Your payment is confirmed. Keep this reference for your records.</div>}
      {duplicate&&<div className="bfs-info" style={{marginTop:16}}>Do not make another payment. BFS has been notified to review this transaction.</div>}
      {!paid&&!failed&&!duplicate&&checks>=18&&<div className="bfs-info" style={{marginTop:16}}>The provider has not returned a final status yet. You can check again; do not retry the payment unless BFS confirms the previous attempt failed or expired.</div>}
      <button className="secondary-btn full" style={{marginTop:18}} type="button" onClick={checkStatus} disabled={loading}><RefreshCw size={15}/> Check status again</button>
      <a className="secondary-btn full" style={{marginTop:10,display:'flex',justifyContent:'center',textDecoration:'none'}} href="/"><ArrowLeft size={15}/> Return to BFS website</a>
      <p className="bfs-application-foot">Only the payment provider's verified server response can confirm payment. A redirect to this page alone is not confirmation.</p>
    </section>
  </main>;
}
