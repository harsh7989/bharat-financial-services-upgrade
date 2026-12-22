import React,{useEffect,useRef,useState} from 'react';
import {CheckCircle2,Clock3,LoaderCircle,RefreshCw,ShieldCheck,AlertTriangle} from 'lucide-react';

const endpoint='/.netlify/functions/';

export default function YoupiPaymentResult(){
  const orderId=new URLSearchParams(window.location.search).get('order_id')||'';
  const [result,setResult]=useState(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [checks,setChecks]=useState(0);
  const stopRef=useRef(false);

  async function checkStatus(){
    if(!/^bfsyp_[a-f0-9]{32}$/.test(orderId)){
      setError('The payment reference is invalid. Return to Bharat Financial Services and contact the team.');
      setLoading(false);
      return;
    }
    setLoading(true);setError('');
    try{
      const response=await fetch(endpoint+'public-youpi-status?orderId='+encodeURIComponent(orderId),{
        headers:{accept:'application/json'},cache:'no-store',
      });
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||'Could not check payment status.');
      setResult(data);setChecks(x=>x+1);
      if(['RECONCILED','DUPLICATE_PAID','FAILED','EXPIRED','CANCELLED'].includes(String(data.status||'')))stopRef.current=true;
    }catch(e){setError(e.message||'Payment status could not be checked.');}
    finally{setLoading(false);}
  }

  useEffect(()=>{
    let attempts=0;
    stopRef.current=false;
    checkStatus();
    const timer=window.setInterval(()=>{
      if(stopRef.current||attempts>=18){window.clearInterval(timer);return;}
      attempts+=1;
      checkStatus();
    },10000);
    return ()=>window.clearInterval(timer);
  },[orderId]);

  const paid=result?.status==='RECONCILED';
  const observed=result?.status==='OBSERVED_SUCCESS';
  const review=result?.status==='MANUAL_REVIEW';

  return <main className="bfs-public-page">
    <header className="bfs-public-top">
      <div className="brand-mark"><div className="brand-icon"><ShieldCheck size={21}/></div><div><b>Bharat Financial</b><small>SERVICES · PAYMENT STATUS</small></div></div>
      <a className="secondary-btn" href="https://bharatfinance.capital">Return to website</a>
    </header>
    <div className="bfs-application-card">
      <div className="eyebrow dark">YOUPI PG PAYMENT</div>
      <h1>{paid?'Payment reconciled':review?'Payment requires review':observed?'Payment notification received':'Payment status'}</h1>
      {error&&<div className="bfs-error">{error}</div>}
      {result&&<div className={paid?'bfs-info':review?'bfs-error':'bfs-verify-box'}>
        {paid?<CheckCircle2 size={32}/>:review?<AlertTriangle size={30}/>:<Clock3 size={30}/>}
        <h3>{paid?'Your payment is confirmed':review?'Please contact BFS support':observed?'Do not pay again':'Awaiting confirmation'}</h3>
        <p>{result.message}</p>
        <p>Order reference: <b>{orderId}</b></p>
        <p>Amount: <b>₹{Number(result.amount||0).toLocaleString('en-IN')}</b></p>
        {observed&&<p className="bfs-muted-note">YouPI has detected a payment alert. BFS will confirm payment only after the receiving-bank statement is reconciled.</p>}
      </div>}
      {!result&&loading&&<p><LoaderCircle size={18}/> Checking payment status…</p>}
      <button type="button" className="primary-btn full" onClick={checkStatus} disabled={loading}><RefreshCw size={15}/> {loading?'Checking…':'Refresh payment status'}</button>
      <p className="bfs-muted-note">A successful payment alert, QR scan or browser redirect is not the final confirmation. Payment is confirmed only after reconciliation with the receiving-bank statement.</p>
    </div>
  </main>;
}
