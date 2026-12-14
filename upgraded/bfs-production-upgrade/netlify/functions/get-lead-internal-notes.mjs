import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { requireAdminUser } from './shared/access-control.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'GET') return methodNotAllowed('GET');

  try {
    const user = await requireAdminUser(request, requireUser);
    const leadId = new URL(request.url).searchParams.get('leadId');

    const { ref } = await getLeadForUser(user, leadId);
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
