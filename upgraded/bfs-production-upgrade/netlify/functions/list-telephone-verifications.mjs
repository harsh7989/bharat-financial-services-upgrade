import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin','staff']);
    const url = new URL(request.url);
    const { ref } = await getLeadForUser(user, url.searchParams.get('leadId'), 'verification.read');
    const snap = await ref.collection('verifications').orderBy('createdAt','desc').limit(30).get();
    return json(200, { items: snap.docs.map(d => ({ id: d.id, ...d.data(), createdAt: d.data().createdAt?.toMillis?.() || null })) });
  } catch (error) {
    console.error('list-telephone-verifications', error);
    return json(errorStatus(error), { error: error.message || 'Could not load verification history.' });
  }
};
