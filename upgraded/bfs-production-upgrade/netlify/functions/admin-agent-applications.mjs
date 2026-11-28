import { db } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    await requireUser(request, ['admin']);
    const snap = await db.collection('agentApplications').orderBy('createdAt','desc').limit(100).get();
    const items = await Promise.all(snap.docs.map(async d => { const data=d.data(); const [paymentSnap,filesSnap,historySnap]=await Promise.all([data.currentOrderId?db.collection('payments').doc(data.currentOrderId).get():Promise.resolve(null),d.ref.collection('documents').orderBy('uploadedAt','desc').get(),d.ref.collection('reviewHistory').orderBy('createdAt','desc').limit(20).get()]); return { id:d.id, ...data, createdAt:data.createdAt?.toMillis?.()||null, payment:paymentSnap?.exists?{orderId:paymentSnap.id,status:paymentSnap.data().status,amount:paymentSnap.data().amount,currency:paymentSnap.data().currency,createdAt:paymentSnap.data().createdAt?.toMillis?.()||null}:null, documents:filesSnap.docs.map(f=>({fileId:f.id,fileName:f.data().fileName,contentType:f.data().contentType,category:f.data().category,size:f.data().size,uploadedAt:f.data().uploadedAt?.toMillis?.()||null})), reviewHistory:historySnap.docs.map(h=>({...h.data(),createdAt:h.data().createdAt?.toMillis?.()||null})) }; }));
    return json(200, { items });
  } catch (error) {
    console.error('admin-agent-applications', error);
    return json(errorStatus(error), { error: error.message || 'Could not load applications.' });
  }
};
