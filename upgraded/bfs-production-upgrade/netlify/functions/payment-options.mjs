import { json, methodNotAllowed } from './shared/http.mjs';
import { phonePeConfigured, phonePeEnvironment } from './shared/phonepe.mjs';
import { isManualUpiConfigured } from './shared/manual-upi.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const cashfreeConfigured = Boolean(
    process.env.CASHFREE_CLIENT_ID &&
    process.env.CASHFREE_CLIENT_SECRET &&
    process.env.CASHFREE_ENABLED !== 'false'
  );
  return json(200, {
    methods: {
      cashfree: cashfreeConfigured,
      phonepe: phonePeConfigured(),
      directUpi: isManualUpiConfigured(),
    },
    phonepeEnvironment: phonePeEnvironment(),
    cashfreeEnvironment: process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox',
  });
};
