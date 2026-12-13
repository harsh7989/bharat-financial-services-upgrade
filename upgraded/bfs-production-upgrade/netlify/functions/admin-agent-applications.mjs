import { db } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { normalizeAgentType, agentTypeLabel } from './shared/agent-types.mjs';
import { hasStaffPermission } from './shared/staff-access.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin','staff']);
    const canReadPayments = user.role === 'admin' || hasStaffPermission(user, 'payments.read');
    const canReadFiles = user.role === 'admin' || hasStaffPermission(user, 'files.read');
    const applicationsCollection = db.collection('agentApplications');
    let applicationDocs = [];
    if (user.role === 'staff' && user.agentTypeScope !== 'all') {
      const scope = user.agentTypeScope;
      if (scope === 'sales') {
        // Sales applications have an explicit type and use the scoped composite index.
        const snap = await applicationsCollection
          .where('agentType', '==', 'sales')
          .orderBy('createdAt', 'desc')
          .limit(100)
          .get();
        applicationDocs = snap.docs;
      } else if (scope === 'csc') {
        // Missing agentType is a legacy CSC application. Firestore cannot query
        // for a missing field, so scan newest pages and normalize before returning.
        let cursor = null;
        while (applicationDocs.length < 100) {
          let pageQuery = applicationsCollection.orderBy('createdAt', 'desc').limit(100);
          if (cursor) pageQuery = pageQuery.startAfter(cursor);
          const page = await pageQuery.get();
          if (page.empty) break;
          const matching = page.docs.filter(doc => normalizeAgentType(doc.data().agentType) === 'csc');
          applicationDocs.push(...matching.slice(0, 100 - applicationDocs.length));
          if (page.size < 100) break;
          cursor = page.docs[page.docs.length - 1];
        }
      }
    } else {
      const snap = await applicationsCollection.orderBy('createdAt', 'desc').limit(100).get();
      applicationDocs = snap.docs;
    }
    const items = await Promise.all(applicationDocs.map(async d => {
      const data = d.data();
      const { currentOrderId: _currentOrderId, externalPaymentLinkId: _externalPaymentLinkId, externalPaymentStatus: _externalPaymentStatus, externalPaymentAmountPaid: _externalPaymentAmountPaid, externalPaymentExpectedAmount: _externalPaymentExpectedAmount, externalPaymentAmountComparison: _externalPaymentAmountComparison, paymentOrderId: _paymentOrderId, paymentStatus: _paymentStatus, paymentVerified: _paymentVerified, paymentLinkId: _paymentLinkId, paymentAmount: _paymentAmount, paymentMethod: _paymentMethod, claimCodeHash: _claimCodeHash, automaticVerification: rawAutomaticVerification, ...safeData } = data;
      const [paymentSnap, externalSnap, filesSnap, historySnap] = await Promise.all([
        data.currentOrderId ? db.collection('payments').doc(data.currentOrderId).get() : Promise.resolve(null),
        data.externalPaymentLinkId ? db.collection('externalPaymentLinks').doc(data.externalPaymentLinkId).get() : Promise.resolve(null),
        d.ref.collection('documents').orderBy('uploadedAt','desc').get(),
        d.ref.collection('reviewHistory').orderBy('createdAt','desc').limit(20).get(),
      ]);
      const payment = externalSnap?.exists ? {
        orderId: externalSnap.id,
        status: externalSnap.data().status,
        amount: externalSnap.data().amountPaid,
        currency: externalSnap.data().currency || 'INR',
        linkId: externalSnap.id,
        expectedAmount: externalSnap.data().expectedAmount,
        amountComparison: externalSnap.data().amountComparison,
        source: 'cashfree_payment_link',
        createdAt: externalSnap.data().createdAt?.toMillis?.() || null,
      } : paymentSnap?.exists ? {
        orderId: paymentSnap.id,
        status: paymentSnap.data().status,
        amount: paymentSnap.data().amount,
        currency: paymentSnap.data().currency,
        createdAt: paymentSnap.data().createdAt?.toMillis?.() || null,
      } : null;
      const agentType = normalizeAgentType(data.agentType);
      return {
        id: d.id,
        ...safeData,
        agentType,
        agentTypeLabel: agentTypeLabel(agentType),
        source: data.source || 'online',
        accountClaimed: Boolean(data.uid && data.accountClaimStatus !== 'pending'),
        paymentRequired: data.paymentRequired !== undefined ? Boolean(data.paymentRequired) : Number(data.registrationFee ?? 499) > 0,
        createdAt: data.createdAt?.toMillis?.() || null,
        ...(canReadPayments ? { payment, automaticVerification: rawAutomaticVerification, paymentVerified: Boolean(data.paymentVerified) } : { paymentAccessRestricted: true }),
        documentCount: filesSnap.size,
        documents: canReadFiles ? filesSnap.docs.map(f => ({
          fileId: f.id,
          fileName: f.data().fileName,
          contentType: f.data().contentType,
          category: f.data().category,
          size: f.data().size,
          uploadedAt: f.data().uploadedAt?.toMillis?.() || null,
        })) : [],
        reviewHistory: historySnap.docs.map(h => ({
          ...h.data(),
          createdAt: h.data().createdAt?.toMillis?.() || null,
        })),
      };
    }));
    return json(200, { items });
  } catch (error) {
    console.error('admin-agent-applications', error);
    return json(errorStatus(error), { error: error.message || 'Could not load applications.' });
  }
};
