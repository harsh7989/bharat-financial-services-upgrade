import React,{useEffect,useState} from 'react';
import {apiRequest} from './firebase';
import {RefreshCw,IndianRupee,Receipt} from 'lucide-react';

export default function AdminPayments({onToast}) {
  const [items,setItems] = useState([]);
  const [totalRevenue,setTotalRevenue] = useState(0);
  const [environment,setEnvironment] = useState('sandbox');
  const [fee,setFee] = useState('499');
  const [loading,setLoading] = useState(false);
  const [saving,setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const result = await apiRequest('admin-payment-records');
      setItems(result.items || []);
      setTotalRevenue(Number(result.totalRevenue || 0));
      setEnvironment(result.environment === 'production' ? 'production' : 'sandbox');
    } catch(e) {
      onToast(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    apiRequest('admin-dashboard-summary')
      .then(x => setFee(String(x.registrationFee)))
      .catch(() => {});
  }, []);

  async function saveFee(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('update-registration-fee', {method:'PUT',body:{fee:Number(fee)}});
      onToast('Registration fee updated.');
    } catch(e) {
      onToast(e.message);
    } finally {
      setSaving(false);
    }
  }

  const environmentLabel = environment === 'production' ? 'Live' : 'Sandbox';

  return <div className="bfs-admin-applications">
    <div className="page-heading">
      <div>
        <div className="eyebrow dark">PAYMENT MANAGEMENT</div>
        <h1>Payment records</h1>
        <p>Cashfree order records are verified server-side; this page is read-only for transaction status.</p>
      </div>
      <button className="secondary-btn" onClick={load} disabled={loading}>
        <RefreshCw size={15}/> Refresh
      </button>
    </div>
    <form className="bfs-fee-settings" onSubmit={saveFee}>
      <label>CSC registration fee (₹)
        <input type="number" min="1" max="10000" value={fee} onChange={e=>setFee(e.target.value)}/>
      </label>
      <button className="primary-btn" disabled={saving}>{saving?'Saving…':'Save fee'}</button>
    </form>
    <div className="bfs-payment-total">
      <span>
        <IndianRupee size={18}/> Successful recorded revenue
        <span className={`bfs-app-status ${environment==='production'?'approved':''}`}>{environmentLabel}</span>
      </span>
      <b>₹{totalRevenue.toLocaleString('en-IN')}</b>
    </div>
    {items.length === 0
      ? <div className="empty-state">
          <Receipt size={26}/><b>No payment records yet</b>
          <span>Verified Cashfree orders will appear here.</span>
        </div>
      : items.map(item => <article className="bfs-payment-row" key={item.id}>
          <div>
            <b>{item.orderId}</b>
            <small>Application: {item.applicationId}</small>
            <small>{item.createdAt ? new Date(item.createdAt).toLocaleString('en-IN') : 'Date unavailable'}</small>
          </div>
          <div>
            <strong>₹{Number(item.amount||0).toLocaleString('en-IN')}</strong>
            <span className={`bfs-app-status ${item.status==='SUCCESS'?'approved':'payment_pending'}`}>{item.status}</span>
            <small>{item.environment==='production'?'Live':'Sandbox'}</small>
          </div>
        </article>)
    }
  </div>;
}
