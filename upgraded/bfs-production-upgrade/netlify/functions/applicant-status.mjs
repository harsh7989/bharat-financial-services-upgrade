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
    const historySnap=await d.ref.collection('reviewHistory').orderBy('createdAt','desc').limit(20).get();
    return json(200, {
      reviewHistory:historySnap.docs.map(h=>({...h.data(),createdAt:h.data().createdAt?.toMillis?.()||null})),
      applicationId: d.id, status: data.status, fullName: data.fullName, fatherName:data.fatherName, mobile:data.mobile, address:data.address, state:data.state, district:data.district, city:data.city, pinCode:data.pinCode, shopName:data.shopName, businessAddress:data.businessAddress, cscId:data.cscId,
      registrationFee: data.registrationFee || 499, rejectionReason: data.rejectionReason || '',
      additionalInformationRequest: data.additionalInformationRequest || '',
      automaticVerification: data.automaticVerification || {}, agentId: data.agentId || null,
      createdAt: data.createdAt?.toMillis?.() || null,
    });
  } catch (error) {
    console.error('applicant-status', error);
    return json(errorStatus(error), { error: error.message || 'Could not load application status.' });
  }
};
