import { db } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { getDirectUpiConfig } from './shared/direct-upi.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin', 'staff']);
    const cfg = getDirectUpiConfig();

    const ordersSnap = await db.collection('upiOrders')
      .orderBy('createdAt', 'desc')
      .limit(200)
      .get();

    let items = ordersSnap.docs.map(d => {
      const o = d.data();
      return {
        id: d.id,
        source: 'direct_upi',
        orderId: o.orderId || d.id,
        applicationId: o.targetType === 'application' ? o.targetId : '',
        targetType: o.targetType || 'standalone',
        targetId: o.targetId || '',
        targetName: o.targetName || o.targetId || 'Customer',
        amount: Number(o.amount || 0),
        amountPaid: Number(o.amountPaid || 0),
        currency: 'INR',
        status: o.status || 'PENDING',
        utr: o.utr || '',
        mode: o.mode || cfg.mode,
        environment: o.mode === 'live' ? 'production' : 'sandbox',
        createdAt: o.createdAt?.toMillis?.() || null,
        verifiedAt: o.verifiedAt?.toMillis?.() || null,
      };
    });

    if (user.role === 'staff') {
      const permissions = user.staffRole?.permissions || {};
      const canReadApplications = permissions['applications.read'] === true;
      const canReadLeads = permissions['leads.read_all'] === true || permissions['leads.read_assigned'] === true;
      const allowedApplications = new Set();
      if (canReadApplications) {
        const appIds = [...new Set(items.filter(i => i.targetType === 'application').map(i => i.targetId).filter(Boolean))];
        await Promise.all(appIds.map(async id => {
          try { await getApplicationForUser(user, id, 'applications.read'); allowedApplications.add(id); } catch { /* skip */ }
        }));
      }
      const allowedLeads = new Set();
      if (canReadLeads) {
        const leadIds = [...new Set(items.filter(i => i.targetType === 'lead').map(i => i.targetId).filter(Boolean))];
        await Promise.all(leadIds.map(async id => {
          try { await getLeadForUser(user, id); allowedLeads.add(id); } catch { /* skip */ }
        }));
      }
      items = items.filter(i =>
        (i.targetType === 'application' && allowedApplications.has(i.targetId)) ||
        (i.targetType === 'lead' && allowedLeads.has(i.targetId)),
      );
    }

    const totalRevenue = items
      .filter(item => item.status === 'PAID_VERIFIED')
      .reduce((sum, item) => sum + Number(item.amountPaid || 0), 0);

    return json(200, {
      environment: cfg.mode === 'live' ? 'production' : 'sandbox',
      mode: cfg.mode,
      totalRevenue,
      items,
    });
  } catch (error) {
    console.error('admin-payment-records', error);
    return json(errorStatus(error), { error: error.message || 'Could not load payments.' });
  }
};
