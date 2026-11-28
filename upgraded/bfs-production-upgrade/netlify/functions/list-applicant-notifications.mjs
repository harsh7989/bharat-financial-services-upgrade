import { db } from './shared/admin.mjs';
import { requireUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['applicant', 'agent']);
    // Sort in the function instead of requiring a composite Firestore index.
    const snap = await db.collection('notifications')
      .where('recipientUid', '==', user.uid).limit(100).get();
    const items = snap.docs.map(d => ({
      ...d.data(), id: d.id,
      createdAt: d.data().createdAt?.toMillis?.() || null,
    })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 30);
    return json(200, { items });
  } catch (error) {
    console.error('list-applicant-notifications', error);
    return json(errorStatus(error), { error: error.message || 'Could not load notifications.' });
  }
};
