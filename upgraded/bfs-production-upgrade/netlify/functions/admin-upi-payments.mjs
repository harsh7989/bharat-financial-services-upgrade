import { db } from './shared/admin.mjs';
import { requireUser, getApplicationForUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { callUpiGateway, getDirectUpiConfig } from './shared/direct-upi.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin', 'staff']);
    const cfg = getDirectUpiConfig();

    const [ordersSnap, linksSnap, unmatchedSnap] = await Promise.all([
      db.collection('upiOrders').orderBy('createdAt', 'desc').limit(200).get(),
      db.collection('upiPaymentLinks').orderBy('createdAt', 'desc').limit(150).get(),
      user.role === 'admin'
        ? db.collection('upiUnmatchedCredits').limit(200).get()
        : Promise.resolve({ docs: [] }),
    ]);

    let orders = ordersSnap.docs.map(d => {
      const o = d.data();
      return {
        id: d.id,
        orderId: o.orderId || d.id,
        gateway: 'direct-upi',
        targetType: o.targetType || 'standalone',
        targetId: o.targetId || '',
        targetName: o.targetName || o.targetId || 'Customer',
        label: o.label || 'Payment',
        expectedAmount: Number(o.amount || 0),
        amountPaid: Number(o.amountPaid || 0),
        status: o.status || 'PENDING',
        referenceId: o.orderId || d.id,
        linkId: o.linkId || '',
        utr: o.utr || '',
        payerSubmittedUtr: o.payerSubmittedUtr || '',
        bankCode: o.matchedBankCode || '',
        environment: o.mode === 'live' ? 'production' : 'sandbox',
        createdAt: o.createdAt?.toMillis?.() || Date.now(),
        syncedAt: o.verifiedAt?.toMillis?.() || o.updatedAt?.toMillis?.() || o.createdAt?.toMillis?.() || Date.now(),
        createdByUid: o.createdByUid || '',
      };
    });

    let links = linksSnap.docs.map(d => {
      const l = d.data();
      return {
        linkId: l.linkId || d.id,
        mode: l.mode || cfg.mode,
        targetType: l.targetType || 'standalone',
        targetId: l.targetId || '',
        targetName: l.targetName || 'Customer',
        purpose: l.purpose || 'Payment',
        amount: Number(l.amount || 0),
        amountPaid: Number(l.amountPaid || 0),
        status: l.status || 'ACTIVE',
        paymentUrl: l.paymentUrl || '',
        utr: l.utr || '',
        payerSubmittedUtr: l.payerSubmittedUtr || '',
        expiresAtMs: Number(l.expiresAtMs || 0),
        createdAt: l.createdAt?.toMillis?.() || Date.now(),
        createdByUid: l.createdByUid || '',
      };
    });

    if (user.role === 'staff') {
      const permissions = user.staffRole?.permissions || {};
      const canReadApps = permissions['applications.read'] === true;
      const canReadLeads = permissions['leads.read_all'] === true || permissions['leads.read_assigned'] === true;
      const allowedApps = new Set();
      if (canReadApps) {
        const appIds = [...new Set([...orders, ...links].filter(x => x.targetType === 'application').map(x => x.targetId).filter(Boolean))];
        await Promise.all(
          appIds.map(async id => {
            try {
              await getApplicationForUser(user, id, 'applications.read');
              allowedApps.add(id);
            } catch {
              // skip unauthorized
            }
          }),
        );
      }
      const allowedLeads = new Set();
      if (canReadLeads) {
        const leadIds = [...new Set([...orders, ...links].filter(x => x.targetType === 'lead').map(x => x.targetId).filter(Boolean))];
        await Promise.all(
          leadIds.map(async id => {
            try {
              await getLeadForUser(user, id);
              allowedLeads.add(id);
            } catch {
              // skip unauthorized
            }
          }),
        );
      }
      orders = orders.filter(
        o =>
          (o.targetType === 'application' && allowedApps.has(o.targetId)) ||
          (o.targetType === 'lead' && allowedLeads.has(o.targetId)) ||
          (o.targetType === 'standalone' && o.createdByUid === user.uid),
      );
      links = links.filter(
        l =>
          (l.targetType === 'application' && allowedApps.has(l.targetId)) ||
          (l.targetType === 'lead' && allowedLeads.has(l.targetId)) ||
          (l.targetType === 'standalone' && l.createdByUid === user.uid),
      );
    }

    orders = orders.map(({ createdByUid: _createdByUid, ...rest }) => rest);
    links = links.map(({ createdByUid: _createdByUid, ...rest }) => rest);

    const knownUnmatchedIds = new Set();
    const unmatchedCredits = [];
    for (const d of unmatchedSnap.docs) {
      const c = d.data();
      const eventId = c.eventId || d.id;
      knownUnmatchedIds.add(eventId);
      if ((c.status || 'OPEN') !== 'OPEN') continue;
      unmatchedCredits.push({
        eventId,
        bankCode: c.bankCode || 'generic',
        channel: c.channel || 'email',
        amount: Number(c.amount || 0),
        amountPaise: Number(c.amountPaise || 0),
        utr: c.utr || '',
        senderVpa: c.senderVpa || '',
        confidence: c.confidence || 'review',
        trustedSender: Boolean(c.trustedSender),
        snippet: c.snippet || '',
        occurredAtMs: Number(c.occurredAtMs || 0),
        status: 'OPEN',
      });
    }

    let gatewayHealth = {
      configured: cfg.configured,
      reachable: false,
      mode: cfg.mode,
      merchantVpa: cfg.merchantVpa,
      merchantName: cfg.merchantName,
      bankFilterMode: 'all',
      imapEnabled: false,
      imapConnected: false,
      activeOrders: 0,
      unmatchedCredits: unmatchedCredits.length,
      pendingWebhooks: 0,
      lastImapSyncAtMs: null,
    };

    if (cfg.configured) {
      try {
        const [h, gwCredits] = await Promise.all([
          callUpiGateway('GET', '/v1/health'),
          user.role === 'admin'
            ? callUpiGateway('GET', '/v1/credits/unmatched').catch(() => null)
            : Promise.resolve(null),
        ]);
        if (Array.isArray(gwCredits?.credits)) {
          for (const g of gwCredits.credits) {
            const eventId = String(g.eventId || '').trim();
            if (!eventId || knownUnmatchedIds.has(eventId)) continue;
            knownUnmatchedIds.add(eventId);
            unmatchedCredits.push({
              eventId,
              bankCode: String(g.bankCode || 'generic'),
              channel: String(g.channel || 'email'),
              amount: Number(g.amountPaise || 0) / 100,
              amountPaise: Number(g.amountPaise || 0),
              utr: String(g.utr || ''),
              senderVpa: String(g.senderVpa || ''),
              confidence: String(g.confidence || 'review'),
              trustedSender: Boolean(g.trustedSender),
              snippet: String(g.snippet || ''),
              occurredAtMs: Number(g.occurredAtMs || 0),
              status: 'OPEN',
            });
          }
        }
        gatewayHealth = {
          configured: true,
          reachable: true,
          mode: h.mode === 'live' ? 'live' : 'test',
          merchantVpa: cfg.merchantVpa,
          merchantName: cfg.merchantName,
          bankFilterMode: String(h.bankFilterMode || 'all'),
          imapEnabled: Boolean(h.imapEnabled),
          imapConnected: Boolean(h.imapConnected),
          activeOrders: Number(h.activeOrders || 0),
          unmatchedCredits: Math.max(unmatchedCredits.length, Number(h.unmatchedCredits || 0)),
          pendingWebhooks: Number(h.pendingWebhooks || 0),
          lastImapSyncAtMs: h.lastImapSyncAtMs || null,
        };
      } catch {
        gatewayHealth.reachable = false;
      }
    }
    unmatchedCredits.sort((a, b) => b.occurredAtMs - a.occurredAtMs);

    const totalRevenue = orders
      .filter(o => o.status === 'PAID_VERIFIED')
      .reduce((sum, o) => sum + Number(o.amountPaid || 0), 0);

    return json(200, {
      ok: true,
      mode: cfg.mode,
      totalRevenue,
      orders,
      links,
      unmatchedCredits,
      gateway: gatewayHealth,
    });
  } catch (err) {
    console.error('admin-upi-payments', err);
    return json(errorStatus(err), { error: err.message || 'Could not load Direct UPI payments.' });
  }
};
