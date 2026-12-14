import { db } from './shared/admin.mjs';
import { requireUser, getLeadForUser, getApplicationForUser, errorStatus } from './shared/auth.mjs';
import { deleteObject } from './shared/r2.mjs';
import { reduceUsedStorage } from './shared/storage-usage.mjs';
import { audit } from './shared/audit.mjs';
import { assertFileDeletionAllowed } from './shared/upload-security.mjs';
import { json, parseJson, methodNotAllowed } from './shared/http.mjs';

export default async request => {
  if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
  try {
    const user = await requireUser(request, ['admin', 'staff']);
    const body = await parseJson(request);
    if (!body?.fileId) return json(400, { error: 'File ID is required.' });

    const requestedKind = body.kind === undefined || body.kind === null || body.kind === ''
      ? 'document'
      : String(body.kind);
    assertFileDeletionAllowed(user, requestedKind);

    const kind = requestedKind === 'visit-image' ? 'visitImages'
      : requestedKind === 'generated' ? 'generatedFiles' : 'documents';
    let parentRef;
    let targetType;

    if (body.applicationId) {
      if (kind !== 'documents') return json(400, { error: 'Only application documents can be removed here.' });
      if (user.role === 'admin') {
        parentRef = db.collection('agentApplications').doc(String(body.applicationId));
        const appSnap = await parentRef.get();
        if (!appSnap.exists) return json(404, { error: 'Application not found.' });
      } else if (user.role === 'staff') {
        const scoped = await getApplicationForUser(user, body.applicationId, 'files.delete');
        parentRef = scoped.ref;
      } else {
        return json(403, { error: 'Application access denied.' });
      }
      targetType = 'agentApplication';
    } else {
      const result = await getLeadForUser(user, body.leadId, 'files.delete');
      parentRef = result.ref;
      targetType = 'lead';
    }

    const fileRef = parentRef.collection(kind).doc(String(body.fileId));
    const snap = await fileRef.get();
    if (!snap.exists) return json(404, { error: 'File not found.' });
    const file = snap.data();
    if (!file.objectKey) return json(409, { error: 'The file record has no stored object key. Contact the System Owner.' });

    await deleteObject(file.objectKey);
    await fileRef.delete();

    if (body.applicationId && kind === 'documents') {
      const remaining = await parentRef.collection('documents').limit(1).get();
      await parentRef.update({ 'automaticVerification.documentsUploaded': !remaining.empty });
    }
    await reduceUsedStorage(file.size || 0);
    await audit(user, 'file.deleted', targetType, body.applicationId || body.leadId, { fileId: body.fileId, kind });
    return json(200, { ok: true });
  } catch (error) {
    console.error('delete-lead-file', error);
    return json(errorStatus(error), { error: error.message || 'Could not delete file.' });
  }
};
