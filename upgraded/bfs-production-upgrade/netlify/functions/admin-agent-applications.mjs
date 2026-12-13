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
    let applicationsQuery = db.collection('agentApplications');
    if (user.role === 'staff' && user.agentTypeScope !== 'all') {
      applicationsQuery = applicationsQuery.where('agentType', '==', user.agentTypeScope);
    }
    const snap = await applicationsQuery.orderBy('createdAt','desc').limit(100).get();
    const items = await Promise.all(snap.docs.map(async d => {
      const data = d.data();
      const { currentOrderId: _currentOrderId, externalPaymentLinkId: _externalPaymentLinkId, externalPaymentStatus: _externalPaymentStatus, externalPaymentAmountPaid: _externalPaymentAmountPaid, externalPaymentExpectedAmount: _externalPaymentExpectedAmount, externalPaymentAmountComparison: _externalPaymentAmountComparison, paymentOrderId: _paymentOrderId, paymentStatus: _paymentStatus, paymentVerified: _paymentVerified, paymentLinkId: _paymentLinkId, paymentAmount: _paymentAmount, paymentMethod: _paymentMethod, automaticVerification: rawAutomaticVerification, ...safeData } = data;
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
