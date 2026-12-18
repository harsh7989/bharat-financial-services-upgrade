import { randomUUID, createHash } from 'node:crypto';
import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, getApplicationForUser, errorStatus } from './shared/auth.mjs';
import { headObject, getObjectBytes, deleteObject, promoteObject } from './shared/r2.mjs';
import {
  cleanupExpiredUploadReservations,
  releaseUploadReservation,
  SAFE_FREE_STORAGE_BYTES,
} from './shared/storage-usage.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { audit } from './shared/audit.mjs';
import {
  assertApplicantUploadStatusAllowed,
  buildPermanentObjectKey,
  buildStagingObjectKey,
} from './shared/upload-security.mjs';
import { assertStaffLeadAccess } from './shared/access-control.mjs';
import { assertApplicationTypeAccess, hasStaffPermission } from './shared/staff-access.mjs';
import { staffAuthTimeIsFresh } from './shared/staff-session.mjs';
import { withEffectiveStaffPermissions } from './shared/staff-role-permissions.mjs';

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
  return Object.assign(new Error(message), { status, code });
}

function isTerminalUploadFailure(error) {
  return [400, 403, 404, 409, 410, 422].includes(Number(error?.status))
    || ['DUPLICATE_FILE', 'APPLICATION_UPLOAD_CLOSED', 'UPLOAD_EXPIRED', 'UPLOAD_STATE_CONFLICT', 'STAFF_ACCESS_CHANGED'].includes(error?.code);
}

function safeFileResponse(metadata, fileId = metadata?.fileId) {
  const { objectKey, ...safe } = metadata || {};
  return { ...safe, ...(fileId ? { fileId } : {}), uploadedAt: Date.now() };
}

async function markStagingCleanupComplete(uploadRef) {
  await uploadRef.update({
    stagingCleanupComplete: true,
    stagingCleanedAt: FieldValue.serverTimestamp(),
  }).catch(error => console.error('staging cleanup marker update failed', error));
}

async function cleanupStagingKey(stagingKey, uploadRef) {
  if (!stagingKey) return false;
  try {
    await deleteObject(stagingKey);
    if (uploadRef) await markStagingCleanupComplete(uploadRef);
    return true;
  } catch (error) {
    console.error('upload staging cleanup failed', error);
    return false;
  }
}

