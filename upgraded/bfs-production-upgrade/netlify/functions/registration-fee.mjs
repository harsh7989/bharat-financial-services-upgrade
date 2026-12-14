import { db } from './shared/admin.mjs';
import { normalizeAgentType, registrationFeeFromSettings } from './shared/agent-types.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const type = normalizeAgentType(new URL(request.url).searchParams.get('agentType'));
    const snap = await db.collection('settings').doc('registration').get();
    const settings = snap.data() || {};
    const fee = registrationFeeFromSettings(settings, type);
    const cscFee = registrationFeeFromSettings(settings, 'csc');
    const salesFee = registrationFeeFromSettings(settings, 'sales');
    return json(200, {
      agentType: type,
      fee,
      paymentRequired: fee > 0,
      fees: { csc: cscFee, sales: salesFee },
      currency: 'INR',
    });
  } catch (error) {
    console.error('registration-fee', error);
    return json(503, { error: 'Application fee information is temporarily unavailable.' });
  }
};
