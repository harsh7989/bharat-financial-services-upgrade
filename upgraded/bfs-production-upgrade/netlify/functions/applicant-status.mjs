import { db } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['applicant','agent']);
    const snap = await db.collection('agentApplications').where('uid','==',user.uid).limit(1).get();
    if (snap.empty) return json(404, { error: 'No application was found for this account.' });
    const d = snap.docs[0];
    const data = d.data();
    const upiOrderId = data.upiOrderId || data.paymentOrderId || data.currentOrderId || '';
    const [historySnap, upiSnap] = await Promise.all([
      d.ref.collection('reviewHistory').orderBy('createdAt', 'desc').limit(20).get(),
      upiOrderId ? db.collection('upiOrders').doc(String(upiOrderId)).get() : Promise.resolve(null),
    ]);
    const upiPayment = upiSnap?.exists ? {
      orderId: upiSnap.id,
      status: upiSnap.data().status || 'PENDING',
      amountPaid: Number(upiSnap.data().amountPaid || 0),
      expectedAmount: Number(upiSnap.data().amount || 0),
      utr: upiSnap.data().utr || '',
    } : null;
    const agentType = data.agentType === 'sales' ? 'sales' : 'csc';
    const agentTypeLabel = agentType === 'sales' ? 'Banking Sales Representative' : 'Digital Seva Partner (CSC VLE)';
    return json(200, {
      agentType,
      agentTypeLabel,
      source: data.source || 'online',
      accountClaimStatus: data.accountClaimStatus || (data.uid ? 'claimed' : 'pending'),
      paymentRequired: data.paymentRequired !== undefined ? Boolean(data.paymentRequired) : Number(data.registrationFee ?? 499) > 0,
      upiPayment,
      reviewHistory: historySnap.docs.map(h => ({ ...h.data(), createdAt: h.data().createdAt?.toMillis?.() || null })),
      applicationId: d.id, status: data.status, fullName: data.fullName, fatherName:data.fatherName, mobile:data.mobile, address:data.address, state:data.state, district:data.district, city:data.city, pinCode:data.pinCode, shopName:data.shopName, businessAddress:data.businessAddress, cscId:data.cscId,
      registrationFee: Number(data.registrationFee ?? (agentType === 'sales' ? 0 : 499)), rejectionReason: data.rejectionReason || '',
      additionalInformationRequest: data.additionalInformationRequest || '',
      automaticVerification: data.automaticVerification || {}, agentId: data.agentId || null,
      bankName: data.bankName || '', preferredTerritory: data.preferredTerritory || '',
      salesExperience: data.salesExperience || '',
      createdAt: data.createdAt?.toMillis?.() || null,
    });
  } catch (error) {
    console.error('applicant-status', error);
    return json(errorStatus(error), { error: error.message || 'Could not load application status.' });
  }
};
