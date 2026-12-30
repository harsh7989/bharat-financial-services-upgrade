import { randomUUID } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, getApplicationForUser, errorStatus } from './shared/auth.mjs';
import { deleteObject } from './shared/r2.mjs';
import { SAFE_FREE_STORAGE_BYTES } from './shared/storage-usage.mjs';
import { json, parseJson, methodNotAllowed } from './shared/http.mjs';
import { assertFileDeleteKind, assertCurrentStaffFileAccess } from './shared/access-control.mjs';
import { rateLimit } from './shared/rate-limit.mjs';

function statusError(message, status = 409) {
  return Object.assign(new Error(message), { status });
}

function safeObjectKey(value) {
  return typeof value === 'string'
    && value.startsWith('private/')
    && !value.split('/').some(part => !part || part === '.' || part === '..')
    && !/[\\\u0000-\u001f]/.test(value);
}

function assertCurrentActor(user, targetType, target, accessSnapshot, roleSnapshot, ownerSnapshot, kind) {
  if (user.role === 'admin') {
    if (ownerSnapshot?.data()?.uid !== user.uid) throw statusError('System Owner access changed. Sign in again.', 403);
    return true;
  }
  if (user.role === 'staff') {
    if (!accessSnapshot?.exists || !roleSnapshot?.exists) throw statusError('Your staff access has changed. Sign in again.', 403);
    return assertCurrentStaffFileAccess(user, accessSnapshot.data(), { id: roleSnapshot.id, ...roleSnapshot.data() }, targetType, target, kind);
  }
  throw statusError('You do not have permission to delete this file.', 403);
}

