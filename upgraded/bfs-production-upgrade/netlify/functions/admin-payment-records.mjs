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

    const [paymentsSnap, externalSnap, externalRevenueSnap] = await Promise.all([
      db.collection('payments')
        .where('environment', '==', currentEnvironment)
        .orderBy('createdAt', 'desc')
        .limit(200)
        .get(),
      db.collection('externalPaymentLinks')
        .where('environment', '==', currentEnvironment)
        .limit(200)
        .get(),
      db.collection('externalPaymentLinks')
        .where('environment', '==', currentEnvironment)
        .aggregate({ totalExternalRevenue: AggregateField.sum('amountPaid') })
        .get(),
    ]);

    const items = paymentsSnap.docs.map(d => {
      const p = d.data();
      return {
        id: d.id,
        source: 'cashfree_order',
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
    });

    const externalLinks = externalSnap.docs.map(d => {
      const p = d.data();
      return {
        id: d.id,
        linkId: p.linkId || d.id,
        targetType: p.targetType,
        targetId: p.targetId,
        targetName: p.targetName || p.customerName || '',
        expectedAmount: Number(p.expectedAmount || 0),
        linkAmount: Number(p.linkAmount || 0),
        amountPaid: Number(p.amountPaid || 0),
        currency: p.currency || 'INR',
        status: p.status || 'PENDING',
        linkStatus: p.linkStatus || 'UNKNOWN',
        amountComparison: p.amountComparison || 'UNKNOWN',
        paymentUrl: p.paymentUrl || '',
        partialPaymentsEnabled: Boolean(p.partialPaymentsEnabled),
        environment: p.environment,
        lastSyncedAt: p.lastSyncedAt?.toMillis?.() || null,
        lastWebhookAt: p.lastWebhookEventAt?.toMillis?.() || null,
        lastWebhookError: p.lastWebhookError || null,
        createdAt: p.createdAt?.toMillis?.() || null,
      };
    }).sort((a,b) => Number(b.lastSyncedAt || 0) - Number(a.lastSyncedAt || 0));

    const internalRevenue = Number(revenueSnap.data().totalRevenue || 0);
    const externalRevenue = Number(externalRevenueSnap.data().totalExternalRevenue || 0);
    return json(200, {
      environment: currentEnvironment,
      totalRevenue: internalRevenue + externalRevenue,
      internalRevenue,
      externalRevenue,
      items,
      externalLinks,
    });
  } catch (error) {
    console.error('admin-payment-records', error);
    return json(errorStatus(error), { error: error.message || 'Could not load payments.' });
  }
};
