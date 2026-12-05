import { db, AggregateField } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

const currentEnvironment = process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';

export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    await requireUser(request, ['admin']);

    const revenueSnap = await db.collection('payments')
      .where('status', '==', 'SUCCESS')
      .where('environment', '==', currentEnvironment)
      .aggregate({ totalRevenue: AggregateField.sum('amount') })
      .get();

    const snap = await db.collection('payments')
      .where('environment', '==', currentEnvironment)
      .orderBy('createdAt', 'desc')
      .limit(200)
      .get();
    return json(200, {
      environment: currentEnvironment,
      totalRevenue: Number(revenueSnap.data().totalRevenue || 0),
      items: snap.docs.map(d => {
        const p = d.data();
        return {
          id: d.id,
          orderId: p.orderId,
          applicationId: p.applicationId,
          amount: p.amount,
          currency: p.currency,
          status: p.status,
          environment: p.environment,
          lastPaymentAttemptStatus: p.lastPaymentAttemptStatus || null,
          createdAt: p.createdAt?.toMillis?.() || null,
          verifiedAt: p.verifiedAt?.toMillis?.() || null,
        };
      }),
    });
  } catch (error) {
    console.error('admin-payment-records', error);
    return json(errorStatus(error), { error: error.message || 'Could not load payments.' });
  }
};
