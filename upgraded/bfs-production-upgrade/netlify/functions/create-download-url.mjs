import { db } from './shared/admin.mjs';
import { requireUser, getLeadForUser, getApplicationForUser, errorStatus } from './shared/auth.mjs';
import { signedGet } from './shared/r2.mjs';
import { json, methodNotAllowed } from './shared/http.mjs';
import { audit } from './shared/audit.mjs';
import { rateLimit } from './shared/rate-limit.mjs';

export default async (request) => {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const user = await requireUser(request, ['admin','agent','applicant','staff']);
    await rateLimit(user, 'download-url', 80, 15 * 60 * 1000);
    const url = new URL(request.url);
    const leadId = url.searchParams.get('leadId');
    const fileId = url.searchParams.get('fileId');
    const requestedKind = url.searchParams.get('kind') || 'document';
    const isTeleverificationPdf = requestedKind === 'televerification-pdf';
    const kind = requestedKind === 'visit-image' ? 'visitImages' : 'documents';
    const applicationId=url.searchParams.get('applicationId');
    let parentRef;
    if(applicationId){
      if(user.role==='admin'){
        parentRef=db.collection('agentApplications').doc(applicationId);
        const appSnap=await parentRef.get();
        if(!appSnap.exists)return json(403,{error:'Application access denied.'});
      }else if(user.role==='applicant'){
        parentRef=db.collection('agentApplications').doc(applicationId);
        const appSnap=await parentRef.get();
        if(!appSnap.exists||appSnap.data().uid!==user.uid)return json(403,{error:'Application access denied.'});
      }else if(user.role==='staff'){
        const scoped=await getApplicationForUser(user,applicationId,'files.read');
        parentRef=scoped.ref;
      }else return json(403,{error:'Application access denied.'});
    } else {
      if (isTeleverificationPdf) {
        const readable = await getLeadForUser(user, leadId, 'televerification.read');
        await getLeadForUser(user, leadId, 'televerification.export');
        parentRef = readable.ref;
      } else {
        const result=await getLeadForUser(user,leadId,'files.read');
        parentRef=result.ref;
      }
    }
    let fileSnap;
    if (isTeleverificationPdf) {
      if (applicationId) return json(400, { error: 'Telephone verification PDFs are available only for lead records.' });
      fileSnap = await parentRef.collection('televerificationPdfs').doc(String(fileId || '')).get();
    } else {
      fileSnap = await parentRef.collection(kind).doc(String(fileId || '')).get();
      if (!fileSnap.exists && user.role === 'admin' && !applicationId) {
        fileSnap = await parentRef.collection('generatedFiles').doc(String(fileId || '')).get();
      }
    }
    if (!fileSnap.exists) return json(404, { error: 'File not found.' });
    const file = fileSnap.data();
    if (isTeleverificationPdf && (file.leadId !== leadId || file.contentType !== 'application/pdf' ||
        typeof file.objectKey !== 'string' || !file.objectKey.startsWith('private/leads/' + leadId + '/televerification/') ||
        !file.objectKey.endsWith('.pdf'))) return json(404, { error: 'File not found.' });
    if (file.deletionStatus === 'deleting') return json(404, { error: 'File not found.' });
    const preview = url.searchParams.get('preview') === '1';
    await audit(user, preview ? 'file.preview-url-created' : 'file.download-url-created', applicationId ? 'agentApplication' : 'lead', applicationId || leadId, { fileId: String(fileId || ''), kind: isTeleverificationPdf ? 'televerification-pdf' : kind, preview });
    const downloadUrl = await signedGet(file.objectKey, file.fileName || `customer-file-${leadId || 'application'}.pdf`, 60, preview ? 'inline' : 'attachment');
    return json(200, { downloadUrl, expiresIn: 60 });
  } catch (error) {
    console.error('create-download-url', error);
    return json(errorStatus(error), { error: error.message || 'Could not create a download link.' });
  }
};