export default async request => {
  if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
  try {
    const user = await requireUser(request, ['admin', 'staff']);
    await rateLimit(user, 'delete-lead-file', 30, 15 * 60 * 1000);
    const body = await parseJson(request);
    const fileId = typeof body?.fileId === 'string' ? body.fileId.trim() : '';
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(fileId)) return json(400, { error: 'A valid file ID is required.' });

    const allowedKinds = new Set(['document', 'visit-image', 'generated']);
    if (body.kind !== undefined && !allowedKinds.has(body.kind)) return json(400, { error: 'Invalid file category.' });
    const kind = body.kind === 'visit-image' ? 'visitImages' : body.kind === 'generated' ? 'generatedFiles' : 'documents';
    assertFileDeleteKind(user, kind);

    const hasApplication = Boolean(body.applicationId);
    if (hasApplication && !/^[A-Za-z0-9_-]{1,128}$/.test(String(body.applicationId))) return json(400, { error: 'Invalid application ID.' });
    if (hasApplication && kind !== 'documents') return json(400, { error: 'Only application documents can be removed here.' });
    if (!hasApplication && !body.leadId) return json(400, { error: 'Lead ID is required.' });

    let parentRef;
    const targetType = hasApplication ? 'application' : 'lead';
    if (hasApplication) {
      if (user.role === 'admin') {
        parentRef = db.collection('agentApplications').doc(String(body.applicationId));
        const applicationSnapshot = await parentRef.get();
        if (!applicationSnapshot.exists) return json(404, { error: 'Application not found.' });
      } else {
        parentRef = (await getApplicationForUser(user, body.applicationId, 'files.delete')).ref;
      }
    } else {
      parentRef = (await getLeadForUser(user, body.leadId, 'files.delete')).ref;
    }

    const fileRef = parentRef.collection(kind).doc(fileId);
    const staffAccessRef = user.role === 'staff' ? db.collection('staffAccess').doc(user.uid) : null;
    const staffRoleRef = user.role === 'staff' ? db.collection('staffRoles').doc(user.staffRoleId) : null;
    const ownerMarkerRef = user.role === 'admin' ? db.collection('settings').doc('adminBootstrap') : null;
    const generatedRequestId = randomUUID();

    const claim = await db.runTransaction(async tx => {
      const reads = [tx.get(parentRef), tx.get(fileRef)];
      if (staffAccessRef) reads.push(tx.get(staffAccessRef), tx.get(staffRoleRef));
      if (ownerMarkerRef) reads.push(tx.get(ownerMarkerRef));
      const snapshots = await Promise.all(reads);
      const parentSnapshot = snapshots[0];
      const fileSnapshot = snapshots[1];
      const accessSnapshot = staffAccessRef ? snapshots[2] : null;
      const roleSnapshot = staffRoleRef ? snapshots[3] : null;
      const ownerSnapshot = ownerMarkerRef ? snapshots[2] : null;

      if (!parentSnapshot.exists) throw statusError('The file owner record no longer exists.', 404);
      if (!fileSnapshot.exists) return { alreadyDeleted: true };
      assertCurrentActor(user, targetType, parentSnapshot.data(), accessSnapshot, roleSnapshot, ownerSnapshot, kind);

      const file = fileSnapshot.data();
      if (!safeObjectKey(file.objectKey)) throw statusError('The stored file location is invalid. Contact the System Owner.', 409);
      const requestId = file.deletionStatus === 'deleting' && typeof file.deletionRequestId === 'string'
        ? file.deletionRequestId : generatedRequestId;
      if (file.deletionStatus !== 'deleting') {
        tx.update(fileRef, {
          deletionStatus: 'deleting',
          deletionRequestId: requestId,
          deletionRequestedByUid: user.uid,
          deletionRequestedAt: FieldValue.serverTimestamp(),
        });
      }
      return { objectKey: file.objectKey, requestId };
    });

    if (claim.alreadyDeleted) return json(200, { ok: true, alreadyDeleted: true });
    await deleteObject(claim.objectKey);

    const auditRef = db.collection('auditLogs').doc(randomUUID());
    const storageRef = db.collection('settings').doc('r2Storage');
    const result = await db.runTransaction(async tx => {
      const reads = [tx.get(parentRef), tx.get(fileRef), tx.get(storageRef)];
      if (hasApplication && kind === 'documents') reads.push(tx.get(parentRef.collection('documents')));
      if (staffAccessRef) reads.push(tx.get(staffAccessRef), tx.get(staffRoleRef));
      if (ownerMarkerRef) reads.push(tx.get(ownerMarkerRef));
      const snapshots = await Promise.all(reads);
      let index = 0;
      const parentSnapshot = snapshots[index++];
      const fileSnapshot = snapshots[index++];
      const usageSnapshot = snapshots[index++];
      const remainingDocuments = hasApplication && kind === 'documents' ? snapshots[index++] : null;
      const accessSnapshot = staffAccessRef ? snapshots[index++] : null;
      const roleSnapshot = staffRoleRef ? snapshots[index++] : null;
      const ownerSnapshot = ownerMarkerRef ? snapshots[index++] : null;

      if (!parentSnapshot.exists) throw statusError('The file owner record no longer exists.', 404);
      if (!fileSnapshot.exists) return { alreadyDeleted: true };
      assertCurrentActor(user, targetType, parentSnapshot.data(), accessSnapshot, roleSnapshot, ownerSnapshot, kind);

      const file = fileSnapshot.data();
      if (file.deletionStatus !== 'deleting' || file.deletionRequestId !== claim.requestId) throw statusError('The file deletion state changed. Refresh and retry.', 409);
      const usage = usageSnapshot.exists ? usageSnapshot.data() : {};
      const size = Math.max(0, Number(file.size) || 0);

      tx.delete(fileRef);
      tx.set(storageRef, {
        usedBytes: Math.max(0, Number(usage.usedBytes || 0) - size),
        reservedBytes: Math.max(0, Number(usage.reservedBytes || 0)),
        limitBytes: Number(usage.limitBytes || SAFE_FREE_STORAGE_BYTES),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });

      if (remainingDocuments) {
        const hasRemaining = remainingDocuments.docs.some(doc => doc.id !== fileId && doc.data().deletionStatus !== 'deleting');
        tx.update(parentRef, {
          'automaticVerification.documentsUploaded': hasRemaining,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      tx.create(auditRef, {
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: user.role,
        action: 'file.deleted',
        targetType: hasApplication ? 'agentApplication' : 'lead',
        targetId: hasApplication ? String(body.applicationId) : String(body.leadId),
        metadata: { fileId, kind, size },
        createdAt: FieldValue.serverTimestamp(),
      });
      return { deleted: true };
    });

    return json(200, { ok: true, alreadyDeleted: Boolean(result.alreadyDeleted) });
  } catch (error) {
    console.error('delete-lead-file', error);
    return json(errorStatus(error), { error: error.message || 'Could not delete file.' });
  }
};
