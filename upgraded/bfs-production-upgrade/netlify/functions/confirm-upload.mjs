import { randomUUID, createHash } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, getApplicationForUser, errorStatus } from './shared/auth.mjs';
import { headObject, getObjectBytes, deleteObject, promoteObject } from './shared/r2.mjs';
import { cleanupExpiredUploadReservations, releaseUploadReservation } from './shared/storage-usage.mjs';
import { SAFE_FREE_STORAGE_BYTES } from './shared/storage-limits.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { assertApplicantUploadStatusAllowed, buildPermanentObjectKey } from './shared/upload-security.mjs';
import { audit } from './shared/audit.mjs';

const MAX_BYTES = 15 * 1024 * 1024;

function fileHasValidMagic(bytes, contentType) {
  const signature = bytes.subarray(0, 8).toString('hex').toLowerCase();
  if (contentType === 'application/pdf') return bytes.subarray(0, 5).toString() === '%PDF-';
  if (contentType === 'image/jpeg') return signature.startsWith('ffd8ff');
  if (contentType === 'image/png') return signature === '89504e470d0a1a0a';
  if (contentType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return signature.startsWith('504b0304');
  if (contentType === 'application/msword') return signature.startsWith('d0cf11e0a1b11ae1');
  return false;
}

function uploadConflict(message, code = 'UPLOAD_STATE_CONFLICT', status = 409) {
  return Object.assign(new Error(message), { code, status });
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');

  let stagingKey = null;
  let permanentKey = null;
  let uploadId = null;
  let transactionCommitted = false;

  try {
    const user = await requireUser(request, ['admin', 'agent', 'applicant', 'staff']);
    await cleanupExpiredUploadReservations().catch(error => console.error('upload reservation cleanup', error));

    const body = await parseJson(request);
    uploadId = String(body?.fileId || '');
    if (!/^[0-9a-f-]{36}$/i.test(uploadId)) return badRequest('A valid file ID is required.');
    const uploadRef = db.collection('fileUploads').doc(uploadId);
    const snap = await uploadRef.get();
    if (!snap.exists) return badRequest('Upload record not found.', 404);

    const pending = snap.data();
    if (!['application', 'lead'].includes(pending.targetType)) return badRequest('Invalid upload target.', 400);
    const targetCollection = pending.kind === 'visit-images' ? 'visitImages'
      : pending.kind === 'documents' ? 'documents' : null;
    if (!targetCollection || (pending.targetType === 'application' && targetCollection !== 'documents')) {
      return badRequest('Invalid upload category.', 400);
    }

    let targetRef;
    let applicationSnapshot = null;
    if (pending.targetType === 'application') {
      if (user.role === 'admin') {
        targetRef = db.collection('agentApplications').doc(String(pending.applicationId || ''));
        applicationSnapshot = await targetRef.get();
      } else if (user.role === 'applicant') {
        targetRef = db.collection('agentApplications').doc(String(pending.applicationId || ''));
        applicationSnapshot = await targetRef.get();
        if (!applicationSnapshot.exists || applicationSnapshot.data().uid !== user.uid) {
          return badRequest('Application not found or access denied.', 403);
        }
      } else if (user.role === 'staff') {
        const scoped = await getApplicationForUser(user, pending.applicationId, 'files.upload');
        targetRef = scoped.ref;
        applicationSnapshot = scoped.snap;
      } else {
        return badRequest('Application not found or access denied.', 403);
      }
      if (!applicationSnapshot?.exists) return badRequest('Application not found or access denied.', 403);
    } else {
      if (user.role === 'applicant') return badRequest('Applicants can upload files only to their own application.', 403);
      const result = await getLeadForUser(user, pending.leadId, 'files.upload');
      targetRef = result.ref;
    }

    if (pending.ownerUid !== user.uid && user.role !== 'admin') {
      return badRequest('You cannot confirm this upload.', 403);
    }

    const fileRef = targetRef.collection(targetCollection).doc(uploadId);
    if (pending.status === 'confirmed') {
      const attached = await fileRef.get();
      if (attached.exists && attached.data().uploadedByUid === pending.ownerUid) {
        if (pending.stagingObjectKey) await deleteObject(pending.stagingObjectKey).catch(() => {});
        return json(200, { ok: true, alreadyConfirmed: true, file: { ...attached.data(), fileId: attached.id } });
      }
      return badRequest('This upload has already been used.', 409);
    }
    if (pending.status !== 'pending' || Number(pending.expiresAt || 0) < Date.now()) {
      return badRequest('Upload link expired or already used.', 409);
    }
    if (user.role === 'applicant') assertApplicantUploadStatusAllowed(applicationSnapshot.data().status);

    stagingKey = pending.objectKey;
    // Accept older still-pending uploads issued before staging keys were introduced.
    // Their legacy URL can only rewrite the old unreferenced key after promotion.
    if (typeof stagingKey !== 'string' || !/^(staging|private)\//.test(stagingKey)) {
      return badRequest('This upload key is invalid. Request a new upload link.', 409);
    }

    const extension = String(pending.fileName || '').includes('.')
      ? String(pending.fileName).split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '')
      : 'bin';
    permanentKey = buildPermanentObjectKey({
      targetType: pending.targetType,
      targetId: pending.targetType === 'application' ? targetRef.id : pending.leadId,
      kind: pending.kind,
      fileId: uploadId,
      attemptId: randomUUID(),
      extension: extension || 'bin',
    });

    // The provider validates the signed request length; these HEAD checks are
    // independent server-side controls on the staged object and promoted copy.
    const stagedHead = await headObject(stagingKey);
    if (!stagedHead.ContentLength || stagedHead.ContentLength !== Number(pending.size) ||
        stagedHead.ContentLength > MAX_BYTES || stagedHead.ContentType !== pending.contentType) {
      await releaseUploadReservation(uploadId, 'rejected').catch(() => {});
      return badRequest('The uploaded file did not pass size/type verification. Its reservation was released.', 422);
    }

    await promoteObject(stagingKey, permanentKey, pending.contentType);
    const finalHead = await headObject(permanentKey);
    if (!finalHead.ContentLength || finalHead.ContentLength !== Number(pending.size) ||
        finalHead.ContentLength > MAX_BYTES || finalHead.ContentType !== pending.contentType) {
      await deleteObject(permanentKey).catch(() => {});
      await releaseUploadReservation(uploadId, 'rejected').catch(() => {});
      return badRequest('The permanent file failed server-side size/type verification.', 422);
    }

    const bytes = await getObjectBytes(permanentKey);
    if (bytes.length !== Number(pending.size) || !fileHasValidMagic(bytes, pending.contentType)) {
      await deleteObject(permanentKey).catch(() => {});
      await releaseUploadReservation(uploadId, 'rejected').catch(() => {});
      return badRequest('The file content does not match its declared file type.', 422);
    }

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const metadata = {
      fileId: uploadId,
      ...(pending.leadId ? { leadId: pending.leadId } : {}),
      ...(pending.applicationId ? { applicationId: pending.applicationId } : {}),
      objectKey: permanentKey,
      fileName: pending.fileName,
      contentType: pending.contentType,
      size: bytes.length,
      category: pending.category,
      description: pending.description || '',
      uploadedByUid: pending.ownerUid,
      confirmedByUid: user.uid,
      sha256,
      uploadedAt: FieldValue.serverTimestamp(),
    };
    const storageRef = db.collection('settings').doc('r2Storage');

    let transactionResult;
    try {
      transactionResult = await db.runTransaction(async tx => {
        const freshUpload = await tx.get(uploadRef);
        const freshApplication = pending.targetType === 'application' ? await tx.get(targetRef) : null;
        const usageSnapshot = await tx.get(storageRef);
        const duplicateSnapshot = await tx.get(
          targetRef.collection(targetCollection).where('sha256', '==', sha256).limit(1),
        );

        if (!freshUpload.exists) throw uploadConflict('Upload record not found.', 'UPLOAD_STATE_CONFLICT', 404);
        const fresh = freshUpload.data();
        if (fresh.status === 'confirmed') return { alreadyConfirmed: true };
        if (fresh.status !== 'pending' || fresh.objectKey !== stagingKey ||
            fresh.ownerUid !== pending.ownerUid || fresh.targetType !== pending.targetType) {
          throw uploadConflict('The upload changed while it was being confirmed.');
        }
        if (Number(fresh.expiresAt || 0) < Date.now()) {
          throw uploadConflict('Upload link expired before confirmation.', 'UPLOAD_EXPIRED');
        }
        if (fresh.ownerUid !== user.uid && user.role !== 'admin') {
          throw uploadConflict('You cannot confirm this upload.', 'UPLOAD_STATE_CONFLICT', 403);
        }
        if (pending.targetType === 'application') {
          if (!freshApplication?.exists) throw uploadConflict('Application not found.', 'UPLOAD_STATE_CONFLICT', 404);
          const appData = freshApplication.data();
          if (user.role === 'applicant') {
            if (appData.uid !== user.uid) throw uploadConflict('Application ownership changed.', 'UPLOAD_STATE_CONFLICT', 403);
            assertApplicantUploadStatusAllowed(appData.status);
          }
        }
        if (!duplicateSnapshot.empty) {
          throw uploadConflict('An identical file is already attached to this record.', 'DUPLICATE_FILE');
        }

        const usage = usageSnapshot.exists ? usageSnapshot.data() : {};
        tx.create(fileRef, metadata);
        tx.update(uploadRef, {
          status: 'confirmed',
          objectKey: permanentKey,
          stagingObjectKey: stagingKey,
          sha256,
          stagingCleanupComplete: false,
          confirmedAt: FieldValue.serverTimestamp(),
        });
        tx.set(storageRef, {
          usedBytes: Number(usage.usedBytes || 0) + bytes.length,
          reservedBytes: Math.max(0, Number(usage.reservedBytes || 0) - Number(fresh.size || 0)),
          limitBytes: SAFE_FREE_STORAGE_BYTES,
          updatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
        if (freshApplication) {
          tx.update(targetRef, {
            automaticVerification: {
              ...(freshApplication.data().automaticVerification || {}),
              documentsUploaded: true,
              checkedAt: FieldValue.serverTimestamp(),
            },
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        return { confirmed: true };
      });
    } catch (error) {
      if (error.code === 'DUPLICATE_FILE' || error.code === 'APPLICATION_UPLOAD_CLOSED' ||
          error.code === 'UPLOAD_EXPIRED' || error.code === 'UPLOAD_STATE_CONFLICT') {
        await deleteObject(permanentKey).catch(() => {});
        await releaseUploadReservation(uploadId, error.code === 'DUPLICATE_FILE' ? 'duplicate' : 'rejected').catch(() => {});
      } else {
        // A transient Firestore error leaves the staged upload available for a retry.
        await deleteObject(permanentKey).catch(() => {});
      }
      throw error;
    }

    if (transactionResult.alreadyConfirmed) {
      await deleteObject(permanentKey).catch(() => {});
      await deleteObject(stagingKey).catch(() => {});
      const attached = await fileRef.get();
      return json(200, { ok: true, alreadyConfirmed: true, file: attached.exists ? { ...attached.data(), fileId: attached.id } : null });
    }

    transactionCommitted = true;
    await deleteObject(stagingKey).catch(error => console.error('confirmed upload staging cleanup failed', error));
    await audit(user, 'file.uploaded', pending.targetType === 'application' ? 'agentApplication' : 'lead',
      pending.applicationId || pending.leadId, { fileId: uploadId, kind: pending.kind })
      .catch(error => console.error('file uploaded but audit logging failed', error));
    return json(201, { ok: true, file: { ...metadata, uploadedAt: Date.now() } });
  } catch (error) {
    console.error('confirm-upload', error);
    if (permanentKey && !transactionCommitted) await deleteObject(permanentKey).catch(() => {});
    if (uploadId && error.code === 'APPLICATION_UPLOAD_CLOSED') {
      await releaseUploadReservation(uploadId, 'rejected').catch(() => {});
    }
    return json(errorStatus(error), { error: error.message || 'Could not confirm the upload.' });
  }
};
