import { db } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const orderId = String(new URL(request.url).searchParams.get('orderId') || '');
    if (!/^bfsupi_[a-f0-9]{32}$/.test(orderId)) return json(400, { error: 'Invalid payment link.' });
    const snap = await db.collection('payments').doc(orderId).get();
    if (!snap.exists || snap.data().provider !== 'manual_upi') {
      return json(404, { error: 'Payment link not found or expired.' });
    }
    const payment = snap.data();
    const expired = Number(payment.expiresAtMs || 0) > 0 && Number(payment.expiresAtMs) < Date.now();
    const status = expired && ['PENDING', 'PENDING_REVIEW'].includes(String(payment.status || ''))
      ? 'EXPIRED'
      : String(payment.status || 'PENDING');
    if (['REJECTED', 'EXPIRED', 'CANCELLED'].includes(status)) {
      return json(200, { orderId, status, message: 'This payment link is no longer active. Contact Bharat Financial Services for a new link.' });
    }
    return json(200, {
      orderId,
      amount: Number(payment.amount || 0),
      currency: 'INR',
      status,
      payeeName: String(payment.upiPayeeName || process.env.BFS_UPI_NAME || 'Bharat Financial Services'),
      upiVpa: String(payment.upiVpa || ''),
      upiUri: String(payment.upiUri || ''),
      reference: orderId,
      expiresAt: Number(payment.expiresAtMs || 0) || null,
      utrSubmitted: status === 'PENDING_REVIEW',
    });
  } catch (error) {
    console.error('public-manual-upi-details', error);
    return json(500, { error: 'Could not load this payment link.' });
  }
};
