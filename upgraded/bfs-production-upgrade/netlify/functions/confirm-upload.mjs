import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, getApplicationForUser, errorStatus } from './shared/auth.mjs';
import { headObject, getObjectBytes, deleteObject } from './shared/r2.mjs';
import { cleanupExpiredUploadReservations } from './shared/storage-usage.mjs';
import { json, parseJson, badRequest, methodNotAllowed } from './shared/http.mjs';
import { createHash } from 'node:crypto';
import { releaseUploadReservation } from './shared/storage-usage.mjs';
import { audit } from './shared/audit.mjs';

export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['admin','agent','applicant','staff']);
    await cleanupExpiredUploadReservations().catch(error=>console.error('upload reservation cleanup',error));
    const body = await parseJson(request);
    if (!body?.fileId) return badRequest('File ID is required.');
    const uploadRef = db.collection('fileUploads').doc(String(body.fileId));
    const snap = await uploadRef.get();
    if (!snap.exists) return badRequest('Upload record not found.', 404);
    const pending = snap.data();
    let targetRef;
    if(pending.targetType==='application') {
      if (user.role === 'admin') {
        targetRef=db.collection('agentApplications').doc(pending.applicationId);
        const appSnap=await targetRef.get();
        if(!appSnap.exists)return badRequest('Application not found or access denied.',403);
      } else if (user.role === 'applicant') {
        targetRef=db.collection('agentApplications').doc(pending.applicationId);
        const appSnap=await targetRef.get();
        if(!appSnap.exists||appSnap.data().uid!==user.uid)return badRequest('Application not found or access denied.',403);
      } else if (user.role === 'staff') {
        const scoped=await getApplicationForUser(user,pending.applicationId,'files.upload');
        targetRef=scoped.ref;
      } else {
        return badRequest('Application not found or access denied.',403);
      }
    } else {
      const result=await getLeadForUser(user,pending.leadId,'files.upload'); targetRef=result.ref;
    }
    if (pending.ownerUid !== user.uid && user.role !== 'admin') return badRequest('You cannot confirm this upload.', 403);
    if (pending.status !== 'pending' || pending.expiresAt < Date.now()) return badRequest('Upload link expired or already used.', 409);
    const head = await headObject(pending.objectKey);
    if (!head.ContentLength || head.ContentLength !== pending.size || head.ContentLength > 15 * 1024 * 1024 || head.ContentType !== pending.contentType) {
      await deleteObject(pending.objectKey).catch(()=>{});
      await releaseUploadReservation(pending.fileId, 'rejected').catch(()=>{});
      return badRequest('The uploaded file did not pass size/type verification. It was removed and its reserved space released.', 422);
    }
    const bytes = await getObjectBytes(pending.objectKey);
    const signature = bytes.subarray(0, 8).toString('hex').toLowerCase();
    const sha256=createHash('sha256').update(bytes).digest('hex');
    const validMagic = pending.contentType === 'application/pdf' ? bytes.subarray(0,5).toString() === '%PDF-'
      : pending.contentType === 'image/jpeg' ? signature.startsWith('ffd8ff')
      : pending.contentType === 'image/png' ? signature === '89504e470d0a1a0a'
      : pending.contentType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ? signature.startsWith('504b0304')
      : pending.contentType === 'application/msword' ? signature.startsWith('d0cf11e0a1b11ae1') : false;
    if (!validMagic) { await deleteObject(pending.objectKey).catch(()=>{}); await releaseUploadReservation(pending.fileId, 'rejected').catch(()=>{}); return badRequest('The file content does not match its declared file type.', 422); }
    const target = pending.kind === 'visit-images' ? 'visitImages' : 'documents';
    const metadata = {
      fileId: pending.fileId, ...(pending.leadId?{leadId:pending.leadId}:{}), ...(pending.applicationId?{applicationId:pending.applicationId}:{}), objectKey: pending.objectKey,
      fileName: pending.fileName, contentType: pending.contentType, size: pending.size,
      category: pending.category, description: pending.description || '',
      uploadedByUid: user.uid, sha256, uploadedAt: FieldValue.serverTimestamp(),
    };
    const storageRef=db.collection('settings').doc('r2Storage');
    try {
      await db.runTransaction(async tx => {
        const fresh = await tx.get(uploadRef);
        const appFresh = pending.targetType === 'application' ? await tx.get(targetRef) : null;
        const usageSnap=await tx.get(storageRef);
        const duplicateSnap=await tx.get(targetRef.collection(target).where('sha256','==',sha256).limit(1));
        const usage=usageSnap.exists?usageSnap.data():{};
        if (!fresh.exists || fresh.data().status !== 'pending') throw new Error('This upload was already confirmed.');
        if (!duplicateSnap.empty) throw Object.assign(new Error('An identical file is already attached to this record.'),{code:'DUPLICATE_FILE'});
        tx.create(targetRef.collection(target).doc(pending.fileId), metadata);
        tx.update(uploadRef, { status: 'confirmed', confirmedAt: FieldValue.serverTimestamp() });
        tx.set(storageRef,{usedBytes:Number(usage.usedBytes||0)+Number(pending.size||0),reservedBytes:Math.max(0,Number(usage.reservedBytes||0)-Number(pending.size||0)),limitBytes:8*1024*1024*1024,updatedAt:FieldValue.serverTimestamp()},{merge:true});
        if (appFresh) tx.update(targetRef, { automaticVerification: { ...(appFresh.data().automaticVerification || {}), documentsUploaded: true, checkedAt: FieldValue.serverTimestamp() }, updatedAt: FieldValue.serverTimestamp() });
      });
    } catch(error) {
      if(error.code==='DUPLICATE_FILE') { await deleteObject(pending.objectKey).catch(()=>{}); await releaseUploadReservation(pending.fileId,'duplicate').catch(()=>{}); return badRequest(error.message,409); }
      throw error;
    }
    await audit(user, 'file.uploaded', pending.targetType==='application'?'agentApplication':'lead', pending.applicationId||pending.leadId, { fileId: pending.fileId, kind: pending.kind });
    return json(201, { ok: true, file: { ...metadata, uploadedAt: Date.now() } });
  } catch (error) {
    console.error('confirm-upload', error);
    return json(errorStatus(error), { error: error.message || 'Could not confirm the upload.' });
  }
};
