import { db } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

const currentEnvironment = process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';

export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin','staff']);

    const [paymentsSnap, externalSnap] = await Promise.all([
      db.collection('payments')
        .where('environment', '==', currentEnvironment)
        .orderBy('createdAt', 'desc')
        .limit(200)
        .get(),
      db.collection('externalPaymentLinks')
        .where('environment', '==', currentEnvironment)
        .limit(200)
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

    let visibleItems = items;
    let visibleExternalLinks = externalLinks;
    if (user.role === 'staff') {
      const permissions = user.staffRole?.permissions || {};
      const canReadApplications = permissions['applications.read'] === true;
      let allowedApplications = new Set();
      if (canReadApplications) {
        // Validate only the applications referenced by the payment rows being
        // returned. getApplicationForUser normalizes missing agentType to CSC,
        // so legacy CSC applications remain visible without widening scope.
        const applicationIds = new Set([
          ...items.map(item => item.applicationId),
          ...externalLinks
            .filter(link => link.targetType === 'application')
            .map(link => link.targetId),
        ].filter(Boolean).map(String));
        const checkedApplicationIds = await Promise.all([...applicationIds].map(async applicationId => {
          try {
            await getApplicationForUser(user, applicationId, 'applications.read');
            return applicationId;
          } catch (error) {
            if (error?.status === 403 || error?.status === 404) return null;
            throw error;
          }
        }));
        allowedApplications = new Set(checkedApplicationIds.filter(Boolean));
      }
      visibleItems = items.filter(item => Boolean(item.applicationId && allowedApplications.has(item.applicationId)));

      const canReadAllLeads = permissions['leads.read_all'] === true;
      const canReadAssignedLeads = permissions['leads.read_assigned'] === true;
      const leadChecks = await Promise.all(externalLinks.map(async link => {
        if (link.targetType === 'application') return allowedApplications.has(link.targetId);
        if (link.targetType !== 'lead' || (!canReadAllLeads && !canReadAssignedLeads)) return false;
        try { await getLeadForUser(user, link.targetId); return true; }
        catch { return false; }
      }));
      visibleExternalLinks = externalLinks.filter((link, index) => leadChecks[index]);
    }

    const internalRevenue = visibleItems
      .filter(item => item.status === 'SUCCESS')
      .reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const externalRevenue = visibleExternalLinks
      .reduce((sum, link) => sum + Number(link.amountPaid || 0), 0);
    return json(200, {
      environment: currentEnvironment,
      totalRevenue: internalRevenue + externalRevenue,
      internalRevenue,
      externalRevenue,
      items: visibleItems,
      externalLinks: visibleExternalLinks,
    });
  } catch (error) {
    console.error('admin-payment-records', error);
    return json(errorStatus(error), { error: error.message || 'Could not load payments.' });
  }
};
