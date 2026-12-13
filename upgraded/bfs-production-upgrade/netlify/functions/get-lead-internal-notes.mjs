import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');

  try {
    const user = await requireUser(request, ['admin','staff']);
    const leadId = new URL(request.url).searchParams.get('leadId');

    const { ref } = await getLeadForUser(user, leadId, 'leads.internal_notes');
    const notesSnap = await ref.collection('adminNotes').doc('current').get();

    const internal = notesSnap.exists && typeof notesSnap.data().internal === 'string'
      ? notesSnap.data().internal
      : '';

    return json(200, { internal });
  } catch (error) {
    console.error('get-lead-internal-notes', error);
    return json(errorStatus(error), {
      error: error.message || 'Could not load internal notes.',
    });
  }
};