export default async request => {
  if (request.method !== 'POST') return methodNotAllowed('POST');

  let uploadRef = null;
  let uploadId = null;
  let stagingKey = null;
  let permanentKey = null;
  let transactionCommitted = false;

  try {
    const user = await requireUser(request, ['admin', 'agent', 'applicant', 'staff']);
    await cleanupExpiredUploadReservations().catch(error => console.error('upload reservation cleanup', error));

    const body = await parseJson(request);
    uploadId = String(body?.fileId || '');
    if (!/^[0-9a-f-]{36}$/i.test(uploadId)) return badRequest('A valid file ID is required.');
    uploadRef = db.collection('fileUploads').doc(uploadId);
    const snap = await uploadRef.get();
    if (!snap.exists) return badRequest('Upload record not found.', 404);

    const pending = snap.data();
    if (!['application', 'lead'].includes(pending.targetType)) return badRequest('Invalid upload target.', 400);
    const targetCollection = pending.kind === 'visit-images' ? 'visitImages'
      : pending.kind === 'documents' ? 'documents' : null;
    if (!targetCollection || (pending.targetType === 'application' && targetCollection !== 'documents')) {
      return badRequest('Invalid upload category.', 400);
    }
    if (pending.targetType === 'application' && !pending.applicationId) return badRequest('Application not found.', 404);
    if (pending.targetType === 'lead' && !pending.leadId) return badRequest('Lead not found.', 404);

    let targetRef;
    let applicationSnapshot = null;
    if (pending.targetType === 'application') {
      if (user.role === 'admin') {
        targetRef = db.collection('agentApplications').doc(String(pending.applicationId));
        applicationSnapshot = await targetRef.get();
      } else if (user.role === 'applicant') {
        targetRef = db.collection('agentApplications').doc(String(pending.applicationId));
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
        if (pending.stagingObjectKey) await cleanupStagingKey(pending.stagingObjectKey, uploadRef);
        return json(200, {
          ok: true,
          alreadyConfirmed: true,
          file: attached.exists ? safeFileResponse({ ...attached.data(), fileId: attached.id }, attached.id) : null,
        });
      }
      return badRequest('This upload has already been used.', 409);
    }

    if (pending.status !== 'pending' || Number(pending.expiresAt || 0) < Date.now()) {
      await deleteObject(pending.objectKey).catch(() => {});
      await releaseUploadReservation(uploadId, 'expired').catch(() => {});
      return badRequest('Upload link expired or already used.', 409);
    }
    if (user.role === 'applicant') assertApplicantUploadStatusAllowed(applicationSnapshot.data().status);

    stagingKey = pending.objectKey;
    const expectedStagingKey = buildStagingObjectKey(uploadId);
    const isNewStagingKey = stagingKey === expectedStagingKey;
    // Finish requests created immediately before this deployment, but always
    // promote them to a fresh permanent key and remove the reusable old key.
    const isLegacyPendingKey = typeof stagingKey === 'string'
      && /^private\/(applications|leads)\/[A-Za-z0-9_-]{1,128}\/(documents|visit-images)\/[A-Za-z0-9-]{36}\.[A-Za-z0-9]{1,10}$/i.test(stagingKey);
    if (!isNewStagingKey && !isLegacyPendingKey) {
      throw uploadConflict('This upload key is invalid. Request a new upload link.');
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

    const stagedHead = await headObject(stagingKey);
    if (!stagedHead.ContentLength || Number(stagedHead.ContentLength) !== Number(pending.size)
      || Number(stagedHead.ContentLength) > MAX_BYTES || stagedHead.ContentType !== pending.contentType) {
      await deleteObject(stagingKey).catch(() => {});
      await releaseUploadReservation(uploadId, 'rejected').catch(() => {});
      return badRequest('The uploaded file did not pass size/type verification. Its reservation was released.', 422);
    }

    await promoteObject(stagingKey, permanentKey, pending.contentType);
    const finalHead = await headObject(permanentKey);
    if (!finalHead.ContentLength || Number(finalHead.ContentLength) !== Number(pending.size)
      || Number(finalHead.ContentLength) > MAX_BYTES || finalHead.ContentType !== pending.contentType) {
      await deleteObject(permanentKey).catch(() => {});
      await deleteObject(stagingKey).catch(() => {});
      await releaseUploadReservation(uploadId, 'rejected').catch(() => {});
      return badRequest('The permanent file failed server-side size/type verification.', 422);
    }

    const bytes = await getObjectBytes(permanentKey);
    if (bytes.length !== Number(pending.size) || !fileHasValidMagic(bytes, pending.contentType)) {
      await deleteObject(permanentKey).catch(() => {});
      await deleteObject(stagingKey).catch(() => {});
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
    const staffAccessRef = user.role === 'staff' ? db.collection('staffAccess').doc(user.uid) : null;
    const staffRoleRef = user.role === 'staff' ? db.collection('staffRoles').doc(user.staffRoleId) : null;
    const ownerMarkerRef = user.role === 'admin' ? db.collection('settings').doc('adminBootstrap') : null;

    let transactionResult;
    try {
      transactionResult = await db.runTransaction(async tx => {
        const reads = [
          tx.get(uploadRef),
          tx.get(targetRef),
          tx.get(storageRef),
          tx.get(targetRef.collection(targetCollection).where('sha256', '==', sha256).limit(1)),
        ];
        if (staffAccessRef) reads.push(tx.get(staffAccessRef));
        if (staffRoleRef) reads.push(tx.get(staffRoleRef));
        if (ownerMarkerRef) reads.push(tx.get(ownerMarkerRef));
        const values = await Promise.all(reads);
        let index = 0;
        const freshUpload = values[index++];
        const freshTarget = values[index++];
        const usageSnapshot = values[index++];
        const duplicateSnapshot = values[index++];
        const staffAccessSnapshot = staffAccessRef ? values[index++] : null;
        const staffRoleSnapshot = staffRoleRef ? values[index++] : null;
        const ownerMarkerSnapshot = ownerMarkerRef ? values[index++] : null;

        if (!freshUpload.exists) throw uploadConflict('Upload record not found.', 'UPLOAD_STATE_CONFLICT', 404);
        const fresh = freshUpload.data();
        if (fresh.status === 'confirmed') return { alreadyConfirmed: true };
        if (fresh.status !== 'pending' || fresh.objectKey !== stagingKey
          || fresh.ownerUid !== pending.ownerUid || fresh.targetType !== pending.targetType
          || fresh.kind !== pending.kind || Number(fresh.size) !== Number(pending.size)
          || fresh.contentType !== pending.contentType) {
          throw uploadConflict('The upload changed while it was being confirmed.');
        }
        if (Number(fresh.expiresAt || 0) < Date.now()) {
          throw uploadConflict('Upload link expired before confirmation.', 'UPLOAD_EXPIRED', 410);
        }
        if (fresh.ownerUid !== user.uid && user.role !== 'admin') {
          throw uploadConflict('You cannot confirm this upload.', 'UPLOAD_STATE_CONFLICT', 403);
        }
        if (!freshTarget.exists) throw uploadConflict('Upload target no longer exists.', 'UPLOAD_STATE_CONFLICT', 404);

        const targetData = freshTarget.data();
        // Admin browser claims are not sufficient: the live primary-owner
        // marker must still identify this exact UID for every target type.
        if (user.role === 'admin' && ownerMarkerSnapshot?.data()?.uid !== user.uid) {
          throw uploadConflict('System Owner access changed. Sign in again.', 'UPLOAD_STATE_CONFLICT', 403);
        }

        if (pending.targetType === 'application') {
          if (user.role === 'applicant') {
            if (targetData.uid !== user.uid) throw uploadConflict('Application ownership changed.', 'UPLOAD_STATE_CONFLICT', 403);
            assertApplicantUploadStatusAllowed(targetData.status);
          } else if (user.role === 'staff') {
            if (!staffAccessSnapshot?.exists || !staffRoleSnapshot?.exists) {
              throw uploadConflict('Your staff access has changed.', 'STAFF_ACCESS_CHANGED', 403);
            }
            const access = staffAccessSnapshot.data();
            const role = withEffectiveStaffPermissions({ id: staffRoleSnapshot.id, ...staffRoleSnapshot.data() });
            const currentStaff = { ...user, staffRole: role };
            if (access.active !== true || access.roleId !== user.staffRoleId
              || !staffAuthTimeIsFresh(user.claims?.auth_time, access.validAfter)
              || role.active !== true || !hasStaffPermission(currentStaff, 'files.upload')) {
              throw uploadConflict('Your staff access has changed. Sign in again.', 'STAFF_ACCESS_CHANGED', 403);
            }
            assertApplicationTypeAccess(currentStaff, targetData.agentType || 'csc');
          } else if (user.role !== 'admin') {
            throw uploadConflict('This account cannot upload application documents.', 'UPLOAD_STATE_CONFLICT', 403);
          }
        } else if (user.role === 'staff') {
          if (!staffAccessSnapshot?.exists || !staffRoleSnapshot?.exists) {
            throw uploadConflict('Your staff access has changed.', 'STAFF_ACCESS_CHANGED', 403);
          }
          const access = staffAccessSnapshot.data();
          const role = withEffectiveStaffPermissions({ id: staffRoleSnapshot.id, ...staffRoleSnapshot.data() });
          const currentStaff = { ...user, staffRole: role };
          if (access.active !== true || access.roleId !== user.staffRoleId
            || !staffAuthTimeIsFresh(user.claims?.auth_time, access.validAfter)
            || role.active !== true || !hasStaffPermission(currentStaff, 'files.upload')) {
            throw uploadConflict('Your staff access has changed. Sign in again.', 'STAFF_ACCESS_CHANGED', 403);
          }
          assertStaffLeadAccess(currentStaff, targetData, 'files.upload');
        } else if (user.role === 'agent' && targetData.ownerUid !== user.uid) {
          throw uploadConflict('This lead is no longer owned by your account.', 'UPLOAD_STATE_CONFLICT', 403);
        }

        if (!duplicateSnapshot.empty) {
          throw uploadConflict('An identical file is already attached to this record.', 'DUPLICATE_FILE');
        }

        const usage = usageSnapshot.exists ? usageSnapshot.data() : {};
        tx.create(targetRef.collection(targetCollection).doc(uploadId), metadata);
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
        if (pending.targetType === 'application') {
          tx.update(targetRef, {
            automaticVerification: {
              ...(targetData.automaticVerification || {}),
              documentsUploaded: true,
              checkedAt: FieldValue.serverTimestamp(),
            },
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        return { confirmed: true };
      });
    } catch (error) {
      if (isTerminalUploadFailure(error)) {
        await deleteObject(permanentKey).catch(() => {});
        await deleteObject(stagingKey).catch(() => {});
        await releaseUploadReservation(uploadId, error.code === 'DUPLICATE_FILE' ? 'duplicate' : 'rejected').catch(() => {});
      } else {
        // Keep the staging copy and reservation for a safe retry after transient failures.
        await deleteObject(permanentKey).catch(() => {});
      }
      throw error;
    }

    if (transactionResult.alreadyConfirmed) {
      await deleteObject(permanentKey).catch(() => {});
      await cleanupStagingKey(stagingKey, uploadRef);
      const attached = await fileRef.get();
      return json(200, {
        ok: true,
        alreadyConfirmed: true,
        file: attached.exists ? safeFileResponse(attached.data(), attached.id) : null,
      });
    }

    transactionCommitted = true;
    await cleanupStagingKey(stagingKey, uploadRef);
    await audit(user, 'file.uploaded', pending.targetType === 'application' ? 'agentApplication' : 'lead',
      pending.applicationId || pending.leadId, { fileId: uploadId, kind: pending.kind })
      .catch(error => console.error('file uploaded but audit logging failed', error));
    return json(201, { ok: true, file: safeFileResponse(metadata, uploadId) });
  } catch (error) {
    console.error('confirm-upload', error);
    if (permanentKey && !transactionCommitted) await deleteObject(permanentKey).catch(() => {});
    if (stagingKey && isTerminalUploadFailure(error)) {
      await deleteObject(stagingKey).catch(() => {});
      if (uploadId) await releaseUploadReservation(uploadId, 'rejected').catch(() => {});
    }
    return json(errorStatus(error), { error: error.message || 'Could not confirm the upload.' });
  }
};
