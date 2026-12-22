import { json, methodNotAllowed } from './shared/http.mjs';
import { youpiConfigured, youpiEnvironment } from './shared/youpi.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const cashfreeConfigured = Boolean(
    process.env.CASHFREE_CLIENT_ID &&
    process.env.CASHFREE_CLIENT_SECRET &&
    process.env.CASHFREE_ENABLED === 'true'
  );
  return json(200, {
    methods: {
      cashfree: cashfreeConfigured,
      youpi: youpiConfigured(),
    },
    youpiEnvironment: youpiEnvironment(),
    cashfreeEnvironment: process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox',
  });
};
