import { db } from './shared/admin.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const snap = await db.collection('settings').doc('registration').get();
    const configured = Number(snap.data()?.fee ?? 499);
    const fee = Number.isFinite(configured) && configured >= 1 && configured <= 10000 ? configured : 499;
    return json(200, { fee, currency: 'INR' });
  } catch (error) {
    console.error('registration-fee', error);
    return json(503, { error: 'Registration fee is temporarily unavailable.' });
  }
};
