import { db, FieldValue } from './shared/admin.mjs';
import { requireUser, getLeadForUser, errorStatus } from './shared/auth.mjs';
import { signedPut, getBucketCors, bucket } from './shared/r2.mjs';
import { allowsFilebasePutCors } from './shared/storage-cors.mjs';
import { rateLimit } from './shared/rate-limit.mjs';
import { json, parseJson, safeString, badRequest, methodNotAllowed } from './shared/http.mjs';
import { randomUUID } from 'node:crypto';
import { reserveUpload, cleanupExpiredUploadReservations, releaseUploadReservation } from './shared/storage-usage.mjs';

const MAX_BYTES = 15 * 1024 * 1024;
const TYPES = new Set(['application/pdf','image/jpeg','image/png','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document']);
const CATEGORIES = new Set(['PAN Card','Aadhaar Card','Photograph','Bank Statement','Salary Slip','ITR','Address Proof','Identity Proof','Property Documents','Business Documents','Loan Application Form','Other']);
export default async (request) => {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  try {
    const user = await requireUser(request, ['admin','agent','applicant']);
    await cleanupExpiredUploadReservations().catch(error=>console.error('upload reservation cleanup',error));
    await rateLimit(user,'upload-url',20,15*60*1000);
    const body = await parseJson(request);
    if (!body) return badRequest('Invalid request body.');
    const applicationId = safeString(body.applicationId, 100);
    let lead = null; let application = null;
    if (applicationId) {
      const appRef=db.collection('agentApplications').doc(applicationId); const appSnap=await appRef.get();
      if(!appSnap.exists || (user.role!=='admin' && appSnap.data().uid!==user.uid)) return badRequest('Application not found or access denied.',403);
      application={ref:appRef,data:appSnap.data()};
      if(user.role==='applicant' && !['payment_pending','manual_verification_pending','additional_information_requested'].includes(application.data.status)) return badRequest('Documents cannot be uploaded in the current application state.',409);
    } else {
      if(user.role==='applicant') return badRequest('Applicants can upload files only to their own application.');
      const result=await getLeadForUser(user,body.leadId); lead=result.lead;
    }
    const name = safeString(body.fileName, 160);
    const contentType = safeString(body.contentType, 120).toLowerCase();
    const size = Number(body.size);
    const category = safeString(body.category, 80);
    const kind = body.kind === 'visit-image' ? 'visit-images' : 'documents';
    if(applicationId && kind==='visit-images') return badRequest('Visit images are only available on customer leads.');
    if (!name || name.includes('/') || name.includes('\\') || !TYPES.has(contentType) || !Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES) {
      return badRequest('Invalid file. Allowed: PDF, JPG, PNG, DOC and DOCX, up to 15 MB each.');
    }
    if (kind === 'visit-images' && !['image/jpeg','image/png'].includes(contentType)) return badRequest('Visit images must be JPG or PNG.');
    if (kind === 'visit-images' && user.role !== 'admin') return badRequest('Only authorized administrators can upload visit photographs.', 403);
    if (kind === 'documents' && !CATEGORIES.has(category)) return badRequest('Choose a valid document category.');

    // Read the live CORS rules from the exact Filebase bucket used by this
    // deploy context. This turns a browser-only "Failed to fetch" into an
    // actionable server response when the preview origin is not configured.
    const requestOrigin = request.headers.get('origin');
    if (requestOrigin) {
      let corsConfiguration;
      try {
        corsConfiguration = await getBucketCors();
      } catch (corsError) {
        console.error('Filebase upload CORS verification failed', {
          name: corsError?.name || 'UnknownError',
          statusCode: corsError?.$metadata?.httpStatusCode || null,
        });
        return json(503, {
          error: `The active CORS policy for the configured private Filebase bucket "${bucket}" could not be read. No upload was reserved. Check that R2_ENDPOINT and the Filebase bucket access are correct.`,
        });
      }
      if (!allowsFilebasePutCors(corsConfiguration, requestOrigin, ['content-type'])) {
        return json(503, {
          error: `The active CORS policy on private Filebase bucket "${bucket}" does not allow PUT uploads from ${requestOrigin} with the Content-Type header. Save a bucket CORS rule that includes this origin, PUT, and AllowedHeaders ["*"], then retry.`,
        });
      }
    }
    const fileId = randomUUID();
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase().replace(/[^a-z0-9]/g,'') : 'bin';
    const objectKey = applicationId ? `private/applications/${applicationId}/documents/${fileId}.${ext}` : `private/leads/${lead.id}/${kind}/${fileId}.${ext}`;
    const uploadRef = db.collection('fileUploads').doc(fileId);
    await reserveUpload(uploadRef, {
      fileId, leadId: lead?.id || null, applicationId: applicationId || null, ownerUid: user.uid, objectKey, fileName: name,
      contentType, size, category: kind === 'visit-images' ? 'Visit Image' : category,
      kind, targetType:applicationId?'application':'lead', description: safeString(body.description, 300), status: 'pending',
      createdAt: FieldValue.serverTimestamp(), expiresAt: Date.now() + 5 * 60 * 1000,
    }, size);
    try {
      const uploadUrl = await signedPut(objectKey, contentType, size, 300);
      return json(200, { fileId, uploadUrl, method: 'PUT', expiresIn: 300, headers: { 'Content-Type': contentType } });
    } catch(error) { await releaseUploadReservation(fileId,'failed').catch(()=>{}); throw error; }
  } catch (error) {
    console.error('create-upload-url', error);
    return json(errorStatus(error), { error: error.message || 'Could not prepare the upload.' });
  }
};
