import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';

export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin','agent','staff']);
    const url = new URL(request.url);
    const { ref } = await getLeadForUser(user, url.searchParams.get('leadId'), 'files.read');
    const [docs, images, generated] = await Promise.all([
      ref.collection('documents').orderBy('uploadedAt','desc').get(),
      ref.collection('visitImages').orderBy('uploadedAt','desc').get(),
      user.role === 'admin'
        ? ref.collection('generatedFiles').orderBy('createdAt','desc').get()
        : Promise.resolve({ docs: [] }),
    ]);
    const plain = snap => snap.docs.filter(d => d.data().deletionStatus !== 'deleting').map(d => { const { objectKey, ...safe } = d.data(); return ({ ...safe, fileId: d.id, uploadedAt: d.data().uploadedAt?.toMillis?.() || null, createdAt: d.data().createdAt?.toMillis?.() || null }); });
    return json(200, { documents: plain(docs), visitImages: plain(images), generatedFiles: plain(generated) });
  } catch (error) {
    console.error('list-lead-files', error);
    return json(errorStatus(error), { error: error.message || 'Could not load lead files.' });
  }
};
