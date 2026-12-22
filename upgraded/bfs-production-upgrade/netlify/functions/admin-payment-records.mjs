import { db } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

const cashfreeEnvironment = process.env.CASHFREE_ENV === 'production' ? 'production' : 'sandbox';
const youpiEnvironment = process.env.YOUPI_ENV === 'production' ? 'production' : 'sandbox';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin','staff']);
    const [paymentsSnap, externalSnap] = await Promise.all([
      db.collection('payments').orderBy('createdAt', 'desc').limit(400).get(),
      db.collection('externalPaymentLinks')
        .where('environment', '==', cashfreeEnvironment)
        .limit(200)
        .get(),
    ]);

    const allItems = paymentsSnap.docs.map(d => {
      const p = d.data();
      const provider = String(p.provider || 'cashfree');
      const environment = String(p.environment || '');
      const visibleEnvironment = provider === 'manual_upi'
        ? environment === 'manual'
        : provider === 'youpi'
          ? environment === youpiEnvironment
          : provider === 'phonepe'
            ? environment === (process.env.PHONEPE_ENV === 'production' ? 'production' : 'sandbox')
            : environment === cashfreeEnvironment;
      if (!visibleEnvironment) return null;
      return {
        id: d.id,
        orderId: p.orderId || d.id,
        source: provider + '_order',
        provider,
        targetType: p.targetType || (p.applicationId ? 'application' : p.leadId ? 'lead' : null),
        targetId: p.targetId || p.applicationId || p.leadId || null,
        applicationId: p.applicationId || null,
        leadId: p.leadId || null,
        amount: Number(p.amount || 0),
        currency: p.currency || 'INR',
        status: String(p.status || 'UNKNOWN'),
        environment,
        upiUtr: p.upiUtr || null,
        bankVerified: p.bankVerified === true,
        shareUrl: p.shareUrl || null,
        redirectUrl: p.redirectUrl || null,
        checkoutUrl: p.checkoutUrl || null,
        lastPaymentAttemptStatus: p.lastPaymentAttemptStatus || null,
        createdAt: p.createdAt?.toMillis?.() || Number(p.createdAtMs || 0) || null,
        verifiedAt: p.verifiedAt?.toMillis?.() || null,
        reviewReason: p.reviewReason || null,
      };
    }).filter(Boolean);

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

    let visibleItems = allItems;
    let visibleExternalLinks = externalLinks;
    if (user.role === 'staff') {
      const permissions = user.staffRole?.permissions || {};
      const canReadApplications = permissions['applications.read'] === true;
      let allowedApplications = new Set();
      if (canReadApplications) {
        const applicationIds = new Set([
          ...allItems.filter(item => item.targetType === 'application').map(item => item.targetId),
          ...externalLinks.filter(link => link.targetType === 'application').map(link => link.targetId),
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

      const itemChecks = await Promise.all(allItems.map(async item => {
        if (item.targetType === 'application') return allowedApplications.has(item.targetId);
        if (item.targetType === 'lead' && item.targetId &&
            (permissions['leads.read_all'] === true || permissions['leads.read_assigned'] === true)) {
          try { await getLeadForUser(user, item.targetId); return true; }
          catch (error) { if (error?.status === 403 || error?.status === 404) return false; throw error; }
        }
        return false;
      }));
      visibleItems = allItems.filter((item, index) => itemChecks[index]);

      const linkChecks = await Promise.all(externalLinks.map(async link => {
        if (link.targetType === 'application') return allowedApplications.has(link.targetId);
        if (link.targetType !== 'lead' ||
            (permissions['leads.read_all'] !== true && permissions['leads.read_assigned'] !== true)) return false;
        try { await getLeadForUser(user, link.targetId); return true; }
        catch (error) { if (error?.status === 403 || error?.status === 404) return false; throw error; }
      }));
      visibleExternalLinks = externalLinks.filter((link,index) => linkChecks[index]);
    }

    const internalRevenue = visibleItems
      .filter(item => ['SUCCESS', 'RECONCILED'].includes(item.status))
      .reduce((sum,item) => sum + Number(item.amount || 0), 0);
    const externalRevenue = visibleExternalLinks
      .reduce((sum,link) => sum + Number(link.amountPaid || 0), 0);
    return json(200, {
      environment: cashfreeEnvironment,
      youpiEnvironment,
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
